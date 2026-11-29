import { Injectable, computed, inject, signal } from "@angular/core";
import { isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { InvoiceService } from "../services/invoice.service";
import type { PecSyncProgress, PecSyncStatus } from "../services/invoice.service";
import { ClientStore } from "./client.store";
import { AppLogService } from "../services/app-log.service";
import type {
  InvoiceSummary,
  InvoiceDetail,
  InvoiceStatus,
  CreateInvoiceRequest,
  DirImportSummary,
  NotificationSummary,
} from "../models/invoice.model";

/**
 * Reactive Signal Store for Invoices.
 *
 * Centralizes invoice state across Dashboard and Invoice List, avoiding
 * redundant IPC calls and ensuring that imports or status transitions
 * immediately reflect in all active views.
 */
@Injectable({ providedIn: "root" })
export class InvoiceStore {
  private invoiceService = inject(InvoiceService);
  private clientStore = inject(ClientStore);
  private readonly log = inject(AppLogService);

  private _invoices = signal<InvoiceSummary[]>([]);
  private _loading = signal<boolean>(false);
  private hasLoaded = false;
  private readonly _mcpDraft = signal<{ id: string; previousId: string | null } | null>(null);
  readonly mcpDraft = this._mcpDraft.asReadonly();

  announceMcpDraft(draft: { id: string; previousId: string | null }): void {
    this._mcpDraft.set(draft);
  }

  // Readonly signals exposed to components
  readonly invoices = this._invoices.asReadonly();
  readonly loading = this._loading.asReadonly();
  private _pecSyncStatus = signal<PecSyncStatus | null>(null);
  private _pecSyncProgress = signal<PecSyncProgress | null>(null);
  private _clock = signal(Date.now());
  readonly pecSyncStatus = this._pecSyncStatus.asReadonly();
  readonly pecSyncProgress = this._pecSyncProgress.asReadonly();
  readonly pecSyncActive = computed(
    () => !!(this._pecSyncStatus()?.inProgress || this._pecSyncProgress()),
  );
  readonly pecSyncLabel = computed(() => {
    const p = this._pecSyncProgress() ?? this._pecSyncStatus()?.progress ?? null;
    if (!p) {
      return this._pecSyncStatus()?.inProgress
        ? "Sincronizzazione PEC in corso…"
        : "";
    }
    if (p.totalMessages > 0) {
      const base = `PEC: ${p.readMessages} / ${p.totalMessages} letti · ${p.processedMessages} / ${p.totalMessages} svolti`;
      return p.processedItems > 0
        ? `${base} (${p.processedItems} ${p.processedItems === 1 ? "documento" : "documenti"})`
        : base;
    }
    if (p.phase === "reconciling") {
      return "PEC: verifica ricevute in corso…";
    }
    return "PEC: controllo nuovi messaggi…";
  });
  readonly pecSyncError = signal<string | null>(null);
  readonly lastPecSuccessAt = computed(() => this._pecSyncStatus()?.lastSuccessAt ?? null);
  readonly sdiAddress = computed(() => this._pecSyncStatus()?.sdiAddress ?? "sdi01@pec.fatturapa.it");
  readonly sdiAddressDetected = computed(() => this._pecSyncStatus()?.sdiAddressDetected ?? null);
  readonly sdiAddressUnverifiedWarning = computed(() => {
    const status = this._pecSyncStatus();
    return !!(status?.configured && status.sdiAddressVerified === false);
  });
  readonly secondsToPecSync = computed(() => {
    const status = this._pecSyncStatus();
    return status?.configured && !status.inProgress && !this._pecSyncProgress()
      ? Math.max(0, Math.ceil((status.nextSyncAt - this._clock()) / 1000))
      : null;
  });
  private pecTimer?: ReturnType<typeof setInterval>;
  private pecPoll?: ReturnType<typeof setInterval>;
  private pecProgressUnlisten?: UnlistenFn;
  private pecFinishedUnlisten?: UnlistenFn;
  private pecListenerGeneration = 0;
  private pecStatusPending = false;

  startPecMonitor(): void {
    if (this.pecTimer) return;
    void this.log.record("info", "pec-monitor", "PEC countdown and status monitor started");
    this._clock.set(Date.now());
    void this.refreshPecSyncStatus();
    this.pecTimer = setInterval(() => this._clock.set(Date.now()), 1000);
    this.pecPoll = setInterval(() => void this.refreshPecSyncStatus(), 15_000);
    void this.attachPecEventListeners();
  }

  stopPecMonitor(): void {
    if (this.pecTimer) clearInterval(this.pecTimer);
    if (this.pecPoll) clearInterval(this.pecPoll);
    this.pecTimer = undefined;
    this.pecPoll = undefined;
    this.pecListenerGeneration++;
    this.pecProgressUnlisten?.();
    this.pecFinishedUnlisten?.();
    this.pecProgressUnlisten = undefined;
    this.pecFinishedUnlisten = undefined;
  }

  private async attachPecEventListeners(): Promise<void> {
    if (!isTauri()) return;
    const generation = ++this.pecListenerGeneration;
    try {
      const [unlistenProgress, unlistenFinished] = await Promise.all([
        listen<PecSyncProgress>("pec-sync-progress", ({ payload }) => {
          this._pecSyncProgress.set(payload);
          this._pecSyncStatus.update((prev) =>
            prev ? { ...prev, inProgress: true, progress: payload } : prev,
          );
        }),
        listen<{ itemsProcessed: number; hasError: boolean }>(
          "pec-sync-finished",
          ({ payload }) => {
            this._pecSyncProgress.set(null);
            this._pecSyncStatus.update((prev) =>
              prev ? { ...prev, inProgress: false, progress: null } : prev,
            );
            void this.refreshPecSyncStatus();
            if (payload?.itemsProcessed > 0 && this.hasLoaded) {
              void this.refresh();
            }
          },
        ),
      ]);
      if (this.pecTimer && this.pecListenerGeneration === generation) {
        this.pecProgressUnlisten = unlistenProgress;
        this.pecFinishedUnlisten = unlistenFinished;
      } else {
        unlistenProgress();
        unlistenFinished();
      }
    } catch (error) {
      void this.log.record("error", "pec-monitor", error);
    }
  }

  async refreshPecSyncStatus(): Promise<void> {
    if (this.pecStatusPending) return;
    this.pecStatusPending = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await Promise.race([
        this.invoiceService.pecSyncStatus(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("PEC status request timed out after 10 seconds")), 10_000);
        }),
      ]);
      if (!status || typeof status.configured !== "boolean" || !Number.isFinite(status.nextSyncAt)) {
        throw new Error("Invalid PEC status returned by desktop backend");
      }
      this.pecSyncError.set(null);
      const previous = this._pecSyncStatus();
      this._pecSyncStatus.set(status);
      if (status.inProgress && status.progress) {
        this._pecSyncProgress.set(status.progress);
      } else if (!status.inProgress) {
        this._pecSyncProgress.set(null);
      }
      if (this.hasLoaded && status.lastSuccessAt && status.lastSuccessAt !== previous?.lastSuccessAt) {
        await this.refresh();
      }
    } catch (error) {
      if (!this.pecSyncError()) void this.log.record("error", "pec-monitor", error);
      this.pecSyncError.set("Impossibile leggere lo stato della PEC. Controlla il registro attività.");
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      this.pecStatusPending = false;
    }
  }

  // Global derived metrics
  readonly totalCount = computed(() => this._invoices().length);
  readonly draftCount = computed(
    () => this._invoices().filter((i) => i.stato === "draft").length
  );
  readonly validatedCount = computed(
    () => this._invoices().filter((i) => i.stato === "validated").length
  );
  readonly sentCount = computed(
    () => this._invoices().filter((i) => i.stato === "sent").length
  );
  readonly deliveredCount = computed(
    () => this._invoices().filter((i) => i.stato === "delivered").length
  );
  readonly acceptedCount = computed(
    () =>
      this._invoices().filter(
        (i) => i.stato === "accepted" || i.stato === "delivered"
      ).length
  );
  readonly rejectedCount = computed(
    () => this._invoices().filter((i) => i.stato === "rejected").length
  );
  readonly importedCount = computed(
    () => this._invoices().filter((i) => i.stato === "imported").length
  );

  readonly salesCount = computed(
    () => this._invoices().filter((i) => i.direction === "sale").length
  );
  readonly purchasesCount = computed(
    () => this._invoices().filter((i) => i.direction === "purchase").length
  );

  /**
   * Load all invoices into store.
   * If already loaded and force is false, reuses in-memory cache.
   */
  async loadAll(force = false): Promise<InvoiceSummary[]> {
    if (this.hasLoaded && !force) {
      return this._invoices();
    }
    this._loading.set(true);
    try {
      const list = await this.invoiceService.listInvoices();
      this._invoices.set(list);
      this.hasLoaded = true;
      return list;
    } finally {
      this._loading.set(false);
    }
  }

  /** Force reload invoices from backend. */
  async refresh(): Promise<InvoiceSummary[]> {
    return this.loadAll(true);
  }

  /** Fetch a single invoice detail by ID. */
  async getInvoice(id: string): Promise<InvoiceDetail> {
    return this.invoiceService.getInvoice(id);
  }

  /** Create a new invoice and refresh the in-memory list. */
  async createInvoice(invoice: CreateInvoiceRequest): Promise<InvoiceDetail> {
    const detail = await this.invoiceService.createInvoice(invoice);
    await this.refresh();
    return detail;
  }

  /** Update a draft invoice and refresh the in-memory list. */
  async updateInvoice(
    id: string,
    invoice: CreateInvoiceRequest,
    expectedRevision?: string | null,
  ): Promise<InvoiceDetail> {
    const detail = await this.invoiceService.updateInvoice(id, invoice, expectedRevision);
    await this.refresh();
    return detail;
  }

  /** Delete a draft invoice and remove it from store. */
  async deleteInvoice(id: string): Promise<void> {
    await this.invoiceService.deleteInvoice(id);
    this._invoices.update((list) => list.filter((i) => i.id !== id));
  }

  /** Change lifecycle status and update in-memory item. */
  async setStatus(id: string, status: InvoiceStatus): Promise<InvoiceDetail> {
    const detail = await this.invoiceService.setStatus(id, status);
    this._invoices.update((list) =>
      list.map((inv) =>
        inv.id === id
          ? { ...inv, stato: status, hasMcNotice: detail.hasMcNotice ?? false }
          : inv
      )
    );
    return detail;
  }

  /** Validate invoice against SDI rules. */
  async validateInvoice(
    id: string
  ): Promise<{ valid: boolean; errors: { code: string; message: string }[] }> {
    return this.invoiceService.validateInvoice(id);
  }

  /** Read the invoice XML without modifying the archive. */
  getXml(id: string): Promise<string> {
    return this.invoiceService.getXml(id);
  }

  /** Render invoice PDF courtesy copy. */
  async renderPdf(id: string): Promise<Uint8Array> {
    const bytes = await this.invoiceService.renderPdf(id);
    return new Uint8Array(bytes);
  }

  /** Suggest the next progressive invoice number. */
  async nextInvoiceNumber(cedenteId: string, year: string): Promise<string> {
    return this.invoiceService.nextInvoiceNumber(cedenteId, year);
  }

  /** Send a validated invoice to SDI via PEC and mark it as sent. */
  async sendInvoicePec(id: string): Promise<string> {
    const response = await this.invoiceService.sendInvoicePec(id);
    await this.refresh();
    return response;
  }

  async resolvePecAttempt(id: string, filename: string, sent: boolean): Promise<void> {
    await this.invoiceService.resolvePecAttempt(id, filename, sent);
    await this.refresh();
  }

  /** Sync PEC invoices and receipts, then refresh the visible archive. */
  async syncPec(): Promise<NotificationSummary[]> {
    try {
      const summaries = await this.invoiceService.syncPec();
      if (summaries.length > 0) {
        await this.refresh();
      }
      return summaries;
    } finally {
      await this.refreshPecSyncStatus();
    }
  }

  /**
   * Import a single XML invoice file.
   * Refreshes both invoices and clients (since new clients are auto-created).
   */
  async importXml(xmlContent: string): Promise<InvoiceDetail> {
    const detail = await this.invoiceService.importXml(xmlContent);
    await Promise.all([this.refresh(), this.clientStore.refresh()]);
    return detail;
  }

  /**
   * Import a directory of XML invoice files.
   * Refreshes both invoices and clients (since new clients are auto-created).
   */
  async importFromDir(dirPath: string): Promise<DirImportSummary> {
    const summary = await this.invoiceService.importFromDir(dirPath);
    if (summary.imported > 0) {
      await Promise.all([this.refresh(), this.clientStore.refresh()]);
    }
    return summary;
  }

  /** Rectify a rejected invoice (SDI scarto), moving it back to draft. */
  async rectifyRejectedInvoice(id: string): Promise<InvoiceDetail> {
    const detail = await this.invoiceService.rectifyRejectedInvoice(id);
    this._invoices.update((list) =>
      list.map((inv) =>
        inv.id === id ? { ...inv, stato: "draft", hasMcNotice: false } : inv
      )
    );
    return detail;
  }

  /** Import an SDI receipt XML and link it to its invoice dossier. */
  async importSdiReceipt(xmlContent: string): Promise<NotificationSummary> {
    const summary = await this.invoiceService.importSdiReceipt(xmlContent);
    await this.refresh();
    return summary;
  }

  /** Generate a draft autofattura / reverse charge integration for a purchase invoice. */
  async generateAutofatturaDraft(
    purchaseInvoiceId: string,
    autofatturaType?: string
  ): Promise<CreateInvoiceRequest> {
    return this.invoiceService.generateAutofatturaDraft(
      purchaseInvoiceId,
      autofatturaType
    );
  }
}

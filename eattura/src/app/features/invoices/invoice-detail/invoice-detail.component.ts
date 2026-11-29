import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { ArrowLeft, Braces, Download, FileText, LayoutTemplate, LucideAngularModule, Pencil, X } from "lucide-angular";
import formatXml from "xml-formatter";
import { BreadcrumbService } from "../../../core/services/breadcrumb.service";
import { ask } from "@tauri-apps/plugin-dialog";
import { InvoiceStore } from "../../../core/stores/invoice.store";
import { NotificationService } from "../../../core/services/notification.service";
import { FileDownloadService } from "../../../core/services/file-download.service";
import { FileDialogService, type InvoiceDocument } from "../../../core/services/file-dialog.service";
import { TipoDocumentoPipe } from "../../../shared/pipes/tipo-documento.pipe";
import { InvoiceStatusPipe } from "../../../shared/pipes/invoice-status.pipe";
import { AppCurrencyPipe } from "../../../shared/pipes/app-currency.pipe";
import { ModalitaPagamentoPipe } from "../../../shared/pipes/modalita-pagamento.pipe";
import { InvoicePdfPreviewComponent } from "./invoice-pdf-preview.component";
import type {
  InvoiceDetail,
  InvoiceStatus,
  SdiNotificationDetail,
  AttachmentDetail,
} from "../../../core/models/invoice.model";

@Component({
  selector: "app-invoice-detail",
  standalone: true,
  imports: [
    RouterLink,
    LucideAngularModule,
    TipoDocumentoPipe,
    InvoiceStatusPipe,
    AppCurrencyPipe,
    ModalitaPagamentoPipe,
    InvoicePdfPreviewComponent,
  ],
  templateUrl: "./invoice-detail.component.html",
  styleUrl: "./invoice-detail.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InvoiceDetailComponent {
  readonly invoiceStore = inject(InvoiceStore);
  private fileDownload = inject(FileDownloadService);
  private readonly fileDialog = inject(FileDialogService);
  private router = inject(Router);
  private notify = inject(NotificationService);
  private readonly breadcrumb = inject(BreadcrumbService);
  protected readonly icons = { ArrowLeft, Braces, Download, FileText, LayoutTemplate, Pencil, X };

  /** Router input binding via withComponentInputBinding */
  id = input<string>("");

  invoice = signal<InvoiceDetail | null>(null);
  validationResult = signal<{ valid: boolean; errors: { code: string; message: string }[] } | null>(null);
  sending = signal(false);
  syncingPec = signal(false);
  readonly documentBusy = signal(false);
  readonly documentPreview = signal<InvoiceDocument | null>(null);
  protected readonly documentXmlPreview = computed(() => {
    const preview = this.documentPreview();
    return preview?.format === "xml" ? formatXmlPreview(preview.content) : "";
  });
  showAdeView = signal(false);
  rectifying = signal(false);
  selectedReceipt = signal<SdiNotificationDetail | null>(null);
  protected readonly receiptXmlPreview = computed(() => formatXmlPreview(this.selectedReceipt()?.rawXml ?? ""));
  generatingAutofattura = signal(false);

  isAutofattura = computed(() => {
    const inv = this.invoice();
    if (!inv) return false;
    return !!(
      inv.isAutofattura ||
      ["TD16", "TD17", "TD18", "TD19", "TD20", "TD21", "TD27"].includes(inv.tipoDocumento)
    );
  });

  isPurchase = computed(() => {
    const inv = this.invoice();
    return inv?.direction === "purchase";
  });

  /** PA negative outcome (`NE` `EC02`) received after SdI delivery. */
  paRefusalInfo = computed(() => {
    const inv = this.invoice();
    if (!inv || inv.stato !== "rejected" || inv.recoverablePecFilename) {
      return null;
    }
    const ne = [...this.currentAttemptNotifications()]
      .reverse()
      .find((n) => n.tipo === "NE" && n.esito === "EC02");
    return ne ? { notification: ne } : null;
  });

  /** True only when a rejected invoice can be unlocked back to draft (excluded for PA `NE EC02` refusals). */
  canRectifyRejected = computed(() => {
    const inv = this.invoice();
    return (
      !!inv &&
      inv.stato === "rejected" &&
      !inv.recoverablePecFilename &&
      !this.paRefusalInfo()
    );
  });

  /** Scarto calculation for the 5-day rectification window (Circolare AdE 13/E 2018), only when an `NS` discard is present. */
  scartoInfo = computed(() => {
    if (!this.canRectifyRejected()) return null;

    const ns = [...this.currentAttemptNotifications()]
      .reverse()
      .find((n) => n.tipo === "NS");
    if (!ns) return null;

    let daysRemaining: number | null = null;
    let expired = false;

    if (ns.dataOraRicezione) {
      const receiptDate = new Date(ns.dataOraRicezione);
      if (!isNaN(receiptDate.getTime())) {
        const diffMs = Date.now() - receiptDate.getTime();
        const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
        daysRemaining = Math.max(0, 5 - diffDays);
        expired = diffDays > 5;
      }
    }

    return { notification: ns, daysRemaining, expired };
  });

  currentAttemptNotifications = computed(() => {
    const inv = this.invoice();
    if (!inv || inv.stato === "draft" || inv.stato === "validated" || inv.recoverablePecFilename) {
      return [];
    }
    const notifications = inv.notifications ?? [];
    const active = inv.activePecFilename;
    if (!active) return notifications;
    const stem = (filename: string) => filename.replace(/(?:\.xml)?\.p7m$|\.xml$/i, "").toLowerCase();
    const matchesFile = (filename?: string) => !!filename && stem(filename) === stem(active);
    const ids = new Set(notifications.filter((receipt) => matchesFile(receipt.nomeFile))
      .map((receipt) => receipt.identificativoSdi).filter(Boolean));
    return notifications.filter((receipt) => matchesFile(receipt.nomeFile)
      || (!receipt.nomeFile && ids.has(receipt.identificativoSdi)));
  });

  latestNotification = computed(() => this.currentAttemptNotifications().at(-1) ?? null);
  hasMcNotice = computed(() =>
    this.currentAttemptNotifications().some((n) => n.tipo === "MC")
  );

  hasDdt = computed(() => (this.invoice()?.datiDdt?.length ?? 0) > 0);
  hasAllegati = computed(() => (this.invoice()?.allegati?.length ?? 0) > 0);
  readonly pecSyncStatus = this.invoiceStore.pecSyncStatus;

  /** Canonical SdI filename stem (`<IdPaese><IdCodice>_<ProgressivoInvio>`) without extension. */
  readonly sdiBaseFilename = computed(() => {
    const inv = this.invoice();
    if (!inv) return "Fattura";
    return (
      this.stripSdiExtension(inv.activePecFilename) ??
      this.stripSdiExtension(inv.pendingPecFilename) ??
      this.stripSdiExtension(inv.sdiFilename) ??
      `Fattura_${inv.numero.replace(/\//g, "_")}`
    );
  });

  readonly sdiXmlFilename = computed(() => `${this.sdiBaseFilename()}.xml`);
  readonly sdiPdfFilename = computed(() => `${this.sdiBaseFilename()}.pdf`);

  constructor() {
    effect((onCleanup) => {
      const invoice = this.invoice();
      if (!invoice) return;
      this.breadcrumb.invoice.set({ id: invoice.id, number: invoice.numero });
      onCleanup(() => this.breadcrumb.invoice.set(null));
    });

    effect((onCleanup) => {
      const invoiceId = this.id();
      // Refresh the open fascicolo when the background PEC sync completes.
      this.invoiceStore.lastPecSuccessAt();
      if (!invoiceId) return;
      const draft = this.invoiceStore.mcpDraft();
      if (draft?.previousId === invoiceId && draft.id !== invoiceId) {
        void this.router.navigate(["/invoices", draft.id], { replaceUrl: true });
        return;
      }

      let active = true;
      onCleanup(() => { active = false; });
      void this.invoiceStore.getInvoice(invoiceId).then(
        (invoice) => { if (active) this.invoice.set(invoice); },
        () => {
          if (!active) return;
          this.notify.error("Errore nel caricamento della fattura");
          void this.router.navigate(["/invoices"]);
        },
      );
    });
  }

  taxIdErrorLabel(path: string | null): string {
    const field = path?.endsWith("/CodiceFiscale") ? "Codice fiscale" : "Partita IVA";
    if (path?.includes("/RappresentanteFiscale/")) return `${field} del rappresentante fiscale`;
    if (path?.includes("/TerzoIntermediarioOSoggettoEmittente/")) return `${field} dell’intermediario`;
    if (path?.includes("/CedentePrestatore/")) return `${field} del cedente`;
    return `${field} del cessionario`;
  }

  async validate(): Promise<void> {
    const inv = this.invoice();
    if (!inv) return;
    try {
      const result = await this.invoiceStore.validateInvoice(inv.id);
      this.validationResult.set(result);
      if (result.valid) {
        this.notify.success("Fattura valida");
      } else {
        this.notify.error(`Validazione fallita: ${result.errors.length} errori`);
      }
    } catch (e) {
      this.notify.error(e instanceof Error ? e.message : "Errore durante la validazione");
    }
  }

  /** Promote a draft or imported invoice to `validated` (the backend blocks it if SDI validation fails). */
  async promoteToValidated(): Promise<void> {
    await this.changeStatus("validated", "Fattura validata");
  }

  /** Revert a validated invoice back to `draft` to edit it again. */
  async revertToDraft(): Promise<void> {
    await this.changeStatus("draft", "Fattura riportata in bozza");
  }

  /** Send a validated invoice to SDI via PEC. */
  async sendPec(): Promise<void> {
    const inv = this.invoice();
    if (!inv || this.sending() || inv.pendingPecFilename) return;
    this.sending.set(true);
    try {
      await this.invoiceStore.sendInvoicePec(inv.id);
      const updated = await this.invoiceStore.getInvoice(inv.id);
      this.invoice.set(updated);
      this.notify.success("PEC trasmessa. Controlla la ricevuta SdI per l'esito.");
    } catch (e) {
      const updated = await this.invoiceStore.getInvoice(inv.id).catch(() => null);
      if (updated) this.invoice.set(updated);
      this.notify.error(e instanceof Error ? e.message : "Errore durante l'invio PEC");
    } finally {
      this.sending.set(false);
    }
  }

  /** Refresh PEC inbox directly from the open invoice dossier. */
  async syncPecNow(): Promise<void> {
    const inv = this.invoice();
    if (!inv || this.syncingPec()) return;
    this.syncingPec.set(true);
    try {
      const summaries = await this.invoiceStore.syncPec();
      const updated = await this.invoiceStore.getInvoice(inv.id);
      this.invoice.set(updated);
      const forCurrent = summaries.filter(
        (s) => s.invoiceId === inv.id && s.tipo !== "PEC_ACCETTAZIONE" && s.tipo !== "PEC_CONSEGNA",
      );
      if (forCurrent.length > 0) {
        this.notify.success(`Ricevuta SdI (${forCurrent.map((s) => s.tipo).join(", ")}) acquisita nel fascicolo!`);
      } else if (updated.stato === "sent") {
        this.notify.success("PEC sincronizzata: in attesa della ricevuta SdI (RC/NS) per questa fattura.");
      } else {
        this.notify.success("Casella PEC sincronizzata.");
      }
    } catch (e) {
      this.notify.error(e instanceof Error ? e.message : "Errore durante la sincronizzazione PEC");
    } finally {
      this.syncingPec.set(false);
    }
  }

  async resolvePecAttempt(sent: boolean): Promise<void> {
    const inv = this.invoice();
    const filename = inv?.pendingPecFilename ?? inv?.recoverablePecFilename;
    if (!inv || !filename || this.sending()) return;
    this.sending.set(true);
    try {
      const confirmed = await ask(
        sent
          ? `Confermi di aver verificato nella tua casella PEC che il messaggio con ${filename} è stato accettato?`
          : `Confermi di aver verificato nella tua casella PEC che il messaggio con ${filename} non è partito? Potrai inviarlo di nuovo.`,
        { title: "Verifica tentativo PEC" },
      );
      if (!confirmed) return;
      await this.invoiceStore.resolvePecAttempt(inv.id, filename, sent);
      this.invoice.set(await this.invoiceStore.getInvoice(inv.id));
    } catch (error) {
      this.notify.error(error instanceof Error ? error.message : "Verifica PEC non registrata");
    } finally {
      this.sending.set(false);
    }
  }

  private async changeStatus(status: InvoiceStatus, successMsg: string): Promise<void> {
    const inv = this.invoice();
    if (!inv) return;
    try {
      const updated = await this.invoiceStore.setStatus(inv.id, status);
      this.invoice.set(updated);
      this.notify.success(successMsg);
    } catch (e) {
      this.notify.error(
        e instanceof Error ? e.message : "Errore durante il cambio di stato"
      );
    }
  }

  async previewDocument(format: InvoiceDocument["format"], dialog: HTMLDialogElement): Promise<void> {
    const invoice = this.invoice();
    if (!invoice || this.documentBusy()) return;
    this.documentPreview.set(null);
    this.documentBusy.set(true);
    try {
      const document = await this.loadDocument(invoice, format);
      if (!dialog.isConnected || this.invoice()?.id !== invoice.id) return;
      this.documentPreview.set(document);
      dialog.showModal();
    } catch {
      this.notify.error(`Impossibile aprire l'anteprima ${format.toUpperCase()}.`);
    } finally {
      this.documentBusy.set(false);
    }
  }

  async downloadDocument(preview: InvoiceDocument): Promise<void> {
    if (this.documentBusy()) return;
    this.documentBusy.set(true);
    const format = preview.format.toUpperCase();
    try {
      if (await this.fileDialog.saveInvoiceDocument(preview)) {
        this.notify.success(`${format} salvato.`);
      }
    } catch {
      this.notify.error(`Impossibile salvare il file ${format}.`);
    } finally {
      this.documentBusy.set(false);
    }
  }

  private async loadDocument(invoice: InvoiceDetail, format: InvoiceDocument["format"]): Promise<InvoiceDocument> {
    if (format === "pdf") {
      const filename = this.sdiPdfFilename();
      const content = await this.invoiceStore.renderPdf(invoice.id);
      return { format, filename, content };
    }
    const content = await this.invoiceStore.getXml(invoice.id);
    const stem =
      this.stripSdiExtension(invoice.pendingPecFilename) ??
      this.stripSdiExtension(invoice.activePecFilename) ??
      this.extractSdiStemFromXml(content) ??
      this.stripSdiExtension(invoice.sdiFilename) ??
      `Fattura_${invoice.numero.replace(/\//g, "_")}`;
    return { format, filename: `${stem}.xml`, content };
  }

  private stripSdiExtension(filename?: string | null): string | null {
    const trimmed = filename?.trim();
    if (!trimmed) return null;
    const stem = trimmed.replace(/(?:\.xml)?\.p7m$|\.(?:xml|pdf)$/i, "").trim();
    return stem || null;
  }

  private extractSdiStemFromXml(xml: string): string | null {
    const transmitterBlock = xml.match(/<IdTrasmittente>([\s\S]*?)<\/IdTrasmittente>/i)?.[1];
    const idPaese = transmitterBlock?.match(/<IdPaese>\s*([^<\s]+)\s*<\/IdPaese>/i)?.[1];
    const idCodice = transmitterBlock?.match(/<IdCodice>\s*([^<\s]+)\s*<\/IdCodice>/i)?.[1];
    const progressivo = xml.match(/<ProgressivoInvio>\s*([^<\s]+)\s*<\/ProgressivoInvio>/i)?.[1];
    if (idPaese && idCodice && progressivo) {
      return `${idPaese}${idCodice}_${progressivo}`;
    }
    return null;
  }

  formatBytes(bytes: number): string {
    if (!bytes || bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
  }

  private base64ToUint8Array(base64: string): Uint8Array {
    const cleanBase64 = base64.replace(/\s/g, "");
    const binaryString = window.atob(cleanBase64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  private getMimeType(filename: string, formato?: string | null): string {
    const ext = (formato || filename.split(".").pop() || "").toLowerCase();
    switch (ext) {
      case "pdf": return "application/pdf";
      case "png": return "image/png";
      case "jpg":
      case "jpeg": return "image/jpeg";
      case "xml": return "application/xml";
      case "txt": return "text/plain";
      case "zip": return "application/zip";
      default: return "application/octet-stream";
    }
  }

  downloadAttachment(att: AttachmentDetail): void {
    try {
      const bytes = this.base64ToUint8Array(att.attachmentBase64);
      const mime = this.getMimeType(att.nomeAttachment, att.formatoAttachment);
      this.fileDownload.downloadBinaryFile(bytes, att.nomeAttachment, mime);
      this.notify.success(`Allegato "${att.nomeAttachment}" scaricato con successo`);
    } catch {
      this.notify.error("Errore durante il download dell'allegato");
    }
  }

  previewAttachment(att: AttachmentDetail): void {
    try {
      const bytes = this.base64ToUint8Array(att.attachmentBase64);
      const mime = this.getMimeType(att.nomeAttachment, att.formatoAttachment);
      const blob = new Blob([bytes as any], { type: mime });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
    } catch {
      this.notify.error("Impossibile aprire l'anteprima dell'allegato");
    }
  }

  async createAutofattura(tipo?: string): Promise<void> {
    const inv = this.invoice();
    if (!inv) return;
    this.generatingAutofattura.set(true);
    try {
      const draft = await this.invoiceStore.generateAutofatturaDraft(inv.id, tipo);
      this.notify.success(`Bozza di autofattura (${draft.tipoDocumento}) generata con successo!`);
      this.router.navigate(["/invoices/new"], { state: { autofatturaDraft: draft } });
    } catch (e) {
      this.notify.error(
        e instanceof Error ? e.message : typeof e === "string" ? e : "Errore durante la generazione dell'autofattura"
      );
    } finally {
      this.generatingAutofattura.set(false);
    }
  }

  toggleAdeView(): void {
    this.showAdeView.update((v) => !v);
  }

  /** Rectify a rejected invoice, returning it to draft state for correction within 5 days. */
  async rectifyRejected(): Promise<void> {
    const inv = this.invoice();
    if (!inv) return;
    this.rectifying.set(true);
    try {
      const updated = await this.invoiceStore.rectifyRejectedInvoice(inv.id);
      this.invoice.set(updated);
      this.notify.success(
        "Fattura sbloccata e riportata in bozza. Correggi gli errori segnalati e re-invia entro 5 giorni."
      );
      this.router.navigate(["/invoices", inv.id, "edit"]);
    } catch (e) {
      this.notify.error(
        e instanceof Error ? e.message : typeof e === "string" ? e : "Errore durante la rettifica della fattura scartata"
      );
    } finally {
      this.rectifying.set(false);
    }
  }

  /** Import an SDI receipt XML file manually into this invoice dossier. */
  async onReceiptFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const reader = new FileReader();

    reader.onload = async () => {
      try {
        const xml = reader.result as string;
        await this.invoiceStore.importSdiReceipt(xml);
        const inv = this.invoice();
        if (inv) {
          const reloaded = await this.invoiceStore.getInvoice(inv.id);
          this.invoice.set(reloaded);
        }
        this.notify.success("Ricevuta SDI importata con successo nel fascicolo!");
      } catch (err) {
        this.notify.error(
          err instanceof Error ? err.message : typeof err === "string" ? err : "Errore nell'importazione della ricevuta SDI"
        );
      } finally {
        input.value = "";
      }
    };
    reader.readAsText(file);
  }

  downloadReceipt(notif: SdiNotificationDetail): void {
    const filename = notif.nomeFile || `Ricevuta_${notif.tipo}_${notif.id.slice(0, 5)}.xml`;
    this.fileDownload.downloadTextFile(notif.rawXml, filename, "application/xml");
  }

  viewReceipt(notif: SdiNotificationDetail): void {
    this.selectedReceipt.set(notif);
  }

  closeReceiptModal(): void {
    this.selectedReceipt.set(null);
  }

  edit(): void {
    const inv = this.invoice();
    if (inv) {
      this.router.navigate(["/invoices", inv.id, "edit"]);
    }
  }
}

function formatXmlPreview(xml: string): string {
  return formatXml(xml, {
    indentation: "  ",
    lineSeparator: "\n",
    collapseContent: true,
    throwOnFailure: false,
  });
}

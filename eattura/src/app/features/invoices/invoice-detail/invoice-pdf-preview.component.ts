import { DOCUMENT, isPlatformBrowser } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  PLATFORM_ID,
  inject,
  input,
  signal,
} from "@angular/core";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

@Component({
  selector: "app-invoice-pdf-preview",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <p role="alert">Impossibile visualizzare il PDF.</p>
    } @else if (loading()) {
      <p role="status">Caricamento anteprima…</p>
    }
    @if (pageCount() > 1) {
      <nav aria-label="Pagine del PDF" class="pages">
        <button type="button" class="btn-secondary" [disabled]="loading() || page() === 1"
          (click)="renderPage(page() - 1)">Precedente</button>
        <span aria-live="polite">Pagina {{ page() }} di {{ pageCount() }}</span>
        <button type="button" class="btn-secondary" [disabled]="loading() || page() === pageCount()"
          (click)="renderPage(page() + 1)">Successiva</button>
      </nav>
    }
    @if (image(); as src) {
      <img [src]="src" [alt]="'Fattura PDF, pagina ' + page()">
    }
  `,
  styles: `
    .pages { display: flex; justify-content: center; align-items: center; gap: 1rem; margin-bottom: 1rem; }
    img { display: block; width: 100%; max-width: 800px; height: auto; margin: 0 auto; }
  `,
})
export class InvoicePdfPreviewComponent implements OnInit {
  readonly bytes = input.required<Uint8Array>();
  protected readonly page = signal(1);
  protected readonly pageCount = signal(0);
  protected readonly image = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);

  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly platformId = inject(PLATFORM_ID);
  private loadingTask?: PDFDocumentLoadingTask;
  private pdf?: PDFDocumentProxy;

  constructor() {
    this.destroyRef.onDestroy(() => {
      void this.loadingTask?.destroy().catch(() => {});
    });
  }

  async ngOnInit(): Promise<void> {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (this.destroyRef.destroyed) return;
      const assets = new URL("assets/pdfjs/", this.document.baseURI);
      GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", assets).href;
      this.loadingTask = getDocument({
        data: this.bytes().slice(),
        standardFontDataUrl: new URL("standard_fonts/", assets).href,
        useSystemFonts: false,
        useWasm: false,
      });
      this.pdf = await this.loadingTask.promise;
      if (this.destroyRef.destroyed) return;
      this.pageCount.set(this.pdf.numPages);
      await this.renderPage(1);
    } catch {
      if (!this.destroyRef.destroyed) {
        this.error.set(true);
        this.loading.set(false);
      }
    }
  }

  protected async renderPage(number: number): Promise<void> {
    if (!this.pdf) return;
    this.loading.set(true);
    this.error.set(false);
    try {
      const page = await this.pdf.getPage(number);
      if (this.destroyRef.destroyed) return;
      const viewport = page.getViewport({ scale: 2 });
      const canvas = this.document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      if (this.destroyRef.destroyed) return;
      this.image.set(canvas.toDataURL());
      this.page.set(number);
    } catch {
      if (!this.destroyRef.destroyed) this.error.set(true);
    } finally {
      if (!this.destroyRef.destroyed) this.loading.set(false);
    }
  }
}

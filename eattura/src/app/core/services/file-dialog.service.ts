import { Injectable, inject } from "@angular/core";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { TauriService } from "./tauri.service";

export interface OpenDirectoryResult {
  path: string;
}

export type InvoiceDocument =
  | { format: "xml"; filename: string; content: string }
  | { format: "pdf"; filename: string; content: Uint8Array };

@Injectable({ providedIn: "root" })
export class FileDialogService {
  private readonly tauri = inject(TauriService);

  saveInvoiceDocument({ filename, format, content }: InvoiceDocument): Promise<boolean> {
    if (!isTauri()) {
      return Promise.reject(new Error("Apri Eattura per salvare il documento."));
    }
    return this.tauri.invoke("save_invoice_document", {
      filename,
      document: { format, content: typeof content === "string" ? content : Array.from(content) },
    });
  }

  async pickAndReadXmlFile(): Promise<{ filename: string; content: string } | null> {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Fattura XML", extensions: ["xml"] }],
    });
    if (!selected || Array.isArray(selected)) {
      return null;
    }
    const content = await readTextFile(selected);
    return { filename: selected, content };
  }

  async pickDirectory(): Promise<string | null> {
    const selected = await open({ directory: true, multiple: false });
    if (!selected || Array.isArray(selected)) {
      return null;
    }
    return selected;
  }
}

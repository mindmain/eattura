import { Injectable, signal } from "@angular/core";

@Injectable({ providedIn: "root" })
export class BreadcrumbService {
  readonly invoice = signal<{ id: string; number: string } | null>(null);
}

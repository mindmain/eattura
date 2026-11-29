import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit } from "@angular/core";
import { NavigationEnd, Router, RouterLink, RouterOutlet } from "@angular/router";
import { toSignal } from "@angular/core/rxjs-interop";
import { filter, map } from "rxjs";
import { SidebarComponent } from "./shared/components/sidebar/sidebar.component";
import { NotificationService } from "./core/services/notification.service";
import { InvoiceStore } from "./core/stores/invoice.store";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ThemeService } from "./core/services/theme.service";
import { LucideAngularModule, ChevronRight, Download, Settings2, UserRound } from "lucide-angular";
import { BreadcrumbService } from "./core/services/breadcrumb.service";
import { McpService } from "./core/services/mcp.service";
import { UpdaterService } from "./core/services/updater.service";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [RouterLink, RouterOutlet, SidebarComponent, LucideAngularModule],
  templateUrl: "./app.component.html",
  styleUrl: "./app.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent implements OnInit, OnDestroy {
  protected notifications = inject(NotificationService);
  protected readonly updater = inject(UpdaterService);
  protected readonly invoices = inject(InvoiceStore);
  private readonly mcp = inject(McpService);
  private readonly theme = inject(ThemeService);
  private readonly document = inject(DOCUMENT);
  protected readonly macOSOverlay = isTauri() && /Macintosh|Mac OS X/.test(this.document.defaultView?.navigator.userAgent ?? "");
  protected readonly icons = { ChevronRight, Download, Settings2, UserRound };
  private readonly router = inject(Router);
  private readonly breadcrumb = inject(BreadcrumbService);
  private readonly activeRoute = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.routerState.snapshot.root.firstChild),
    ),
    { initialValue: this.router.routerState.snapshot.root.firstChild },
  );
  protected readonly trail = computed(() => {
    const route = this.activeRoute();
    const path = route?.routeConfig?.path;
    const section = route?.url[0]?.path;
    if (section !== "invoices" && section !== "clients") return null;

    const sectionLabel = section === "invoices" ? "Fatture" : "Clienti";
    let detail: string | undefined;
    switch (path) {
      case "invoices/:id": {
        const invoice = this.breadcrumb.invoice();
        detail = invoice && invoice.id === route?.paramMap.get("id")
          ? `Fattura ${invoice.number}`
          : "Fattura";
        break;
      }
      case "invoices/new":
        detail = "Nuova fattura";
        break;
      case "invoices/:id/edit":
        detail = "Modifica fattura";
        break;
      case "clients/new":
        detail = "Nuovo cliente";
        break;
      case "clients/:id/edit":
        detail = "Modifica cliente";
        break;
    }
    return { sectionLabel, sectionUrl: `/${section}`, detail };
  });

  ngOnInit(): void {
    this.invoices.startPecMonitor();
    void this.mcp.start();
    void this.updater.start();
  }

  ngOnDestroy(): void {
    this.invoices.stopPecMonitor();
    this.mcp.stop();
  }

  async startDragging(event: MouseEvent): Promise<void> {
    if (this.macOSOverlay && event.button === 0) await getCurrentWindow().startDragging();
  }
}

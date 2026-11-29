import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import {
  Calculator,
  Calendar,
  ChevronDown,
  ChevronRight,
  LucideAngularModule,
  RefreshCw,
  Scale,
  Settings2,
  TriangleAlert,
} from "lucide-angular";
import { AppCurrencyPipe } from "../../shared/pipes/app-currency.pipe";
import { TaxStore } from "../../core/stores/tax.store";
import {
  ACTIVITY_SECTOR_OPTIONS,
  INPS_DISCOUNT_OPTIONS,
  SOCIAL_SECURITY_FUND_OPTIONS,
  TAX_REGIME_OPTIONS,
  VAT_PERIODICITY_OPTIONS,
  describeTaxProfile,
  supportsIvsDiscount,
  type ActivitySectorKind,
  type F24EventDto,
  type F24PaymentYearSummaryDto,
  type InpsDiscountKind,
  type SocialSecurityFundKind,
  type TaxProfileSettings,
  type TaxRegimeKind,
  type TaxYearForecastDto,
  type VatPeriodicityKind,
} from "../../core/models/tax.model";

export interface ComparisonPreset {
  id: string;
  label: string;
  patch: Partial<TaxProfileSettings>;
}

@Component({
  selector: "app-taxes",
  standalone: true,
  imports: [FormsModule, RouterLink, LucideAngularModule, AppCurrencyPipe],
  templateUrl: "./taxes.component.html",
  styleUrl: "./taxes.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TaxesComponent implements OnInit {
  private static readonly MAX_F24_SCHEDULE_YEARS = 10;

  readonly taxStore = inject(TaxStore);

  protected readonly icons = {
    Calculator,
    Calendar,
    ChevronDown,
    ChevronRight,
    RefreshCw,
    Scale,
    Settings2,
    TriangleAlert,
  };

  readonly taxRegimeOptions = TAX_REGIME_OPTIONS;
  readonly activitySectorOptions = ACTIVITY_SECTOR_OPTIONS;
  readonly socialSecurityFundOptions = SOCIAL_SECURITY_FUND_OPTIONS;
  readonly inpsDiscountOptions = INPS_DISCOUNT_OPTIONS;
  readonly vatPeriodicityOptions = VAT_PERIODICITY_OPTIONS;

  readonly presets: ReadonlyArray<ComparisonPreset> = [
    {
      id: "merchants_full",
      label: "INPS Commercianti (100%)",
      patch: { socialSecurityFund: "inps_merchants", inpsDiscount: "none" },
    },
    {
      id: "merchants_35",
      label: "INPS Commercianti + Bonus 35%",
      patch: {
        regime: "flat_rate",
        socialSecurityFund: "inps_merchants",
        inpsDiscount: "flat_rate_35_percent",
      },
    },
    {
      id: "artisans_35",
      label: "INPS Artigiani + Bonus 35%",
      patch: {
        regime: "flat_rate",
        socialSecurityFund: "inps_artisans",
        inpsDiscount: "flat_rate_35_percent",
      },
    },
    {
      id: "merchants_new_50",
      label: "INPS Commercianti -50% Nuovi Iscritti",
      patch: {
        socialSecurityFund: "inps_merchants",
        inpsDiscount: "first_enrollment_2025_fifty_percent",
      },
    },
    {
      id: "inps_separate",
      label: "INPS Gestione Separata",
      patch: {
        socialSecurityFund: "inps_separate",
        inpsDiscount: "none",
        otherMandatoryCoverage: false,
      },
    },
    {
      id: "startup_5",
      label: "Forfettario Startup 5%",
      patch: { regime: "flat_rate", startup: true, activityStartYear: null },
    },
    {
      id: "ordinary_irpef",
      label: "Regime Ordinario IRPEF",
      patch: { regime: "ordinary", vatPeriodicity: "quarterly_by_option" },
    },
  ];

  readonly customRevenueInput = signal<string>("");
  readonly yearDetailF24Mode = signal<"paid_in_year" | "competence">("paid_in_year");
  readonly f24YearFilter = signal<number | "all">("all");
  readonly expandedF24Years = signal<ReadonlySet<number>>(new Set());

  readonly activeProfileSummary = computed(() =>
    describeTaxProfile(this.taxStore.activeProfile()),
  );

  readonly comparisonProfileSummary = computed(() => {
    const comp = this.taxStore.comparisonProfile();
    return comp ? describeTaxProfile(comp) : "";
  });

  readonly isComparisonIvs = computed(() => {
    const comp = this.taxStore.comparisonProfile();
    return comp ? supportsIvsDiscount(comp.socialSecurityFund) : false;
  });

  /** F24 payments falling in the selected calendar year (e.g. June + November of 2019). */
  readonly selectedYearPaidF24 = computed<F24EventDto[]>(() => {
    const sel = this.taxStore.selectedYear();
    if (sel === null) return [];
    const group = this.taxStore
      .f24PaymentSchedules()
      .find((g) => g.paymentYear === sel);
    if (!group) return [];
    return group.events.map((ev) => ({
      dueDate: ev.dueDate,
      totalAmount: ev.totalAmount,
      items: ev.items,
    }));
  });

  readonly displayedSelectedYearF24 = computed<F24EventDto[]>(() => {
    const sel = this.taxStore.selectedYearForecast();
    if (!sel) return [];
    const paidInYear = this.selectedYearPaidF24();
    if (this.yearDetailF24Mode() === "paid_in_year" && paidInYear.length > 0) {
      return paidInYear;
    }
    return sel.primary.f24Events;
  });

  readonly recentF24Schedules = computed<F24PaymentYearSummaryDto[]>(() => {
    const res = this.taxStore.response();
    const all = this.taxStore.f24PaymentSchedules();
    if (!res || all.length === 0) return [];
    const minPaymentYear =
      res.nextYear - (TaxesComponent.MAX_F24_SCHEDULE_YEARS - 1);
    return all
      .filter((g) => g.paymentYear >= minPaymentYear && g.paymentYear <= res.nextYear)
      .slice(0, TaxesComponent.MAX_F24_SCHEDULE_YEARS);
  });

  readonly filteredF24Schedules = computed<F24PaymentYearSummaryDto[]>(() => {
    const filter = this.f24YearFilter();
    const recent = this.recentF24Schedules();
    if (filter === "all") return recent;
    return recent.filter((g) => g.paymentYear === filter);
  });

  readonly f24Totals = computed(() => {
    let paidPastTotal = 0;
    let upcomingTotal = 0;
    for (const group of this.recentF24Schedules()) {
      for (const ev of group.events) {
        if (ev.isPastDue) {
          paidPastTotal += ev.totalAmount;
        } else {
          upcomingTotal += ev.totalAmount;
        }
      }
    }
    return {
      paidPastTotal: Math.round(paidPastTotal * 100) / 100,
      upcomingTotal: Math.round(upcomingTotal * 100) / 100,
    };
  });

  /** Cumulative totals across closed + current years (excluding next-year projection). */
  readonly historicalCompetenceTotals = computed(() => {
    let revenue = 0;
    let taxable = 0;
    let tax = 0;
    let socialSecurity = 0;
    let burden = 0;
    let net = 0;
    for (const yr of this.taxStore.years()) {
      if (yr.isForecastYear) continue;
      revenue += yr.primary.grossRevenue;
      taxable += yr.primary.taxableIncome;
      tax += yr.primary.totalTax;
      socialSecurity += yr.primary.socialSecurityDue;
      burden += yr.primary.totalBurden;
      net += yr.primary.netAfterBurden;
    }
    return {
      revenue: Math.round(revenue * 100) / 100,
      taxable: Math.round(taxable * 100) / 100,
      tax: Math.round(tax * 100) / 100,
      socialSecurity: Math.round(socialSecurity * 100) / 100,
      burden: Math.round(burden * 100) / 100,
      net: Math.round(net * 100) / 100,
    };
  });

  constructor() {
    effect(() => {
      const selected = this.taxStore.selectedYearForecast();
      if (!selected) return;
      const overrides = this.taxStore.yearRevenueOverrides();
      const explicit = overrides[selected.year];
      if (explicit !== undefined) {
        this.customRevenueInput.set(String(explicit));
      } else {
        this.customRevenueInput.set(String(selected.primary.grossRevenue));
      }
    });
  }

  ngOnInit(): void {
    void this.taxStore.refresh();
    void this.taxStore.refreshPaymentReminder();
  }

  selectYear(year: number): void {
    this.taxStore.selectYear(year);
  }

  yearBadgeLabel(entry: TaxYearForecastDto): string {
    if (entry.isForecastYear) return "Previsione";
    if (entry.isCurrentYear) return "Anno corrente";
    return "Concluso";
  }

  formatDateIt(isoDate: string): string {
    return isoDate.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1");
  }

  onF24YearFilterChange(value: string): void {
    if (value === "all") {
      this.f24YearFilter.set("all");
      return;
    }
    const year = Number(value);
    this.f24YearFilter.set(year);
    const next = new Set(this.expandedF24Years());
    next.add(year);
    this.expandedF24Years.set(next);
  }

  isF24YearExpanded(paymentYear: number): boolean {
    return this.expandedF24Years().has(paymentYear);
  }

  toggleF24Year(paymentYear: number): void {
    const next = new Set(this.expandedF24Years());
    if (next.has(paymentYear)) {
      next.delete(paymentYear);
    } else {
      next.add(paymentYear);
    }
    this.expandedF24Years.set(next);
  }

  dataSourceLabel(entry: TaxYearForecastDto): string {
    switch (entry.dataSource) {
      case "archived_invoices":
        return `Calcolato su ${entry.salesInvoiceCount} fatture emesse${entry.purchaseInvoiceCount > 0 ? ` e ${entry.purchaseInvoiceCount} ricevute` : ""}`;
      case "projected_from_prior_year":
        return entry.projectedFromYear
          ? `Proiezione automatica basata sul fatturato ${entry.projectedFromYear}`
          : "Proiezione automatica sull’anno precedente";
      case "manual_override":
        return "Simulazione su fatturato personalizzato";
      default:
        return "Nessuna fattura registrata per questo anno";
    }
  }

  hasYearOverride(year: number): boolean {
    return Object.prototype.hasOwnProperty.call(
      this.taxStore.yearRevenueOverrides(),
      year,
    );
  }

  async applyRevenueOverride(): Promise<void> {
    const selected = this.taxStore.selectedYear();
    if (selected === null) return;
    const cleaned = this.customRevenueInput().replace(",", ".").trim();
    const parsed = Number(cleaned);
    if (cleaned === "" || Number.isNaN(parsed) || parsed < 0) return;
    await this.taxStore.setYearRevenueOverride(selected, parsed);
  }

  async clearSelectedYearOverride(): Promise<void> {
    const selected = this.taxStore.selectedYear();
    if (selected === null) return;
    await this.taxStore.setYearRevenueOverride(selected, null);
  }

  async applyPreset(preset: ComparisonPreset): Promise<void> {
    await this.taxStore.enableComparison(preset.patch);
  }

  async onComparisonRegimeChange(value: string): Promise<void> {
    const regime = value as TaxRegimeKind;
    await this.taxStore.updateComparison({
      regime,
      vatPeriodicity: regime === "flat_rate" ? "exempt" : "quarterly_by_option",
    });
  }

  async onComparisonSectorChange(value: string): Promise<void> {
    await this.taxStore.updateComparison({
      activitySector: value as ActivitySectorKind,
      atecoCode: null,
    });
  }

  async onComparisonFundChange(value: string): Promise<void> {
    await this.taxStore.updateComparison({
      socialSecurityFund: value as SocialSecurityFundKind,
    });
  }

  async onComparisonDiscountChange(value: string): Promise<void> {
    await this.taxStore.updateComparison({
      inpsDiscount: value as InpsDiscountKind,
    });
  }

  async onComparisonVatChange(value: string): Promise<void> {
    await this.taxStore.updateComparison({
      vatPeriodicity: value as VatPeriodicityKind,
    });
  }

  async onComparisonStartupToggle(checked: boolean): Promise<void> {
    await this.taxStore.updateComparison({ startup: checked });
  }

  async onComparisonOtherCoverageToggle(checked: boolean): Promise<void> {
    await this.taxStore.updateComparison({ otherMandatoryCoverage: checked });
  }

  async onOnlyConfirmedToggle(checked: boolean): Promise<void> {
    await this.taxStore.setOnlyConfirmedSdi(checked);
  }

  formatSignedDiff(value: number): string {
    const formatted = new Intl.NumberFormat("it-IT", {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(value));
    if (value > 0.004) return `+${formatted}`;
    if (value < -0.004) return `-${formatted}`;
    return formatted;
  }
}

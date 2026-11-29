import { Injectable, PendingTasks, computed, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { map, timer } from "rxjs";
import { TaxService } from "../services/tax.service";
import {
  DEFAULT_TAX_PROFILE,
  supportsIvsDiscount,
  type AtecoActivityDto,
  type F24PaymentYearSummaryDto,
  type TaxForecastResponse,
  type TaxProfileSettings,
  type TaxYearForecastDto,
  type UnifiedF24PaymentDto,
} from "../models/tax.model";

@Injectable({ providedIn: "root" })
export class TaxStore {
  private readonly taxService = inject(TaxService);
  private readonly pendingTasks = inject(PendingTasks);
  private forecastRevision = 0;

  private readonly ateco = signal<AtecoActivityDto[]>([]);
  private readonly atecoLoadFailed = signal(false);
  private atecoRequest?: Promise<void>;
  readonly atecoActivities = this.ateco.asReadonly();
  readonly atecoError = this.atecoLoadFailed.asReadonly();

  private savedForecastRequest?: Promise<TaxForecastResponse>;
  private readonly savedSchedules = signal<F24PaymentYearSummaryDto[]>([]);
  private readonly today = toSignal(timer(60_000, 60_000).pipe(map(() => new Date())), {
    initialValue: new Date(),
  });
  readonly upcomingPayment = computed(() => findUpcomingF24Payment(this.savedSchedules(), this.today()));

  private readonly _response = signal<TaxForecastResponse | null>(null);
  private readonly _loading = signal<boolean>(false);
  private readonly _error = signal<string | null>(null);
  private readonly _selectedYear = signal<number | null>(null);
  private readonly _comparisonEnabled = signal<boolean>(false);
  private readonly _comparisonProfile = signal<TaxProfileSettings | null>(null);
  private readonly _yearRevenueOverrides = signal<Record<number, number>>({});
  private readonly _onlyConfirmedSdi = signal<boolean>(false);

  readonly response = this._response.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  readonly comparisonEnabled = this._comparisonEnabled.asReadonly();
  readonly comparisonProfile = this._comparisonProfile.asReadonly();
  readonly yearRevenueOverrides = this._yearRevenueOverrides.asReadonly();
  readonly onlyConfirmedSdi = this._onlyConfirmedSdi.asReadonly();

  readonly years = computed<TaxYearForecastDto[]>(() => this._response()?.years ?? []);
  readonly f24PaymentSchedules = computed<F24PaymentYearSummaryDto[]>(
    () => this._response()?.f24PaymentSchedules ?? [],
  );
  readonly activeProfile = computed<TaxProfileSettings>(
    () => this._response()?.activeProfile ?? DEFAULT_TAX_PROFILE,
  );

  readonly selectedYear = computed<number | null>(() => {
    const explicit = this._selectedYear();
    const res = this._response();
    if (!res || res.years.length === 0) return explicit;
    if (explicit !== null && res.years.some((y) => y.year === explicit)) {
      return explicit;
    }
    return res.nextYear;
  });

  readonly selectedYearForecast = computed<TaxYearForecastDto | null>(() => {
    const y = this.selectedYear();
    if (y === null) return null;
    return this.years().find((entry) => entry.year === y) ?? null;
  });

  readonly currentYearForecast = computed<TaxYearForecastDto | null>(() => {
    const res = this._response();
    if (!res) return null;
    return res.years.find((entry) => entry.year === res.currentYear) ?? null;
  });

  readonly nextYearForecast = computed<TaxYearForecastDto | null>(() => {
    const res = this._response();
    if (!res) return null;
    return res.years.find((entry) => entry.year === res.nextYear) ?? null;
  });

  readonly lastClosedYearForecast = computed<TaxYearForecastDto | null>(() => {
    const res = this._response();
    if (!res) return null;
    return res.years.find((entry) => entry.year === res.currentYear - 1) ?? null;
  });

  readonly hasAnyOverrides = computed(
    () => Object.keys(this._yearRevenueOverrides()).length > 0,
  );

  loadAtecoActivities(): Promise<void> {
    if (this.atecoActivities().length > 0) return Promise.resolve();

    this.atecoRequest ??= this.taxService.listAtecoActivities()
      .then((activities) => {
        this.ateco.set(activities);
        this.atecoLoadFailed.set(activities.length === 0);
      })
      .catch(() => this.atecoLoadFailed.set(true))
      .finally(() => { this.atecoRequest = undefined; });

    return this.atecoRequest;
  }

  async refreshPaymentReminder(): Promise<void> {
    const finish = this.pendingTasks.add();
    try {
      await this.calculateSavedForecast();
    } catch {
      // The forecast screen reports errors. The dashboard simply omits an unavailable estimate.
    } finally {
      finish();
    }
  }

  refreshAfterProfileSave(): void {
    this.savedForecastRequest = undefined;
    this.savedSchedules.set([]);
    void this.refreshPaymentReminder();
    void this.refresh();
  }

  private calculateSavedForecast(): Promise<TaxForecastResponse> {
    if (this.savedForecastRequest) return this.savedForecastRequest;

    const request: Promise<TaxForecastResponse> = this.taxService.calculateForecast()
      .then((response) => {
        if (this.savedForecastRequest === request) {
          this.savedSchedules.set(response.profileConfiguredInSettings ? response.f24PaymentSchedules : []);
        }
        return response;
      })
      .catch((error: unknown) => {
        if (this.savedForecastRequest === request) this.savedSchedules.set([]);
        throw error;
      })
      .finally(() => {
        if (this.savedForecastRequest === request) this.savedForecastRequest = undefined;
      });

    this.savedForecastRequest = request;
    return request;
  }

  selectYear(year: number): void {
    this._selectedYear.set(year);
  }

  async refresh(): Promise<void> {
    const revision = ++this.forecastRevision;
    const finish = this.pendingTasks.add();
    this._loading.set(true);
    this._error.set(null);
    try {
      const comparison =
        this._comparisonEnabled() && this._comparisonProfile()
          ? this._comparisonProfile()
          : null;
      const res = await (comparison || this.hasAnyOverrides() || this._onlyConfirmedSdi()
        ? this.taxService.calculateForecast({
            comparisonProfile: comparison,
            yearRevenueOverrides: this._yearRevenueOverrides(),
            onlyConfirmedSdi: this._onlyConfirmedSdi(),
          })
        : this.calculateSavedForecast());
      if (revision !== this.forecastRevision) return;
      this._response.set(res);
      if (
        this._selectedYear() === null ||
        !res.years.some((y) => y.year === this._selectedYear())
      ) {
        this._selectedYear.set(res.nextYear);
      }
    } catch (err) {
      if (revision !== this.forecastRevision) return;
      this._error.set(
        err instanceof Error
          ? err.message
          : "Impossibile calcolare la previsione tasse.",
      );
    } finally {
      if (revision === this.forecastRevision) this._loading.set(false);
      finish();
    }
  }

  async enableComparison(preset?: Partial<TaxProfileSettings>): Promise<void> {
    const base = { ...this.activeProfile() };
    let next: TaxProfileSettings;
    if (preset) {
      next = normalizeProfile({ ...base, ...preset });
    } else if (base.socialSecurityFund === "inps_separate") {
      next = normalizeProfile({
        ...base,
        socialSecurityFund: "inps_merchants",
        inpsDiscount: base.regime === "flat_rate" ? "flat_rate_35_percent" : "none",
      });
    } else if (
      supportsIvsDiscount(base.socialSecurityFund) &&
      base.inpsDiscount === "none" &&
      base.regime === "flat_rate"
    ) {
      next = normalizeProfile({
        ...base,
        inpsDiscount: "flat_rate_35_percent",
      });
    } else {
      next = normalizeProfile({
        ...base,
        socialSecurityFund: "inps_separate",
        inpsDiscount: "none",
      });
    }
    this._comparisonProfile.set(next);
    this._comparisonEnabled.set(true);
    await this.refresh();
  }

  async updateComparison(patch: Partial<TaxProfileSettings>): Promise<void> {
    const current = this._comparisonProfile() ?? { ...this.activeProfile() };
    const next = normalizeProfile({ ...current, ...patch });
    this._comparisonProfile.set(next);
    this._comparisonEnabled.set(true);
    await this.refresh();
  }

  async disableComparison(): Promise<void> {
    this._comparisonEnabled.set(false);
    this._comparisonProfile.set(null);
    await this.refresh();
  }

  async setYearRevenueOverride(year: number, amount: number | null): Promise<void> {
    const next = { ...this._yearRevenueOverrides() };
    if (amount === null || Number.isNaN(amount) || amount < 0) {
      delete next[year];
    } else {
      next[year] = Math.round(amount * 100) / 100;
    }
    this._yearRevenueOverrides.set(next);
    await this.refresh();
  }

  async resetOverrides(): Promise<void> {
    this._yearRevenueOverrides.set({});
    await this.refresh();
  }

  async setOnlyConfirmedSdi(enabled: boolean): Promise<void> {
    this._onlyConfirmedSdi.set(enabled);
    await this.refresh();
  }
}

export function normalizeProfile(profile: TaxProfileSettings): TaxProfileSettings {
  const next = { ...profile };
  if (next.regime === "flat_rate") {
    next.vatPeriodicity = "exempt";
  } else if (next.inpsDiscount === "flat_rate_35_percent") {
    next.inpsDiscount = "none";
  }
  if (!supportsIvsDiscount(next.socialSecurityFund)) {
    next.inpsDiscount = "none";
  }
  if (next.socialSecurityFund !== "inps_separate") {
    next.otherMandatoryCoverage = false;
  }
  return next;
}

/** Pick the first positive payment due within 14 local calendar days, including today. */
export function findUpcomingF24Payment(
  schedules: readonly F24PaymentYearSummaryDto[],
  today: Date,
): UnifiedF24PaymentDto | null {
  const start = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 14);
  const from = start.toISOString().slice(0, 10);
  const through = end.toISOString().slice(0, 10);
  let upcoming: UnifiedF24PaymentDto | null = null;
  for (const { events } of schedules) {
    for (const event of events) {
      if (
        event.totalAmount > 0 &&
        event.dueDate >= from &&
        event.dueDate <= through &&
        (!upcoming || event.dueDate < upcoming.dueDate)
      ) {
        upcoming = event;
      }
    }
  }
  return upcoming;
}

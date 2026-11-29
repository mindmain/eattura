import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, effect, inject, OnInit, signal } from "@angular/core";
import { FormBuilder, ReactiveFormsModule, Validators } from "@angular/forms";
import { ActivatedRoute, RouterLink, convertToParamMap } from "@angular/router";
import { toSignal } from "@angular/core/rxjs-interop";
import { of } from "rxjs";
import { SettingsStore } from "../../core/stores/settings.store";
import { ClientStore } from "../../core/stores/client.store";
import { InvoiceStore } from "../../core/stores/invoice.store";
import { TaxStore, normalizeProfile } from "../../core/stores/tax.store";
import { NotificationService } from "../../core/services/notification.service";
import { italianTaxIds } from "../../core/models/italian-tax-id";
import { REGIME_FISCALE } from "../../core/models/sdi.model";
import {
  ACTIVITY_SECTOR_OPTIONS,
  DEFAULT_TAX_PROFILE,
  INPS_DISCOUNT_OPTIONS,
  SOCIAL_SECURITY_FUND_OPTIONS,
  TAX_REGIME_OPTIONS,
  VAT_PERIODICITY_OPTIONS,
  supportsIvsDiscount,
  type ActivitySectorKind,
  type InpsDiscountKind,
  type SocialSecurityFundKind,
  type TaxRegimeKind,
  type VatPeriodicityKind,
} from "../../core/models/tax.model";
import { ThemeService, type ThemePreference } from "../../core/services/theme.service";
import { LucideAngularModule, Monitor, Moon, Sun } from "lucide-angular";
import { DocSelectComponent } from "../../shared/components/doc-select/doc-select.component";
import { McpSettingsComponent } from "./mcp-settings.component";

@Component({
  selector: "app-settings",
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, LucideAngularModule, McpSettingsComponent, DocSelectComponent],
  templateUrl: "./settings.component.html",
  styleUrl: "./settings.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsComponent implements OnInit {
  private fb = inject(FormBuilder);
  private readonly changeDetector = inject(ChangeDetectorRef, { optional: true });
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly routeParams = toSignal(this.route?.queryParamMap ?? of(convertToParamMap({})));
  readonly section = computed(() => {
    const raw = this.routeParams()?.get("section");
    if (raw === "account" || raw === "taxes") return raw;
    return "app";
  });
  readonly settingsStore = inject(SettingsStore);
  private readonly clientStore = inject(ClientStore, { optional: true });
  readonly invoiceStore = inject(InvoiceStore, { optional: true });
  private readonly taxStore = inject(TaxStore, { optional: true });
  readonly pecSyncStatus = computed(() => this.invoiceStore?.pecSyncStatus() ?? null);
  private notify = inject(NotificationService);
  readonly theme = inject(ThemeService);
  readonly themeIcons = { Monitor, Sun, Moon };

  regimiFiscali = Object.entries(REGIME_FISCALE);
  readonly taxRegimeOptions = TAX_REGIME_OPTIONS;
  protected readonly atecoOptions = computed(() =>
    (this.taxStore?.atecoActivities() ?? []).map((activity) => ({
      value: activity.code,
      code: activity.code,
      label: activity.title,
      suffix: `${activity.profitabilityPercent}%`,
    })),
  );
  protected readonly atecoError = computed(() => this.taxStore?.atecoError() ?? false);

  protected loadAteco(): void {
    void this.taxStore?.loadAtecoActivities();
  }

  protected legacySectorLabel(): string {
    const sector = this.taxProfileForm.controls.activitySector.value;
    return ACTIVITY_SECTOR_OPTIONS.find(({ value }) => value === sector)?.label ?? "";
  }
  readonly socialSecurityFundOptions = SOCIAL_SECURITY_FUND_OPTIONS;
  readonly inpsDiscountOptions = INPS_DISCOUNT_OPTIONS;
  readonly vatPeriodicityOptions = VAT_PERIODICITY_OPTIONS;
  readonly dataDir = this.settingsStore.dataDir;
  subjectType = signal<"azienda" | "persona">("azienda");

  companyForm = this.fb.group({
    denominazione: [""],
    nome: [""],
    cognome: [""],
    idPaese: ["IT", Validators.required],
    idCodice: ["", Validators.required],
    codiceFiscale: [""],
    regimeFiscale: ["RF01"],
    indirizzo: ["", Validators.required],
    numeroCivico: [""],
    cap: ["", [Validators.required, Validators.pattern(/^[0-9]{5}$/)]],
    comune: ["", Validators.required],
    provincia: ["", Validators.maxLength(2)],
    nazione: ["IT", Validators.required],
    telefono: [""],
    email: ["", Validators.email],
    pec: ["", Validators.email],
  }, { validators: italianTaxIds });

  pecForm = this.fb.group({
    pecEmail: ["", Validators.email],
    sdiAddress: ["sdi01@pec.fatturapa.it", [Validators.email]],
    imapHost: [""],
    imapPort: [993],
    smtpHost: [""],
    smtpPort: [465],
    pecPassword: [""],
  });

  taxProfileForm = this.fb.group({
    regime: [DEFAULT_TAX_PROFILE.regime as TaxRegimeKind, Validators.required],
    atecoCode: [null as string | null],
    activitySector: [DEFAULT_TAX_PROFILE.activitySector as ActivitySectorKind, Validators.required],
    customProfitabilityPercent: [78, [Validators.min(1), Validators.max(100)]],
    startup: [DEFAULT_TAX_PROFILE.startup],
    activityStartYear: [null as number | null, [Validators.min(1970), Validators.max(2100)]],
    socialSecurityFund: [
      DEFAULT_TAX_PROFILE.socialSecurityFund as SocialSecurityFundKind,
      Validators.required,
    ],
    inpsDiscount: [DEFAULT_TAX_PROFILE.inpsDiscount as InpsDiscountKind, Validators.required],
    otherMandatoryCoverage: [DEFAULT_TAX_PROFILE.otherMandatoryCoverage],
    pre1996Seniority: [DEFAULT_TAX_PROFILE.pre1996Seniority],
    isaSubject: [DEFAULT_TAX_PROFILE.isaSubject],
    vatPeriodicity: [DEFAULT_TAX_PROFILE.vatPeriodicity as VatPeriodicityKind, Validators.required],
    autoDeductSocialSecurity: [DEFAULT_TAX_PROFILE.autoDeductSocialSecurity],
  });

  isIvsFundSelected(): boolean {
    return supportsIvsDiscount(
      (this.taxProfileForm.controls.socialSecurityFund.value ?? "inps_separate") as SocialSecurityFundKind,
    );
  }

  constructor() {
    this.onSubjectTypeChange("azienda");
    effect(() => {
      if (this.section() !== "app") this.loadAteco();
    });
  }

  setTheme(preference: ThemePreference): void {
    this.theme.setPreference(preference);
  }

  async ngOnInit(): Promise<void> {
    try {
      void this.invoiceStore?.refreshPecSyncStatus();
      const s = await this.settingsStore.load();
      if (s?.company) {
        const c = s.company;
        this.onSubjectTypeChange(c.nome || c.cognome ? "persona" : "azienda");
        this.companyForm.patchValue({
          denominazione: c.denominazione ?? "",
          nome: c.nome ?? "",
          cognome: c.cognome ?? "",
          idPaese: c.id_paese ?? "IT",
          idCodice: c.id_codice ?? "",
          codiceFiscale: c.codice_fiscale ?? "",
          regimeFiscale: c.regime_fiscale ?? "RF01",
          indirizzo: c.indirizzo ?? "",
          numeroCivico: c.numero_civico ?? "",
          cap: c.cap ?? "",
          comune: c.comune ?? "",
          provincia: c.provincia ?? "",
          nazione: c.nazione ?? "IT",
          telefono: c.telefono ?? "",
          email: c.email ?? "",
          pec: c.pec ?? "",
        });
      }
      if (s?.pec) {
        const p = s.pec;
        this.pecForm.patchValue({
          pecEmail: p.email ?? "",
          sdiAddress: p.sdi_address || "sdi01@pec.fatturapa.it",
          imapHost: p.imap_host ?? "",
          imapPort: p.imap_port ?? 993,
          smtpHost: p.smtp_host ?? "",
          smtpPort: p.smtp_port ?? 465,
        });
      }
      if (s?.tax_profile) {
        const tp = s.tax_profile;
        this.taxProfileForm.patchValue({
          regime: tp.regime ?? "flat_rate",
          atecoCode: tp.atecoCode ?? null,
          activitySector: tp.activitySector ?? "professional",
          customProfitabilityPercent: tp.customProfitabilityPercent ?? 78,
          startup: tp.startup ?? false,
          activityStartYear: tp.activityStartYear ?? null,
          socialSecurityFund: tp.socialSecurityFund ?? "inps_separate",
          inpsDiscount: tp.inpsDiscount ?? "none",
          otherMandatoryCoverage: tp.otherMandatoryCoverage ?? false,
          pre1996Seniority: tp.pre1996Seniority ?? false,
          isaSubject: tp.isaSubject ?? true,
          vatPeriodicity: tp.vatPeriodicity ?? "exempt",
          autoDeductSocialSecurity: tp.autoDeductSocialSecurity ?? true,
        });
      } else if (s?.company?.regime_fiscale) {
        const isForfettario = s.company.regime_fiscale.toUpperCase() === "RF19";
        this.taxProfileForm.patchValue({
          regime: isForfettario ? "flat_rate" : "ordinary",
          vatPeriodicity: isForfettario ? "exempt" : "quarterly_by_option",
        });
      }
    } catch {
      // Non-fatal if settings not yet initialized
    } finally {
      this.changeDetector?.markForCheck();
    }
  }

  onSubjectTypeChange(type: "azienda" | "persona"): void {
    this.subjectType.set(type);
    for (const field of ["denominazione", "nome", "cognome"] as const) {
      const required = type === "azienda" ? field === "denominazione" : field !== "denominazione";
      const control = this.companyForm.controls[field];
      control.setValidators(required ? [Validators.required, Validators.pattern(/\S/)] : []);
      control.updateValueAndValidity();
    }
  }

  async openDataDir(): Promise<void> {
    try {
      await this.settingsStore.openDataDir();
    } catch (e) {
      console.error("openDataDir failed:", e);
      this.notify.error("Impossibile aprire la cartella archivio");
    }
  }

  async saveCompany(): Promise<void> {
    if (this.companyForm.invalid) {
      this.companyForm.markAllAsTouched();
      this.notify.error("Controlla i campi evidenziati nei dati del cedente");
      return;
    }
    const v = this.companyForm.getRawValue();
    try {
      await this.settingsStore.saveCompany({
        denominazione: this.subjectType() === "azienda" ? v.denominazione?.trim() || null : null,
        nome: this.subjectType() === "persona" ? v.nome?.trim() || null : null,
        cognome: this.subjectType() === "persona" ? v.cognome?.trim() || null : null,
        id_paese: v.idPaese!.trim().toUpperCase(),
        id_codice: v.idCodice!.trim(),
        codice_fiscale: v.codiceFiscale?.trim().toUpperCase() || null,
        regime_fiscale: v.regimeFiscale || "RF01",
        indirizzo: v.indirizzo!,
        numero_civico: v.numeroCivico || null,
        cap: v.cap!,
        comune: v.comune!,
        provincia: v.provincia || null,
        nazione: v.nazione!,
        telefono: v.telefono || null,
        email: v.email || null,
        pec: v.pec || null,
      });
      await this.clientStore?.refresh();
      this.notify.success("Dati del cedente salvati");
    } catch (e) {
      console.error("saveCompany failed:", e);
      this.notify.error(
        e instanceof Error ? e.message : "Errore durante il salvataggio dei dati del cedente"
      );
    }
  }

  async savePec(): Promise<void> {
    if (this.pecForm.invalid) {
      this.pecForm.markAllAsTouched();
      return;
    }
    const v = this.pecForm.getRawValue();
    try {
      await this.settingsStore.savePec(
        {
          email: v.pecEmail ?? "",
          sdi_address: v.sdiAddress?.trim() || null,
          imap_host: v.imapHost ?? "",
          imap_port: Number(v.imapPort) || 993,
          smtp_host: v.smtpHost ?? "",
          smtp_port: Number(v.smtpPort) || 465,
        },
        v.pecPassword || undefined
      );
      const effectiveSdi = v.sdiAddress?.trim() || "sdi01@pec.fatturapa.it";
      this.pecForm.patchValue({ pecPassword: "", sdiAddress: effectiveSdi });
      void this.invoiceStore?.refreshPecSyncStatus();
      this.notify.success("Configurazione PEC salvata");
    } catch (e) {
      console.error("savePec failed:", e);
      this.notify.error(
        e instanceof Error ? e.message : "Errore durante il salvataggio della configurazione PEC"
      );
    }
  }

  onTaxRegimeChange(): void {
    const regime = this.taxProfileForm.controls.regime.value;
    if (regime === "flat_rate") {
      this.taxProfileForm.controls.vatPeriodicity.setValue("exempt");
    } else {
      if (this.taxProfileForm.controls.vatPeriodicity.value === "exempt") {
        this.taxProfileForm.controls.vatPeriodicity.setValue("quarterly_by_option");
      }
      if (this.taxProfileForm.controls.inpsDiscount.value === "flat_rate_35_percent") {
        this.taxProfileForm.controls.inpsDiscount.setValue("none");
      }
    }
  }

  async saveTaxProfile(): Promise<void> {
    if (this.taxProfileForm.invalid) {
      this.taxProfileForm.markAllAsTouched();
      this.notify.error("Controlla i campi del profilo fiscale");
      return;
    }
    const v = this.taxProfileForm.getRawValue();
    const rawYear = v.activityStartYear;
    const parsedYear =
      rawYear !== null && rawYear !== undefined && String(rawYear).trim() !== ""
        ? Number(rawYear)
        : null;

    const normalized = normalizeProfile({
      regime: (v.regime ?? "flat_rate") as TaxRegimeKind,
      ...(v.atecoCode ? { atecoCode: v.atecoCode } : {}),
      activitySector: (v.activitySector ?? "professional") as ActivitySectorKind,
      customProfitabilityPercent:
        v.activitySector === "custom" ? Number(v.customProfitabilityPercent) || 78 : null,
      startup: Boolean(v.startup),
      activityStartYear: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null,
      socialSecurityFund: (v.socialSecurityFund ?? "inps_separate") as SocialSecurityFundKind,
      inpsDiscount: (v.inpsDiscount ?? "none") as InpsDiscountKind,
      otherMandatoryCoverage: Boolean(v.otherMandatoryCoverage),
      pre1996Seniority: Boolean(v.pre1996Seniority),
      isaSubject: Boolean(v.isaSubject),
      vatPeriodicity: (v.vatPeriodicity ?? "exempt") as VatPeriodicityKind,
      autoDeductSocialSecurity: Boolean(v.autoDeductSocialSecurity),
    });

    try {
      await this.settingsStore.saveTaxProfile(normalized);
      this.taxStore?.refreshAfterProfileSave();
      this.notify.success("Profilo fiscale e previdenziale salvato");
    } catch (e) {
      console.error("saveTaxProfile failed:", e);
      this.notify.error(
        e instanceof Error
          ? e.message
          : "Errore durante il salvataggio del profilo fiscale",
      );
    }
  }
}

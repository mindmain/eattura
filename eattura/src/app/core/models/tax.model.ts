export type TaxRegimeKind = "flat_rate" | "ordinary";

export type ActivitySectorKind =
  | "professional"
  | "other_activities"
  | "construction_and_real_estate"
  | "commerce_intermediaries"
  | "street_vending_other"
  | "wholesale_and_retail"
  | "hospitality_and_restaurants"
  | "food_industry"
  | "street_vending_food"
  | "custom";

export type SocialSecurityFundKind =
  | "none"
  | "inps_separate"
  | "inps_merchants"
  | "inps_artisans"
  | "cassa_forense"
  | "inarcassa"
  | "enpam"
  | "cnpadc"
  | "cipag"
  | "enpacl"
  | "enpap"
  | "enpab"
  | "inps_agriculture"
  | "inps_employees"
  | "inps_public_employees"
  | "inps_entertainment"
  | "complementary_pension";

export type InpsDiscountKind =
  | "none"
  | "flat_rate_35_percent"
  | "senior_over_65_fifty_percent"
  | "first_enrollment_2025_fifty_percent";

export type VatPeriodicityKind = "exempt" | "monthly" | "quarterly_by_option";

export interface AtecoActivityDto {
  code: string;
  title: string;
  profitabilityPercent: number;
}

export interface TaxProfileSettings {
  atecoCode?: string | null;
  regime: TaxRegimeKind;
  activitySector: ActivitySectorKind;
  customProfitabilityPercent: number | null;
  startup: boolean;
  activityStartYear: number | null;
  socialSecurityFund: SocialSecurityFundKind;
  inpsDiscount: InpsDiscountKind;
  otherMandatoryCoverage: boolean;
  pre1996Seniority: boolean;
  isaSubject: boolean;
  vatPeriodicity: VatPeriodicityKind;
  autoDeductSocialSecurity: boolean;
}

export interface TaxForecastRequest {
  profileOverride?: TaxProfileSettings | null;
  comparisonProfile?: TaxProfileSettings | null;
  nextYearRevenueOverride?: number | null;
  nextYearCostsOverride?: number | null;
  yearRevenueOverrides?: Record<number, number>;
  onlyConfirmedSdi?: boolean;
}

export interface IrpefBracketDto {
  from: number;
  to: number | null;
  ratePct: number;
  taxableSlice: number;
  tax: number;
}

export interface F24ItemDto {
  section: string;
  code: string;
  referenceYear: number;
  description: string;
  amount: number;
  creditAmount?: number;
}

export interface F24EventDto {
  dueDate: string;
  totalAmount: number;
  items: F24ItemDto[];
}

export interface UnifiedF24PaymentDto {
  dueDate: string;
  paymentYear: number;
  isPastDue: boolean;
  flatRateTaxAmount: number;
  irpefAndErarioAmount: number;
  inpsAmount: number;
  vatAmount: number;
  regioniAmount: number;
  creditAmount?: number;
  totalAmount: number;
  items: F24ItemDto[];
}

export interface F24PaymentYearSummaryDto {
  paymentYear: number;
  flatRateTaxTotal: number;
  irpefAndErarioTotal: number;
  inpsTotal: number;
  vatTotal: number;
  regioniTotal: number;
  creditTotal?: number;
  totalAmount: number;
  events: UnifiedF24PaymentDto[];
}

export interface TaxYearBreakdownDto {
  grossRevenue: number;
  stampDutyRevenue: number;
  stampDutyAccrued: number;
  stampDutyPaidInYear: number;
  deductibleCosts: number;
  deductedSocialSecurity: number;
  withholdingTaxesSuffered: number;
  cassaIntegrativeBilled: number;
  profitabilityCoefficientPct: number | null;
  appliedFlatRatePct: number | null;
  startupApplied: boolean;
  exceedsForfettario85kCap: boolean;
  immediateForfettario100kExit: boolean;
  taxableIncome: number;
  incomeTax: number;
  totalTax: number;
  socialSecurityFixed: number;
  socialSecurityVariable: number;
  socialSecurityDue: number;
  deductibleSocialSecurityGenerated: number;
  vatActive: number;
  vatDetractable: number;
  vatPaymentsDue: number;
  totalBurden: number;
  netAfterBurden: number;
  effectiveTaxRatePct: number;
  effectiveBurdenRatePct: number;
  advancesPaid: number;
  balanceDue: number;
  taxCredit: number;
  nextYearAdvanceTotal: number;
  firstAdvanceInstallment: number;
  secondAdvanceInstallment: number;
  juneTaxPayment: number;
  novemberTaxPayment: number;
  irpefBrackets: IrpefBracketDto[];
  f24Events: F24EventDto[];
}

export interface TaxComparisonDeltaDto {
  incomeTaxDiff: number;
  socialSecurityDiff: number;
  totalBurdenDiff: number;
  netAfterBurdenDiff: number;
  effectiveBurdenRateDiffPct: number;
  savingsAmount: number;
  extraCostAmount: number;
}

export interface TaxYearForecastDto {
  year: number;
  isPastYear: boolean;
  isCurrentYear: boolean;
  isForecastYear: boolean;
  dataSource:
    | "archived_invoices"
    | "projected_from_prior_year"
    | "manual_override"
    | "no_invoices";
  projectedFromYear: number | null;
  fallbackConstantsYear: number | null;
  salesInvoiceCount: number;
  purchaseInvoiceCount: number;
  pendingSdiSalesRevenue: number;
  primary: TaxYearBreakdownDto;
  comparison: TaxYearBreakdownDto | null;
  delta: TaxComparisonDeltaDto | null;
}

export interface TaxForecastResponse {
  currentYear: number;
  nextYear: number;
  taxerMinSupportedYear: number;
  taxerMaxSupportedYear: number;
  profileConfiguredInSettings: boolean;
  activeProfile: TaxProfileSettings;
  comparisonProfile: TaxProfileSettings | null;
  years: TaxYearForecastDto[];
  f24PaymentSchedules: F24PaymentYearSummaryDto[];
  multiYearComparison: TaxComparisonDeltaDto | null;
  warnings: string[];
}

export const DEFAULT_TAX_PROFILE: TaxProfileSettings = {
  regime: "flat_rate",
  activitySector: "professional",
  customProfitabilityPercent: null,
  startup: false,
  activityStartYear: null,
  socialSecurityFund: "inps_separate",
  inpsDiscount: "none",
  otherMandatoryCoverage: false,
  pre1996Seniority: false,
  isaSubject: true,
  vatPeriodicity: "exempt",
  autoDeductSocialSecurity: true,
};

export const TAX_REGIME_OPTIONS: ReadonlyArray<{ value: TaxRegimeKind; label: string }> = [
  { value: "flat_rate", label: "Regime Forfettario (L. 190/2014 — 15% o 5% startup)" },
  { value: "ordinary", label: "Regime Ordinario (IRPEF progressiva a scaglioni)" },
];

export const ACTIVITY_SECTOR_OPTIONS: ReadonlyArray<{
  value: ActivitySectorKind;
  label: string;
  coeffPct: number | null;
}> = [
  {
    value: "professional",
    label: "Attività professionali, scientifiche, tecniche, consulenza e sanitarie (78%)",
    coeffPct: 78,
  },
  {
    value: "other_activities",
    label: "Altre attività economiche, servizi e artigianato (67%)",
    coeffPct: 67,
  },
  {
    value: "construction_and_real_estate",
    label: "Costruzioni e attività immobiliari (86%)",
    coeffPct: 86,
  },
  {
    value: "commerce_intermediaries",
    label: "Intermediari del commercio e agenti (62%)",
    coeffPct: 62,
  },
  {
    value: "street_vending_other",
    label: "Commercio ambulante di altri prodotti (54%)",
    coeffPct: 54,
  },
  {
    value: "wholesale_and_retail",
    label: "Commercio all’ingrosso e al dettaglio / e-commerce (40%)",
    coeffPct: 40,
  },
  {
    value: "hospitality_and_restaurants",
    label: "Servizi di alloggio e ristorazione (40%)",
    coeffPct: 40,
  },
  {
    value: "food_industry",
    label: "Industrie alimentari e delle bevande (40%)",
    coeffPct: 40,
  },
  {
    value: "street_vending_food",
    label: "Commercio ambulante di alimentari e bevande (40%)",
    coeffPct: 40,
  },
  {
    value: "custom",
    label: "Coefficiente di redditività personalizzato (%)",
    coeffPct: null,
  },
];

export const SOCIAL_SECURITY_FUND_OPTIONS: ReadonlyArray<{
  value: SocialSecurityFundKind;
  label: string;
  supportsIvsDiscount?: boolean;
}> = [
  { value: "inps_separate", label: "INPS Gestione Separata (Liberi professionisti senza cassa)" },
  {
    value: "inps_merchants",
    label: "INPS Gestione Commercianti (IVS)",
    supportsIvsDiscount: true,
  },
  {
    value: "inps_artisans",
    label: "INPS Gestione Artigiani (IVS)",
    supportsIvsDiscount: true,
  },
  { value: "cassa_forense", label: "Cassa Forense (Avvocati)" },
  { value: "inarcassa", label: "Inarcassa (Ingegneri e Architetti)" },
  { value: "enpam", label: "ENPAM (Medici e Odontoiatri)" },
  { value: "cnpadc", label: "CNPADC (Dottori Commercialisti)" },
  { value: "cipag", label: "CIPAG (Geometri)" },
  { value: "enpacl", label: "ENPACL (Consulenti del Lavoro)" },
  { value: "enpap", label: "ENPAP (Psicologi)" },
  { value: "enpab", label: "ENPAB (Biologi)" },
  { value: "inps_agriculture", label: "INPS Coltivatori Diretti / IAP" },
  { value: "inps_entertainment", label: "INPS Fondo Spettacolo / Sport (ex-ENPALS)" },
  { value: "inps_employees", label: "INPS Lavoratori Dipendenti (FPLD)" },
  { value: "inps_public_employees", label: "INPS Dipendenti Pubblici (ex-INPDAP)" },
  { value: "complementary_pension", label: "Previdenza Complementare Volontaria" },
  { value: "none", label: "Nessuna gestione previdenziale calcolata" },
];

export const INPS_DISCOUNT_OPTIONS: ReadonlyArray<{
  value: InpsDiscountKind;
  label: string;
}> = [
  { value: "none", label: "Nessuna riduzione (contributi pieni 100%)" },
  {
    value: "flat_rate_35_percent",
    label: "Bonus -35% Regime Forfettario (Artigiani / Commercianti)",
  },
  {
    value: "first_enrollment_2025_fifty_percent",
    label: "Riduzione -50% Nuovi Iscritti 2025 per 36 mesi (L. 207/2024)",
  },
  {
    value: "senior_over_65_fifty_percent",
    label: "Riduzione -50% Pensionati INPS Over 65 (L. 449/1997)",
  },
];

export const VAT_PERIODICITY_OPTIONS: ReadonlyArray<{
  value: VatPeriodicityKind;
  label: string;
}> = [
  { value: "exempt", label: "Esente da liquidazioni IVA (Forfettario / Art. 10)" },
  { value: "quarterly_by_option", label: "Trimestrale per opzione (+1% interessi)" },
  { value: "monthly", label: "Mensile" },
];

export function supportsIvsDiscount(fund: SocialSecurityFundKind): boolean {
  return fund === "inps_merchants" || fund === "inps_artisans";
}

export function describeTaxProfile(p: TaxProfileSettings): string {
  const regimeLabel =
    p.regime === "ordinary"
      ? "Ordinario IRPEF"
      : p.startup
        ? "Forfettario 5% startup"
        : "Forfettario 15%";

  const fundMap: Record<SocialSecurityFundKind, string> = {
    none: "Senza INPS",
    inps_separate: p.otherMandatoryCoverage
      ? "INPS Separata (24% ridotta)"
      : "INPS Gestione Separata",
    inps_merchants: "INPS Commercianti",
    inps_artisans: "INPS Artigiani",
    cassa_forense: "Cassa Forense",
    inarcassa: "Inarcassa",
    enpam: "ENPAM",
    cnpadc: "CNPADC",
    cipag: "CIPAG",
    enpacl: "ENPACL",
    enpap: "ENPAP",
    enpab: "ENPAB",
    inps_agriculture: "INPS Agricoltura",
    inps_employees: "INPS Dipendenti",
    inps_public_employees: "INPS Pubblico",
    inps_entertainment: "INPS Spettacolo",
    complementary_pension: "Previdenza Complementare",
  };

  let discountSuffix = "";
  if (supportsIvsDiscount(p.socialSecurityFund)) {
    if (p.inpsDiscount === "flat_rate_35_percent" && p.regime === "flat_rate") {
      discountSuffix = " (-35%)";
    } else if (p.inpsDiscount === "first_enrollment_2025_fifty_percent") {
      discountSuffix = " (-50% nuovi iscritti)";
    } else if (p.inpsDiscount === "senior_over_65_fifty_percent") {
      discountSuffix = " (-50% over 65)";
    }
  }

  const ateco = p.atecoCode ? ` · ATECO ${p.atecoCode}` : "";
  return `${regimeLabel} · ${fundMap[p.socialSecurityFund] ?? p.socialSecurityFund}${discountSuffix}${ateco}`;
}

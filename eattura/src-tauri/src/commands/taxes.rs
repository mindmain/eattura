//! On-demand multi-year tax forecast, historical F24 payment schedule, and profile
//! comparison powered by `taxer` (`v0.1.3`, `2016..=2027`).
//!
//! All calculations are ephemeral (never persisted to disk or Protobuf) and run
//! over archived invoices across historical years (`2016..=current_year - 1`),
//! the current year, and the next year (`current_year + 1`, capped at `MAX_SUPPORTED_YEAR`).

use std::collections::{BTreeMap, BTreeSet};

use chrono::Datelike;
use serde::{Deserialize, Serialize};
use taxer::{
    ActiveInvoice, ActivitySector, AtecoEntry, AtecoVersion, ExpenseCategory, F24Section,
    InpsDiscount, LATEST_FINALIZED_YEAR, MAX_SUPPORTED_YEAR, MIN_SUPPORTED_YEAR, Money,
    PassiveInvoice, PersonalYearEntry, Rate, SimulationWarning, SocialSecurityFund, TaxProfile,
    VatPeriodicity, VatRate, YearConstants, YearInput,
};

use crate::commands::invoices::{fetch_invoice_detail, list_invoices_store};
use crate::commands::settings::{TaxProfileSettings, get_settings_store};
use crate::state::TauriState;
use crate::storage::FileStore;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxForecastRequest {
    /// Optional primary profile override (defaults to saved `AppSettings.tax_profile`).
    #[serde(default)]
    pub profile_override: Option<TaxProfileSettings>,
    /// Optional ephemeral profile used for side-by-side "what-if" comparison.
    #[serde(default)]
    pub comparison_profile: Option<TaxProfileSettings>,
    /// Optional explicit revenue override for `current_year + 1` (e.g. 2027).
    #[serde(default)]
    pub next_year_revenue_override: Option<f64>,
    /// Optional explicit deductible costs override for `current_year + 1` (Ordinary regime).
    #[serde(default)]
    pub next_year_costs_override: Option<f64>,
    /// Optional per-year revenue overrides (`year -> euros`) for interactive simulations.
    #[serde(default)]
    pub year_revenue_overrides: BTreeMap<i32, f64>,
    /// Exclude `sent` / `validated` invoices and count only `delivered` / `accepted` / `imported`.
    #[serde(default)]
    pub only_confirmed_sdi: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrpefBracketDto {
    pub from: f64,
    pub to: Option<f64>,
    pub rate_pct: f64,
    pub taxable_slice: f64,
    pub tax: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct F24ItemDto {
    pub section: String,
    pub code: String,
    pub reference_year: i32,
    pub description: String,
    pub amount: f64,
    pub credit_amount: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct F24EventDto {
    pub due_date: String,
    pub total_amount: f64,
    pub items: Vec<F24ItemDto>,
}

/// Single F24 payment deadline in the unified multi-year calendar, broken down by tax category.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedF24PaymentDto {
    pub due_date: String,
    pub payment_year: i32,
    pub is_past_due: bool,
    pub flat_rate_tax_amount: f64,
    pub irpef_and_erario_amount: f64,
    pub inps_amount: f64,
    pub vat_amount: f64,
    pub regioni_amount: f64,
    pub credit_amount: f64,
    pub total_amount: f64,
    pub items: Vec<F24ItemDto>,
}

/// All F24 payments falling within a single calendar year (`payment_year <= next_year`), sorted newest-first.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct F24PaymentYearSummaryDto {
    pub payment_year: i32,
    pub flat_rate_tax_total: f64,
    pub irpef_and_erario_total: f64,
    pub inps_total: f64,
    pub vat_total: f64,
    pub regioni_total: f64,
    pub credit_total: f64,
    pub total_amount: f64,
    pub events: Vec<UnifiedF24PaymentDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxYearBreakdownDto {
    pub gross_revenue: f64,
    pub stamp_duty_revenue: f64,
    pub stamp_duty_accrued: f64,
    pub stamp_duty_paid_in_year: f64,
    pub deductible_costs: f64,
    pub deducted_social_security: f64,
    pub withholding_taxes_suffered: f64,
    pub cassa_integrative_billed: f64,
    pub profitability_coefficient_pct: Option<f64>,
    pub applied_flat_rate_pct: Option<f64>,
    pub startup_applied: bool,
    pub exceeds_forfettario_85k_cap: bool,
    pub immediate_forfettario_100k_exit: bool,
    pub taxable_income: f64,
    pub income_tax: f64,
    pub total_tax: f64,
    pub social_security_fixed: f64,
    pub social_security_variable: f64,
    pub social_security_due: f64,
    pub deductible_social_security_generated: f64,
    pub vat_active: f64,
    pub vat_detractable: f64,
    pub vat_payments_due: f64,
    pub total_burden: f64,
    pub net_after_burden: f64,
    pub effective_tax_rate_pct: f64,
    pub effective_burden_rate_pct: f64,
    pub advances_paid: f64,
    pub balance_due: f64,
    pub tax_credit: f64,
    pub next_year_advance_total: f64,
    pub first_advance_installment: f64,
    pub second_advance_installment: f64,
    pub june_tax_payment: f64,
    pub november_tax_payment: f64,
    pub irpef_brackets: Vec<IrpefBracketDto>,
    /// Competence F24 deadlines up to `next_year` (sorted newest-first).
    pub f24_events: Vec<F24EventDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxComparisonDeltaDto {
    /// `comparison.income_tax - primary.income_tax` (`< 0` = tax savings).
    pub income_tax_diff: f64,
    /// `comparison.social_security_due - primary.social_security_due` (`< 0` = INPS savings).
    pub social_security_diff: f64,
    /// `comparison.total_burden - primary.total_burden` (`< 0` = overall savings).
    pub total_burden_diff: f64,
    /// `comparison.net_after_burden - primary.net_after_burden` (`> 0` = higher net income).
    pub net_after_burden_diff: f64,
    /// Difference in effective burden rate percentage points.
    pub effective_burden_rate_diff_pct: f64,
    /// Positive amount saved when comparison has lower total burden (`0` otherwise).
    pub savings_amount: f64,
    /// Positive extra cost when comparison has higher total burden (`0` otherwise).
    pub extra_cost_amount: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxYearForecastDto {
    pub year: i32,
    pub is_past_year: bool,
    pub is_current_year: bool,
    pub is_forecast_year: bool,
    /// `"archived_invoices"`, `"projected_from_prior_year"`, `"manual_override"`, or `"no_invoices"`.
    pub data_source: String,
    pub projected_from_year: Option<i32>,
    /// Populated when `YearConstants::for_year(year)` uses provisional pre-ISTAT baseline thresholds.
    pub fallback_constants_year: Option<i32>,
    pub sales_invoice_count: usize,
    pub purchase_invoice_count: usize,
    pub pending_sdi_sales_revenue: f64,
    pub primary: TaxYearBreakdownDto,
    pub comparison: Option<TaxYearBreakdownDto>,
    pub delta: Option<TaxComparisonDeltaDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaxForecastResponse {
    pub current_year: i32,
    pub next_year: i32,
    pub taxer_min_supported_year: i32,
    pub taxer_max_supported_year: i32,
    pub profile_configured_in_settings: bool,
    pub active_profile: TaxProfileSettings,
    pub comparison_profile: Option<TaxProfileSettings>,
    /// Tax years ordered newest-first (`next_year`, `current_year`, `current_year - 1`, ...).
    pub years: Vec<TaxYearForecastDto>,
    /// Unified chronological F24 schedule grouped by calendar payment year (`<= next_year`, newest-first).
    pub f24_payment_schedules: Vec<F24PaymentYearSummaryDto>,
    pub multi_year_comparison: Option<TaxComparisonDeltaDto>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default)]
struct RawYearBucket {
    sales_count: usize,
    purchase_count: usize,
    pending_sdi_cents: i64,
    stamp_duty_cents: i64,
    active_invoices: Vec<ActiveInvoice>,
    cassa_integrative_total: Money,
    /// `(month 1..=12, vat_bps) -> signed purchase net cents`
    purchase_lines: BTreeMap<(u8, u32), i64>,
}

#[derive(Debug, Clone)]
struct PreparedYearInput {
    year: i32,
    data_source: String,
    projected_from_year: Option<i32>,
    sales_count: usize,
    purchase_count: usize,
    pending_sdi_cents: i64,
    stamp_duty_revenue: Money,
    active_invoices: Vec<ActiveInvoice>,
    passive_invoices: Vec<PassiveInvoice>,
    manual_revenue: Option<Money>,
    manual_costs: Option<Money>,
    cassa_integrative_total: Money,
}

fn euros_to_cents(value: f64) -> i64 {
    if !value.is_finite() {
        return 0;
    }
    (value * 100.0).round() as i64
}

fn money_to_f64(value: Money) -> f64 {
    value.format_fixed2().parse::<f64>().unwrap_or(0.0)
}

fn rate_to_pct_f64(rate: Rate) -> f64 {
    let raw = rate
        .as_percent_decimal()
        .to_string()
        .parse::<f64>()
        .unwrap_or(0.0);
    (raw * 100.0).round() / 100.0
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn vat_bps_to_rate(bps: u32) -> VatRate {
    match bps {
        0 => VatRate::ZeroExempt,
        400 => VatRate::Minimum4,
        500 => VatRate::SuperReduced5,
        1000 => VatRate::Reduced10,
        2200 => VatRate::Standard22,
        other => VatRate::Custom(Rate::from_bps(other)),
    }
}

fn localize_f24_description(code: &str, raw_description: &str) -> String {
    match code {
        "1792" => "Saldo imposta sostitutiva Forfettario".to_string(),
        "1790" => "1° acconto imposta sostitutiva Forfettario".to_string(),
        "1791" => "2° o unico acconto imposta sostitutiva Forfettario".to_string(),
        "4001" => "Saldo IRPEF".to_string(),
        "4033" => "1° acconto IRPEF".to_string(),
        "4034" => "2° o unico acconto IRPEF".to_string(),
        "4043" => "Saldo IVAFE".to_string(),
        "4047" => "1° acconto IVAFE".to_string(),
        "4048" => "2° o unico acconto IVAFE".to_string(),
        "1100" => "Imposta sostitutiva plusvalenze finanziarie (RT)".to_string(),
        "1715" => "Imposta sostitutiva cripto-attività (RT)".to_string(),
        "1242" => "Imposta sostitutiva redditi di capitale esteri (RM)".to_string(),
        "6013" | "6035" => "Acconto IVA 27 dicembre (88%)".to_string(),
        "6099" => "Saldo IVA annuale".to_string(),
        c if c.starts_with("60") => format!("Liquidazione IVA periodica ({c})"),
        "2501" => "Imposta di bollo su fatture elettroniche (annuale)".to_string(),
        "2521" => {
            if raw_description.contains("deferred") {
                "Imposta di bollo fatture elettroniche 1° trim. (rinviata)".to_string()
            } else {
                "Imposta di bollo fatture elettroniche (1° trim.)".to_string()
            }
        }
        "2522" => {
            if raw_description.contains("deferred") {
                "Imposta di bollo fatture elettroniche 2° trim. (rinviata)".to_string()
            } else {
                "Imposta di bollo fatture elettroniche (2° trim.)".to_string()
            }
        }
        "2523" => "Imposta di bollo fatture elettroniche (3° trim.)".to_string(),
        "2524" => "Imposta di bollo fatture elettroniche (4° trim.)".to_string(),
        "AF" => {
            if let Some(q) = raw_description.rsplit_once('Q').map(|(_, q)| q) {
                format!("Rata fissa minimale INPS Artigiani (T{q})")
            } else {
                "Rata fissa minimale INPS Artigiani".to_string()
            }
        }
        "CF" => {
            if let Some(q) = raw_description.rsplit_once('Q').map(|(_, q)| q) {
                format!("Rata fissa minimale INPS Commercianti (T{q})")
            } else {
                "Rata fissa minimale INPS Commercianti".to_string()
            }
        }
        "AP" | "CP" => {
            if raw_description.contains("balance") {
                "Saldo INPS eccedenza minimale".to_string()
            } else if raw_description.contains("1st") {
                "1° acconto INPS eccedenza minimale (50%)".to_string()
            } else if raw_description.contains("2nd") {
                "2° acconto INPS eccedenza minimale (50%)".to_string()
            } else {
                "Contributo variabile INPS IVS".to_string()
            }
        }
        "PXX" | "P10" => {
            if raw_description.contains("balance") {
                "Saldo INPS Gestione Separata".to_string()
            } else if raw_description.contains("1st") {
                "1° acconto INPS Gestione Separata (40%)".to_string()
            } else if raw_description.contains("2nd") {
                "2° acconto INPS Gestione Separata (40%)".to_string()
            } else {
                "Contributo INPS Gestione Separata".to_string()
            }
        }
        _ => raw_description.to_string(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AtecoActivityDto {
    code: &'static str,
    title: &'static str,
    profitability_percent: f64,
}

#[tauri::command]
pub fn list_ateco_activities() -> Vec<AtecoActivityDto> {
    AtecoVersion::Ateco2025
        .subcategories()
        .filter_map(|entry| {
            Some(AtecoActivityDto {
                code: entry.code,
                title: entry.title,
                profitability_percent: rate_to_pct_f64(entry.profitability_coefficient()?),
            })
        })
        .collect()
}

pub(super) fn operational_ateco(code: &str) -> Option<&'static AtecoEntry> {
    AtecoVersion::Ateco2025
        .lookup(code)
        .filter(|entry| entry.is_operational())
}

fn parse_sector(settings: &TaxProfileSettings) -> ActivitySector {
    match settings.activity_sector.trim() {
        "food_industry" => ActivitySector::FoodIndustry,
        "wholesale_and_retail" => ActivitySector::WholesaleAndRetail,
        "street_vending_food" => ActivitySector::StreetVendingFood,
        "street_vending_other" => ActivitySector::StreetVendingOther,
        "construction_and_real_estate" => ActivitySector::ConstructionAndRealEstate,
        "commerce_intermediaries" => ActivitySector::CommerceIntermediaries,
        "hospitality_and_restaurants" => ActivitySector::HospitalityAndRestaurants,
        "other_activities" => ActivitySector::OtherActivities,
        "custom" => {
            let pct = settings
                .custom_profitability_percent
                .unwrap_or(78.0)
                .clamp(0.0, 100.0);
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let bps = (pct * 100.0).round() as u32;
            ActivitySector::Custom(Rate::from_bps(bps))
        }
        _ => ActivitySector::Professional,
    }
}

fn parse_fund(raw: &str) -> Option<SocialSecurityFund> {
    match raw.trim() {
        "" | "none" => None,
        "inps_artisans" => Some(SocialSecurityFund::InpsArtisans),
        "inps_merchants" => Some(SocialSecurityFund::InpsMerchants),
        "inps_agriculture" => Some(SocialSecurityFund::InpsAgriculture),
        "inps_employees" => Some(SocialSecurityFund::InpsEmployees),
        "inps_public_employees" => Some(SocialSecurityFund::InpsPublicEmployees),
        "inps_entertainment" => Some(SocialSecurityFund::InpsEntertainment),
        "cassa_forense" => Some(SocialSecurityFund::CassaForense),
        "inarcassa" => Some(SocialSecurityFund::Inarcassa),
        "enpam" => Some(SocialSecurityFund::Enpam),
        "cnpadc" => Some(SocialSecurityFund::Cnpadc),
        "cipag" => Some(SocialSecurityFund::Cipag),
        "enpacl" => Some(SocialSecurityFund::Enpacl),
        "enpap" => Some(SocialSecurityFund::Enpap),
        "enpab" => Some(SocialSecurityFund::Enpab),
        "complementary_pension" => Some(SocialSecurityFund::ComplementaryPension),
        _ => Some(SocialSecurityFund::InpsSeparate),
    }
}

fn parse_discount(raw: &str) -> InpsDiscount {
    match raw.trim() {
        "flat_rate_35_percent" => InpsDiscount::FlatRate35Percent,
        "senior_over_65_fifty_percent" => InpsDiscount::SeniorOver65FiftyPercent,
        "first_enrollment_2025_fifty_percent" => InpsDiscount::FirstEnrollment2025FiftyPercent,
        _ => InpsDiscount::None,
    }
}

fn build_tax_profile(
    settings: &TaxProfileSettings,
) -> Result<(TaxProfile, VatPeriodicity), String> {
    let is_ordinary = settings.regime.trim() == "ordinary";
    let mut profile = if is_ordinary {
        TaxProfile::ordinary().isa_subject(settings.isa_subject)
    } else {
        let sector = match settings.ateco_code.as_deref() {
            Some(code) => operational_ateco(code)
                .and_then(|entry| entry.sector)
                .ok_or("Seleziona un codice ATECO 2025 completo dal catalogo.")?,
            None => parse_sector(settings),
        };
        let mut p = TaxProfile::flat_rate(sector).startup(settings.startup);
        if let Some(start_year) = settings.activity_start_year {
            p = p.activity_start_year(start_year);
        }
        p
    };

    if let Some(fund) = parse_fund(&settings.social_security_fund) {
        profile = profile
            .social_security(fund)
            .inps_discount(parse_discount(&settings.inps_discount))
            .other_mandatory_coverage(settings.other_mandatory_coverage)
            .pre_1996_seniority(settings.pre_1996_seniority);
    }

    let vat_periodicity = if !is_ordinary {
        VatPeriodicity::Exempt
    } else {
        match settings.vat_periodicity.trim() {
            "monthly" => VatPeriodicity::Monthly,
            "quarterly_by_option" => VatPeriodicity::QuarterlyByOption,
            _ => VatPeriodicity::Exempt,
        }
    };

    Ok((profile, vat_periodicity))
}

fn default_profile_from_company(regime_fiscale: Option<&str>) -> TaxProfileSettings {
    let is_forfettario = regime_fiscale
        .map(str::trim)
        .is_none_or(|rf| rf.eq_ignore_ascii_case("RF19"));
    if is_forfettario {
        TaxProfileSettings::default()
    } else {
        TaxProfileSettings {
            regime: "ordinary".to_string(),
            isa_subject: true,
            vat_periodicity: "quarterly_by_option".to_string(),
            ..TaxProfileSettings::default()
        }
    }
}

fn bucket_to_prepared_year(
    year: i32,
    bucket: &RawYearBucket,
    data_source: &str,
    projected_from_year: Option<i32>,
) -> PreparedYearInput {
    let passive_invoices = bucket
        .purchase_lines
        .iter()
        .filter(|(_, cents)| **cents != 0)
        .map(|(&(month, vat_bps), &cents)| {
            PassiveInvoice::new(
                month,
                Money::from_cents(cents),
                vat_bps_to_rate(vat_bps),
                ExpenseCategory::OrdinaryBusiness,
            )
        })
        .collect();

    PreparedYearInput {
        year,
        data_source: data_source.to_string(),
        projected_from_year,
        sales_count: bucket.sales_count,
        purchase_count: bucket.purchase_count,
        pending_sdi_cents: bucket.pending_sdi_cents.max(0),
        stamp_duty_revenue: Money::from_cents(bucket.stamp_duty_cents.max(0)),
        active_invoices: bucket.active_invoices.clone(),
        passive_invoices,
        manual_revenue: None,
        manual_costs: None,
        cassa_integrative_total: bucket.cassa_integrative_total.max_amount(Money::ZERO),
    }
}

struct SimulatedYearResult {
    fallback_constants_year: Option<i32>,
    dto: TaxYearBreakdownDto,
}

fn simulate_profile_multi_year(
    settings: &TaxProfileSettings,
    years_input: &[PreparedYearInput],
    max_calendar_year: i32,
) -> Result<(Vec<SimulatedYearResult>, Vec<SimulationWarning>), String> {
    let (profile, vat_periodicity) = build_tax_profile(settings)?;

    let mut entries = Vec::with_capacity(years_input.len());
    for entry in years_input {
        let base_input = if settings.auto_deduct_social_security {
            YearInput::default()
        } else {
            YearInput::default().with_deducted_contributions(Money::ZERO)
        };

        let (active_invoices, passive_invoices) = if let Some(rev) = entry.manual_revenue {
            let costs = entry.manual_costs.unwrap_or(Money::ZERO);
            let act = if rev.is_positive() {
                vec![ActiveInvoice::new(
                    6,
                    rev,
                    if vat_periodicity == VatPeriodicity::Exempt {
                        VatRate::ZeroExempt
                    } else {
                        VatRate::Standard22
                    },
                )]
            } else {
                Vec::new()
            };
            let pas = if costs.is_positive() {
                vec![PassiveInvoice::new(
                    6,
                    costs,
                    if vat_periodicity == VatPeriodicity::Exempt {
                        VatRate::ZeroExempt
                    } else {
                        VatRate::Standard22
                    },
                    ExpenseCategory::OrdinaryBusiness,
                )]
            } else {
                Vec::new()
            };
            (act, pas)
        } else {
            (
                entry.active_invoices.clone(),
                entry.passive_invoices.clone(),
            )
        };

        entries.push(PersonalYearEntry {
            year: entry.year,
            input: base_input,
            vat_periodicity,
            active_invoices,
            passive_invoices,
            inps_variable_advances_paid: None,
        });
    }

    let multi = profile
        .calculate_multi_year(entries, None)
        .map_err(|e| e.to_string())?;

    let mut results = Vec::with_capacity(multi.years.len());
    for (idx, outcome) in multi.years.iter().enumerate() {
        let entry = &years_input[idx];
        let constants = YearConstants::for_year(outcome.year).map_err(|e| e.to_string())?;
        let fallback_constants_year = constants
            .is_provisional_forecast
            .then_some(LATEST_FINALIZED_YEAR);

        let tax_report = &outcome.tax_report;
        let vat_report = &outcome.vat_report;
        let f24_schedule = &outcome.f24_schedule;

        let active_vat: Money = vat_report.periods.iter().map(|p| p.active_vat).sum();
        let detractable_vat: Money = vat_report.periods.iter().map(|p| p.detractable_vat).sum();

        let deductible_costs = if let Some(costs) = entry.manual_costs {
            costs
        } else {
            entry
                .passive_invoices
                .iter()
                .map(|p| p.net_amount)
                .sum::<Money>()
                .max_amount(Money::ZERO)
        };

        let withholding_suffered: Money = if entry.manual_revenue.is_some() {
            Money::ZERO
        } else {
            entry
                .active_invoices
                .iter()
                .map(|a| a.net_amount.mul_rate(a.withholding_rate).round_cents())
                .sum::<Money>()
                .max_amount(Money::ZERO)
        };

        let irpef_brackets = tax_report
            .ordinary_irpef
            .as_ref()
            .map(|irpef| {
                irpef
                    .brackets
                    .iter()
                    .map(|b| IrpefBracketDto {
                        from: money_to_f64(b.from),
                        to: b.to.map(money_to_f64),
                        rate_pct: rate_to_pct_f64(b.rate),
                        taxable_slice: money_to_f64(b.taxable_slice),
                        tax: money_to_f64(b.tax),
                    })
                    .collect()
            })
            .unwrap_or_default();

        // Keep F24 deadlines strictly within `<= max_calendar_year` (e.g. `<= 2027`, never `2028+`)
        // and sorted newest-first.
        let mut f24_events: Vec<F24EventDto> = f24_schedule
            .events
            .iter()
            .filter(|ev| ev.due_date.0 <= max_calendar_year)
            .map(|ev| F24EventDto {
                due_date: format!(
                    "{:04}-{:02}-{:02}",
                    ev.due_date.0, ev.due_date.1, ev.due_date.2
                ),
                total_amount: money_to_f64(ev.total_amount),
                items: ev
                    .items
                    .iter()
                    .map(|it| F24ItemDto {
                        section: match it.section {
                            F24Section::Erario => "Erario".to_string(),
                            F24Section::Regioni => "Regioni".to_string(),
                            F24Section::Inps => "INPS".to_string(),
                        },
                        code: it.code.clone(),
                        reference_year: it.reference_year,
                        description: localize_f24_description(&it.code, &it.description),
                        amount: money_to_f64(it.amount),
                        credit_amount: money_to_f64(it.credit_amount),
                    })
                    .collect(),
            })
            .collect();
        f24_events.sort_by(|a, b| b.due_date.cmp(&a.due_date));

        let fr = tax_report.flat_rate.as_ref();
        let ss = tax_report.social_security.as_ref();

        let dto = TaxYearBreakdownDto {
            gross_revenue: money_to_f64(tax_report.gross_revenue),
            stamp_duty_revenue: if entry.manual_revenue.is_some() {
                0.0
            } else {
                money_to_f64(entry.stamp_duty_revenue)
            },
            stamp_duty_accrued: money_to_f64(vat_report.total_stamp_duty_accrued),
            stamp_duty_paid_in_year: money_to_f64(outcome.stamp_duty_paid_in_year),
            deductible_costs: money_to_f64(deductible_costs),
            deducted_social_security: money_to_f64(outcome.auto_deducted_contributions),
            withholding_taxes_suffered: money_to_f64(withholding_suffered),
            cassa_integrative_billed: money_to_f64(entry.cassa_integrative_total),
            profitability_coefficient_pct: fr.map(|f| rate_to_pct_f64(f.profitability_coefficient)),
            applied_flat_rate_pct: fr.map(|f| rate_to_pct_f64(f.applied_rate)),
            startup_applied: fr.is_some_and(|f| f.startup_applied),
            exceeds_forfettario_85k_cap: fr.is_some_and(|f| f.exceeds_revenue_cap),
            immediate_forfettario_100k_exit: fr.is_some_and(|f| f.immediate_ordinary_exit),
            taxable_income: money_to_f64(tax_report.taxable_income),
            income_tax: money_to_f64(tax_report.income_tax),
            total_tax: money_to_f64(tax_report.total_tax),
            social_security_fixed: ss.map_or(0.0, |s| money_to_f64(s.fixed_contribution)),
            social_security_variable: ss.map_or(0.0, |s| money_to_f64(s.variable_contribution)),
            social_security_due: money_to_f64(tax_report.social_security_due),
            deductible_social_security_generated: money_to_f64(
                tax_report.deductible_social_security,
            ),
            vat_active: money_to_f64(active_vat),
            vat_detractable: money_to_f64(detractable_vat),
            vat_payments_due: money_to_f64(vat_report.total_vat_payments),
            total_burden: money_to_f64(tax_report.total_burden),
            net_after_burden: money_to_f64(tax_report.net_after_burden),
            effective_tax_rate_pct: rate_to_pct_f64(tax_report.effective_tax_rate),
            effective_burden_rate_pct: rate_to_pct_f64(tax_report.effective_burden_rate),
            advances_paid: money_to_f64(tax_report.payment_schedule.advances_paid),
            balance_due: money_to_f64(tax_report.payment_schedule.balance_due),
            tax_credit: money_to_f64(tax_report.payment_schedule.tax_credit),
            next_year_advance_total: money_to_f64(
                tax_report.payment_schedule.next_year_advance_total,
            ),
            first_advance_installment: money_to_f64(
                tax_report.payment_schedule.first_advance_installment,
            ),
            second_advance_installment: money_to_f64(
                tax_report.payment_schedule.second_advance_installment,
            ),
            june_tax_payment: money_to_f64(tax_report.payment_schedule.june_tax_payment),
            november_tax_payment: money_to_f64(tax_report.payment_schedule.november_tax_payment),
            irpef_brackets,
            f24_events,
        };

        results.push(SimulatedYearResult {
            fallback_constants_year,
            dto,
        });
    }

    Ok((results, multi.warnings))
}

const MAX_F24_SCHEDULE_YEARS: i32 = 10;

fn build_unified_f24_schedules(
    primary_results: &[SimulatedYearResult],
    today_iso: &str,
    max_payment_year: i32,
) -> Vec<F24PaymentYearSummaryDto> {
    let min_payment_year = max_payment_year - (MAX_F24_SCHEDULE_YEARS - 1);
    let mut by_due_date: BTreeMap<String, Vec<F24ItemDto>> = BTreeMap::new();
    for res in primary_results {
        for ev in &res.dto.f24_events {
            by_due_date
                .entry(ev.due_date.clone())
                .or_default()
                .extend(ev.items.clone());
        }
    }

    let mut by_payment_year: BTreeMap<i32, Vec<UnifiedF24PaymentDto>> = BTreeMap::new();
    for (due_date, items) in by_due_date {
        let payment_year = due_date
            .get(0..4)
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(0);
        if payment_year < min_payment_year || payment_year > max_payment_year {
            continue;
        }

        let mut flat_rate_cents = 0i64;
        let mut irpef_erario_cents = 0i64;
        let mut inps_cents = 0i64;
        let mut vat_cents = 0i64;
        let mut regioni_cents = 0i64;

        let mut credit_cents = 0i64;
        for item in &items {
            credit_cents += euros_to_cents(item.credit_amount);
            let cents = euros_to_cents(item.amount);
            match item.section.as_str() {
                "INPS" => inps_cents += cents,
                "Regioni" => regioni_cents += cents,
                _ => {
                    if matches!(item.code.as_str(), "1790" | "1791" | "1792") {
                        flat_rate_cents += cents;
                    } else if item.code.starts_with("60") {
                        vat_cents += cents;
                    } else {
                        irpef_erario_cents += cents;
                    }
                }
            }
        }

        let debit_cents =
            flat_rate_cents + irpef_erario_cents + inps_cents + vat_cents + regioni_cents;
        let total_cents = (debit_cents - credit_cents).max(0);

        by_payment_year
            .entry(payment_year)
            .or_default()
            .push(UnifiedF24PaymentDto {
                is_past_due: due_date.as_str() < today_iso,
                due_date,
                payment_year,
                flat_rate_tax_amount: money_to_f64(Money::from_cents(flat_rate_cents)),
                irpef_and_erario_amount: money_to_f64(Money::from_cents(irpef_erario_cents)),
                inps_amount: money_to_f64(Money::from_cents(inps_cents)),
                vat_amount: money_to_f64(Money::from_cents(vat_cents)),
                regioni_amount: money_to_f64(Money::from_cents(regioni_cents)),
                credit_amount: money_to_f64(Money::from_cents(credit_cents)),
                total_amount: money_to_f64(Money::from_cents(total_cents)),
                items,
            });
    }

    let mut year_groups: Vec<F24PaymentYearSummaryDto> = by_payment_year
        .into_iter()
        .map(|(payment_year, mut events)| {
            // Newest due date first (e.g. November before June).
            events.sort_by(|a, b| b.due_date.cmp(&a.due_date));
            let mut flat_rate_cents = 0i64;
            let mut irpef_erario_cents = 0i64;
            let mut inps_cents = 0i64;
            let mut vat_cents = 0i64;
            let mut regioni_cents = 0i64;
            let mut credit_cents = 0i64;
            let mut total_cents = 0i64;
            for ev in &events {
                total_cents += euros_to_cents(ev.total_amount);
                credit_cents += euros_to_cents(ev.credit_amount);
                flat_rate_cents += euros_to_cents(ev.flat_rate_tax_amount);
                irpef_erario_cents += euros_to_cents(ev.irpef_and_erario_amount);
                inps_cents += euros_to_cents(ev.inps_amount);
                vat_cents += euros_to_cents(ev.vat_amount);
                regioni_cents += euros_to_cents(ev.regioni_amount);
            }
            F24PaymentYearSummaryDto {
                payment_year,
                flat_rate_tax_total: money_to_f64(Money::from_cents(flat_rate_cents)),
                irpef_and_erario_total: money_to_f64(Money::from_cents(irpef_erario_cents)),
                inps_total: money_to_f64(Money::from_cents(inps_cents)),
                vat_total: money_to_f64(Money::from_cents(vat_cents)),
                regioni_total: money_to_f64(Money::from_cents(regioni_cents)),
                credit_total: money_to_f64(Money::from_cents(credit_cents)),
                total_amount: money_to_f64(Money::from_cents(total_cents)),
                events,
            }
        })
        .collect();

    // Newest payment year first (e.g. 2027 -> 2026 -> 2025 -> ... -> 2018), capped at 10 years.
    year_groups.sort_by(|a, b| b.payment_year.cmp(&a.payment_year));
    year_groups.truncate(MAX_F24_SCHEDULE_YEARS as usize);
    year_groups
}

fn compute_delta(
    primary: &TaxYearBreakdownDto,
    comparison: &TaxYearBreakdownDto,
) -> TaxComparisonDeltaDto {
    let income_tax_diff = round2(comparison.income_tax - primary.income_tax);
    let social_security_diff = round2(comparison.social_security_due - primary.social_security_due);
    let total_burden_diff = round2(comparison.total_burden - primary.total_burden);
    let net_after_burden_diff = round2(comparison.net_after_burden - primary.net_after_burden);
    let effective_burden_rate_diff_pct =
        round2(comparison.effective_burden_rate_pct - primary.effective_burden_rate_pct);

    TaxComparisonDeltaDto {
        income_tax_diff,
        social_security_diff,
        total_burden_diff,
        net_after_burden_diff,
        effective_burden_rate_diff_pct,
        savings_amount: if total_burden_diff < 0.0 {
            round2(-total_burden_diff)
        } else {
            0.0
        },
        extra_cost_amount: if total_burden_diff > 0.0 {
            total_burden_diff
        } else {
            0.0
        },
    }
}

/// Calculate historical check, current-year taxes, and next-year (`current_year + 1`, e.g. 2027)
/// forecast, optionally comparing against an ephemeral alternative profile.
#[tauri::command]
pub async fn calculate_tax_forecast(
    state: tauri::State<'_, TauriState>,
    request: Option<TaxForecastRequest>,
) -> Result<TaxForecastResponse, String> {
    let current_year = chrono::Local::now()
        .year()
        .clamp(MIN_SUPPORTED_YEAR, LATEST_FINALIZED_YEAR);
    calculate_tax_forecast_at_year(&state.store, request.unwrap_or_default(), current_year).await
}

pub async fn calculate_tax_forecast_at_year(
    store: &FileStore,
    request: TaxForecastRequest,
    current_year: i32,
) -> Result<TaxForecastResponse, String> {
    let next_year = (current_year + 1).min(MAX_SUPPORTED_YEAR);
    let today_iso = {
        let now = chrono::Local::now();
        if now.year() == current_year {
            now.format("%Y-%m-%d").to_string()
        } else {
            format!("{current_year:04}-12-31")
        }
    };

    let app_settings = get_settings_store(store).await?;
    let profile_configured_in_settings = app_settings.tax_profile.is_some();

    let active_profile = request
        .profile_override
        .clone()
        .or(app_settings.tax_profile)
        .unwrap_or_else(|| {
            default_profile_from_company(
                app_settings
                    .company
                    .as_ref()
                    .map(|c| c.regime_fiscale.as_str()),
            )
        });

    let summaries = list_invoices_store(store).await?;
    let mut raw_by_year: BTreeMap<i32, RawYearBucket> = BTreeMap::new();
    let mut pre_2016_skipped = 0usize;

    for s in summaries {
        if s.stato == "draft" || s.stato == "rejected" {
            continue;
        }
        let Some(year_str) = s.data.get(0..4) else {
            continue;
        };
        let Ok(year) = year_str.parse::<i32>() else {
            continue;
        };
        let month = s
            .data
            .get(5..7)
            .and_then(|m| m.parse::<u8>().ok())
            .unwrap_or(6)
            .clamp(1, 12);

        if year < MIN_SUPPORTED_YEAR {
            pre_2016_skipped += 1;
            continue;
        }
        if year > next_year {
            continue;
        }

        let sign: i64 = if matches!(s.tipo_documento.as_str(), "TD04" | "TD08") {
            -1
        } else {
            1
        };

        let direction = match s.direction.as_str() {
            "sale" | "outbound" => "sale",
            "purchase" | "inbound" => "purchase",
            _ => continue,
        };

        if direction == "sale" && s.stato == "sent" {
            let bucket = raw_by_year.entry(year).or_default();
            bucket.pending_sdi_cents += euros_to_cents(s.importo_totale.unwrap_or(0.0)) * sign;
        }

        if request.only_confirmed_sdi
            && !matches!(s.stato.as_str(), "delivered" | "accepted" | "imported")
        {
            continue;
        }

        let Ok(detail) = fetch_invoice_detail(store, &s.id).await else {
            continue;
        };

        let bucket = raw_by_year.entry(year).or_default();
        let is_split = detail.is_split_payment || detail.esigibilita_iva.as_deref() == Some("S");

        if direction == "sale" {
            bucket.sales_count += 1;

            let mut lines_by_rate: BTreeMap<(u32, bool), i64> = BTreeMap::new();
            let mut cassa_by_rate: BTreeMap<(u32, bool), i64> = BTreeMap::new();
            let mut lines_net_cents = 0i64;
            let mut lines_vat_cents = 0i64;
            let mut bollo_line_cents = 0i64;
            let mut has_bollo_line = false;

            for line in &detail.linee {
                let cents = euros_to_cents(line.prezzo_totale);
                lines_net_cents += cents;
                let line_vat = euros_to_cents((line.prezzo_totale * line.aliquota_iva) / 100.0);
                lines_vat_cents += line_vat;

                if line.descrizione.to_lowercase().contains("bollo") {
                    has_bollo_line = true;
                    bollo_line_cents += cents;
                }

                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let vat_bps = (line.aliquota_iva.max(0.0) * 100.0).round() as u32;
                *lines_by_rate.entry((vat_bps, is_split)).or_insert(0) += cents * sign;
            }

            let mut cassa_tc22_cents = 0i64;
            let mut cassa_other_cents = 0i64;
            let mut cassa_vat_cents = 0i64;
            for cassa in &detail.dati_cassa_previdenziale {
                let cents = euros_to_cents(cassa.importo_contributo_cassa);
                cassa_vat_cents +=
                    euros_to_cents((cassa.importo_contributo_cassa * cassa.aliquota_iva) / 100.0);
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let vat_bps = (cassa.aliquota_iva.max(0.0) * 100.0).round() as u32;
                // TC22 is INPS Gestione Separata 4% rivalsa (taxable revenue); other TC* are integrative Casse.
                if cassa.tipo_cassa.trim().eq_ignore_ascii_case("TC22") {
                    cassa_tc22_cents += cents;
                    *lines_by_rate.entry((vat_bps, is_split)).or_insert(0) += cents * sign;
                } else {
                    cassa_other_cents += cents;
                    *cassa_by_rate.entry((vat_bps, is_split)).or_insert(0) += cents * sign;
                }
            }

            let dati_bollo_cents = if let Some(b) = &detail.dati_bollo
                && b.bollo_virtuale.trim().eq_ignore_ascii_case("SI")
            {
                euros_to_cents(b.importo_bollo.unwrap_or(2.0)).max(0)
            } else {
                0
            };

            // Accrued electronic-invoice virtual stamp duty (`D.P.R. 642/1972` & `D.M. 17/06/2014`):
            // delegated directly to `taxer` `v0.1.3` (`ActiveInvoice::with_stamp_duty`), which computes
            // F24 `2521..2524` / `2501` liquidations, cumulative deferrals, client-recharge revenue
            // inclusion (Risposta AdE n. 428/2022), and Ordinary cash-principle deductibility.
            let accrued_bollo_cents = if dati_bollo_cents > 0 {
                dati_bollo_cents
            } else if has_bollo_line && bollo_line_cents > 0 {
                bollo_line_cents
            } else {
                0
            };
            let add_bollo_to_revenue = !has_bollo_line && dati_bollo_cents > 0 && sign > 0;
            let unlined_bollo_cents = if !has_bollo_line { dati_bollo_cents } else { 0 };

            let accounted_gross_cents = lines_net_cents
                + cassa_tc22_cents
                + cassa_other_cents
                + lines_vat_cents
                + cassa_vat_cents
                + unlined_bollo_cents;

            // Also cover summary-only or legacy invoices whose canonical `importo_totale` (displayed
            // in Fatture) exceeds `linee + casse + IVA + unlined_bollo`.
            let residual_gross_cents = detail
                .importo_totale
                .or(s.importo_totale)
                .map(euros_to_cents)
                .map_or(0, |tot| tot - accounted_gross_cents);
            let extra_exempt_cents = if residual_gross_cents >= 5 {
                residual_gross_cents
            } else {
                0
            };
            if extra_exempt_cents > 0 {
                *lines_by_rate.entry((0, is_split)).or_insert(0) += extra_exempt_cents * sign;
            }

            bucket.stamp_duty_cents +=
                (unlined_bollo_cents + bollo_line_cents + extra_exempt_cents) * sign;

            let mut remaining_wh_cents: i64 = detail
                .dati_ritenuta
                .iter()
                .map(|r| euros_to_cents(r.importo_ritenuta) * sign)
                .sum();
            let mut stamp_attached = accrued_bollo_cents == 0;

            for ((vat_bps, split), net_cents) in lines_by_rate {
                if net_cents == 0 && stamp_attached {
                    continue;
                }
                let net_amount = Money::from_cents(net_cents);
                let cassa_cents = cassa_by_rate.remove(&(vat_bps, split)).unwrap_or(0);
                let cassa_amt = Money::from_cents(cassa_cents);
                bucket.cassa_integrative_total = bucket.cassa_integrative_total + cassa_amt;

                let withholding_rate = if net_cents > 0 && remaining_wh_cents > 0 {
                    let applied = remaining_wh_cents.min(net_cents);
                    remaining_wh_cents -= applied;
                    Money::from_cents(applied).ratio_to(net_amount)
                } else if net_cents < 0 && remaining_wh_cents < 0 {
                    let applied = (-remaining_wh_cents).min(-net_cents);
                    remaining_wh_cents += applied;
                    Money::from_cents(applied).ratio_to(net_amount.abs())
                } else {
                    Rate::ZERO
                };

                let mut active = ActiveInvoice::new(month, net_amount, vat_bps_to_rate(vat_bps))
                    .with_cassa_integrative(cassa_amt)
                    .with_withholding(withholding_rate)
                    .with_split_payment(split);

                if !stamp_attached {
                    active = active.with_stamp_duty(
                        Money::from_cents(accrued_bollo_cents),
                        add_bollo_to_revenue,
                    );
                    stamp_attached = true;
                }

                bucket.active_invoices.push(active);
            }

            for ((vat_bps, split), cassa_cents) in cassa_by_rate {
                if cassa_cents == 0 && stamp_attached {
                    continue;
                }
                let cassa_amt = Money::from_cents(cassa_cents);
                bucket.cassa_integrative_total = bucket.cassa_integrative_total + cassa_amt;
                let mut active = ActiveInvoice::new(month, Money::ZERO, vat_bps_to_rate(vat_bps))
                    .with_cassa_integrative(cassa_amt)
                    .with_split_payment(split);
                if !stamp_attached {
                    active = active.with_stamp_duty(
                        Money::from_cents(accrued_bollo_cents),
                        add_bollo_to_revenue,
                    );
                    stamp_attached = true;
                }
                bucket.active_invoices.push(active);
            }

            if !stamp_attached {
                bucket.active_invoices.push(
                    ActiveInvoice::new(month, Money::ZERO, VatRate::ZeroExempt)
                        .with_split_payment(is_split)
                        .with_stamp_duty(
                            Money::from_cents(accrued_bollo_cents),
                            add_bollo_to_revenue,
                        ),
                );
            }
        } else {
            bucket.purchase_count += 1;
            let mut has_bollo_line = false;
            for line in &detail.linee {
                if line.descrizione.to_lowercase().contains("bollo") {
                    has_bollo_line = true;
                }
                let cents = euros_to_cents(line.prezzo_totale) * sign;
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let vat_bps = (line.aliquota_iva.max(0.0) * 100.0).round() as u32;
                *bucket.purchase_lines.entry((month, vat_bps)).or_insert(0) += cents;
            }
            if let Some(b) = &detail.dati_bollo
                && b.bollo_virtuale.trim().eq_ignore_ascii_case("SI")
                && !has_bollo_line
            {
                let bollo_cents = euros_to_cents(b.importo_bollo.unwrap_or(2.0)).max(0) * sign;
                *bucket.purchase_lines.entry((month, 0)).or_insert(0) += bollo_cents;
            }
        }
    }

    let mut candidate_years: BTreeSet<i32> = raw_by_year.keys().copied().collect();
    for &override_year in request.year_revenue_overrides.keys() {
        if (MIN_SUPPORTED_YEAR..=next_year).contains(&override_year) {
            candidate_years.insert(override_year);
        }
    }
    candidate_years.insert(current_year.clamp(MIN_SUPPORTED_YEAR, next_year));
    candidate_years.insert(next_year.max(MIN_SUPPORTED_YEAR));

    let first_year = candidate_years
        .iter()
        .next()
        .copied()
        .unwrap_or(current_year)
        .max(MIN_SUPPORTED_YEAR);
    let last_year = next_year;

    let mut prepared_years = Vec::with_capacity((last_year - first_year + 1).max(1) as usize);
    for y in first_year..=last_year {
        let explicit_rev = if y == next_year {
            request
                .year_revenue_overrides
                .get(&y)
                .copied()
                .or(request.next_year_revenue_override)
        } else {
            request.year_revenue_overrides.get(&y).copied()
        };

        if let Some(rev_euros) = explicit_rev {
            let bucket = raw_by_year.get(&y).cloned().unwrap_or_default();
            let costs_money = if y == next_year {
                request
                    .next_year_costs_override
                    .map(|c| Money::from_cents(euros_to_cents(c).max(0)))
            } else {
                None
            };
            prepared_years.push(PreparedYearInput {
                year: y,
                data_source: "manual_override".to_string(),
                projected_from_year: None,
                sales_count: bucket.sales_count,
                purchase_count: bucket.purchase_count,
                pending_sdi_cents: bucket.pending_sdi_cents.max(0),
                stamp_duty_revenue: Money::ZERO,
                active_invoices: Vec::new(),
                passive_invoices: Vec::new(),
                manual_revenue: Some(Money::from_cents(euros_to_cents(rev_euros).max(0))),
                manual_costs: costs_money,
                cassa_integrative_total: Money::ZERO,
            });
            continue;
        }

        if let Some(bucket) = raw_by_year.get(&y)
            && (bucket.sales_count > 0 || bucket.purchase_count > 0)
        {
            prepared_years.push(bucket_to_prepared_year(
                y,
                bucket,
                "archived_invoices",
                None,
            ));
            continue;
        }

        // For `next_year` (2027) with no archived invoices yet, project from `current_year`
        // (or `current_year - 1` if `current_year` has no invoices yet).
        if y > current_year {
            let baseline_year = [current_year, current_year - 1].into_iter().find(|by| {
                raw_by_year
                    .get(by)
                    .is_some_and(|b| b.sales_count > 0 || b.purchase_count > 0)
            });
            if let Some(by) = baseline_year
                && let Some(base_bucket) = raw_by_year.get(&by)
            {
                let mut projected =
                    bucket_to_prepared_year(y, base_bucket, "projected_from_prior_year", Some(by));
                projected.sales_count = 0;
                projected.purchase_count = 0;
                projected.pending_sdi_cents = 0;
                prepared_years.push(projected);
                continue;
            }
            if let Some(&override_curr) = request.year_revenue_overrides.get(&current_year) {
                prepared_years.push(PreparedYearInput {
                    year: y,
                    data_source: "projected_from_prior_year".to_string(),
                    projected_from_year: Some(current_year),
                    sales_count: 0,
                    purchase_count: 0,
                    pending_sdi_cents: 0,
                    stamp_duty_revenue: Money::ZERO,
                    active_invoices: Vec::new(),
                    passive_invoices: Vec::new(),
                    manual_revenue: Some(Money::from_cents(euros_to_cents(override_curr).max(0))),
                    manual_costs: None,
                    cassa_integrative_total: Money::ZERO,
                });
                continue;
            }
        }

        prepared_years.push(PreparedYearInput {
            year: y,
            data_source: "no_invoices".to_string(),
            projected_from_year: None,
            sales_count: 0,
            purchase_count: 0,
            pending_sdi_cents: raw_by_year
                .get(&y)
                .map_or(0, |b| b.pending_sdi_cents.max(0)),
            stamp_duty_revenue: Money::ZERO,
            active_invoices: Vec::new(),
            passive_invoices: Vec::new(),
            manual_revenue: None,
            manual_costs: None,
            cassa_integrative_total: Money::ZERO,
        });
    }

    let (primary_results, sim_warnings) =
        simulate_profile_multi_year(&active_profile, &prepared_years, next_year)?;
    let comparison_results = match &request.comparison_profile {
        Some(comp_profile) => {
            Some(simulate_profile_multi_year(comp_profile, &prepared_years, next_year)?.0)
        }
        None => None,
    };

    let f24_payment_schedules =
        build_unified_f24_schedules(&primary_results, &today_iso, next_year);

    let mut warnings = Vec::new();
    if pre_2016_skipped > 0 {
        warnings.push(format!(
            "{pre_2016_skipped} fatture antecedenti al {MIN_SUPPORTED_YEAR} non sono incluse: le tabelle storiche di taxer partono dal {MIN_SUPPORTED_YEAR}."
        ));
    }
    for w in sim_warnings {
        if let SimulationWarning::ProvisionalForecastYears {
            forecast_years,
            baseline_statutory_year,
            ..
        } = w
        {
            let years_label = forecast_years
                .iter()
                .map(i32::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            warnings.push(format!(
                "Previsione {years_label} calcolata nativamente da taxer a legislazione vigente (massimali previdenziali pre-ISTAT su base {baseline_statutory_year})."
            ));
        }
    }

    let mut years_out = Vec::with_capacity(prepared_years.len());
    let mut agg_primary_income_tax = 0.0;
    let mut agg_primary_ss = 0.0;
    let mut agg_primary_burden = 0.0;
    let mut agg_primary_net = 0.0;
    let mut agg_primary_rev = 0.0;
    let mut agg_comp_income_tax = 0.0;
    let mut agg_comp_ss = 0.0;
    let mut agg_comp_burden = 0.0;
    let mut agg_comp_net = 0.0;
    let mut agg_comp_rev = 0.0;

    for (idx, prep) in prepared_years.iter().enumerate() {
        let prim = &primary_results[idx];
        let comp_opt = comparison_results.as_ref().map(|v| v[idx].dto.clone());
        let delta = comp_opt.as_ref().map(|c| compute_delta(&prim.dto, c));

        agg_primary_income_tax += prim.dto.income_tax;
        agg_primary_ss += prim.dto.social_security_due;
        agg_primary_burden += prim.dto.total_burden;
        agg_primary_net += prim.dto.net_after_burden;
        agg_primary_rev += prim.dto.gross_revenue;

        if let Some(c) = &comp_opt {
            agg_comp_income_tax += c.income_tax;
            agg_comp_ss += c.social_security_due;
            agg_comp_burden += c.total_burden;
            agg_comp_net += c.net_after_burden;
            agg_comp_rev += c.gross_revenue;
        }

        years_out.push(TaxYearForecastDto {
            year: prep.year,
            is_past_year: prep.year < current_year,
            is_current_year: prep.year == current_year,
            is_forecast_year: prep.year > current_year,
            data_source: prep.data_source.clone(),
            projected_from_year: prep.projected_from_year,
            fallback_constants_year: prim.fallback_constants_year,
            sales_invoice_count: prep.sales_count,
            purchase_invoice_count: prep.purchase_count,
            pending_sdi_sales_revenue: money_to_f64(Money::from_cents(prep.pending_sdi_cents)),
            primary: prim.dto.clone(),
            comparison: comp_opt,
            delta,
        });
    }

    // Order years newest-first (`next_year` = 2027, `current_year` = 2026, `2025`, ..., `first_year`).
    years_out.sort_by(|a, b| b.year.cmp(&a.year));

    let multi_year_comparison = request.comparison_profile.as_ref().map(|_| {
        let income_tax_diff = round2(agg_comp_income_tax - agg_primary_income_tax);
        let social_security_diff = round2(agg_comp_ss - agg_primary_ss);
        let total_burden_diff = round2(agg_comp_burden - agg_primary_burden);
        let net_after_burden_diff = round2(agg_comp_net - agg_primary_net);
        let prim_rate = if agg_primary_rev > 0.0 {
            (agg_primary_burden / agg_primary_rev) * 100.0
        } else {
            0.0
        };
        let comp_rate = if agg_comp_rev > 0.0 {
            (agg_comp_burden / agg_comp_rev) * 100.0
        } else {
            0.0
        };
        TaxComparisonDeltaDto {
            income_tax_diff,
            social_security_diff,
            total_burden_diff,
            net_after_burden_diff,
            effective_burden_rate_diff_pct: round2(comp_rate - prim_rate),
            savings_amount: if total_burden_diff < 0.0 {
                round2(-total_burden_diff)
            } else {
                0.0
            },
            extra_cost_amount: if total_burden_diff > 0.0 {
                total_burden_diff
            } else {
                0.0
            },
        }
    });

    Ok(TaxForecastResponse {
        current_year,
        next_year,
        taxer_min_supported_year: MIN_SUPPORTED_YEAR,
        taxer_max_supported_year: MAX_SUPPORTED_YEAR,
        profile_configured_in_settings,
        active_profile,
        comparison_profile: request.comparison_profile,
        years: years_out,
        f24_payment_schedules,
        multi_year_comparison,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::settings::{AppSettings, CompanySettings, update_settings_store};
    use serde_json::json;

    fn test_store(name: &str) -> FileStore {
        let dir = std::env::temp_dir().join(format!(
            "eattura-test-taxes-{}-{}",
            name,
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        FileStore::open(dir.join("index.json")).unwrap()
    }

    async fn seed_issuer_and_client(store: &FileStore, tax_profile: Option<TaxProfileSettings>) {
        update_settings_store(
            store,
            AppSettings {
                company: Some(CompanySettings {
                    denominazione: None,
                    nome: Some("Mario".into()),
                    cognome: Some("Rossi".into()),
                    id_paese: "IT".into(),
                    id_codice: "12345678903".into(),
                    codice_fiscale: Some("RSSMRA80A01H501U".into()),
                    regime_fiscale: "RF19".into(),
                    indirizzo: "Via Roma 1".into(),
                    numero_civico: None,
                    cap: "20100".into(),
                    comune: "Milano".into(),
                    provincia: Some("MI".into()),
                    nazione: "IT".into(),
                    telefono: None,
                    email: None,
                    pec: None,
                }),
                pec: None,
                tax_profile,
            },
        )
        .await
        .unwrap();

        store
            .insert(
                "clients",
                json!({
                    "id": "client-acme",
                    "id_paese": "IT",
                    "id_codice": "99988877769",
                    "denominazione": "Acme Srl",
                    "regime_fiscale": "RF01",
                    "indirizzo": "Via Torino 2",
                    "cap": "20100",
                    "comune": "Milano",
                    "nazione": "IT",
                    "codice_destinatario": "0000000"
                }),
            )
            .await
            .unwrap();
    }

    async fn insert_sale_invoice(
        store: &FileStore,
        id: &str,
        numero: &str,
        date: &str,
        tipo_documento: &str,
        amount: f64,
    ) {
        insert_sale_invoice_with_bollo(store, id, numero, date, tipo_documento, amount, None, None)
            .await;
    }

    #[allow(clippy::too_many_arguments)]
    async fn insert_sale_invoice_with_bollo(
        store: &FileStore,
        id: &str,
        numero: &str,
        date: &str,
        tipo_documento: &str,
        line_amount: f64,
        declared_total: Option<f64>,
        bollo_virtuale: Option<f64>,
    ) {
        let issuer_id = crate::storage::digest::client_id("IT", "12345678903").unwrap();
        let dati_bollo = bollo_virtuale.map(|imp| {
            json!({
                "bolloVirtuale": "SI",
                "importoBollo": imp,
            })
        });
        let mut tx = store.begin().await.unwrap();
        tx.insert(
            "invoices",
            json!({
                "id": id,
                "numero": numero,
                "data": date,
                "tipo_documento": tipo_documento,
                "divisa": "EUR",
                "importo_totale": declared_total.unwrap_or(line_amount),
                "stato": "delivered",
                "cedente_id": issuer_id,
                "cessionario_id": "client-acme",
                "dati_bollo": dati_bollo,
            }),
        )
        .await
        .unwrap();
        tx.insert(
            "invoice_lines",
            json!({
                "id": format!("line-{id}"),
                "invoice_id": id,
                "numero_linea": 1,
                "descrizione": "Consulenza software",
                "prezzo_unitario": line_amount,
                "prezzo_totale": line_amount,
                "aliquota_iva": 0.0,
                "natura": "N2.2",
            }),
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    #[tokio::test]
    async fn forecast_uses_the_catalog_coefficient_for_a_saved_ateco_code() {
        let store = test_store("ateco-coefficient");
        seed_issuer_and_client(
            &store,
            Some(TaxProfileSettings {
                ateco_code: Some("62.10.00".into()),
                ..TaxProfileSettings::default()
            }),
        )
        .await;
        insert_sale_invoice(&store, "inv-2026", "1", "2026-05-10", "TD01", 30_000.0).await;

        let catalog = list_ateco_activities();
        assert_eq!(catalog.len(), 1_290);
        let programming = catalog
            .iter()
            .find(|entry| entry.code == "62.10.00")
            .unwrap();
        let response = calculate_tax_forecast_at_year(&store, TaxForecastRequest::default(), 2026)
            .await
            .unwrap();
        let current = response
            .years
            .iter()
            .find(|entry| entry.is_current_year)
            .unwrap();
        assert_eq!(programming.profitability_percent, 67.0);
        assert_eq!(current.primary.profitability_coefficient_pct, Some(67.0));
    }

    #[tokio::test]
    async fn unified_f24_schedule_deducts_compensated_credits_from_cash_due() {
        let store = test_store("f24-compensated-credits");
        seed_issuer_and_client(
            &store,
            Some(TaxProfileSettings {
                activity_sector: "other_activities".into(),
                startup: true,
                activity_start_year: Some(2021),
                ..TaxProfileSettings::default()
            }),
        )
        .await;
        for (year, revenue) in [(2022, 40_001.0), (2023, 4_500.0), (2024, 6_000.0)] {
            insert_sale_invoice(
                &store,
                &format!("inv-{year}"),
                "1",
                &format!("{year}-06-15"),
                "TD01",
                revenue,
            )
            .await;
        }

        let response = calculate_tax_forecast_at_year(&store, TaxForecastRequest::default(), 2026)
            .await
            .unwrap();
        let payments_2024 = response
            .f24_payment_schedules
            .iter()
            .find(|group| group.payment_year == 2024)
            .unwrap();
        assert!(payments_2024.credit_total > 0.0);
        assert_eq!(payments_2024.credit_total, payments_2024.inps_total);
        assert_eq!(payments_2024.total_amount, 0.0);
    }

    #[tokio::test]
    async fn forecasts_up_to_2027_without_2028_and_compares_inps_profiles() {
        let store = test_store("multi-year-2027-no-2028");
        let saved_profile = TaxProfileSettings {
            regime: "flat_rate".into(),
            ateco_code: None,
            activity_sector: "professional".into(),
            custom_profitability_percent: None,
            startup: false,
            activity_start_year: Some(2018),
            social_security_fund: "inps_separate".into(),
            inps_discount: "none".into(),
            other_mandatory_coverage: false,
            pre_1996_seniority: false,
            isa_subject: true,
            vat_periodicity: "exempt".into(),
            auto_deduct_social_security: true,
        };
        seed_issuer_and_client(&store, Some(saved_profile)).await;

        insert_sale_invoice(&store, "inv-2024", "1", "2024-06-15", "TD01", 40_000.0).await;
        insert_sale_invoice(&store, "inv-2025", "1", "2025-06-15", "TD01", 45_000.0).await;
        insert_sale_invoice(&store, "inv-2026", "1", "2026-06-15", "TD01", 50_000.0).await;
        insert_sale_invoice(&store, "nc-2026", "2", "2026-09-10", "TD04", 2_000.0).await;

        let comparison = TaxProfileSettings {
            regime: "flat_rate".into(),
            ateco_code: None,
            activity_sector: "professional".into(),
            custom_profitability_percent: None,
            startup: false,
            activity_start_year: Some(2018),
            social_security_fund: "inps_merchants".into(),
            inps_discount: "flat_rate_35_percent".into(),
            other_mandatory_coverage: false,
            pre_1996_seniority: false,
            isa_subject: true,
            vat_periodicity: "exempt".into(),
            auto_deduct_social_security: true,
        };

        let response = calculate_tax_forecast_at_year(
            &store,
            TaxForecastRequest {
                comparison_profile: Some(comparison),
                ..Default::default()
            },
            2026,
        )
        .await
        .unwrap();

        assert_eq!(response.taxer_max_supported_year, 2027);

        // Years are sorted descending (2027 -> 2026 -> 2025 -> 2024) and never include 2028.
        let years: Vec<i32> = response.years.iter().map(|y| y.year).collect();
        assert_eq!(years, vec![2027, 2026, 2025, 2024]);

        // Unified F24 payment schedule stops at 2027 (never 2028) and sorts dates descending.
        let payment_years: Vec<i32> = response
            .f24_payment_schedules
            .iter()
            .map(|g| g.payment_year)
            .collect();
        assert_eq!(payment_years, vec![2027, 2026, 2025]);
        assert!(!payment_years.contains(&2028));

        let f24_2025 = response
            .f24_payment_schedules
            .iter()
            .find(|g| g.payment_year == 2025)
            .unwrap();
        assert_eq!(f24_2025.events.len(), 2);
        assert_eq!(f24_2025.events[0].due_date, "2025-11-30");
        assert_eq!(f24_2025.events[1].due_date, "2025-06-30");

        let y2026 = response.years.iter().find(|y| y.year == 2026).unwrap();
        assert_eq!(y2026.primary.gross_revenue, 48_000.0);

        let y2027 = response.years.iter().find(|y| y.year == 2027).unwrap();
        assert_eq!(y2027.primary.gross_revenue, 48_000.0);
        assert!(y2027.delta.as_ref().unwrap().savings_amount > 1_500.0);
    }

    #[tokio::test]
    async fn includes_stamp_duty_bollo_in_revenue_for_both_new_and_legacy_invoices() {
        let store = test_store("bollo-1418");
        seed_issuer_and_client(&store, Some(TaxProfileSettings::default())).await;

        insert_sale_invoice_with_bollo(
            &store,
            "inv-2026-new",
            "1",
            "2026-03-10",
            "TD01",
            1_416.0,
            Some(1_418.0),
            Some(2.0),
        )
        .await;

        insert_sale_invoice_with_bollo(
            &store,
            "inv-2025-legacy",
            "1",
            "2025-05-20",
            "TD01",
            1_000.0,
            Some(1_000.0),
            Some(2.0),
        )
        .await;

        let res = calculate_tax_forecast_at_year(&store, TaxForecastRequest::default(), 2026)
            .await
            .unwrap();

        let y2026 = res.years.iter().find(|y| y.year == 2026).unwrap();
        assert_eq!(y2026.primary.gross_revenue, 1_418.0);
        assert_eq!(y2026.primary.stamp_duty_revenue, 2.0);
        assert_eq!(y2026.primary.stamp_duty_accrued, 2.0);

        // `taxer` v0.1.2 schedules Q1 2026 stamp duty (`2521`, €2.00 <= €5,000 threshold) on 2026-11-30.
        let f24_2026 = res
            .f24_payment_schedules
            .iter()
            .find(|g| g.payment_year == 2026)
            .unwrap();
        assert_eq!(f24_2026.irpef_and_erario_total, 2.0);
        assert!(
            f24_2026
                .events
                .iter()
                .flat_map(|ev| ev.items.iter())
                .any(|it| it.code == "2521" && it.amount == 2.0)
        );

        let y2025 = res.years.iter().find(|y| y.year == 2025).unwrap();
        assert_eq!(y2025.primary.gross_revenue, 1_002.0);
        assert_eq!(y2025.primary.stamp_duty_revenue, 2.0);
        assert_eq!(y2025.primary.stamp_duty_accrued, 2.0);
    }

    #[tokio::test]
    async fn limits_f24_payment_schedules_to_last_ten_years() {
        let store = test_store("f24-last-10-years");
        seed_issuer_and_client(&store, Some(TaxProfileSettings::default())).await;

        // Insert invoices across 2016..=2026 (which generate F24 payments in 2017..=2027 = 11 years).
        for y in 2016..=2026 {
            insert_sale_invoice(
                &store,
                &format!("inv-{y}"),
                "1",
                &format!("{y}-06-15"),
                "TD01",
                20_000.0,
            )
            .await;
        }

        let res = calculate_tax_forecast_at_year(&store, TaxForecastRequest::default(), 2026)
            .await
            .unwrap();

        let payment_years: Vec<i32> = res
            .f24_payment_schedules
            .iter()
            .map(|g| g.payment_year)
            .collect();
        assert_eq!(payment_years.len(), 10);
        assert_eq!(
            payment_years,
            vec![2027, 2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018]
        );
        assert!(!payment_years.contains(&2017));
        assert!(!payment_years.contains(&2028));
    }

    #[tokio::test]
    async fn startup_5_percent_window_expires_in_2027_after_five_years() {
        let store = test_store("startup-expiry-2027");
        let startup_profile = TaxProfileSettings {
            regime: "flat_rate".into(),
            ateco_code: None,
            activity_sector: "professional".into(),
            startup: true,
            activity_start_year: Some(2022), // 2022..=2026 = 5% startup; 2027 = 15% ordinary!
            social_security_fund: "inps_separate".into(),
            auto_deduct_social_security: false,
            ..Default::default()
        };
        seed_issuer_and_client(&store, Some(startup_profile)).await;
        insert_sale_invoice(&store, "inv-2026", "1", "2026-05-10", "TD01", 30_000.0).await;

        let res = calculate_tax_forecast_at_year(&store, TaxForecastRequest::default(), 2026)
            .await
            .unwrap();

        let y2026 = res.years.iter().find(|y| y.year == 2026).unwrap();
        assert!(y2026.primary.startup_applied);
        assert_eq!(y2026.primary.applied_flat_rate_pct, Some(5.0));

        let y2027 = res.years.iter().find(|y| y.year == 2027).unwrap();
        assert!(!y2027.primary.startup_applied);
        assert_eq!(y2027.primary.applied_flat_rate_pct, Some(15.0));
    }
}

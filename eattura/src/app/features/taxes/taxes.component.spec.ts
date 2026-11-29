import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { TaxesComponent } from "./taxes.component";
import { TaxService } from "../../core/services/tax.service";
import { TaxStore, findUpcomingF24Payment } from "../../core/stores/tax.store";
import { DEFAULT_TAX_PROFILE, type TaxForecastResponse } from "../../core/models/tax.model";

function makeYear(year: number, isCurrentYear: boolean, isForecastYear: boolean) {
  return {
    year,
    isPastYear: !isCurrentYear && !isForecastYear,
    isCurrentYear,
    isForecastYear,
    dataSource: isForecastYear ? ("projected_from_prior_year" as const) : ("archived_invoices" as const),
    projectedFromYear: isForecastYear ? 2026 : null,
    fallbackConstantsYear: isForecastYear ? 2026 : null,
    salesInvoiceCount: isForecastYear ? 0 : 4,
    purchaseInvoiceCount: 0,
    pendingSdiSalesRevenue: 0,
    primary: {
      grossRevenue: 50008,
      stampDutyRevenue: 8,
      stampDutyAccrued: 8,
      stampDutyPaidInYear: 6,
      deductibleCosts: 0,
      deductedSocialSecurity: 8000,
      withholdingTaxesSuffered: 0,
      cassaIntegrativeBilled: 0,
      profitabilityCoefficientPct: 78,
      appliedFlatRatePct: 15,
      startupApplied: false,
      exceedsForfettario85kCap: false,
      immediateForfettario100kExit: false,
      taxableIncome: 31006.24,
      incomeTax: 4650.94,
      totalTax: 4650.94,
      socialSecurityFixed: 0,
      socialSecurityVariable: 10169.33,
      socialSecurityDue: 10169.33,
      deductibleSocialSecurityGenerated: 10169.33,
      vatActive: 0,
      vatDetractable: 0,
      vatPaymentsDue: 0,
      totalBurden: 14820.27,
      netAfterBurden: 35187.73,
      effectiveTaxRatePct: 9.3,
      effectiveBurdenRatePct: 29.64,
      advancesPaid: 4000,
      balanceDue: 650.94,
      taxCredit: 0,
      nextYearAdvanceTotal: 4651,
      firstAdvanceInstallment: 2325.5,
      secondAdvanceInstallment: 2325.5,
      juneTaxPayment: 2976.44,
      novemberTaxPayment: 2325.5,
      irpefBrackets: [],
      f24Events: [
        {
          dueDate: `${year + 1}-11-30`,
          totalAmount: 2325.5,
          items: [
            {
              section: "Erario",
              code: "1791",
              referenceYear: year + 1,
              description: "2° o unico acconto imposta sostitutiva Forfettario",
              amount: 2325.5,
            },
          ],
        },
        {
          dueDate: `${year + 1}-06-30`,
          totalAmount: 2976.44,
          items: [
            {
              section: "Erario",
              code: "1792",
              referenceYear: year,
              description: "Saldo imposta sostitutiva Forfettario",
              amount: 650.94,
            },
          ],
        },
      ],
    },
    comparison: null,
    delta: null,
  };
}

describe("TaxesComponent", () => {
  const mockResponse: TaxForecastResponse = {
    currentYear: 2026,
    nextYear: 2027,
    taxerMinSupportedYear: 2016,
    taxerMaxSupportedYear: 2027,
    profileConfiguredInSettings: true,
    activeProfile: DEFAULT_TAX_PROFILE,
    comparisonProfile: null,
    // Descending order: 2027 -> 2026 -> 2025
    years: [
      {
        ...makeYear(2027, false, true),
        primary: { ...makeYear(2027, false, true).primary, f24Events: [] },
      },
      makeYear(2026, true, false),
      makeYear(2025, false, false),
    ],
    f24PaymentSchedules: [
      {
        paymentYear: 2026,
        flatRateTaxTotal: 5301.94,
        irpefAndErarioTotal: 0,
        inpsTotal: 8135.46,
        vatTotal: 0,
        regioniTotal: 0,
        totalAmount: 13437.4,
        events: [
          {
            dueDate: "2026-11-30",
            paymentYear: 2026,
            isPastDue: false,
            flatRateTaxAmount: 2325.5,
            irpefAndErarioAmount: 0,
            inpsAmount: 4067.73,
            vatAmount: 0,
            regioniAmount: 0,
            totalAmount: 6393.23,
            items: [
              {
                section: "Erario",
                code: "1791",
                referenceYear: 2026,
                description: "2° o unico acconto imposta sostitutiva Forfettario",
                amount: 2325.5,
              },
              {
                section: "INPS",
                code: "PXX",
                referenceYear: 2026,
                description: "2° acconto INPS Gestione Separata (40%)",
                amount: 4067.73,
              },
            ],
          },
          {
            dueDate: "2026-06-30",
            paymentYear: 2026,
            isPastDue: true,
            flatRateTaxAmount: 2976.44,
            irpefAndErarioAmount: 0,
            inpsAmount: 4067.73,
            vatAmount: 0,
            regioniAmount: 0,
            totalAmount: 7044.17,
            items: [
              {
                section: "Erario",
                code: "1792",
                referenceYear: 2025,
                description: "Saldo imposta sostitutiva Forfettario",
                amount: 650.94,
              },
            ],
          },
        ],
      },
    ],
    multiYearComparison: null,
    warnings: [],
  };

  let calculateForecastMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    calculateForecastMock = vi.fn().mockImplementation(async (req) => {
      if (req?.comparisonProfile) {
        return {
          ...mockResponse,
          comparisonProfile: req.comparisonProfile,
          years: mockResponse.years.map((y) => ({
            ...y,
            comparison: {
              ...y.primary,
              socialSecurityDue: 6250,
              totalBurden: 10900,
              netAfterBurden: 39108,
            },
            delta: {
              incomeTaxDiff: 0,
              socialSecurityDiff: -3919.33,
              totalBurdenDiff: -3919.33,
              netAfterBurdenDiff: 3919.33,
              effectiveBurdenRateDiffPct: -7.83,
              savingsAmount: 3919.33,
              extraCostAmount: 0,
            },
          })),
          multiYearComparison: {
            incomeTaxDiff: 0,
            socialSecurityDiff: -11757.99,
            totalBurdenDiff: -11757.99,
            netAfterBurdenDiff: 11757.99,
            effectiveBurdenRateDiffPct: -7.83,
            savingsAmount: 11757.99,
            extraCostAmount: 0,
          },
        };
      }
      return mockResponse;
    });

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        TaxStore,
        { provide: TaxService, useValue: { calculateForecast: calculateForecastMock } },
      ],
    });
    TestBed.overrideComponent(TaxesComponent, {
      set: {
        templateUrl: undefined,
        styleUrl: undefined,
        template: readFileSync("src/app/features/taxes/taxes.component.html", "utf8"),
        styles: [],
      },
    });
    await TestBed.compileComponents();
  });

  it("reminds for the earliest positive net F24 from today through 14 days ahead", () => {
    const schedule = mockResponse.f24PaymentSchedules[0];
    const baseEvent = schedule.events[0];
    const today = new Date(2026, 11, 20, 23, 45);
    const boundary = { ...baseEvent, dueDate: "2027-01-03", totalAmount: 10 };
    const dueToday = { ...baseEvent, dueDate: "2026-12-20", totalAmount: 1 };
    const events = [
      { ...baseEvent, dueDate: "2027-01-04", totalAmount: 10 },
      { ...baseEvent, dueDate: "2026-12-19", totalAmount: 10 },
      { ...baseEvent, dueDate: "2026-12-21", totalAmount: 0 },
    ];

    expect(findUpcomingF24Payment([{ ...schedule, events }], today)).toBeNull();
    expect(findUpcomingF24Payment([{ ...schedule, events: [boundary, ...events] }], today)).toBe(boundary);
    expect(findUpcomingF24Payment([{ ...schedule, events: [boundary, ...events, dueToday] }], today))
      .toBe(dueToday);
  });

  it("renders disclaimer, descending years, collapsed 10-year F24 rows, and expands deadlines on click", async () => {
    const fixture = TestBed.createComponent(TaxesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const text = el.textContent ?? "";
    expect(text).toContain("Funzione sperimentale");
    expect(text).toContain("commercialista di fiducia");
    expect(text).toContain("Previsione 2027");
    expect(text).toContain("Anno corrente 2026");
    expect(text).toContain("Ultimo anno concluso 2025");
    expect(text).toContain("Scadenzario e Storico Modelli F24");
    expect(text).not.toContain("Anno solare");
    expect(text).not.toContain("Totale F24 nel");
    expect(text).not.toContain("2028");

    // All F24 payment years start collapsed: no `.f24-detail-row` is rendered initially.
    expect(el.querySelectorAll(".f24-detail-row").length).toBe(0);
    const groupButtons = Array.from(
      el.querySelectorAll(".f24-year-toggle-btn") as NodeListOf<HTMLButtonElement>,
    );
    expect(groupButtons.map((b) => b.textContent?.trim())).toEqual(["2026"]);

    // Clicking the 2026 row expands its inner F24 payment dates; clicking again collapses them.
    groupButtons[0].click();
    fixture.detectChanges();
    expect(el.querySelectorAll(".f24-detail-row").length).toBe(2);
    expect(el.textContent).toContain("30/11/2026");
    expect(el.textContent).toContain("30/06/2026");

    groupButtons[0].click();
    fixture.detectChanges();
    expect(el.querySelectorAll(".f24-detail-row").length).toBe(0);

    const tabNums = Array.from(
      el.querySelectorAll(".year-tab-num") as NodeListOf<HTMLElement>,
    ).map((node) => node.textContent?.trim());
    expect(tabNums).toEqual(["2027", "2026", "2025"]);
  });

  it("caps F24 schedule display to the most recent 10 years", async () => {
    calculateForecastMock.mockResolvedValueOnce({
      ...mockResponse,
      f24PaymentSchedules: Array.from({ length: 12 }, (_, idx) => ({
        ...mockResponse.f24PaymentSchedules[0],
        paymentYear: 2027 - idx, // 2027 down to 2016 (12 years)
      })),
    });

    const fixture = TestBed.createComponent(TaxesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const renderedYears = Array.from(
      fixture.nativeElement.querySelectorAll(
        ".f24-year-toggle-btn",
      ) as NodeListOf<HTMLButtonElement>,
    ).map((b) => b.textContent?.trim());

    expect(renderedYears).toEqual([
      "2027",
      "2026",
      "2025",
      "2024",
      "2023",
      "2022",
      "2021",
      "2020",
      "2019",
      "2018",
    ]);
    expect(renderedYears).not.toContain("2017");
    expect(renderedYears).not.toContain("2016");
  });

  it("compares INPS Commercianti + 35% bonus ephemerally without mutating saved settings", async () => {
    const fixture = TestBed.createComponent(TaxesComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    const preset = fixture.componentInstance.presets.find((p) => p.id === "merchants_35")!;
    await fixture.componentInstance.applyPreset(preset);
    fixture.detectChanges();

    expect(calculateForecastMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        comparisonProfile: expect.objectContaining({
          socialSecurityFund: "inps_merchants",
          inpsDiscount: "flat_rate_35_percent",
        }),
      }),
    );
    expect(fixture.nativeElement.textContent).toContain("risparmieresti");
  });
});

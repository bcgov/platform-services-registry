import { expect } from '@jest/globals';
import {
  centralCost,
  compareToTarget,
  CentralCostRateCardValues,
  decideOverrideRemoval,
  decideSizeAfterRun,
  decideSizeOverride,
  describeRateCardChanges,
  elapsedFiscalYearMonths,
  findRate,
  fiscalYearTco,
  fiscalYearToDate,
  forecastAverageNext12Months,
  ForecastMonth,
  monthlyTotalCost,
  nextTwelveMonths,
  providerGroupFor,
  sizeForBasis,
  sizeNewRequest,
  sizeProject,
  summarizeByProviderAndSize,
  summarizeToDate,
  twelveMonthTcoEstimate,
  unallocatedCentralCost,
  unallocatedLabel,
  validateRateCardValues,
} from './central-cost-rules';

// Illustrative FY26/27 rate card from the context file (section 3.4).
const RATE_CARD: CentralCostRateCardValues = {
  fiscalYearStart: 2026,
  annualCentralCostCad: 3_000_000,
  recoveredOutsideRegistryCad: 300_000,
  lowerBoundM: 500,
  lowerBoundL: 2_000,
  lowerBoundXL: 7_500,
  rates: (['AWS', 'AZURE'] as const).flatMap((providerGroup) => [
    { providerGroup, size: 'S' as const, monthlyCad: 1_000 },
    { providerGroup, size: 'M' as const, monthlyCad: 2_000 },
    { providerGroup, size: 'L' as const, monthlyCad: 4_000 },
    { providerGroup, size: 'XL' as const, monthlyCad: 8_000 },
  ]),
};

// Mid-month, mid-fiscal-year: 12 sizing months are Dec 2026 to Nov 2027.
const NOW = new Date(2026, 11, 15);

/** A flat forecast for the 12 sizing months. */
function flatForecast(amount: number, now = NOW): ForecastMonth[] {
  return nextTwelveMonths(now).map((m) => ({ ...m, amount }));
}

function sizeAndCost(provider: string, lastActualCad: number | null, forecast: ForecastMonth[] | null) {
  const sizing = sizeProject({ lastActualCad, forecastMonthlyValues: forecast, now: NOW, bounds: RATE_CARD });
  const cost = centralCost({ providerGroup: providerGroupFor(provider), size: sizing.size, rateCard: RATE_CARD });
  return { ...sizing, ...cost };
}

describe('central cost rules: test cases T1 to T11', () => {
  it('T1: Azure, last actual 1,800, forecast avg 2,400 -> basis 2,400, L, $4,000/month, $48,000/year', () => {
    const result = sizeAndCost('AZURE', 1_800, flatForecast(2_400));
    expect(result.forecastAvgCad).toBe(2_400);
    expect(result.sizingBasisCad).toBe(2_400);
    expect(result.size).toBe('L');
    expect(result.monthlyCad).toBe(4_000);
    expect(result.annualCad).toBe(48_000);
  });

  it('T2: AWS LZA, last actual 9,000, forecast avg 6,000 -> basis 9,000, XL, $8,000/month', () => {
    const result = sizeAndCost('AWS_LZA', 9_000, flatForecast(6_000));
    expect(result.sizingBasisCad).toBe(9_000);
    expect(result.size).toBe('XL');
    expect(result.monthlyCad).toBe(8_000);
  });

  it('T3: classic AWS, no actuals, forecast avg 300 -> basis 300, S, $1,000/month', () => {
    const result = sizeAndCost('AWS', null, flatForecast(300));
    expect(result.lastActualCad).toBe(0);
    expect(result.sizingBasisCad).toBe(300);
    expect(result.size).toBe('S');
    expect(result.monthlyCad).toBe(1_000);
  });

  it('T4: no actuals, no forecast -> basis 0, S, flagged no spend data', () => {
    const result = sizeAndCost('AZURE', null, null);
    expect(result.sizingBasisCad).toBe(0);
    expect(result.size).toBe('S');
    expect(result.noSpendData).toBe(true);
  });

  it.each([
    [499.99, 'S'],
    [500, 'M'],
    [1_999.99, 'M'],
    [2_000, 'L'],
    [7_499.99, 'L'],
    [7_500, 'XL'],
  ])('T5: basis %p -> %p', (basis, size) => {
    expect(sizeForBasis(basis, RATE_CARD)).toBe(size);
    // Same result through the full rule, via a flat forecast.
    expect(
      sizeProject({ lastActualCad: 0, forecastMonthlyValues: flatForecast(basis), now: NOW, bounds: RATE_CARD }).size,
    ).toBe(size);
  });

  it('T6: new request, months 1-3 = 0, months 4-12 = 1,200 -> avg 900, M, $2,000/month, 12-month TCO $34,800', () => {
    const forecast = nextTwelveMonths(NOW).map((m, i) => ({ ...m, amount: i < 3 ? 0 : 1_200 }));
    const sizing = sizeNewRequest({ forecastMonthlyValues: forecast, now: NOW, bounds: RATE_CARD });
    expect(sizing.forecastAvgCad).toBe(900);
    expect(sizing.size).toBe('M');
    const { monthlyCad } = centralCost({ providerGroup: 'AZURE', size: sizing.size, rateCard: RATE_CARD });
    expect(monthlyCad).toBe(2_000);
    const tco = twelveMonthTcoEstimate({
      forecastMonthlyValues: forecast,
      now: NOW,
      monthlyCentralCostCad: monthlyCad,
    });
    expect(tco).toEqual({ forecastSpendCad: 10_800, centralCostCad: 24_000, tcoCad: 34_800 });
  });

  it('T7: last actual -150 (credits), forecast avg 100 -> basis 100, S', () => {
    const result = sizeAndCost('AZURE', -150, flatForecast(100));
    expect(result.lastActualCad).toBe(0);
    expect(result.sizingBasisCad).toBe(100);
    expect(result.size).toBe('S');
  });

  it('T8: computed L, admin overrides to M with a reason -> shows M, override, reason and computed L', () => {
    const run = decideSizeAfterRun(null, 'L');
    expect(run).toEqual({ size: 'L', source: 'SIZING_RUN', computedSize: 'L', overrideReason: null });
    const override = decideSizeOverride(run.computedSize, 'M', '  Borderline project  ');
    expect(override).toEqual({
      size: 'M',
      source: 'OVERRIDE',
      computedSize: 'L',
      overrideReason: 'Borderline project',
    });
  });

  it('T9: annual 3,000,000, outside 300,000, registry 2,652,000 -> unallocated 48,000', () => {
    const result = unallocatedCentralCost({
      annualCentralCostCad: RATE_CARD.annualCentralCostCad,
      recoveredOutsideRegistryCad: RATE_CARD.recoveredOutsideRegistryCad,
      registryAnnualCad: 2_652_000,
    });
    expect(result).toEqual({ amountCad: 48_000, isOverRecovery: false });
    expect(unallocatedLabel(result.amountCad)).toBe('Unallocated $48,000');
  });

  it('T10: registry 2,760,000 -> unallocated -60,000, shown as over-recovery', () => {
    const result = unallocatedCentralCost({
      annualCentralCostCad: RATE_CARD.annualCentralCostCad,
      recoveredOutsideRegistryCad: RATE_CARD.recoveredOutsideRegistryCad,
      registryAnnualCad: 2_760_000,
    });
    expect(result).toEqual({ amountCad: -60_000, isOverRecovery: true });
    expect(unallocatedLabel(result.amountCad)).toBe('Over-recovery of $60,000');
  });

  it('T11: AWS L rate 4,000 -> 4,200 applies to AWS L only', () => {
    const updated = {
      ...RATE_CARD,
      rates: RATE_CARD.rates.map((r) =>
        r.providerGroup === 'AWS' && r.size === 'L' ? { ...r, monthlyCad: 4_200 } : r,
      ),
    };
    expect(centralCost({ providerGroup: 'AWS', size: 'L', rateCard: updated }).monthlyCad).toBe(4_200);
    expect(centralCost({ providerGroup: 'AZURE', size: 'L', rateCard: updated }).monthlyCad).toBe(4_000);
    expect(validateRateCardValues(updated)).toEqual([]);
  });
});

describe('central cost rules: edge cases E1 to E11', () => {
  it('E1: no actuals -> sized on forecast', () => {
    expect(sizeAndCost('AWS_LZA', null, flatForecast(2_500)).size).toBe('L');
  });

  it('E2: no forecast -> sized on last actual', () => {
    const result = sizeAndCost('AZURE', 800, null);
    expect(result.forecastAvgCad).toBe(0);
    expect(result.sizingBasisCad).toBe(800);
    expect(result.size).toBe('M');
    expect(result.noSpendData).toBe(false);
  });

  it('E3: neither -> S and no spend data (see T4)', () => {
    expect(sizeAndCost('AWS', 0, []).noSpendData).toBe(true);
  });

  it('E4: negative actual is treated as 0 (see T7)', () => {
    expect(sizeAndCost('AZURE', -5_000, null).sizingBasisCad).toBe(0);
  });

  it('E5: exactly on a bound takes the higher size (see T5)', () => {
    expect(sizeForBasis(500, RATE_CARD)).toBe('M');
  });

  it('E6: fewer than 12 forecast months still divides by 12', () => {
    const forecast = nextTwelveMonths(NOW)
      .slice(0, 6)
      .map((m) => ({ ...m, amount: 1_200 }));
    expect(forecastAverageNext12Months(forecast, NOW)).toBe(600);
  });

  it('E6: months outside the 12-month window are ignored', () => {
    const forecast = [
      { year: 2026, month: 11, amount: 99_999 }, // before the current month
      { year: 2027, month: 12, amount: 99_999 }, // 13th month
      { year: 2026, month: 12, amount: 1_200 },
    ];
    expect(forecastAverageNext12Months(forecast, NOW)).toBe(100);
  });

  it('E7: a changed rate card applies immediately (see T11)', () => {
    const updated = { ...RATE_CARD, rates: RATE_CARD.rates.map((r) => ({ ...r, monthlyCad: r.monthlyCad + 1 })) };
    expect(centralCost({ providerGroup: 'AZURE', size: 'S', rateCard: updated }).monthlyCad).toBe(1_001);
  });

  it('E8: a missing rate gives no amount', () => {
    expect(findRate([], 'AWS', 'S')).toBeNull();
  });

  it('E9: archived projects are left out of the summary by the caller; the summary counts only rows given', () => {
    const summary = summarizeByProviderAndSize([
      { providerGroup: 'AWS', size: 'L', monthlyCentralCostCad: 4_000 },
      { providerGroup: 'AZURE', size: 'S', monthlyCentralCostCad: 1_000 },
    ]);
    expect(summary.totalProjects).toBe(2);
    expect(summary.totalMonthlyCad).toBe(5_000);
    expect(summary.totalAnnualCad).toBe(60_000);
    expect(summary.rows).toHaveLength(8);
    expect(summary.rows.find((r) => r.providerGroup === 'AWS' && r.size === 'L')).toEqual({
      providerGroup: 'AWS',
      size: 'L',
      projectCount: 1,
      monthlyCad: 4_000,
      annualCad: 48_000,
    });
  });

  it('counts projects that have no size yet (no rate card) as active projects', () => {
    const summary = summarizeByProviderAndSize([
      { providerGroup: 'AWS', size: null, monthlyCentralCostCad: null },
      { providerGroup: 'AZURE', size: null, monthlyCentralCostCad: null },
    ]);
    expect(summary.totalProjects).toBe(2);
    expect(summary.rows.every((r) => r.projectCount === 0)).toBe(true);
    expect(summary.totalMonthlyCad).toBe(0);
  });

  it('E11: an override survives a re-run; only the computed size changes', () => {
    const override = decideSizeOverride('L', 'M', 'Borderline');
    const rerun = decideSizeAfterRun(override, 'XL');
    expect(rerun).toEqual({ size: 'M', source: 'OVERRIDE', computedSize: 'XL', overrideReason: 'Borderline' });
    expect(decideOverrideRemoval(rerun)).toEqual({
      size: 'XL',
      source: 'SIZING_RUN',
      computedSize: 'XL',
      overrideReason: null,
    });
  });
});

describe('central cost rules: helpers', () => {
  it('groups classic AWS and AWS LZA as AWS', () => {
    expect(providerGroupFor('AWS')).toBe('AWS');
    expect(providerGroupFor('AWS_LZA')).toBe('AWS');
    expect(providerGroupFor('AZURE')).toBe('AZURE');
  });

  it('the 12 sizing months start with the current calendar month and cross the year', () => {
    const months = nextTwelveMonths(NOW);
    expect(months[0]).toEqual({ year: 2026, month: 12 });
    expect(months[11]).toEqual({ year: 2027, month: 11 });
  });

  it('FY TCO sums the April to March forecast plus 12 months of central cost', () => {
    const forecast = [
      { year: 2026, month: 3, amount: 50_000 }, // previous FY
      { year: 2026, month: 4, amount: 1_000 },
      { year: 2027, month: 3, amount: 2_000 },
      { year: 2027, month: 4, amount: 50_000 }, // next FY
    ];
    expect(
      fiscalYearTco({ forecastMonthlyValues: forecast, fiscalYearStart: 2026, monthlyCentralCostCad: 4_000 }),
    ).toEqual({
      forecastSpendCad: 3_000,
      centralCostCad: 48_000,
      tcoCad: 51_000,
    });
  });

  it('rejects bounds that do not increase and missing rates', () => {
    const issues = validateRateCardValues({ ...RATE_CARD, lowerBoundL: 400, rates: RATE_CARD.rates.slice(1) });
    expect(issues).toContain('Size bounds must increase: 0 < M < L < XL.');
    expect(issues).toContain('Exactly one AWS S rate is required.');
  });

  it('lists rate card changes between versions, and nothing when unchanged', () => {
    const updated = {
      ...RATE_CARD,
      annualCentralCostCad: 3_100_000,
      rates: RATE_CARD.rates.map((r) =>
        r.providerGroup === 'AWS' && r.size === 'L' ? { ...r, monthlyCad: 4_200 } : r,
      ),
    };
    expect(describeRateCardChanges(RATE_CARD, updated)).toEqual([
      'Annual central cost: $3,000,000 → $3,100,000',
      'AWS L: $4,000 → $4,200',
    ]);
    expect(describeRateCardChanges(RATE_CARD, RATE_CARD)).toEqual([]);
  });
});

describe('central cost rules: fiscal year to date', () => {
  const months = elapsedFiscalYearMonths(2026, NOW);
  const every = (amount: number, list = months): ForecastMonth[] => list.map((m) => ({ ...m, amount }));

  it('covers April to the last complete month, all of a past year and none of a future one', () => {
    expect(months).toHaveLength(8);
    expect(months[0]).toEqual({ year: 2026, month: 4 });
    expect(months.at(-1)).toEqual({ year: 2026, month: 11 });
    expect(elapsedFiscalYearMonths(2025, NOW)).toHaveLength(12);
    expect(elapsedFiscalYearMonths(2027, NOW)).toHaveLength(0);
  });

  it('is orange within 10% of target either way, inclusive', () => {
    expect(compareToTarget(110, 100)).toEqual({ percent: 10, status: 'NEAR' });
    expect(compareToTarget(90, 100)).toEqual({ percent: -10, status: 'NEAR' });
    expect(compareToTarget(110.1, 100)).toEqual({ percent: 10.1, status: 'OVER' });
    expect(compareToTarget(89.9, 100)).toEqual({ percent: -10.1, status: 'UNDER' });
  });

  it('adds central cost to both the total and the target', () => {
    expect(
      fiscalYearToDate({
        months,
        actuals: every(3_000),
        forecastMonthlyValues: every(2_000),
        monthlyCentralCostCad: 4_000,
      }),
    ).toEqual({
      monthsElapsed: 8,
      monthsWithActual: 8,
      totalCad: 56_000,
      targetCad: 48_000,
      percent: 16.7,
      status: 'OVER',
    });
  });

  it('compares only months that have an actual', () => {
    const result = fiscalYearToDate({
      months,
      actuals: every(2_000, months.slice(0, 6)),
      forecastMonthlyValues: every(2_000),
      monthlyCentralCostCad: 4_000,
    });
    expect(result).toMatchObject({ monthsElapsed: 8, monthsWithActual: 6, percent: 0, status: 'NEAR' });
    expect(result.targetCad).toBe(36_000);
  });

  it('gives no status without an actual or without a forecast', () => {
    const input = { months, actuals: [], forecastMonthlyValues: every(2_000), monthlyCentralCostCad: 4_000 };
    expect(fiscalYearToDate(input)).toMatchObject({ totalCad: null, targetCad: null, status: null });
    expect(fiscalYearToDate({ ...input, actuals: every(100), forecastMonthlyValues: [] })).toMatchObject({
      totalCad: 32_800,
      targetCad: null,
      status: null,
    });
  });

  it('monthly total is central cost plus the latest complete month actual', () => {
    expect(monthlyTotalCost({ months, actuals: every(1_500), monthlyCentralCostCad: 4_000 })).toEqual({
      year: 2026,
      month: 11,
      totalCad: 5_500,
    });
    const missingLatest = every(1_500, months.slice(0, -1));
    expect(monthlyTotalCost({ months, actuals: missingLatest, monthlyCentralCostCad: 4_000 })).toBeNull();
  });

  it('totals each provider and the whole cloud over projects with a target', () => {
    const project = (actual: number, forecast: number) =>
      fiscalYearToDate({
        months,
        actuals: every(actual),
        forecastMonthlyValues: forecast ? every(forecast) : [],
        monthlyCentralCostCad: 1_000,
      });
    const [aws, azure, all] = summarizeToDate([
      { providerGroup: 'AWS', toDate: project(4_000, 1_000) },
      { providerGroup: 'AWS', toDate: project(9_000, 0) },
      { providerGroup: 'AZURE', toDate: null },
    ]);
    expect(aws).toEqual({
      group: 'AWS',
      projectCount: 2,
      comparedCount: 1,
      totalCad: 40_000,
      targetCad: 16_000,
      percent: 150,
      status: 'OVER',
    });
    expect(azure).toMatchObject({ projectCount: 1, comparedCount: 0, percent: null, status: null });
    expect(all).toMatchObject({ projectCount: 3, comparedCount: 1, totalCad: 40_000, status: 'OVER' });
  });
});

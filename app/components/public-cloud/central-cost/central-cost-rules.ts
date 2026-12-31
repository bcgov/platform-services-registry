/**
 * Public Cloud TCO showback: sizing and central cost rules.
 *
 * Pure functions only (no database, no clock unless passed in) so the same rule
 * runs on the server (sizing runs, central view, exports) and in the browser
 * (live estimate on the new project form and request review).
 *
 * Showback only. Not an invoice.
 */

export const SHOWBACK_NOTICE = 'Showback only. Not an invoice.';

export const CENTRAL_COST_SIZES = ['S', 'M', 'L', 'XL'] as const;
export type CentralCostSize = (typeof CENTRAL_COST_SIZES)[number];

export const CENTRAL_COST_PROVIDER_GROUPS = ['AWS', 'AZURE'] as const;
export type CentralCostProviderGroup = (typeof CENTRAL_COST_PROVIDER_GROUPS)[number];

/** How a project's size was set. ESTIMATED means no stored size for the fiscal year. */
export type CentralCostSizeSource = 'SIZING_RUN' | 'OVERRIDE' | 'ESTIMATED';

export const SIZE_SOURCE_LABELS: Record<CentralCostSizeSource, string> = {
  SIZING_RUN: 'Sized',
  OVERRIDE: 'Override',
  ESTIMATED: 'Estimated',
};

export const PROVIDER_GROUP_LABELS: Record<CentralCostProviderGroup, string> = {
  AWS: 'AWS',
  AZURE: 'Azure',
};

/** Lower bounds are inclusive: a basis exactly on a bound gets the higher size. */
export type CentralCostSizeBounds = {
  lowerBoundM: number;
  lowerBoundL: number;
  lowerBoundXL: number;
};

export type CentralCostRate = {
  providerGroup: CentralCostProviderGroup;
  size: CentralCostSize;
  monthlyCad: number;
};

export type CentralCostRateCardValues = CentralCostSizeBounds & {
  fiscalYearStart: number;
  annualCentralCostCad: number;
  recoveredOutsideRegistryCad: number;
  rates: CentralCostRate[];
};

export type ForecastMonth = { year: number; month: number; amount: number };

const SIZING_FORECAST_MONTHS = 12;

function roundCents(value: number) {
  return Math.round(value * 100) / 100;
}

function monthIndex(year: number, month: number) {
  return year * 12 + (month - 1);
}

function fromMonthIndex(index: number) {
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** AWS covers classic AWS and AWS LZA. Azure is Azure. */
export function providerGroupFor(provider: string): CentralCostProviderGroup {
  return provider === 'AZURE' ? 'AZURE' : 'AWS';
}

/** The 12 calendar months starting with the month that contains `now`. */
export function nextTwelveMonths(now: Date) {
  const start = monthIndex(now.getFullYear(), now.getMonth() + 1);
  return Array.from({ length: SIZING_FORECAST_MONTHS }, (_, i) => fromMonthIndex(start + i));
}

/** Fiscal year (April to March) months for the fiscal year starting in April of `fiscalYearStart`. */
export function fiscalYearMonthList(fiscalYearStart: number) {
  const start = monthIndex(fiscalYearStart, 4);
  return Array.from({ length: 12 }, (_, i) => fromMonthIndex(start + i));
}

function amountsByMonth(values: readonly ForecastMonth[] | null | undefined) {
  const byKey = new Map<number, number>();
  for (const value of values ?? []) {
    const key = monthIndex(value.year, value.month);
    byKey.set(key, (byKey.get(key) ?? 0) + (Number.isFinite(value.amount) ? value.amount : 0));
  }
  return byKey;
}

function sumMonths(values: readonly ForecastMonth[] | null | undefined, months: { year: number; month: number }[]) {
  const byKey = amountsByMonth(values);
  return months.reduce((sum, m) => sum + (byKey.get(monthIndex(m.year, m.month)) ?? 0), 0);
}

/**
 * Average of the forecast for the 12 months starting with the current calendar
 * month. A month with no value counts as 0 and the sum is always divided by 12 (E6).
 */
export function forecastAverageNext12Months(values: readonly ForecastMonth[] | null | undefined, now: Date) {
  return roundCents(sumMonths(values, nextTwelveMonths(now)) / SIZING_FORECAST_MONTHS);
}

/** Sum of the forecast for the 12 months starting with the current calendar month. */
export function forecastTotalNext12Months(values: readonly ForecastMonth[] | null | undefined, now: Date) {
  return roundCents(sumMonths(values, nextTwelveMonths(now)));
}

/** Largest size whose lower bound is less than or equal to the basis. */
export function sizeForBasis(basisCad: number, bounds: CentralCostSizeBounds): CentralCostSize {
  if (basisCad >= bounds.lowerBoundXL) return 'XL';
  if (basisCad >= bounds.lowerBoundL) return 'L';
  if (basisCad >= bounds.lowerBoundM) return 'M';
  return 'S';
}

/** Human-readable range for a size, e.g. "$500 to under $2,000". */
export function sizeRangeLabel(size: CentralCostSize, bounds: CentralCostSizeBounds) {
  const fmt = (n: number) => formatCad(n);
  switch (size) {
    case 'S':
      return `under ${fmt(bounds.lowerBoundM)}`;
    case 'M':
      return `${fmt(bounds.lowerBoundM)} to under ${fmt(bounds.lowerBoundL)}`;
    case 'L':
      return `${fmt(bounds.lowerBoundL)} to under ${fmt(bounds.lowerBoundXL)}`;
    default:
      return `${fmt(bounds.lowerBoundXL)} and over`;
  }
}

export type SizingResult = {
  /** Last complete month actual after clamping (missing or negative is 0). */
  lastActualCad: number;
  forecastAvgCad: number;
  sizingBasisCad: number;
  size: CentralCostSize;
  /** No actual and no forecast: sized S with a "No spend data" flag (E3). */
  noSpendData: boolean;
};

/**
 * Size an existing project on the greater of its last complete month actual and
 * its 12-month forecast average.
 */
export function sizeProject(input: {
  lastActualCad: number | null | undefined;
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  now: Date;
  bounds: CentralCostSizeBounds;
}): SizingResult {
  const raw = input.lastActualCad ?? 0;
  // Credits can make a month negative (E4); missing actuals count as 0 (E1).
  const lastActualCad = Number.isFinite(raw) && raw > 0 ? roundCents(raw) : 0;
  const forecastAvgCad = forecastAverageNext12Months(input.forecastMonthlyValues, input.now);
  const sizingBasisCad = Math.max(lastActualCad, forecastAvgCad);
  return {
    lastActualCad,
    forecastAvgCad,
    sizingBasisCad,
    size: sizeForBasis(sizingBasisCad, input.bounds),
    noSpendData: lastActualCad === 0 && forecastAvgCad === 0,
  };
}

/** New request: size on the first 12 months of the submitted forecast (no actuals yet). */
export function sizeNewRequest(input: {
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  now: Date;
  bounds: CentralCostSizeBounds;
}) {
  return sizeProject({ ...input, lastActualCad: 0 });
}

export function findRate(
  rates: readonly CentralCostRate[],
  providerGroup: CentralCostProviderGroup,
  size: CentralCostSize,
): number | null {
  const rate = rates.find((r) => r.providerGroup === providerGroup && r.size === size);
  return rate ? rate.monthlyCad : null;
}

/** Monthly and annualized (x 12) central cost for a provider group and size. */
export function centralCost(input: {
  providerGroup: CentralCostProviderGroup;
  size: CentralCostSize;
  rateCard: Pick<CentralCostRateCardValues, 'rates'>;
}) {
  const monthlyCad = findRate(input.rateCard.rates, input.providerGroup, input.size) ?? 0;
  return { monthlyCad, annualCad: monthlyCad * 12 };
}

export type TcoBreakdown = {
  forecastSpendCad: number;
  centralCostCad: number;
  tcoCad: number;
};

/** FY TCO = forecast spend for the 12 FY months + monthly central cost x 12. */
export function fiscalYearTco(input: {
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  fiscalYearStart: number;
  monthlyCentralCostCad: number;
}): TcoBreakdown {
  const forecastSpendCad = roundCents(
    sumMonths(input.forecastMonthlyValues, fiscalYearMonthList(input.fiscalYearStart)),
  );
  const centralCostCad = input.monthlyCentralCostCad * 12;
  return { forecastSpendCad, centralCostCad, tcoCad: roundCents(forecastSpendCad + centralCostCad) };
}

/** 12-month TCO estimate for a new request: sum of 12 forecast months + monthly central cost x 12. */
export function twelveMonthTcoEstimate(input: {
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  now: Date;
  monthlyCentralCostCad: number;
}): TcoBreakdown {
  const forecastSpendCad = forecastTotalNext12Months(input.forecastMonthlyValues, input.now);
  const centralCostCad = input.monthlyCentralCostCad * 12;
  return { forecastSpendCad, centralCostCad, tcoCad: roundCents(forecastSpendCad + centralCostCad) };
}

/** Complete fiscal-year months before the month that contains `now`; empty for a future fiscal year. */
export function elapsedFiscalYearMonths(fiscalYearStart: number, now: Date) {
  const current = monthIndex(now.getFullYear(), now.getMonth() + 1);
  return fiscalYearMonthList(fiscalYearStart).filter((m) => monthIndex(m.year, m.month) < current);
}

/** Within this percent of target, either way, a project is NEAR (orange). */
export const TARGET_TOLERANCE_PERCENT = 10;

/** UNDER (green): more than 10% under target. NEAR (orange): within 10%. OVER (red): more than 10% over. */
export type TargetStatus = 'UNDER' | 'NEAR' | 'OVER';

export const TARGET_STATUS_LABELS: Record<TargetStatus, string> = {
  UNDER: 'Under',
  NEAR: 'Near target',
  OVER: 'Over',
};

/** Percent over (+) or under (-) target, to one decimal so the status always agrees with the number shown. */
export function compareToTarget(totalCad: number, targetCad: number): { percent: number; status: TargetStatus } {
  const percent = Math.round(((totalCad - targetCad) / targetCad) * 1000) / 10;
  if (percent > TARGET_TOLERANCE_PERCENT) return { percent, status: 'OVER' };
  if (percent < -TARGET_TOLERANCE_PERCENT) return { percent, status: 'UNDER' };
  return { percent, status: 'NEAR' };
}

export type FiscalYearToDate = {
  /** Complete months the project existed in, and how many of them have an actual. */
  monthsElapsed: number;
  monthsWithActual: number;
  /** Actual usage + central cost for the months with an actual. Null when there are none. */
  totalCad: number | null;
  /** Forecast usage + central cost for the same months. Null when nothing was forecast for them. */
  targetCad: number | null;
  percent: number | null;
  status: TargetStatus | null;
};

/**
 * Total cost for the fiscal year to date against its target. Both sides cover
 * only months that have an actual, so a missing month never looks like savings.
 */
export function fiscalYearToDate(input: {
  months: { year: number; month: number }[];
  actuals: readonly ForecastMonth[];
  forecastMonthlyValues: readonly ForecastMonth[] | null | undefined;
  monthlyCentralCostCad: number;
}): FiscalYearToDate {
  const actualByMonth = amountsByMonth(input.actuals);
  const covered = input.months.filter((m) => actualByMonth.has(monthIndex(m.year, m.month)));
  const base = { monthsElapsed: input.months.length, monthsWithActual: covered.length };
  if (covered.length === 0) return { ...base, totalCad: null, targetCad: null, percent: null, status: null };

  const centralCad = input.monthlyCentralCostCad * covered.length;
  const totalCad = roundCents(sumMonths(input.actuals, covered) + centralCad);
  const forecastCad = sumMonths(input.forecastMonthlyValues, covered);
  if (forecastCad <= 0) return { ...base, totalCad, targetCad: null, percent: null, status: null };

  const targetCad = roundCents(forecastCad + centralCad);
  return { ...base, totalCad, targetCad, ...compareToTarget(totalCad, targetCad) };
}

/** Central cost + actual usage for the latest complete month. Null when that month has no actual. */
export function monthlyTotalCost(input: {
  months: { year: number; month: number }[];
  actuals: readonly ForecastMonth[];
  monthlyCentralCostCad: number;
}) {
  const latest = input.months.at(-1);
  if (!latest) return null;
  const actual = amountsByMonth(input.actuals).get(monthIndex(latest.year, latest.month));
  if (actual === undefined) return null;
  return { ...latest, totalCad: roundCents(actual + input.monthlyCentralCostCad) };
}

/** Fiscal year to date for each provider group and overall, over the projects that have a target. */
export function summarizeToDate(
  rows: readonly { providerGroup: CentralCostProviderGroup; toDate: FiscalYearToDate | null }[],
) {
  return (['AWS', 'AZURE', 'ALL'] as const).map((group) => {
    const inGroup = rows.filter((row) => group === 'ALL' || row.providerGroup === group);
    const compared = inGroup.filter((row) => row.toDate?.status);
    const totalCad = roundCents(compared.reduce((sum, row) => sum + (row.toDate?.totalCad ?? 0), 0));
    const targetCad = roundCents(compared.reduce((sum, row) => sum + (row.toDate?.targetCad ?? 0), 0));
    const comparison = targetCad > 0 ? compareToTarget(totalCad, targetCad) : { percent: null, status: null };
    return { group, projectCount: inGroup.length, comparedCount: compared.length, totalCad, targetCad, ...comparison };
  });
}

export function formatVariancePercent(percent: number) {
  return `${percent > 0 ? '+' : ''}${percent}%`;
}

/**
 * Unallocated = annual central cost - recovered by registry projects - recovered outside the registry.
 * Negative means the rates recover more than the central cost (over-recovery).
 */
export function unallocatedCentralCost(input: {
  annualCentralCostCad: number;
  recoveredOutsideRegistryCad: number;
  registryAnnualCad: number;
}) {
  const amountCad = roundCents(
    input.annualCentralCostCad - input.recoveredOutsideRegistryCad - input.registryAnnualCad,
  );
  return { amountCad, isOverRecovery: amountCad < 0 };
}

export function unallocatedLabel(amountCad: number) {
  return amountCad < 0 ? `Over-recovery of ${formatCad(-amountCad)}` : `Unallocated ${formatCad(amountCad)}`;
}

export type SummaryRowInput = {
  providerGroup: CentralCostProviderGroup;
  size: CentralCostSize | null;
  monthlyCentralCostCad: number | null;
};

export type CentralCostSummaryRow = {
  providerGroup: CentralCostProviderGroup;
  size: CentralCostSize;
  projectCount: number;
  monthlyCad: number;
  annualCad: number;
};

/** Counts and subtotals by provider group and size (every combination, zeros included). */
export function summarizeByProviderAndSize(rows: readonly SummaryRowInput[]) {
  const summary: CentralCostSummaryRow[] = [];
  for (const providerGroup of CENTRAL_COST_PROVIDER_GROUPS) {
    for (const size of CENTRAL_COST_SIZES) {
      const matching = rows.filter((r) => r.providerGroup === providerGroup && r.size === size);
      const monthlyCad = matching.reduce((sum, r) => sum + (r.monthlyCentralCostCad ?? 0), 0);
      summary.push({ providerGroup, size, projectCount: matching.length, monthlyCad, annualCad: monthlyCad * 12 });
    }
  }
  const totalMonthlyCad = summary.reduce((sum, r) => sum + r.monthlyCad, 0);
  return {
    rows: summary,
    // Every row given, including projects with no size yet (no rate card).
    totalProjects: rows.length,
    totalMonthlyCad,
    totalAnnualCad: totalMonthlyCad * 12,
  };
}

export type StoredSizeDecision = {
  size: CentralCostSize;
  source: Exclude<CentralCostSizeSource, 'ESTIMATED'>;
  computedSize: CentralCostSize;
  overrideReason: string | null;
};

/**
 * A sizing run keeps an existing override (E11): only `computedSize` follows the
 * new calculation until an admin removes the override.
 */
export function decideSizeAfterRun(
  previous: StoredSizeDecision | null | undefined,
  computedSize: CentralCostSize,
): StoredSizeDecision {
  if (previous?.source === 'OVERRIDE') {
    return { size: previous.size, source: 'OVERRIDE', computedSize, overrideReason: previous.overrideReason };
  }
  return { size: computedSize, source: 'SIZING_RUN', computedSize, overrideReason: null };
}

/** Override keeps the calculated size visible next to the admin's size (2.3). */
export function decideSizeOverride(
  computedSize: CentralCostSize,
  overrideSize: CentralCostSize,
  reason: string,
): StoredSizeDecision {
  return { size: overrideSize, source: 'OVERRIDE', computedSize, overrideReason: reason.trim() };
}

/** Removing an override returns the project to its calculated size. */
export function decideOverrideRemoval(previous: StoredSizeDecision): StoredSizeDecision {
  return {
    size: previous.computedSize,
    source: 'SIZING_RUN',
    computedSize: previous.computedSize,
    overrideReason: null,
  };
}

/** Bounds must increase and every provider group needs a non-negative rate for every size. */
export function validateRateCardValues(values: Omit<CentralCostRateCardValues, 'fiscalYearStart'>) {
  const issues: string[] = [];
  const { lowerBoundM, lowerBoundL, lowerBoundXL } = values;
  if (!(lowerBoundM > 0 && lowerBoundM < lowerBoundL && lowerBoundL < lowerBoundXL)) {
    issues.push('Size bounds must increase: 0 < M < L < XL.');
  }
  if (values.annualCentralCostCad < 0) issues.push('Annual central cost cannot be negative.');
  if (values.recoveredOutsideRegistryCad < 0) issues.push('Amount recovered outside the registry cannot be negative.');
  for (const providerGroup of CENTRAL_COST_PROVIDER_GROUPS) {
    for (const size of CENTRAL_COST_SIZES) {
      const matches = values.rates.filter((r) => r.providerGroup === providerGroup && r.size === size);
      if (matches.length !== 1) {
        issues.push(`Exactly one ${PROVIDER_GROUP_LABELS[providerGroup]} ${size} rate is required.`);
      } else if (Number.isNaN(matches[0].monthlyCad) || matches[0].monthlyCad < 0) {
        issues.push(`${PROVIDER_GROUP_LABELS[providerGroup]} ${size} rate cannot be negative.`);
      }
    }
  }
  return issues;
}

/** Whole-dollar CAD for showback figures, e.g. "$4,000". Cents only when present. */
export function formatCad(amount: number | null | undefined) {
  if (amount == null || !Number.isFinite(amount)) return '—';
  const hasCents = Math.round(amount * 100) % 100 !== 0;
  return new Intl.NumberFormat('en-CA', {
    style: 'currency',
    currency: 'CAD',
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatMonthLabel(year: number, month: number) {
  return new Date(year, month - 1, 1).toLocaleDateString('en-CA', { month: 'short', year: 'numeric' });
}

export type CentralCostFilters = {
  provider: 'ALL' | CentralCostProviderGroup;
  size: 'ALL' | CentralCostSize;
  source: 'ALL' | CentralCostSizeSource;
};

export const DEFAULT_CENTRAL_COST_FILTERS: CentralCostFilters = { provider: 'ALL', size: 'ALL', source: 'ALL' };

/** Central view filters: provider group, size and size source. */
export function filterCentralCostRows<
  T extends { providerGroup: CentralCostProviderGroup; size: CentralCostSize | null; source: CentralCostSizeSource },
>(rows: readonly T[], filters: CentralCostFilters): T[] {
  return rows.filter(
    (row) =>
      (filters.provider === 'ALL' || row.providerGroup === filters.provider) &&
      (filters.size === 'ALL' || row.size === filters.size) &&
      (filters.source === 'ALL' || row.source === filters.source),
  );
}

export function describeCentralCostFilters(filters: CentralCostFilters) {
  const provider = filters.provider === 'ALL' ? 'All providers' : PROVIDER_GROUP_LABELS[filters.provider];
  const size = filters.size === 'ALL' ? 'all sizes' : `size ${filters.size}`;
  const source = filters.source === 'ALL' ? 'all size sources' : SIZE_SOURCE_LABELS[filters.source].toLowerCase();
  return `${provider}, ${size}, ${source}`;
}

/**
 * What changed from one rate card version to the next, in reading order, e.g.
 * "AWS L: $4,000 → $4,200". An empty list means nothing changed.
 */
export function describeRateCardChanges(
  previous: Omit<CentralCostRateCardValues, 'fiscalYearStart'>,
  next: Omit<CentralCostRateCardValues, 'fiscalYearStart'>,
) {
  const changes: string[] = [];
  const compare = (label: string, before: number | null, after: number | null) => {
    if (before !== after) changes.push(`${label}: ${formatCad(before)} → ${formatCad(after)}`);
  };
  compare('Annual central cost', previous.annualCentralCostCad, next.annualCentralCostCad);
  compare('Recovered outside the registry', previous.recoveredOutsideRegistryCad, next.recoveredOutsideRegistryCad);
  compare('M from', previous.lowerBoundM, next.lowerBoundM);
  compare('L from', previous.lowerBoundL, next.lowerBoundL);
  compare('XL from', previous.lowerBoundXL, next.lowerBoundXL);
  for (const providerGroup of CENTRAL_COST_PROVIDER_GROUPS) {
    for (const size of CENTRAL_COST_SIZES) {
      compare(
        `${PROVIDER_GROUP_LABELS[providerGroup]} ${size}`,
        findRate(previous.rates, providerGroup, size),
        findRate(next.rates, providerGroup, size),
      );
    }
  }
  return changes;
}

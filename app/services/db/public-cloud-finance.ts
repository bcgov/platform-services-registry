import {
  buildIngestionFreshness,
  calculateVariance,
  countMissingRequiredHorizonMonths,
  currentCalendarMonth,
  currentFiscalYearBounds,
  financePeriodMonths,
  fiscalYearMonths,
  hasForecastValuesForRequiredHorizon,
  isCurrentCalendarMonth,
  isLowForecastCoverage,
  lastCompleteMonth,
  monthlyChartActual,
  monthsThrough,
  likeForLikeMonths,
  monthKey,
  productExistedDuringMonth,
  sumForecastForFiscalYear,
  sumForecastForInScopeMonths,
  summarizeYtdActuals,
  yearOverYearChange,
} from '@/components/public-cloud/finance/finance-measure-utils';
import { type MonthlyValue } from '@/components/public-cloud/forecast/forecast-grid-utils';
import { financeProviders, type FinanceProviderFilter } from '@/constants/public-cloud';
import prisma from '@/core/prisma';
import { FinanceIngestionStatus, Prisma, Provider, ProjectStatus } from '@/prisma/client';
import {
  activeActualSpendWhere,
  unresolvedUnmatchedWhere,
  unreviewedSpendFlagWhere,
} from '@/services/public-cloud-finance/active-spend';
import { resolveBillingAccountIdentifiers } from '@/services/public-cloud-finance/billing-account-links';
import { FINANCE_ANOMALY_THRESHOLDS, SPEND_FLAG_RULE_LABELS } from '@/services/public-cloud-finance/constants';
import { evaluateSpendFlagsForPeriodAndLater } from '@/services/public-cloud-finance/ingest/evaluate-flags';
import { IngestAlreadyRunningError } from '@/services/public-cloud-finance/ingest/ingest-errors';
import { acquireIngestLock, releaseIngestLock } from '@/services/public-cloud-finance/ingest/ingest-lock';
import { loadProductBillingStartByPlate } from '@/services/public-cloud-finance/product-billing-start';
import { settleAll } from '@/services/public-cloud-finance/settle-all';

export type ProviderFilter = FinanceProviderFilter;

function providerWhere(provider: ProviderFilter) {
  if (provider === 'ALL') return { provider: { in: [...financeProviders] } };
  return { provider };
}

type SnapshotProduct = {
  licencePlate: string;
  name: string;
  provider: Provider;
  status: ProjectStatus;
  organization: { code: string; name: string };
};

function accumulateProductForecastTotals(
  products: SnapshotProduct[],
  forecastByPlate: Map<string, MonthlyValue[]>,
  fyStartYear: number,
  ytdMonths: Array<{ year: number; month: number }>,
  actualByPlateMonth: Map<string, number>,
  billingStartedByPlate: Map<string, Date>,
) {
  let fullYearForecast = 0;
  let fytdForecast = 0;
  let productsWithForecast = 0;
  let productsWithCompleteCoverage = 0;
  let excludedFromForecastTotals = 0;
  const productActualYtd = new Map<string, number>();

  for (const product of products) {
    const forecast = forecastByPlate.get(product.licencePlate);
    if (!forecast) {
      excludedFromForecastTotals += 1;
    } else {
      productsWithForecast += 1;
      fullYearForecast += sumForecastForFiscalYear(forecast, fyStartYear);
      fytdForecast += sumForecastForInScopeMonths(
        forecast,
        ytdMonths,
        billingStartedByPlate.get(product.licencePlate),
        { prorateCurrent: true },
      );
      if (hasForecastValuesForRequiredHorizon(forecast)) productsWithCompleteCoverage += 1;
    }

    let ytd = 0;
    for (const m of ytdMonths) {
      ytd += actualByPlateMonth.get(`${product.licencePlate}:${monthKey(m.year, m.month)}`) ?? 0;
    }
    productActualYtd.set(product.licencePlate, ytd);
  }

  return {
    fullYearForecast,
    fytdForecast,
    productsWithForecast,
    productsWithCompleteCoverage,
    excludedFromForecastTotals,
    productActualYtd,
  };
}

function buildMonthlyChart(options: {
  fyMonths: Array<{ year: number; month: number }>;
  products: SnapshotProduct[];
  forecastByPlate: Map<string, MonthlyValue[]>;
  actualByPlateMonth: Map<string, number>;
  billingStartedByPlate: Map<string, Date>;
  complete: { year: number; month: number };
  completeMonthKeys: Set<string>;
}) {
  const {
    fyMonths,
    products,
    forecastByPlate,
    actualByPlateMonth,
    billingStartedByPlate,
    complete,
    completeMonthKeys,
  } = options;

  const forecastByPlateMonth = new Map<string, number>();
  for (const product of products) {
    const values = forecastByPlate.get(product.licencePlate);
    if (!values) continue;
    for (const value of values) {
      forecastByPlateMonth.set(`${product.licencePlate}:${monthKey(value.year, value.month)}`, value.amount);
    }
  }

  return fyMonths.map((m) => {
    const keySuffix = monthKey(m.year, m.month);
    const hasCompleteActual = completeMonthKeys.has(keySuffix);
    const forecastTotal = products.reduce((sum, product) => {
      const startedAt = billingStartedByPlate.get(product.licencePlate);
      if (startedAt && !productExistedDuringMonth(startedAt, m.year, m.month)) return sum;
      return sum + (forecastByPlateMonth.get(`${product.licencePlate}:${keySuffix}`) ?? 0);
    }, 0);
    const actualTotal = products.reduce(
      (sum, product) => sum + (actualByPlateMonth.get(`${product.licencePlate}:${keySuffix}`) ?? 0),
      0,
    );

    return {
      year: m.year,
      month: m.month,
      label: new Date(m.year, m.month - 1, 1).toLocaleString('en-CA', { month: 'short' }),
      hasCompleteActual,
      actual: monthlyChartActual({
        year: m.year,
        month: m.month,
        actualTotal,
        hasCompleteActual,
        hasRollup: products.some((product) => actualByPlateMonth.has(`${product.licencePlate}:${keySuffix}`)),
      }),
      forecast: forecastTotal,
      isElapsed: m.year < complete.year || (m.year === complete.year && m.month <= complete.month),
      isCurrentPartial: isCurrentCalendarMonth(m.year, m.month),
    };
  });
}

export async function getDataFreshness() {
  const providers = financeProviders;
  return Promise.all(
    providers.map(async (provider) => {
      const [latest, lastSuccess] = await Promise.all([
        prisma.ingestionRun.findFirst({
          where: { provider },
          orderBy: { startedAt: 'desc' },
          select: { status: true, completedAt: true, errorMessage: true },
        }),
        prisma.ingestionRun.findFirst({
          where: { provider, status: FinanceIngestionStatus.SUCCESS },
          orderBy: { completedAt: 'desc' },
          select: { completedAt: true },
        }),
      ]);
      return buildIngestionFreshness(provider, latest, lastSuccess?.completedAt ?? null);
    }),
  );
}

export async function getFinanceSnapshot(provider: ProviderFilter = 'ALL') {
  const fy = currentFiscalYearBounds();
  const complete = lastCompleteMonth();
  const through = currentCalendarMonth();
  // Include ACTIVE and INACTIVE so archived products keep historical FY actuals/forecasts.
  const products = await prisma.publicCloudProduct.findMany({
    where: { ...providerWhere(provider) },
    select: {
      licencePlate: true,
      name: true,
      provider: true,
      status: true,
      organization: { select: { code: true, name: true } },
    },
    orderBy: { name: 'asc' },
  });
  const plates = products.map((p) => p.licencePlate);

  const forecasts = await prisma.cloudCostForecast.findMany({
    where: { licencePlate: { in: plates } },
    select: { licencePlate: true, monthlyValues: true },
  });
  const forecastByPlate = new Map(forecasts.map((f) => [f.licencePlate, f.monthlyValues as MonthlyValue[]]));

  const fyMonths = fiscalYearMonths(fy.startYear);
  const ytdMonths = monthsThrough(fyMonths, through);
  const closedYtdMonths = ytdMonths.filter((month) => !isCurrentCalendarMonth(month.year, month.month));

  const rollups = await prisma.monthlyProductSpendRollup.findMany({
    where: {
      licencePlate: { in: plates },
      OR: fyMonths.map((m) => ({ year: m.year, month: m.month })),
      ...providerWhere(provider),
    },
  });

  const actualByPlateMonth = new Map<string, number>();
  for (const row of rollups) {
    const key = `${row.licencePlate}:${monthKey(row.year, row.month)}`;
    actualByPlateMonth.set(key, (actualByPlateMonth.get(key) ?? 0) + row.amountCad);
  }
  const billingStartedByPlate = await loadProductBillingStartByPlate(plates);
  const { expectedMonths: expectedYtdMonths, completeMonths: completeYtdMonths } = likeForLikeMonths(
    closedYtdMonths,
    products,
    billingStartedByPlate,
    rollups,
  );
  const completeMonthKeys = new Set(completeYtdMonths.map((month) => monthKey(month.year, month.month)));
  const { fytdActual } = summarizeYtdActuals(ytdMonths, rollups);
  const presentMonths = completeYtdMonths.length;
  const expectedMonths = expectedYtdMonths.length;

  const serviceLines =
    ytdMonths.length === 0
      ? []
      : await prisma.actualSpend.groupBy({
          by: ['serviceLine'],
          where: {
            AND: [
              activeActualSpendWhere,
              { licencePlate: { in: plates } },
              { OR: ytdMonths.map((m) => ({ year: m.year, month: m.month })) },
              providerWhere(provider),
            ],
          },
          _sum: { amountCad: true },
          orderBy: { _sum: { amountCad: 'desc' } },
          take: 5,
        });

  const { fullYearForecast, fytdForecast, productsWithForecast, excludedFromForecastTotals } =
    accumulateProductForecastTotals(
      products,
      forecastByPlate,
      fy.startYear,
      ytdMonths,
      actualByPlateMonth,
      billingStartedByPlate,
    );

  const activeProducts = products.filter((product) => product.status === ProjectStatus.ACTIVE);
  const activeComplete = activeProducts.filter((product) => {
    const forecast = forecastByPlate.get(product.licencePlate);
    return forecast ? hasForecastValuesForRequiredHorizon(forecast) : false;
  }).length;
  const coveragePercent =
    activeProducts.length === 0 ? 0 : Math.round((activeComplete / activeProducts.length) * 1000) / 10;
  const lowCoverage = isLowForecastCoverage(coveragePercent);
  const actualsIncomplete = presentMonths < expectedMonths;
  const fytdVariance = lowCoverage || actualsIncomplete ? null : calculateVariance(fytdActual, fytdForecast);

  const monthlyChart = buildMonthlyChart({
    fyMonths,
    products,
    forecastByPlate,
    actualByPlateMonth,
    billingStartedByPlate,
    complete,
    completeMonthKeys,
  });

  const topProducts = [...products]
    .map((p) => ({
      licencePlate: p.licencePlate,
      name: p.name,
      provider: p.provider,
      status: p.status,
      organizationName: p.organization.name,
      amountCad: ytdMonths
        .filter((month) => {
          const startedAt = billingStartedByPlate.get(p.licencePlate);
          return startedAt ? productExistedDuringMonth(startedAt, month.year, month.month) : false;
        })
        .reduce(
          (sum, month) => sum + (actualByPlateMonth.get(`${p.licencePlate}:${monthKey(month.year, month.month)}`) ?? 0),
          0,
        ),
    }))
    .sort((a, b) => b.amountCad - a.amountCad)
    .slice(0, 5);

  const topServiceLines = serviceLines.map((s) => ({
    serviceLine: s.serviceLine,
    amountCad: s._sum.amountCad ?? 0,
  }));

  const [anomaliesAwaitingReview, unmatchedThisMonth, productsMissingForecast] = await Promise.all([
    prisma.spendFlag.count({
      where: { AND: [unreviewedSpendFlagWhere, providerWhere(provider)] },
    }),
    prisma.unmatchedBillingLine.count({
      where: {
        year: through.year,
        month: through.month,
        AND: [unresolvedUnmatchedWhere],
        ...providerWhere(provider),
      },
    }),
    Promise.resolve(activeProducts.filter((product) => !forecastByPlate.has(product.licencePlate)).length),
  ]);

  const freshness = await getDataFreshness();

  return {
    fiscalYearLabel: fy.label,
    fytdActual,
    actualsCoverage: { presentMonths, expectedMonths, elapsedMonths: ytdMonths.length },
    fytdForecast,
    /** FYTD actual vs FYTD forecast (same months through today, including MTD). */
    fytdVariance,
    /** Alias of fytdVariance for export consumers. */
    variance: fytdVariance,
    fullYearForecast,
    lowCoverage,
    coverage: {
      percent: coveragePercent,
      completeCount: activeComplete,
      productCount: activeProducts.length,
      withForecastCount: productsWithForecast,
      excludedFromForecastTotals,
    },
    monthlyChart,
    topProducts,
    topServiceLines,
    counts: {
      anomaliesAwaitingReview,
      productsMissingForecast,
      unmatchedThisMonth,
    },
    freshness,
    lastCompleteMonth: complete,
  };
}

type RankingProduct = {
  licencePlate: string;
  name: string;
  provider: Provider;
  status: ProjectStatus;
  organization: { name: string };
};

type RankingRollup = { licencePlate: string; year: number; month: number; amountCad: number };

function rankingMonthWindow(period?: 'ytd' | 'full-fy') {
  const fy = currentFiscalYearBounds();
  return { fiscalYearLabel: fy.label, months: financePeriodMonths(period ?? 'ytd') };
}

async function findRollupsForMonths(
  plates: string[],
  months: Array<{ year: number; month: number }>,
  provider: ProviderFilter,
) {
  if (months.length === 0) return [];
  return prisma.monthlyProductSpendRollup.findMany({
    where: {
      licencePlate: { in: plates },
      OR: months.map((m) => ({ year: m.year, month: m.month })),
      ...providerWhere(provider),
    },
  });
}

function sumRollupsByPlate(
  rows: RankingRollup[],
  billingStartedByPlate: Map<string, Date>,
  allowedMonthKeys?: Set<string>,
) {
  const amountByPlate = new Map<string, number>();
  for (const row of rows) {
    if (allowedMonthKeys && !allowedMonthKeys.has(monthKey(row.year, row.month))) continue;
    const startedAt = billingStartedByPlate.get(row.licencePlate);
    if (startedAt && !productExistedDuringMonth(startedAt, row.year, row.month)) continue;
    amountByPlate.set(row.licencePlate, (amountByPlate.get(row.licencePlate) ?? 0) + row.amountCad);
  }
  return amountByPlate;
}

function rankProducts(
  products: RankingProduct[],
  amountByPlate: Map<string, number>,
  priorByPlate: Map<string, number>,
  limit: number,
) {
  const productTotal = [...amountByPlate.values()].reduce((sum, amount) => sum + amount, 0);
  return {
    productTotal,
    products: products
      .map((product) => {
        const amountCad = amountByPlate.get(product.licencePlate) ?? 0;
        return {
          licencePlate: product.licencePlate,
          name: product.name,
          provider: product.provider,
          status: product.status,
          organizationName: product.organization.name,
          amountCad,
          shareOfTotal: productTotal > 0 ? amountCad / productTotal : 0,
          yoyChangePercent: yearOverYearChange(amountCad, priorByPlate.get(product.licencePlate) ?? null),
        };
      })
      .sort((left, right) => right.amountCad - left.amountCad)
      .slice(0, limit)
      .map((row, index) => ({ rank: index + 1, ...row })),
  };
}

async function findServiceLineGroups(
  plates: string[],
  months: Array<{ year: number; month: number }>,
  provider: ProviderFilter,
) {
  if (months.length === 0) return [];
  return prisma.actualSpend.groupBy({
    by: ['serviceLine'],
    where: {
      AND: [
        activeActualSpendWhere,
        { licencePlate: { in: plates } },
        { OR: months.map((m) => ({ year: m.year, month: m.month })) },
        providerWhere(provider),
      ],
    },
    _sum: { amountCad: true },
    orderBy: { _sum: { amountCad: 'desc' } },
  });
}

function rankServiceLines(
  serviceGroups: Array<{ serviceLine: string; _sum: { amountCad: number | null } }>,
  priorService: Map<string, number>,
  limit: number,
) {
  const serviceTotal = serviceGroups.reduce((sum, group) => sum + (group._sum.amountCad ?? 0), 0);
  return serviceGroups.slice(0, limit).map((group, index) => {
    const amountCad = group._sum.amountCad ?? 0;
    return {
      rank: index + 1,
      serviceLine: group.serviceLine,
      amountCad,
      shareOfTotal: serviceTotal > 0 ? amountCad / serviceTotal : 0,
      yoyChangePercent: yearOverYearChange(amountCad, priorService.get(group.serviceLine) ?? null),
    };
  });
}

export async function getFinanceRankings(options: {
  provider?: ProviderFilter;
  organizationId?: string;
  period?: 'ytd' | 'full-fy';
  limit?: number;
}) {
  const provider = options.provider ?? 'ALL';
  const limit = options.limit ?? 10;
  const { fiscalYearLabel, months } = rankingMonthWindow(options.period);

  // Include ACTIVE and INACTIVE so archived products remain in historical rankings/totals.
  const products = await prisma.publicCloudProduct.findMany({
    where: {
      ...providerWhere(provider),
      ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    },
    select: {
      licencePlate: true,
      name: true,
      provider: true,
      status: true,
      organization: { select: { id: true, code: true, name: true } },
    },
  });
  const plates = products.map((product) => product.licencePlate);

  const rollups = await findRollupsForMonths(plates, months, provider);
  const billingStartedByPlate = await loadProductBillingStartByPlate(plates);
  const priorYearMonths = months.map((month) => ({ year: month.year - 1, month: month.month }));
  const priorRollups = await findRollupsForMonths(plates, priorYearMonths, provider);
  const amountByPlate = sumRollupsByPlate(rollups, billingStartedByPlate);
  const priorByPlate = sumRollupsByPlate(priorRollups, billingStartedByPlate);
  const { productTotal, products: productRows } = rankProducts(products, amountByPlate, priorByPlate, limit);

  const serviceGroups = await findServiceLineGroups(plates, months, provider);
  const priorServiceGroups = await findServiceLineGroups(plates, priorYearMonths, provider);
  const priorService = new Map(priorServiceGroups.map((group) => [group.serviceLine, group._sum.amountCad ?? 0]));

  return {
    fiscalYearLabel,
    period: options.period ?? 'ytd',
    filteredTotalCad: productTotal,
    products: productRows,
    serviceLines: rankServiceLines(serviceGroups, priorService, limit),
  };
}

export async function getForecastCoverageChaseList() {
  // Chase list is ACTIVE-only: do not remind owners of archived products.
  const products = await prisma.publicCloudProduct.findMany({
    where: { status: ProjectStatus.ACTIVE, ...providerWhere('ALL') },
    select: {
      licencePlate: true,
      name: true,
      provider: true,
      projectOwner: { select: { firstName: true, lastName: true, email: true } },
      organization: { select: { name: true, code: true } },
    },
    orderBy: { name: 'asc' },
  });
  const forecasts = await prisma.cloudCostForecast.findMany({
    where: { licencePlate: { in: products.map((p) => p.licencePlate) } },
  });
  const byPlate = new Map(forecasts.map((f) => [f.licencePlate, f.monthlyValues as MonthlyValue[]]));

  return products.map((product) => {
    const values = byPlate.get(product.licencePlate);
    let coverageState: 'complete' | 'incomplete' | 'missing' = 'missing';
    let monthsMissing = 24;
    if (values) {
      monthsMissing = countMissingRequiredHorizonMonths(values);
      coverageState = monthsMissing === 0 ? 'complete' : 'incomplete';
    }
    return {
      licencePlate: product.licencePlate,
      name: product.name,
      provider: product.provider,
      organizationName: product.organization.name,
      projectOwnerName:
        `${product.projectOwner.firstName ?? ''} ${product.projectOwner.lastName ?? ''}`.trim() ||
        product.projectOwner.email,
      projectOwnerEmail: product.projectOwner.email,
      coverageState,
      monthsMissing,
      /** Reminder send is out of scope; column reserved for future action. */
      lastReminderSentAt: null as string | null,
    };
  });
}

export async function getAnomalyQueue(options?: { includeReviewed?: boolean }) {
  const flags = await prisma.spendFlag.findMany({
    where: {
      AND: [options?.includeReviewed ? {} : unreviewedSpendFlagWhere, providerWhere('ALL')],
    },
    orderBy: [{ raisedAt: 'desc' }],
  });
  const plates = [...new Set(flags.map((f) => f.licencePlate))];
  const products = await prisma.publicCloudProduct.findMany({
    where: { licencePlate: { in: plates } },
    select: { licencePlate: true, name: true },
  });
  const nameByPlate = new Map(products.map((p) => [p.licencePlate, p.name]));

  return {
    thresholds: FINANCE_ANOMALY_THRESHOLDS,
    ruleLabels: SPEND_FLAG_RULE_LABELS,
    flags: flags.map((flag) => ({
      id: flag.id,
      licencePlate: flag.licencePlate,
      productName: nameByPlate.get(flag.licencePlate) ?? flag.licencePlate,
      provider: flag.provider,
      serviceLine: flag.serviceLine,
      year: flag.year,
      month: flag.month,
      ruleId: flag.ruleId,
      ruleLabel: SPEND_FLAG_RULE_LABELS[flag.ruleId],
      currentAmountCad: flag.currentAmountCad,
      priorAmountCad: flag.priorAmountCad,
      raisedAt: flag.raisedAt.toISOString(),
      reviewedBy: flag.reviewedBy,
      reviewedAt: flag.reviewedAt?.toISOString() ?? null,
      reviewNote: flag.reviewNote,
    })),
  };
}

export async function reviewSpendFlag(id: string, reviewerIdir: string, reviewNote: string) {
  const updated = await prisma.spendFlag.updateMany({
    where: { AND: [{ id }, unreviewedSpendFlagWhere] },
    data: {
      reviewedBy: reviewerIdir,
      reviewedAt: new Date(),
      reviewNote,
    },
  });
  if (updated.count === 0) {
    throw new Error('Flag already reviewed or not found');
  }
  return prisma.spendFlag.findUniqueOrThrow({ where: { id } });
}

export async function getUnmatchedBilling(options?: { provider?: ProviderFilter; year?: number; month?: number }) {
  const current = currentCalendarMonth();
  const year = options?.year ?? current.year;
  const month = options?.month ?? current.month;
  const provider = options?.provider ?? 'ALL';

  const lines = await prisma.unmatchedBillingLine.findMany({
    where: {
      AND: [
        unresolvedUnmatchedWhere,
        {
          year,
          month,
          ...providerWhere(provider),
        },
      ],
    },
    orderBy: [{ amountCad: 'desc' }],
  });

  return {
    year,
    month,
    note: 'Lines that cannot be matched to a product via billingAccountLinks (or AWS_LZA awsAccounts / Azure azureSubscriptions fallback). Classic AWS is out of scope.',
    lines: lines.map((line) => ({
      id: line.id,
      provider: line.provider,
      accountIdentifier: line.accountIdentifier,
      serviceLine: line.serviceLine,
      amountCad: line.amountCad,
      resolvedTo: line.resolvedTo,
      resolvedAt: line.resolvedAt?.toISOString() ?? null,
      loadedAt: line.loadedAt.toISOString(),
    })),
  };
}

async function claimUnmatchedLine(id: string, licencePlate: string, alreadyResolvedTo?: string | null) {
  if (alreadyResolvedTo && alreadyResolvedTo !== licencePlate) {
    throw new Error('Unmatched line already resolved');
  }
  if (alreadyResolvedTo === licencePlate) return;

  const claimed = await prisma.unmatchedBillingLine.updateMany({
    where: { id, AND: [unresolvedUnmatchedWhere] },
    data: { resolvedTo: licencePlate, resolvedAt: new Date() },
  });
  if (claimed.count > 0) return;

  const current = await prisma.unmatchedBillingLine.findUnique({ where: { id } });
  if (!current) throw new Error('Unmatched line not found');
  if (current.resolvedTo && current.resolvedTo !== licencePlate) {
    throw new Error('Unmatched line already resolved');
  }
}

async function attachResolvedSpend(options: {
  unmatchedLineId: string;
  licencePlate: string;
  provider: Provider;
  serviceLine: string;
  year: number;
  month: number;
  amountCad: number;
  sourceCurrency: string;
  fxRate?: number | null;
  fxRateDate?: Date | null;
  ingestionRunId: string;
}) {
  const existing = await prisma.actualSpend.findFirst({
    where: {
      AND: [activeActualSpendWhere, { unmatchedLineId: options.unmatchedLineId }],
    },
    select: { id: true },
  });
  if (existing) return;

  await prisma.actualSpend.create({
    data: {
      licencePlate: options.licencePlate,
      provider: options.provider,
      serviceLine: options.serviceLine,
      year: options.year,
      month: options.month,
      amountCad: options.amountCad,
      sourceCurrency: options.sourceCurrency,
      fxRate: options.fxRate ?? undefined,
      fxRateDate: options.fxRateDate ?? undefined,
      ingestionRunId: options.ingestionRunId,
      unmatchedLineId: options.unmatchedLineId,
      supersededBy: null,
    },
  });
}

type UnmatchedLineRow = Awaited<ReturnType<typeof prisma.unmatchedBillingLine.findUniqueOrThrow>>;

/** Unresolved lines for the same provider/account (any month), plus the requested line. */
async function loadAccountLinesToResolve(line: UnmatchedLineRow) {
  const siblings = await prisma.unmatchedBillingLine.findMany({
    where: {
      AND: [
        unresolvedUnmatchedWhere,
        {
          provider: line.provider,
          accountIdentifier: { equals: line.accountIdentifier, mode: 'insensitive' },
        },
      ],
    },
  });
  const byId = new Map(siblings.map((row) => [row.id, row]));
  byId.set(line.id, line);
  return [...byId.values()];
}

function groupLinesByMonth(lines: UnmatchedLineRow[]) {
  const byMonth = new Map<string, { year: number; month: number; lines: UnmatchedLineRow[] }>();
  for (const row of lines) {
    const key = monthKey(row.year, row.month);
    const group = byMonth.get(key) ?? { year: row.year, month: row.month, lines: [] };
    group.lines.push(row);
    byMonth.set(key, group);
  }
  return [...byMonth.values()].sort((a, b) => a.year - b.year || a.month - b.month);
}

/** Take every month lock or none. Acquire is create-or-fail, so parallel attempts cannot deadlock. */
const RESOLVE_LOCK_ATTEMPTS = 3;

/** Fresh read of the requested line plus unresolved lines for its provider/account. */
async function loadAccountLinesUnderLock(line: UnmatchedLineRow, licencePlate: string) {
  const rows = await prisma.unmatchedBillingLine.findMany({
    where: {
      OR: [
        { id: line.id },
        {
          AND: [
            unresolvedUnmatchedWhere,
            {
              provider: line.provider,
              accountIdentifier: { equals: line.accountIdentifier, mode: 'insensitive' },
            },
          ],
        },
      ],
    },
  });
  return rows.filter((row) => !row.resolvedTo || row.resolvedTo === licencePlate);
}

/**
 * Lock every month holding lines for this account, then re-query the account
 * under those locks. An ingest that finished in between may have added lines
 * (possibly in new months); if a new month appears, release and retry.
 */
async function lockAccountLines(
  line: UnmatchedLineRow,
  licencePlate: string,
  attempt = 1,
): Promise<{ locks: Array<{ id: string }>; rows: UnmatchedLineRow[] }> {
  const lockedMonths = groupLinesByMonth(await loadAccountLinesToResolve(line));
  const lockedKeys = new Set(lockedMonths.map((month) => monthKey(month.year, month.month)));
  const locks = await acquireMonthLocks(line.provider, lockedMonths);

  let rows: UnmatchedLineRow[];
  try {
    rows = await loadAccountLinesUnderLock(line, licencePlate);
  } catch (error) {
    await settleAll(locks.map((lock) => releaseIngestLock(lock.id)));
    throw error;
  }
  const unlocked = rows.find((row) => !lockedKeys.has(monthKey(row.year, row.month)));
  if (!unlocked) return { locks, rows };

  await settleAll(locks.map((lock) => releaseIngestLock(lock.id)));
  if (attempt >= RESOLVE_LOCK_ATTEMPTS) {
    throw new IngestAlreadyRunningError(line.provider, unlocked.year, unlocked.month);
  }
  return lockAccountLines(line, licencePlate, attempt + 1);
}

async function acquireMonthLocks(provider: Provider, months: Array<{ year: number; month: number }>) {
  const results = await Promise.allSettled(months.map((month) => acquireIngestLock(provider, month)));
  const held = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) {
    await settleAll(held.map((lock) => releaseIngestLock(lock.id)));
    throw failure.reason;
  }
  return held;
}

async function refreshResolvedRollup(licencePlate: string, provider: Provider, year: number, month: number) {
  const group = await prisma.actualSpend.aggregate({
    where: {
      AND: [activeActualSpendWhere, { licencePlate, provider, year, month }],
    },
    _sum: { amountCad: true },
  });
  const amountCad = group._sum.amountCad ?? 0;
  await prisma.monthlyProductSpendRollup.upsert({
    where: { licencePlate_provider_year_month: { licencePlate, provider, year, month } },
    create: { licencePlate, provider, year, month, amountCad },
    update: { amountCad },
  });
}

/**
 * Attach an unmatched line to a product. Every other unresolved line for the same
 * provider/account (other service lines and months) is attached too, because only
 * the current and last complete months are re-ingested automatically.
 */
export async function resolveUnmatchedBillingLine(id: string, licencePlate: string) {
  const line = await prisma.unmatchedBillingLine.findUnique({ where: { id } });
  if (!line) throw new Error('Unmatched line not found');

  const product = await prisma.publicCloudProduct.findUnique({
    where: { licencePlate },
    select: {
      licencePlate: true,
      provider: true,
      billingAccountLinks: true,
      awsAccounts: true,
      azureSubscriptions: true,
    },
  });
  if (!product) throw new Error('Unknown project identifier');
  if (product.provider !== line.provider) {
    throw new Error('Project provider does not match the unmatched line');
  }
  if (line.resolvedTo && line.resolvedTo !== licencePlate) {
    throw new Error('Unmatched line already resolved');
  }

  const { locks, rows } = await lockAccountLines(line, licencePlate);
  try {
    if (!rows.some((row) => row.id === line.id)) {
      throw new Error('Unmatched line not found or already resolved');
    }
    const months = groupLinesByMonth(rows);

    const links = resolveBillingAccountIdentifiers(product);
    const alreadyLinked = links.some(
      (link) =>
        link.provider === line.provider &&
        link.accountIdentifier.toLowerCase() === line.accountIdentifier.toLowerCase(),
    );
    if (!alreadyLinked) {
      await prisma.publicCloudProduct.update({
        where: { licencePlate },
        data: {
          billingAccountLinks: [
            ...links,
            { provider: line.provider, accountIdentifier: line.accountIdentifier },
          ] as Prisma.InputJsonValue,
        },
      });
    }

    await settleAll(
      rows.map((row) =>
        attachResolvedSpend({
          unmatchedLineId: row.id,
          licencePlate,
          provider: row.provider,
          serviceLine: row.serviceLine,
          year: row.year,
          month: row.month,
          amountCad: row.amountCad,
          sourceCurrency: row.sourceCurrency,
          fxRate: row.fxRate,
          fxRateDate: row.fxRateDate,
          ingestionRunId: row.ingestionRunId,
        }),
      ),
    );
    await settleAll(months.map((group) => refreshResolvedRollup(licencePlate, line.provider, group.year, group.month)));
    await settleAll(rows.map((row) => claimUnmatchedLine(row.id, licencePlate, row.resolvedTo)));
    // Later months' baselines depend on these months, so re-check from the earliest one onward.
    await evaluateSpendFlagsForPeriodAndLater(months[0]);

    return prisma.unmatchedBillingLine.findUniqueOrThrow({ where: { id: line.id } });
  } finally {
    await settleAll(locks.map((lock) => releaseIngestLock(lock.id)));
  }
}

export async function getProductActuals(licencePlate: string) {
  const [rollups, billingStartedByPlate] = await Promise.all([
    prisma.monthlyProductSpendRollup.findMany({
      where: { licencePlate },
    }),
    loadProductBillingStartByPlate([licencePlate]),
  ]);
  const byMonth = new Map<string, number>();
  for (const row of rollups) {
    const key = monthKey(row.year, row.month);
    byMonth.set(key, (byMonth.get(key) ?? 0) + row.amountCad);
  }
  const months = [...byMonth.entries()].map(([key, amountCad]) => {
    const [year, month] = key.split('-').map(Number);
    return { year, month, amountCad };
  });
  const billingStartedAt = billingStartedByPlate.get(licencePlate)?.toISOString() ?? null;
  return { months, billingStartedAt };
}

export async function listVarianceNotes(licencePlate: string, year?: number, month?: number) {
  return prisma.varianceNote.findMany({
    where: {
      licencePlate,
      ...(year != null && month != null ? { year, month } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function createVarianceNote(input: {
  licencePlate: string;
  year: number;
  month: number;
  body: string;
  authorIdir: string;
  supersedesNoteId?: string;
}) {
  if (input.supersedesNoteId) {
    const prior = await prisma.varianceNote.findUnique({ where: { id: input.supersedesNoteId } });
    if (prior?.licencePlate !== input.licencePlate || prior?.year !== input.year || prior?.month !== input.month) {
      throw new Error('supersedesNoteId must refer to a note on the same product and month');
    }
  }

  return prisma.varianceNote.create({
    data: {
      licencePlate: input.licencePlate,
      year: input.year,
      month: input.month,
      body: input.body,
      authorIdir: input.authorIdir,
      supersedesNoteId: input.supersedesNoteId,
    },
  });
}

export { formatCadAmount } from '@/components/public-cloud/finance/finance-measure-utils';
export { SpendFlagRuleId } from '@/prisma/client';

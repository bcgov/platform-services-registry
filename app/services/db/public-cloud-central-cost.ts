import { randomUUID } from 'node:crypto';
import {
  centralCost,
  type CentralCostProviderGroup,
  type CentralCostRate,
  type CentralCostRateCardValues,
  type CentralCostSize,
  type CentralCostSizeSource,
  decideOverrideRemoval,
  decideSizeAfterRun,
  decideSizeOverride,
  elapsedFiscalYearMonths,
  type FiscalYearToDate,
  fiscalYearTco,
  fiscalYearToDate,
  type ForecastMonth,
  monthlyTotalCost,
  providerGroupFor,
  sizeProject,
  summarizeByProviderAndSize,
  summarizeToDate,
  type TcoBreakdown,
  unallocatedCentralCost,
  validateRateCardValues,
} from '@/components/public-cloud/central-cost/central-cost-rules';
import {
  filterMonthsProductExisted,
  lastCompleteMonth,
  productExistedDuringMonth,
} from '@/components/public-cloud/finance/finance-measure-utils';
import { formatFiscalYearLabel, getFiscalYearStartYear } from '@/components/public-cloud/forecast/forecast-grid-utils';
import { isFinanceProvider } from '@/constants/public-cloud';
import prisma from '@/core/prisma';
import {
  Prisma,
  ProjectStatus,
  Provider,
  type PublicCloudCentralCostRateCard,
  type PublicCloudProductCentralCostSize,
} from '@/prisma/client';
import { loadProductBillingStartByPlate } from '@/services/public-cloud-finance/product-billing-start';

/**
 * Public Cloud TCO showback (T-shirt sizes). Rate cards and project sizes are
 * append-only government records (FOIPPA): every write creates a new row with
 * its actor and timestamp, and nothing is updated or deleted.
 */

export class CentralCostError extends Error {
  constructor(
    message: string,
    readonly kind: 'conflict' | 'invalid' | 'not-found',
  ) {
    super(message);
    this.name = 'CentralCostError';
  }
}

/**
 * The unique (…, supersedesId) indexes allow one successor per record. A
 * duplicate key (or a transaction write conflict) means another write built on
 * the same version first.
 */
function isConcurrentWrite(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code);
}

async function appendOrConflict<T>(write: () => Promise<T>, message: string): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isConcurrentWrite(error)) throw new CentralCostError(message, 'conflict');
    throw error;
  }
}

/**
 * Append-only records, newest first, by following `supersedesId` back from the
 * record nothing supersedes. Timestamps are not used for order: a slow write
 * or another server's clock can give a successor an earlier `createdAt`.
 */
function newestFirst<T extends { id: string; supersedesId: string | null }>(rows: readonly T[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const superseded = new Set(rows.map((row) => row.supersedesId));
  const ordered: T[] = [];
  let row = rows.find((candidate) => !superseded.has(candidate.id));
  while (row) {
    ordered.push(row);
    row = row.supersedesId ? byId.get(row.supersedesId) : undefined;
  }
  return ordered;
}

export type RateCardInput = Omit<CentralCostRateCardValues, 'fiscalYearStart'> & {
  fiscalYearStart: number;
  /** Id of the version the editor started from; null when creating the first one. */
  supersedesId: string | null;
};

export type RateCardDto = CentralCostRateCardValues & {
  id: string;
  label: string;
  createdBy: string;
  createdAt: string;
  supersedesId: string | null;
};

function toRateCardDto(row: PublicCloudCentralCostRateCard): RateCardDto {
  return {
    id: row.id,
    fiscalYearStart: row.fiscalYearStart,
    label: formatFiscalYearLabel(row.fiscalYearStart),
    annualCentralCostCad: row.annualCentralCostCad,
    recoveredOutsideRegistryCad: row.recoveredOutsideRegistryCad,
    lowerBoundM: row.lowerBoundM,
    lowerBoundL: row.lowerBoundL,
    lowerBoundXL: row.lowerBoundXL,
    rates: row.rates.map((rate) => ({
      providerGroup: rate.providerGroup,
      size: rate.size,
      monthlyCad: rate.monthlyCad,
    })),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    supersedesId: row.supersedesId,
  };
}

/** The current rate card version for a fiscal year is the one nothing supersedes. */
export async function getCurrentRateCard(fiscalYearStart: number): Promise<RateCardDto | null> {
  return (await listRateCardHistory(fiscalYearStart))[0] ?? null;
}

export async function listRateCardHistory(fiscalYearStart: number): Promise<RateCardDto[]> {
  const rows = await prisma.publicCloudCentralCostRateCard.findMany({ where: { fiscalYearStart } });
  return newestFirst(rows).map(toRateCardDto);
}

/**
 * Save a new rate card version. Refuses (conflict) when someone else saved a
 * newer version since the editor loaded it, so no change is silently replaced.
 */
export async function createRateCardVersion(input: RateCardInput, actor: string) {
  const issues = validateRateCardValues(input);
  if (issues.length) throw new CentralCostError(issues.join(' '), 'invalid');

  const conflictMessage = `The ${formatFiscalYearLabel(
    input.fiscalYearStart,
  )} rate card changed since you opened it. Reload and try again.`;
  const current = await getCurrentRateCard(input.fiscalYearStart);
  if ((current?.id ?? null) !== (input.supersedesId ?? null)) {
    throw new CentralCostError(conflictMessage, 'conflict');
  }

  // The unique index refuses a second save built on the same version.
  const row = await appendOrConflict(
    () =>
      prisma.publicCloudCentralCostRateCard.create({
        data: {
          fiscalYearStart: input.fiscalYearStart,
          annualCentralCostCad: input.annualCentralCostCad,
          recoveredOutsideRegistryCad: input.recoveredOutsideRegistryCad,
          lowerBoundM: input.lowerBoundM,
          lowerBoundL: input.lowerBoundL,
          lowerBoundXL: input.lowerBoundXL,
          rates: input.rates.map((rate) => ({
            providerGroup: rate.providerGroup,
            size: rate.size,
            monthlyCad: rate.monthlyCad,
          })),
          createdBy: actor,
          supersedesId: current?.id ?? null,
        },
      }),
    conflictMessage,
  );
  return toRateCardDto(row);
}

type SizingInputs = {
  lastActualCad: number;
  lastActualYear: number | null;
  lastActualMonth: number | null;
  forecastMonthlyValues: ForecastMonth[];
};

/**
 * Last complete month actual (summed across the plate) and the stored forecast.
 * Classic AWS has no ingested actuals, so it always sizes on its forecast.
 */
async function loadSizingInputs(products: { licencePlate: string; provider: Provider }[], now: Date) {
  const plates = products.map((p) => p.licencePlate);
  const complete = lastCompleteMonth(now);
  const [rollups, forecasts] = await Promise.all([
    prisma.monthlyProductSpendRollup.findMany({
      where: { licencePlate: { in: plates }, year: complete.year, month: complete.month },
      select: { licencePlate: true, provider: true, amountCad: true },
    }),
    prisma.cloudCostForecast.findMany({
      where: { licencePlate: { in: plates } },
      select: { licencePlate: true, monthlyValues: true },
    }),
  ]);

  const actualByPlate = new Map<string, number>();
  for (const row of rollups) {
    if (!isFinanceProvider(row.provider)) continue;
    actualByPlate.set(row.licencePlate, (actualByPlate.get(row.licencePlate) ?? 0) + row.amountCad);
  }
  const forecastByPlate = new Map(forecasts.map((f) => [f.licencePlate, f.monthlyValues as ForecastMonth[]]));

  const inputs = new Map<string, SizingInputs>();
  for (const product of products) {
    const hasActual = isFinanceProvider(product.provider) && actualByPlate.has(product.licencePlate);
    inputs.set(product.licencePlate, {
      lastActualCad: hasActual ? actualByPlate.get(product.licencePlate) ?? 0 : 0,
      lastActualYear: hasActual ? complete.year : null,
      lastActualMonth: hasActual ? complete.month : null,
      forecastMonthlyValues: forecastByPlate.get(product.licencePlate) ?? [],
    });
  }
  return inputs;
}

async function latestSizeRows(fiscalYearStart: number, plates: string[]) {
  const rows = await prisma.publicCloudProductCentralCostSize.findMany({
    where: { fiscalYearStart, licencePlate: { in: plates } },
  });
  const superseded = new Set(rows.map((row) => row.supersedesId));
  return new Map(rows.filter((row) => !superseded.has(row.id)).map((row) => [row.licencePlate, row]));
}

/** Projects that existed by the end of the fiscal year (March), so a past year leaves out newer projects. */
async function filterProductsInFiscalYear<T extends { licencePlate: string }>(products: T[], fiscalYearStart: number) {
  const billingStartByPlate = await loadProductBillingStartByPlate(products.map((p) => p.licencePlate));
  return {
    billingStartByPlate,
    products: products.filter((product) => {
      const start = billingStartByPlate.get(product.licencePlate);
      return !start || productExistedDuringMonth(start, fiscalYearStart + 1, 3);
    }),
  };
}

async function requireRateCard(fiscalYearStart: number) {
  const rateCard = await getCurrentRateCard(fiscalYearStart);
  if (!rateCard) {
    throw new CentralCostError(
      `No rate card for ${formatFiscalYearLabel(fiscalYearStart)}. Create one before sizing projects.`,
      'invalid',
    );
  }
  return rateCard;
}

/**
 * Size every ACTIVE project (or one) for a fiscal year. Each run writes a new
 * row per project; overrides stay in place and only their computed size moves.
 */
export async function runSizing(input: { fiscalYearStart: number; licencePlate?: string; actor: string; now?: Date }) {
  const now = input.now ?? new Date();
  const rateCard = await requireRateCard(input.fiscalYearStart);
  const activeProducts = await prisma.publicCloudProduct.findMany({
    where: {
      status: ProjectStatus.ACTIVE,
      ...(input.licencePlate ? { licencePlate: input.licencePlate } : {}),
    },
    select: { licencePlate: true, provider: true },
  });
  const { products } = await filterProductsInFiscalYear(activeProducts, input.fiscalYearStart);
  if (input.licencePlate && products.length === 0) {
    throw new CentralCostError(
      `No active project ${input.licencePlate} in ${formatFiscalYearLabel(input.fiscalYearStart)}.`,
      'not-found',
    );
  }

  const plates = products.map((p) => p.licencePlate);
  const [inputs, previous] = await Promise.all([
    loadSizingInputs(products, now),
    latestSizeRows(input.fiscalYearStart, plates),
  ]);
  const sizingRunId = randomUUID();

  const data = products.map((product) => {
    const sizingInputs = inputs.get(product.licencePlate)!;
    const sizing = sizeProject({
      lastActualCad: sizingInputs.lastActualCad,
      forecastMonthlyValues: sizingInputs.forecastMonthlyValues,
      now,
      bounds: rateCard,
    });
    const prior = previous.get(product.licencePlate);
    const decision = decideSizeAfterRun(prior, sizing.size);
    return {
      licencePlate: product.licencePlate,
      fiscalYearStart: input.fiscalYearStart,
      ...decision,
      lastActualCad: sizing.lastActualCad,
      lastActualYear: sizingInputs.lastActualYear,
      lastActualMonth: sizingInputs.lastActualMonth,
      forecastAvgCad: sizing.forecastAvgCad,
      sizingBasisCad: sizing.sizingBasisCad,
      sizingRunId,
      createdBy: input.actor,
      createdAt: now,
      supersedesId: prior?.id ?? null,
    };
  });

  // All or nothing: if an override (or another run) wrote a size after this
  // run read the current sizes, the whole run is refused rather than
  // replacing that newer size.
  if (data.length) {
    await appendOrConflict(
      () => prisma.$transaction([prisma.publicCloudProductCentralCostSize.createMany({ data })]),
      `Project sizes for ${formatFiscalYearLabel(
        input.fiscalYearStart,
      )} changed while sizing was running. Run sizing again.`,
    );
  }
  return {
    sizingRunId,
    fiscalYearStart: input.fiscalYearStart,
    projectCount: data.length,
    overridesKept: data.filter((row) => row.source === 'OVERRIDE').length,
  };
}

/**
 * Set (size given) or remove (size null) an admin override. A reason is always
 * recorded. Without a stored size yet, the project is sized first so the
 * calculated size stays visible next to the override.
 */
export async function setSizeOverride(input: {
  fiscalYearStart: number;
  licencePlate: string;
  size: CentralCostSize | null;
  reason: string;
  /** Id of the size record the admin was looking at; null when the project had no stored size. */
  supersedesId: string | null;
  actor: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const conflictMessage = `The size of ${input.licencePlate} changed since you opened it. Reload and try again.`;
  const reason = input.reason.trim();
  if (!reason) throw new CentralCostError('A reason is required.', 'invalid');

  const product = await prisma.publicCloudProduct.findFirst({
    where: { licencePlate: input.licencePlate, status: ProjectStatus.ACTIVE },
    select: { licencePlate: true, provider: true },
  });
  if (!product) throw new CentralCostError(`No active project ${input.licencePlate}.`, 'not-found');

  const prior = (await latestSizeRows(input.fiscalYearStart, [input.licencePlate])).get(input.licencePlate);
  if ((prior?.id ?? null) !== input.supersedesId) throw new CentralCostError(conflictMessage, 'conflict');

  if (input.size === null) {
    if (prior?.source !== 'OVERRIDE') {
      throw new CentralCostError(`${input.licencePlate} has no size override to remove.`, 'invalid');
    }
    const decision = decideOverrideRemoval(prior);
    return appendOrConflict(
      () =>
        prisma.publicCloudProductCentralCostSize.create({
          data: {
            ...pickInputs(prior),
            licencePlate: prior.licencePlate,
            fiscalYearStart: prior.fiscalYearStart,
            ...decision,
            // Keep why the override was removed with the record.
            overrideReason: `Override removed: ${reason}`,
            createdBy: input.actor,
            createdAt: now,
            supersedesId: prior.id,
          },
        }),
      conflictMessage,
    );
  }

  let base = prior ? { ...pickInputs(prior), computedSize: prior.computedSize } : null;
  if (!base) {
    const rateCard = await requireRateCard(input.fiscalYearStart);
    const sizingInputs = (await loadSizingInputs([product], now)).get(product.licencePlate)!;
    const sizing = sizeProject({
      lastActualCad: sizingInputs.lastActualCad,
      forecastMonthlyValues: sizingInputs.forecastMonthlyValues,
      now,
      bounds: rateCard,
    });
    base = {
      lastActualCad: sizing.lastActualCad,
      lastActualYear: sizingInputs.lastActualYear,
      lastActualMonth: sizingInputs.lastActualMonth,
      forecastAvgCad: sizing.forecastAvgCad,
      sizingBasisCad: sizing.sizingBasisCad,
      sizingRunId: null,
      computedSize: sizing.size,
    };
  }

  const decision = decideSizeOverride(base.computedSize, input.size, reason);
  return appendOrConflict(
    () =>
      prisma.publicCloudProductCentralCostSize.create({
        data: {
          ...base,
          licencePlate: product.licencePlate,
          fiscalYearStart: input.fiscalYearStart,
          ...decision,
          createdBy: input.actor,
          createdAt: now,
          supersedesId: prior?.id ?? null,
        },
      }),
    conflictMessage,
  );
}

function pickInputs(row: {
  lastActualCad: number;
  lastActualYear: number | null;
  lastActualMonth: number | null;
  forecastAvgCad: number;
  sizingBasisCad: number;
  sizingRunId: string | null;
}) {
  return {
    lastActualCad: row.lastActualCad,
    lastActualYear: row.lastActualYear,
    lastActualMonth: row.lastActualMonth,
    forecastAvgCad: row.forecastAvgCad,
    sizingBasisCad: row.sizingBasisCad,
    sizingRunId: row.sizingRunId,
  };
}

export async function listSizeHistory(fiscalYearStart: number, licencePlate: string) {
  const rows = await prisma.publicCloudProductCentralCostSize.findMany({ where: { fiscalYearStart, licencePlate } });
  return newestFirst(rows).map((row) => ({
    id: row.id,
    size: row.size,
    source: row.source,
    computedSize: row.computedSize,
    overrideReason: row.overrideReason,
    lastActualCad: row.lastActualCad,
    lastActualYear: row.lastActualYear,
    lastActualMonth: row.lastActualMonth,
    forecastAvgCad: row.forecastAvgCad,
    sizingBasisCad: row.sizingBasisCad,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  }));
}

export type ProjectSizeView = {
  /** Stored size record behind this view; null for an estimate. */
  sizeRecordId: string | null;
  size: CentralCostSize | null;
  source: CentralCostSizeSource;
  computedSize: CentralCostSize | null;
  overrideReason: string | null;
  sizedAt: string | null;
  sizedBy: string | null;
  lastActualCad: number;
  lastActualYear: number | null;
  lastActualMonth: number | null;
  forecastAvgCad: number;
  sizingBasisCad: number;
  noSpendData: boolean;
};

/** Stored size for the FY, or a live estimate with the same rule ("Estimated, not yet sized"). */
function resolveProjectSize(
  stored: PublicCloudProductCentralCostSize | undefined,
  inputs: SizingInputs,
  bounds: CentralCostRateCardValues | null,
  now: Date,
): ProjectSizeView {
  if (stored) {
    return {
      sizeRecordId: stored.id,
      size: stored.size,
      source: stored.source,
      computedSize: stored.computedSize,
      overrideReason: stored.source === 'OVERRIDE' ? stored.overrideReason : null,
      sizedAt: stored.createdAt.toISOString(),
      sizedBy: stored.createdBy,
      lastActualCad: stored.lastActualCad,
      lastActualYear: stored.lastActualYear,
      lastActualMonth: stored.lastActualMonth,
      forecastAvgCad: stored.forecastAvgCad,
      sizingBasisCad: stored.sizingBasisCad,
      noSpendData: stored.lastActualCad === 0 && stored.forecastAvgCad === 0,
    };
  }

  // Without a rate card there are no bounds; report the basis without a size.
  const sizing = sizeProject({
    lastActualCad: inputs.lastActualCad,
    forecastMonthlyValues: inputs.forecastMonthlyValues,
    now,
    bounds: bounds ?? { lowerBoundM: Infinity, lowerBoundL: Infinity, lowerBoundXL: Infinity },
  });
  return {
    sizeRecordId: null,
    size: bounds ? sizing.size : null,
    source: 'ESTIMATED',
    computedSize: bounds ? sizing.size : null,
    overrideReason: null,
    sizedAt: null,
    sizedBy: null,
    lastActualCad: sizing.lastActualCad,
    lastActualYear: inputs.lastActualYear,
    lastActualMonth: inputs.lastActualMonth,
    forecastAvgCad: sizing.forecastAvgCad,
    sizingBasisCad: sizing.sizingBasisCad,
    noSpendData: sizing.noSpendData,
  };
}

function monthlyCostFor(
  rateCard: CentralCostRateCardValues | null,
  providerGroup: CentralCostProviderGroup,
  size: CentralCostSize | null,
) {
  if (!rateCard || !size) return null;
  return centralCost({ providerGroup, size, rateCard }).monthlyCad;
}

export type CentralCostReportRow = ProjectSizeView & {
  licencePlate: string;
  name: string;
  provider: Provider;
  providerGroup: CentralCostProviderGroup;
  ministryCode: string;
  ministryName: string;
  monthlyCentralCostCad: number | null;
  annualCentralCostCad: number | null;
  /** Central cost + actual usage for the latest complete month of the fiscal year. */
  monthlyTotal: { year: number; month: number; totalCad: number } | null;
  /** Null without a rate card. */
  toDate: FiscalYearToDate | null;
};

/** Stored actuals for the given months, by licence plate. Classic AWS has none. */
async function loadActualsByPlate(plates: string[], months: { year: number; month: number }[]) {
  const byPlate = new Map<string, ForecastMonth[]>();
  if (months.length === 0) return byPlate;
  const rollups = await prisma.monthlyProductSpendRollup.findMany({
    where: { licencePlate: { in: plates }, OR: months.map(({ year, month }) => ({ year, month })) },
    select: { licencePlate: true, provider: true, year: true, month: true, amountCad: true },
  });
  for (const row of rollups) {
    if (!isFinanceProvider(row.provider)) continue;
    const actuals = byPlate.get(row.licencePlate) ?? [];
    actuals.push({ year: row.year, month: row.month, amount: row.amountCad });
    byPlate.set(row.licencePlate, actuals);
  }
  return byPlate;
}

/**
 * Central view: every ACTIVE project for a fiscal year, with summary and totals.
 * Archived projects (E9) and projects that started after the year ended are excluded.
 */
export async function getCentralCostReport(input: { fiscalYearStart: number; now?: Date }) {
  const now = input.now ?? new Date();
  const [rateCard, activeProducts] = await Promise.all([
    getCurrentRateCard(input.fiscalYearStart),
    prisma.publicCloudProduct.findMany({
      where: { status: ProjectStatus.ACTIVE },
      select: {
        licencePlate: true,
        name: true,
        provider: true,
        organization: { select: { code: true, name: true } },
      },
      orderBy: { name: 'asc' },
    }),
  ]);
  const { products, billingStartByPlate } = await filterProductsInFiscalYear(activeProducts, input.fiscalYearStart);
  const plates = products.map((p) => p.licencePlate);
  const elapsedMonths = elapsedFiscalYearMonths(input.fiscalYearStart, now);
  const [inputs, stored, actualsByPlate] = await Promise.all([
    loadSizingInputs(products, now),
    latestSizeRows(input.fiscalYearStart, plates),
    loadActualsByPlate(plates, elapsedMonths),
  ]);

  const rows: CentralCostReportRow[] = products.map((product) => {
    const providerGroup = providerGroupFor(product.provider);
    const sizingInputs = inputs.get(product.licencePlate)!;
    const view = resolveProjectSize(stored.get(product.licencePlate), sizingInputs, rateCard, now);
    const monthly = monthlyCostFor(rateCard, providerGroup, view.size);
    const costInputs = {
      months: filterMonthsProductExisted(elapsedMonths, billingStartByPlate.get(product.licencePlate)),
      actuals: actualsByPlate.get(product.licencePlate) ?? [],
      forecastMonthlyValues: sizingInputs.forecastMonthlyValues,
    };
    return {
      ...view,
      licencePlate: product.licencePlate,
      name: product.name,
      provider: product.provider,
      providerGroup,
      ministryCode: product.organization?.code ?? '',
      ministryName: product.organization?.name ?? '',
      monthlyCentralCostCad: monthly,
      annualCentralCostCad: monthly == null ? null : monthly * 12,
      monthlyTotal: monthly == null ? null : monthlyTotalCost({ ...costInputs, monthlyCentralCostCad: monthly }),
      toDate: monthly == null ? null : fiscalYearToDate({ ...costInputs, monthlyCentralCostCad: monthly }),
    };
  });

  const summary = summarizeByProviderAndSize(rows);
  const totals = rateCard
    ? {
        registryAnnualCad: summary.totalAnnualCad,
        recoveredOutsideRegistryCad: rateCard.recoveredOutsideRegistryCad,
        annualCentralCostCad: rateCard.annualCentralCostCad,
        unallocated: unallocatedCentralCost({
          annualCentralCostCad: rateCard.annualCentralCostCad,
          recoveredOutsideRegistryCad: rateCard.recoveredOutsideRegistryCad,
          registryAnnualCad: summary.totalAnnualCad,
        }),
      }
    : null;

  return {
    fiscalYearStart: input.fiscalYearStart,
    fiscalYearLabel: formatFiscalYearLabel(input.fiscalYearStart),
    generatedAt: now.toISOString(),
    rateCard,
    rows,
    summary,
    toDate: { through: elapsedMonths.at(-1) ?? null, groups: summarizeToDate(rows) },
    totals,
  };
}

export type CentralCostReport = Awaited<ReturnType<typeof getCentralCostReport>>;

function providerRates(
  rateCard: CentralCostRateCardValues,
  providerGroup: CentralCostProviderGroup,
): CentralCostRate[] {
  return rateCard.rates.filter((rate) => rate.providerGroup === providerGroup);
}

/** Project section on the PRODUCT tab: size, how it was set, central cost, TCO for the current and next FY. */
export async function getProductCentralCost(licencePlate: string, now = new Date()) {
  const product = await prisma.publicCloudProduct.findUnique({
    where: { licencePlate },
    select: { licencePlate: true, provider: true, status: true },
  });
  if (!product) return null;

  const currentFy = getFiscalYearStartYear(now);
  const nextFy = currentFy + 1;
  const providerGroup = providerGroupFor(product.provider);
  const fiscalYear = { start: currentFy, label: formatFiscalYearLabel(currentFy) };

  if (product.status !== ProjectStatus.ACTIVE) {
    // Archived projects have no central cost (E9).
    return { licencePlate, providerGroup, fiscalYear, archived: true, rateCard: null } as const;
  }
  const rateCard = await getCurrentRateCard(currentFy);
  if (!rateCard) {
    return { licencePlate, providerGroup, fiscalYear, archived: false, rateCard: null } as const;
  }

  const [inputs, storedCurrent, storedNext, nextRateCard] = await Promise.all([
    loadSizingInputs([product], now),
    latestSizeRows(currentFy, [licencePlate]),
    latestSizeRows(nextFy, [licencePlate]),
    getCurrentRateCard(nextFy),
  ]);
  const sizingInputs = inputs.get(licencePlate)!;
  const size = resolveProjectSize(storedCurrent.get(licencePlate), sizingInputs, rateCard, now);
  const monthlyCad = monthlyCostFor(rateCard, providerGroup, size.size) ?? 0;

  // Next FY matches the central view once its rate card exists (stored size, or
  // an estimate on next year's bounds). Until then it carries this year's size and rates.
  const nextSize = nextRateCard
    ? resolveProjectSize(storedNext.get(licencePlate), sizingInputs, nextRateCard, now).size
    : size.size;
  const nextMonthlyCad = monthlyCostFor(nextRateCard ?? rateCard, providerGroup, nextSize) ?? 0;

  const tco: Array<
    TcoBreakdown & { fiscalYearStart: number; label: string; size: CentralCostSize | null; note: string | null }
  > = [
    {
      fiscalYearStart: currentFy,
      label: formatFiscalYearLabel(currentFy),
      size: size.size,
      note: null,
      ...fiscalYearTco({
        forecastMonthlyValues: sizingInputs.forecastMonthlyValues,
        fiscalYearStart: currentFy,
        monthlyCentralCostCad: monthlyCad,
      }),
    },
    {
      fiscalYearStart: nextFy,
      label: formatFiscalYearLabel(nextFy),
      size: nextSize,
      note: nextRateCard
        ? null
        : `${formatFiscalYearLabel(nextFy)} rates are not set yet; ${formatFiscalYearLabel(currentFy)} rates are used.`,
      ...fiscalYearTco({
        forecastMonthlyValues: sizingInputs.forecastMonthlyValues,
        fiscalYearStart: nextFy,
        monthlyCentralCostCad: nextMonthlyCad,
      }),
    },
  ];

  return {
    licencePlate,
    providerGroup,
    fiscalYear,
    archived: false,
    rateCard: {
      id: rateCard.id,
      label: rateCard.label,
      lowerBoundM: rateCard.lowerBoundM,
      lowerBoundL: rateCard.lowerBoundL,
      lowerBoundXL: rateCard.lowerBoundXL,
      rates: providerRates(rateCard, providerGroup),
    },
    size,
    monthlyCentralCostCad: monthlyCad,
    annualCentralCostCad: monthlyCad * 12,
    tco,
  } as const;
}

/** Bounds and rates for the current FY, used by the live estimate on new requests. */
export async function getEstimateRateCard(now = new Date()) {
  const fiscalYearStart = getFiscalYearStartYear(now);
  const rateCard = await getCurrentRateCard(fiscalYearStart);
  return {
    fiscalYearStart,
    label: formatFiscalYearLabel(fiscalYearStart),
    rateCard: rateCard
      ? {
          id: rateCard.id,
          lowerBoundM: rateCard.lowerBoundM,
          lowerBoundL: rateCard.lowerBoundL,
          lowerBoundXL: rateCard.lowerBoundXL,
          rates: rateCard.rates,
        }
      : null,
  };
}

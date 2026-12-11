import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { FinanceIngestionStatus, Provider } from '@/prisma/client';
import { activeActualSpendWhere, unresolvedUnmatchedWhere } from '../active-spend';
import { buildAccountToLicencePlateMap, collectKnownAccountIds } from '../billing-account-links';
import { loadProductBillingStartByPlate, platesToRollupForPeriod } from '../product-billing-start';
import { evaluateSpendFlagsForPeriod } from './evaluate-flags';
import { EmptyReplaceRefusedError, isUniqueConstraintError } from './ingest-errors';
import { acquireIngestLock, releaseIngestLock } from './ingest-lock';
import { assertClassicAwsRealIngestAllowed, elapsedCompleteFyMonths } from './missing-periods';
import { normalizeSourceLines } from './normalize-source-lines';
import { partitionMatchedUnmatched } from './partition-lines';
import type { BillingPeriod, NormalizedBillingLine, SourceBillingLine } from './types';
import { planUnmatchedReconcile } from './unmatched-reconcile';

const WRITE_BATCH_SIZE = 25;

async function mapInBatches<T>(items: T[], fn: (item: T) => Promise<unknown>) {
  for (let index = 0; index < items.length; index += WRITE_BATCH_SIZE) {
    await Promise.all(items.slice(index, index + WRITE_BATCH_SIZE).map(fn));
  }
}

export type PersistBillingPeriodOptions = {
  provider: Provider;
  period: BillingPeriod;
  triggeredBy: string;
  lines: SourceBillingLine[];
  /** Allow an empty line set to supersede existing actuals (admin override). */
  allowEmptyReplace?: boolean;
};

export type IngestResult = {
  runId: string;
  rowsLoaded: number;
  rowsUnmatched: number;
  flagsRaised: number;
  status: FinanceIngestionStatus;
};

function periodBounds(period: BillingPeriod) {
  const periodStart = new Date(Date.UTC(period.year, period.month - 1, 1));
  const periodEnd = new Date(Date.UTC(period.year, period.month, 0, 23, 59, 59, 999));
  return { periodStart, periodEnd };
}

async function loadProductsForAccountMap() {
  // Include INACTIVE so residual billing after archive still attaches to historical products.
  return prisma.publicCloudProduct.findMany({
    select: {
      licencePlate: true,
      provider: true,
      billingAccountLinks: true,
      awsAccounts: true,
      azureSubscriptions: true,
    },
  });
}

async function refreshRollupsForPeriod(provider: Provider, period: BillingPeriod, licencePlates: string[]) {
  const plates = [...new Set(licencePlates)];
  if (plates.length === 0) return;

  const groups = await prisma.actualSpend.groupBy({
    by: ['licencePlate'],
    where: {
      AND: [
        activeActualSpendWhere,
        {
          licencePlate: { in: plates },
          provider,
          year: period.year,
          month: period.month,
        },
      ],
    },
    _sum: { amountCad: true },
  });
  const amountByPlate = new Map(groups.map((group) => [group.licencePlate, group._sum.amountCad ?? 0]));

  await mapInBatches(plates, async (licencePlate) => {
    const amountCad = amountByPlate.get(licencePlate) ?? 0;
    const where = {
      licencePlate_provider_year_month: {
        licencePlate,
        provider,
        year: period.year,
        month: period.month,
      },
    };
    try {
      await prisma.monthlyProductSpendRollup.upsert({
        where,
        create: {
          licencePlate,
          provider,
          year: period.year,
          month: period.month,
          amountCad,
        },
        update: { amountCad },
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      await prisma.monthlyProductSpendRollup.update({
        where,
        data: { amountCad },
      });
    }
  });
}

async function resolveRollupPlates(
  provider: Provider,
  period: BillingPeriod,
  matchedPlates: string[],
): Promise<string[]> {
  const products = await prisma.publicCloudProduct.findMany({
    where: { provider },
    select: { licencePlate: true, createdAt: true },
  });
  const billingStartedByPlate = await loadProductBillingStartByPlate(products.map((product) => product.licencePlate));
  return platesToRollupForPeriod({
    products: products.map((product) => ({
      licencePlate: product.licencePlate,
      billingStartedAt: billingStartedByPlate.get(product.licencePlate) ?? product.createdAt,
    })),
    period,
    matchedPlates,
  });
}

function activeLinesForPeriodWhere(provider: Provider, period: BillingPeriod) {
  return {
    AND: [activeActualSpendWhere, { provider, year: period.year, month: period.month }],
  };
}

/**
 * Undo one run's ActualSpend rows: delete its rows (pending or active) and
 * reactivate the rows it superseded. Returns the plates whose rows were restored;
 * callers recompute rollups afterwards.
 */
async function revertRunRows(provider: Provider, period: BillingPeriod, runId: string): Promise<string[]> {
  const runRows = await prisma.actualSpend.findMany({
    where: { ingestionRunId: runId },
    select: { id: true, licencePlate: true },
  });
  const supersededMarkers = [runId, ...runRows.map((row) => row.id)];
  const restored = await prisma.actualSpend.findMany({
    where: {
      provider,
      year: period.year,
      month: period.month,
      supersededBy: { in: supersededMarkers },
      NOT: { ingestionRunId: runId },
    },
    select: { id: true, licencePlate: true },
  });

  if (restored.length > 0) {
    await prisma.actualSpend.updateMany({
      where: { id: { in: restored.map((row) => row.id) } },
      data: { supersededBy: null },
    });
  }
  if (runRows.length > 0) {
    await prisma.actualSpend.deleteMany({ where: { ingestionRunId: runId } });
  }

  return restored.map((row) => row.licencePlate);
}

/** Crash recovery: recompute existing rollups plus plates whose spend was reactivated. */
async function refreshRollupsAfterRevert(provider: Provider, period: BillingPeriod, restoredPlates: string[]) {
  await refreshRollupsForPeriod(provider, period, [...(await loadRollupPlates(provider, period)), ...restoredPlates]);
}

async function loadRollupPlates(provider: Provider, period: BillingPeriod) {
  const rollups = await prisma.monthlyProductSpendRollup.findMany({
    where: { provider, year: period.year, month: period.month },
    select: { licencePlate: true },
  });
  return rollups.map((row) => row.licencePlate);
}

/**
 * Put rollups back to the pre-run set: drop rollups the failed run introduced
 * (a failed first load must read as missing, not CA$0) and recompute the rest
 * from the restored spend.
 */
async function restoreRollups(provider: Provider, period: BillingPeriod, platesBefore: string[]) {
  await prisma.monthlyProductSpendRollup.deleteMany({
    where: { provider, year: period.year, month: period.month, licencePlate: { notIn: platesBefore } },
  });
  await refreshRollupsForPeriod(provider, period, platesBefore);
}

type UnmatchedRow = Awaited<ReturnType<typeof prisma.unmatchedBillingLine.findMany>>[number];

/** Restore the month's unmatched rows to their state before `runId` reconciled them. */
async function restoreUnmatched(provider: Provider, period: BillingPeriod, runId: string, before: UnmatchedRow[]) {
  const beforeIds = before.map((row) => row.id);
  await prisma.unmatchedBillingLine.deleteMany({
    where: { provider, year: period.year, month: period.month, ingestionRunId: runId, id: { notIn: beforeIds } },
  });
  const current = await prisma.unmatchedBillingLine.findMany({
    where: { id: { in: beforeIds } },
    select: { id: true, ingestionRunId: true },
  });
  const currentById = new Map(current.map((row) => [row.id, row]));
  const deleted = before.filter((row) => !currentById.has(row.id));
  const updated = before.filter((row) => currentById.get(row.id)?.ingestionRunId === runId);

  if (deleted.length > 0) {
    await prisma.unmatchedBillingLine.createMany({ data: deleted });
  }
  await mapInBatches(updated, (row) =>
    prisma.unmatchedBillingLine.update({
      where: { id: row.id },
      data: {
        amountCad: row.amountCad,
        sourceCurrency: row.sourceCurrency,
        fxRate: row.fxRate,
        fxRateDate: row.fxRateDate,
        ingestionRunId: row.ingestionRunId,
      },
    }),
  );
}

type RunRollbackState = {
  rollupPlatesBefore: string[];
  unmatchedBefore?: UnmatchedRow[];
  wroteSpend: boolean;
};

/** Undo everything a failed run wrote: spend, unmatched rows, rollups, then flags. */
async function rollbackFailedRun(provider: Provider, period: BillingPeriod, runId: string, state: RunRollbackState) {
  if (state.unmatchedBefore) {
    await restoreUnmatched(provider, period, runId, state.unmatchedBefore);
  }
  if (!state.wroteSpend) return;

  await revertRunRows(provider, period, runId);
  await restoreRollups(provider, period, state.rollupPlatesBefore);
  try {
    await evaluateFlagsForPeriodAndLater(period);
  } catch (flagError) {
    // Flags self-heal on the next successful ingest; do not mask the original failure.
    logger.error('Failed to re-evaluate finance flags after rollback', { runId, error: String(flagError) });
  }
}

/**
 * A run left RUNNING while we hold the provider/month lock was interrupted (pod
 * killed mid-write). Revert its writes so the month is back to the last good
 * generation before this run starts.
 */
async function recoverInterruptedRuns(provider: Provider, period: BillingPeriod) {
  const { periodStart } = periodBounds(period);
  const stale = await prisma.ingestionRun.findMany({
    where: { provider, periodStart, status: FinanceIngestionStatus.RUNNING },
    select: { id: true },
  });
  if (stale.length === 0) return;

  // Each run's rows are disjoint (own ingestionRunId / supersededBy markers), so revert in parallel,
  // then recompute rollups once from the final state.
  const touched = await Promise.all(stale.map((run) => revertRunRows(provider, period, run.id)));
  await refreshRollupsAfterRevert(provider, period, touched.flat());
  await prisma.ingestionRun.updateMany({
    where: { id: { in: stale.map((run) => run.id) } },
    data: {
      status: FinanceIngestionStatus.FAILED,
      completedAt: new Date(),
      errorMessage: 'Interrupted before completion; writes reverted by a later run.',
    },
  });
}

/** Checked on normalized lines: zero / rounded-to-zero amounts are dropped before this. */
async function assertEmptyReplaceAllowed(options: {
  provider: Provider;
  period: BillingPeriod;
  lines: NormalizedBillingLine[];
  allowEmptyReplace?: boolean;
}) {
  if (options.lines.length > 0 || options.allowEmptyReplace) return;
  const existingRows = await prisma.actualSpend.count({
    where: activeLinesForPeriodWhere(options.provider, options.period),
  });
  if (existingRows > 0) {
    throw new EmptyReplaceRefusedError(options.provider, options.period.year, options.period.month, existingRows);
  }
}

/**
 * Write the new generation, then swap it in:
 *   1. insert new rows inactive (supersededBy = their own runId, i.e. pending)
 *   2. supersede the old generation (supersededBy = runId)
 *   3. activate the new rows (ingestionRunId = runId and supersededBy = runId)
 * A failure during the (slow) insert leaves the old generation active; the swap is
 * two quick updates, and `rollbackFailedRun` undoes a run that fails after it.
 */
async function writeMatchedAndSupersede(options: {
  provider: Provider;
  period: BillingPeriod;
  runId: string;
  matched: Array<NormalizedBillingLine & { licencePlate: string }>;
}) {
  const { provider, period, runId, matched } = options;

  const existing = await prisma.actualSpend.findMany({
    where: activeLinesForPeriodWhere(provider, period),
    select: { id: true },
  });

  if (matched.length > 0) {
    await prisma.actualSpend.createMany({
      data: matched.map((line) => ({
        licencePlate: line.licencePlate,
        provider: line.provider,
        serviceLine: line.serviceLine,
        year: line.year,
        month: line.month,
        amountCad: line.amountCad,
        sourceCurrency: line.sourceCurrency,
        fxRate: line.fxRate,
        fxRateDate: line.fxRateDate,
        ingestionRunId: runId,
        supersededBy: runId,
      })),
    });
  }

  if (existing.length > 0) {
    await prisma.actualSpend.updateMany({
      where: { id: { in: existing.map((row) => row.id) } },
      data: { supersededBy: runId },
    });
  }
  if (matched.length > 0) {
    await prisma.actualSpend.updateMany({
      where: { ingestionRunId: runId, supersededBy: runId },
      data: { supersededBy: null },
    });
  }

  const marker = await prisma.actualSpend.findFirst({
    where: {
      ingestionRunId: runId,
      provider,
      year: period.year,
      month: period.month,
    },
    select: { id: true },
  });

  if (existing.length > 0 && marker) {
    await prisma.actualSpend.updateMany({
      where: { id: { in: existing.map((row) => row.id) } },
      data: { supersededBy: marker.id },
    });
  }
}

async function writeUnmatched(
  provider: Provider,
  period: BillingPeriod,
  runId: string,
  unmatched: NormalizedBillingLine[],
  onSnapshot: (before: UnmatchedRow[]) => void,
) {
  const existing = await prisma.unmatchedBillingLine.findMany({
    where: { provider, year: period.year, month: period.month },
  });
  onSnapshot(existing);
  const plan = planUnmatchedReconcile(existing, unmatched);

  if (plan.staleIds.length > 0) {
    await prisma.unmatchedBillingLine.deleteMany({
      where: { id: { in: plan.staleIds }, AND: [unresolvedUnmatchedWhere] },
    });
  }
  if (plan.toCreate.length > 0) {
    await prisma.unmatchedBillingLine.createMany({
      data: plan.toCreate.map((line) => ({
        provider: line.provider,
        accountIdentifier: line.accountIdentifier,
        serviceLine: line.serviceLine,
        year: line.year,
        month: line.month,
        amountCad: line.amountCad,
        sourceCurrency: line.sourceCurrency,
        fxRate: line.fxRate,
        fxRateDate: line.fxRateDate,
        ingestionRunId: runId,
      })),
    });
  }
  await mapInBatches(plan.toUpdate, (row) =>
    prisma.unmatchedBillingLine.update({
      where: { id: row.id },
      data: {
        amountCad: row.amountCad,
        sourceCurrency: row.sourceCurrency,
        fxRate: row.fxRate,
        fxRateDate: row.fxRateDate,
        ingestionRunId: runId,
      },
    }),
  );
}

/**
 * Idempotent month ingest: supersede prior active lines for the provider/period,
 * write new lines, refresh rollups, evaluate flags.
 */
async function evaluateFlagsForPeriodAndLater(period: BillingPeriod) {
  const flagsRaised = await evaluateSpendFlagsForPeriod(period);
  const later = elapsedCompleteFyMonths().filter(
    (month) => month.year > period.year || (month.year === period.year && month.month > period.month),
  );
  for (const month of later) {
    const hasRollup = await prisma.monthlyProductSpendRollup.findFirst({
      where: { year: month.year, month: month.month },
      select: { id: true },
    });
    if (hasRollup) await evaluateSpendFlagsForPeriod(month);
  }
  return flagsRaised;
}

async function executeIngestRun(options: {
  provider: Provider;
  period: BillingPeriod;
  triggeredBy: string;
  lines: SourceBillingLine[];
  allowEmptyReplace?: boolean;
}): Promise<IngestResult> {
  const { provider, period, triggeredBy } = options;
  const { periodStart, periodEnd } = periodBounds(period);
  const lock = await acquireIngestLock(provider, period);

  let run: { id: string } | undefined;
  const rollback: RunRollbackState = { rollupPlatesBefore: [], wroteSpend: false };
  try {
    await recoverInterruptedRuns(provider, period);
    rollback.rollupPlatesBefore = await loadRollupPlates(provider, period);

    run = await prisma.ingestionRun.create({
      data: {
        provider,
        periodStart,
        periodEnd,
        status: FinanceIngestionStatus.RUNNING,
        triggeredBy,
        isScoped: false,
      },
    });
    const products = await loadProductsForAccountMap();
    const { map: accountMap, collisions } = buildAccountToLicencePlateMap(products);
    if (collisions.length > 0) {
      logger.warn('Duplicate billing account links omitted from ingest join', { collisions });
    }

    const lines = await normalizeSourceLines(options.lines, provider, period);
    await assertEmptyReplaceAllowed({ provider, period, lines, allowEmptyReplace: options.allowEmptyReplace });

    const { matched, unmatched } = partitionMatchedUnmatched(
      lines,
      accountMap,
      collectKnownAccountIds(products, provider),
      collisions,
    );
    const matchedPlates = [...new Set(matched.map((m) => m.licencePlate))];

    rollback.wroteSpend = true;
    await writeMatchedAndSupersede({
      provider,
      period,
      runId: run.id,
      matched,
    });
    await writeUnmatched(provider, period, run.id, unmatched, (before) => {
      rollback.unmatchedBefore = before;
    });

    const rollupPlates = await resolveRollupPlates(provider, period, matchedPlates);
    await refreshRollupsForPeriod(provider, period, rollupPlates);
    const flagsRaised = await evaluateFlagsForPeriodAndLater(period);

    await prisma.ingestionRun.update({
      where: { id: run.id },
      data: {
        status: FinanceIngestionStatus.SUCCESS,
        completedAt: new Date(),
        rowsLoaded: matched.length,
        rowsUnmatched: unmatched.length,
      },
    });

    return {
      runId: run.id,
      rowsLoaded: matched.length,
      rowsUnmatched: unmatched.length,
      flagsRaised,
      status: FinanceIngestionStatus.SUCCESS,
    };
  } catch (error) {
    if (run) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        await rollbackFailedRun(provider, period, run.id, rollback);
      } catch (revertError) {
        // Leave the run RUNNING so the next ingest for this month recovers it.
        logger.error('Failed to revert finance ingest writes', { runId: run.id, error: String(revertError) });
        throw error;
      }
      await prisma.ingestionRun.update({
        where: { id: run.id },
        data: {
          status: FinanceIngestionStatus.FAILED,
          completedAt: new Date(),
          errorMessage: message.slice(0, 2000),
        },
      });
    }
    throw error;
  } finally {
    await releaseIngestLock(lock.id);
  }
}

/** Persist already-fetched provider lines. Airflow (and tests) call this after fetch. */
export async function persistBillingPeriod(options: PersistBillingPeriodOptions): Promise<IngestResult> {
  assertClassicAwsRealIngestAllowed(options.provider);
  return executeIngestRun(options);
}

import { isCurrentCalendarMonth } from '@/components/public-cloud/finance/finance-measure-utils';
import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { fetchUsdCadExchangeRate, fetchUsdCadExchangeRateForMonth } from '@/services/bank-of-canada/usd-cad-rate';
import { isUniqueConstraintError } from '@/services/public-cloud-finance/ingest/ingest-errors';

export const USD_CAD_PAIR = 'USD_CAD';

export type StoredMonthlyFxRate = {
  pair: string;
  year: number;
  month: number;
  rate: number;
  rateDate: Date;
  source: string;
};

function parseObservationDate(date: string): Date {
  // BoC dates are YYYY-MM-DD (UTC calendar day).
  return new Date(`${date}T00:00:00.000Z`);
}

function toStored(row: {
  pair: string;
  year: number;
  month: number;
  rate: number;
  rateDate: Date;
  source: string;
}): StoredMonthlyFxRate {
  return {
    pair: row.pair,
    year: row.year,
    month: row.month,
    rate: row.rate,
    rateDate: row.rateDate,
    source: row.source,
  };
}

async function upsertMonthlyUsdCadRate(data: {
  year: number;
  month: number;
  rate: number;
  rateDate: Date;
  source: string;
}): Promise<StoredMonthlyFxRate> {
  const where = { pair_year_month: { pair: USD_CAD_PAIR, year: data.year, month: data.month } };
  try {
    const row = await prisma.monthlyFxRate.upsert({
      where,
      create: {
        pair: USD_CAD_PAIR,
        year: data.year,
        month: data.month,
        rate: data.rate,
        rateDate: data.rateDate,
        source: data.source,
      },
      update:
        data.source === 'FINANCE_USD_CAD_RATE'
          ? {}
          : {
              rate: data.rate,
              rateDate: data.rateDate,
              source: data.source,
            },
    });
    return toStored(row);
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    const existing = await prisma.monthlyFxRate.findUnique({ where });
    if (existing) return toStored(existing);
    throw error;
  }
}

/** True when the stored observation is late enough in the month to treat as invoice-close. */
export function isLikelyMonthEndFxRate(rateDate: Date, year: number, month: number) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    rateDate.getUTCFullYear() === year && rateDate.getUTCMonth() + 1 === month && rateDate.getUTCDate() >= lastDay - 3
  );
}

/** Start of the month after `year`/`month` (UTC). */
function monthCloseUtc(year: number, month: number) {
  return new Date(Date.UTC(year, month, 1));
}

/**
 * Reuse a stored rate only once it was fetched after the month closed.
 * A row written while the month was open holds the previous business day's
 * observation (BoC publishes ~16:30 ET), not the last one for the month, so it is
 * refreshed once after close and then reused.
 */
export function shouldReuseStoredUsdCadRate(
  existing: { source: string; rateDate: Date; updatedAt?: Date | null } | null,
  year: number,
  month: number,
  now = new Date(),
) {
  if (!existing || existing.source === 'FINANCE_USD_CAD_RATE') return false;
  const openMonth = year === now.getFullYear() && month === now.getMonth() + 1;
  if (openMonth) return false;
  if (!existing.updatedAt || existing.updatedAt < monthCloseUtc(year, month)) return false;
  return isLikelyMonthEndFxRate(existing.rateDate, year, month);
}

export async function fetchUsdCadForIngestMonth(year: number, month: number, now = new Date()) {
  try {
    return await fetchUsdCadExchangeRateForMonth(year, month);
  } catch (error) {
    if (!isCurrentCalendarMonth(year, month, now)) throw error;
    logger.warn(
      `Bank of Canada has no FXUSDCAD observations for ${year}-${month} yet; using latest published rate: ${String(
        error,
      )}`,
    );
    return fetchUsdCadExchangeRate();
  }
}

/**
 * Ensure a USD/CAD rate is persisted for conversion.
 * Reuses a month-end Bank of Canada row for closed months. Refetches for the
 * open month (MTD) and when a stored rate is still mid-month after close.
 */
export async function ensureMonthlyUsdCadRate(
  year: number,
  month: number,
  now = new Date(),
): Promise<StoredMonthlyFxRate> {
  const existing = await prisma.monthlyFxRate.findUnique({
    where: { pair_year_month: { pair: USD_CAD_PAIR, year, month } },
  });

  if (existing && shouldReuseStoredUsdCadRate(existing, year, month, now)) {
    return toStored(existing);
  }

  try {
    const boc = await fetchUsdCadForIngestMonth(year, month, now);
    return upsertMonthlyUsdCadRate({
      year,
      month,
      rate: boc.rate,
      rateDate: parseObservationDate(boc.date),
      source: boc.source,
    });
  } catch (error) {
    if (existing) return toStored(existing);
    const fallback = Number(process.env.FINANCE_USD_CAD_RATE);
    if (isCurrentCalendarMonth(year, month, now) && Number.isFinite(fallback) && fallback > 0) {
      logger.warn(
        `Bank of Canada FX unavailable for ${year}-${month}; using FINANCE_USD_CAD_RATE fallback for ingest: ${String(
          error,
        )}`,
      );
      return upsertMonthlyUsdCadRate({
        year,
        month,
        rate: fallback,
        rateDate: new Date(Date.UTC(year, month, 0)),
        source: 'FINANCE_USD_CAD_RATE',
      });
    }

    throw error;
  }
}

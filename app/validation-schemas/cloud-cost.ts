import { z } from 'zod';
import { financeProviders } from '@/constants/public-cloud';
import { objectId } from '@/validation-schemas/common';

export const forecastMonthlyValueSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  amount: z.number().min(0),
  currency: z.literal('CAD'),
});

export const cloudCostForecastBodySchema = z.object({
  monthlyValues: z.array(forecastMonthlyValueSchema).min(1),
  horizonMonths: z.number().int().min(1).max(36).default(24),
});

export type CloudCostForecastBody = z.infer<typeof cloudCostForecastBodySchema>;

export const forecastExportQuerySchema = z.object({
  format: z.enum(['csv', 'xlsx']).optional().default('xlsx'),
});

export type ForecastExportQuery = z.infer<typeof forecastExportQuerySchema>;

export const financeProviderQuerySchema = z.object({
  provider: z
    .enum(['ALL', ...financeProviders])
    .optional()
    .default('ALL'),
});

export const financeRankingsQuerySchema = financeProviderQuerySchema.extend({
  organizationId: objectId.optional(),
  period: z.enum(['ytd', 'full-fy']).optional().default('ytd'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
});

export const financeExportQuerySchema = z.object({
  format: z.enum(['csv', 'xlsx']).optional().default('xlsx'),
  provider: z
    .enum(['ALL', ...financeProviders])
    .optional()
    .default('ALL'),
  period: z.enum(['ytd', 'full-fy']).optional().default('ytd'),
  datasets: z.string().optional().default('forecast,actuals,variance,product-rankings,service-line-rankings'),
});

export const financeAnomalyQuerySchema = z.object({
  includeReviewed: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
});

export const financeReviewFlagBodySchema = z.object({
  reviewNote: z.string().min(1).max(4000),
});

export const financeResolveUnmatchedBodySchema = z.object({
  licencePlate: z.string().min(1).max(32),
});

export const varianceNoteBodySchema = z.object({
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  body: z.string().min(1).max(8000),
  supersedesNoteId: objectId.optional(),
});

export const financeIngestLineSchema = z.object({
  accountIdentifier: z.string().min(1),
  serviceLine: z.string().min(1),
  amount: z.number().finite(),
  currency: z.enum(['USD', 'CAD']),
});

export const MAX_FINANCE_INGEST_LINES = 50_000;

export const financeIngestLinesBodySchema = z.object({
  provider: z.enum(financeProviders),
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  lines: z.array(financeIngestLineSchema).max(MAX_FINANCE_INGEST_LINES),
  /** Allow an empty line set to replace existing actuals (admin override). */
  allowEmptyReplace: z.boolean().optional(),
});

export const financeIngestMissingQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

import { z } from 'zod';
import {
  CENTRAL_COST_PROVIDER_GROUPS,
  CENTRAL_COST_SIZES,
} from '@/components/public-cloud/central-cost/central-cost-rules';
import { objectId } from '@/validation-schemas/common';

const fiscalYearStart = z.coerce.number().int().min(2020).max(2100);
const cad = z.number().finite().min(0).max(1_000_000_000);

export const centralCostFiscalYearQuerySchema = z.object({
  fiscalYear: fiscalYearStart.optional(),
});

export const centralCostRateSchema = z.object({
  providerGroup: z.enum(CENTRAL_COST_PROVIDER_GROUPS),
  size: z.enum(CENTRAL_COST_SIZES),
  monthlyCad: cad,
});

export const centralCostRateCardBodySchema = z.object({
  fiscalYearStart,
  annualCentralCostCad: cad,
  recoveredOutsideRegistryCad: cad,
  lowerBoundM: cad,
  lowerBoundL: cad,
  lowerBoundXL: cad,
  rates: z.array(centralCostRateSchema).length(CENTRAL_COST_PROVIDER_GROUPS.length * CENTRAL_COST_SIZES.length),
  /** Version the editor started from; null for the first version of the fiscal year. */
  supersedesId: objectId.nullable(),
});

export type CentralCostRateCardBody = z.infer<typeof centralCostRateCardBodySchema>;

export const centralCostSizingBodySchema = z.object({
  fiscalYearStart,
  /** Omit to size every active project. */
  licencePlate: z.string().min(1).max(20).optional(),
});

export const centralCostOverrideBodySchema = z.object({
  fiscalYearStart,
  licencePlate: z.string().min(1).max(20),
  /** null removes the override. */
  size: z.enum(CENTRAL_COST_SIZES).nullable(),
  reason: z.string().trim().min(1, 'A reason is required.').max(1000),
  /** Size record the admin was looking at; null when the project had no stored size. */
  supersedesId: objectId.nullable(),
});

export const centralCostExportQuerySchema = z.object({
  fiscalYear: fiscalYearStart.optional(),
  format: z.enum(['csv', 'xlsx']).optional().default('xlsx'),
  provider: z
    .enum(['ALL', ...CENTRAL_COST_PROVIDER_GROUPS])
    .optional()
    .default('ALL'),
  size: z
    .enum(['ALL', ...CENTRAL_COST_SIZES])
    .optional()
    .default('ALL'),
  source: z.enum(['ALL', 'SIZING_RUN', 'OVERRIDE', 'ESTIMATED']).optional().default('ALL'),
});

export type CentralCostExportQuery = z.infer<typeof centralCostExportQuerySchema>;

export const centralCostHistoryQuerySchema = z.object({
  fiscalYear: fiscalYearStart.optional(),
});

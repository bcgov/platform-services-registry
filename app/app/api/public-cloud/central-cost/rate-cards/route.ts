import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { CreatedResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { centralCostActor, centralCostErrorResponse, resolveFiscalYear } from '@/helpers/central-cost-api';
import {
  createRateCardVersion,
  getCurrentRateCard,
  listRateCardHistory,
} from '@/services/db/public-cloud-central-cost';
import { centralCostFiscalYearQuerySchema, centralCostRateCardBodySchema } from '@/validation-schemas/central-cost';

export const GET = createApiHandler({
  permissions: [GlobalPermissions.ViewPublicCloudCentralCost],
  validations: { queryParams: centralCostFiscalYearQuerySchema },
})(async ({ queryParams, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  const fiscalYearStart = resolveFiscalYear(queryParams.fiscalYear);
  // Change history is visible to admins only.
  const canManage = session.permissions.managePublicCloudCentralCost;
  const [current, history] = await Promise.all([
    getCurrentRateCard(fiscalYearStart),
    canManage ? listRateCardHistory(fiscalYearStart) : Promise.resolve(null),
  ]);
  return OkResponse({ fiscalYearStart, current, history });
});

/** Append-only: saving creates a new version that supersedes the current one. */
export const POST = createApiHandler({
  permissions: [GlobalPermissions.ManagePublicCloudCentralCost],
  validations: { body: centralCostRateCardBodySchema },
})(async ({ body, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  try {
    return CreatedResponse(await createRateCardVersion(body, centralCostActor(session)));
  } catch (error) {
    return centralCostErrorResponse(error);
  }
});

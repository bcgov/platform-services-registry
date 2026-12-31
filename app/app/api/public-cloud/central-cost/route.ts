import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { resolveFiscalYear } from '@/helpers/central-cost-api';
import { getCentralCostReport } from '@/services/db/public-cloud-central-cost';
import { centralCostFiscalYearQuerySchema } from '@/validation-schemas/central-cost';

// Not behind the finance preview flag: Finance needs this view in production.
export const GET = createApiHandler({
  permissions: [GlobalPermissions.ViewPublicCloudCentralCost],
  validations: { queryParams: centralCostFiscalYearQuerySchema },
})(async ({ queryParams, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  return OkResponse(await getCentralCostReport({ fiscalYearStart: resolveFiscalYear(queryParams.fiscalYear) }));
});

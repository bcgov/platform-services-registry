import { z } from 'zod';
import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { resolveFiscalYear } from '@/helpers/central-cost-api';
import { listSizeHistory } from '@/services/db/public-cloud-central-cost';
import { centralCostHistoryQuerySchema } from '@/validation-schemas/central-cost';

const pathParamSchema = z.object({ licencePlate: z.string().min(1) });

export const GET = createApiHandler({
  permissions: [GlobalPermissions.ManagePublicCloudCentralCost],
  validations: { pathParams: pathParamSchema, queryParams: centralCostHistoryQuerySchema },
})(async ({ pathParams, queryParams, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  const fiscalYearStart = resolveFiscalYear(queryParams.fiscalYear);
  return OkResponse({
    fiscalYearStart,
    licencePlate: pathParams.licencePlate,
    history: await listSizeHistory(fiscalYearStart, pathParams.licencePlate),
  });
});

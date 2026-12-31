import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { centralCostActor, centralCostErrorResponse } from '@/helpers/central-cost-api';
import { runSizing } from '@/services/db/public-cloud-central-cost';
import { centralCostSizingBodySchema } from '@/validation-schemas/central-cost';

/** Size all active projects, or one, for a fiscal year. Previous results are kept. */
export const POST = createApiHandler({
  permissions: [GlobalPermissions.ManagePublicCloudCentralCost],
  validations: { body: centralCostSizingBodySchema },
})(async ({ body, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  try {
    return OkResponse(
      await runSizing({
        fiscalYearStart: body.fiscalYearStart,
        licencePlate: body.licencePlate,
        actor: centralCostActor(session),
      }),
    );
  } catch (error) {
    return centralCostErrorResponse(error);
  }
});

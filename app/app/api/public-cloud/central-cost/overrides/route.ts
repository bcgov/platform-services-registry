import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { CreatedResponse, UnauthorizedResponse } from '@/core/responses';
import { centralCostActor, centralCostErrorResponse } from '@/helpers/central-cost-api';
import { setSizeOverride } from '@/services/db/public-cloud-central-cost';
import { centralCostOverrideBodySchema } from '@/validation-schemas/central-cost';

/** Set (size) or remove (size: null) a size override. A reason is required either way. */
export const POST = createApiHandler({
  permissions: [GlobalPermissions.ManagePublicCloudCentralCost],
  validations: { body: centralCostOverrideBodySchema },
})(async ({ body, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  try {
    const row = await setSizeOverride({ ...body, actor: centralCostActor(session) });
    return CreatedResponse({ id: row.id, size: row.size, source: row.source, computedSize: row.computedSize });
  } catch (error) {
    return centralCostErrorResponse(error);
  }
});

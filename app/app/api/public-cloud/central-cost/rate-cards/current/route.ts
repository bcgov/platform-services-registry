import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { getEstimateRateCard } from '@/services/db/public-cloud-central-cost';

/** Current FY bounds and rates for the live estimate on new requests and request review. */
export const GET = createApiHandler({
  roles: [GlobalRole.User],
})(async ({ session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  return OkResponse(await getEstimateRateCard());
});

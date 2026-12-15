import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse } from '@/core/responses';
import { getEstimateRateCard } from '@/services/db/public-cloud-central-cost';

/** Current FY bounds and rates for the live estimate on new requests and request review. */
export const GET = createApiHandler({
  roles: [GlobalRole.User],
})(async () => {
  return OkResponse(await getEstimateRateCard());
});

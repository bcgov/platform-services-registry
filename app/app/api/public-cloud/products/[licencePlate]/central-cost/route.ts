import { z } from 'zod';
import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
import { getProductCentralCost } from '@/services/db/public-cloud-central-cost';

const pathParamSchema = z.object({ licencePlate: z.string().min(1) });

/** Central cost (TCO showback) for one project; visible to anyone who can see its spend forecast. */
export const GET = createApiHandler({
  roles: [GlobalRole.User],
  validations: { pathParams: pathParamSchema },
})(async ({ pathParams, session }) => {
  if (!session.previews.publicCloudFinance) return UnauthorizedResponse();
  const { data: product } = await models.publicCloudProduct.get(
    { where: { licencePlate: pathParams.licencePlate } },
    session,
  );
  if (!product?._permissions.viewForecast) {
    return UnauthorizedResponse();
  }
  return OkResponse(await getProductCentralCost(pathParams.licencePlate));
});

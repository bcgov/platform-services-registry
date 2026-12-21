import { z } from 'zod';
import { getGroupsNamesByLicencePlate, licencePlateSchema } from '@/app/api/public-cloud/aws-roles/helpers';
import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { Provider } from '@/prisma/client';
import { models } from '@/services/db';

const queryParamSchema = z.object({
  licencePlate: licencePlateSchema,
});

const apiHandler = createApiHandler({
  roles: [GlobalRole.User],
  validations: { queryParams: queryParamSchema },
});

export const GET = apiHandler(async ({ queryParams, session }) => {
  const { licencePlate } = queryParams;
  const { data: product } = await models.publicCloudProduct.get({ where: { licencePlate } }, session);

  if (!product || product.provider !== Provider.AWS || !product._permissions.view) {
    return UnauthorizedResponse();
  }

  const result = await getGroupsNamesByLicencePlate(licencePlate);
  return OkResponse(result);
});

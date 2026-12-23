import { z } from 'zod';
import { getSubGroupMembersByLicencePlateAndName, licencePlateSchema } from '@/app/api/public-cloud/aws-roles/helpers';
import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { OkResponse, UnauthorizedResponse } from '@/core/responses';
import { Provider } from '@/prisma/client';
import { models } from '@/services/db';

const queryParamSchema = z.object({
  licencePlate: licencePlateSchema,
  role: z.string().min(1),
  page: z.coerce.number().int().min(1),
  pageSize: z.coerce.number().int().min(1),
  searchTerm: z.string().optional().default(''),
});

const apiHandler = createApiHandler({
  roles: [GlobalRole.User],
  validations: { queryParams: queryParamSchema },
});

export const GET = apiHandler(async ({ queryParams, session }) => {
  const { licencePlate, role, page, pageSize, searchTerm } = queryParams;
  const { data: product } = await models.publicCloudProduct.get({ where: { licencePlate } }, session);

  if (!product || product.provider !== Provider.AWS || !product._permissions.view) {
    return UnauthorizedResponse();
  }

  const result = await getSubGroupMembersByLicencePlateAndName(licencePlate, role, page, pageSize, searchTerm);
  return OkResponse(result);
});

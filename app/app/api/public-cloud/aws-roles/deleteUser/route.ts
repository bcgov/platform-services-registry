import { z } from 'zod';
import {
  isValidProductRoleGroup,
  licencePlateSchema,
  removeUserFromGroup,
} from '@/app/api/public-cloud/aws-roles/helpers';
import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { BadRequestResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { Provider } from '@/prisma/client';
import { models } from '@/services/db';

const queryParamSchema = z.object({
  licencePlate: licencePlateSchema,
  userId: z.string().min(1),
  groupId: z.string().min(1),
});

const apiHandler = createApiHandler({
  roles: [GlobalRole.User],
  validations: { queryParams: queryParamSchema },
});

export const DELETE = apiHandler(async ({ queryParams, session }) => {
  const { licencePlate, userId, groupId } = queryParams;
  const { data: product } = await models.publicCloudProduct.get({ where: { licencePlate } }, session);

  if (!product || product.provider !== Provider.AWS || !product._permissions.manageMembers) {
    return UnauthorizedResponse();
  }

  const isValidGroup = await isValidProductRoleGroup(licencePlate, groupId);
  if (!isValidGroup) {
    return BadRequestResponse('invalid group');
  }

  const result = await removeUserFromGroup(userId, groupId);

  return OkResponse({
    data: result,
  });
});

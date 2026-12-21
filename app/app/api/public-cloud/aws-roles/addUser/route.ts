import { z } from 'zod';
import {
  addUserToGroupByEmail,
  isValidProductRoleGroup,
  licencePlateSchema,
  userPrincipalNameSchema,
} from '@/app/api/public-cloud/aws-roles/helpers';
import { GlobalRole } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { BadRequestResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { Provider } from '@/prisma/client';
import { models } from '@/services/db';

const queryParamSchema = z.object({
  licencePlate: licencePlateSchema,
  userPrincipalName: userPrincipalNameSchema,
  userEmail: z.string().trim().email(),
  groupId: z.string().min(1),
});

const apiHandler = createApiHandler({
  roles: [GlobalRole.User],
  validations: { queryParams: queryParamSchema },
});

export const PUT = apiHandler(async ({ queryParams, session }) => {
  const { licencePlate, userPrincipalName, userEmail, groupId } = queryParams;
  const { data: product } = await models.publicCloudProduct.get({ where: { licencePlate } }, session);

  if (!product || product.provider !== Provider.AWS || !product._permissions.manageMembers) {
    return UnauthorizedResponse();
  }

  const isValidGroup = await isValidProductRoleGroup(licencePlate, groupId);
  if (!isValidGroup) {
    return BadRequestResponse('invalid group');
  }

  const added = await addUserToGroupByEmail(userPrincipalName, userEmail, groupId);

  if (!added) return BadRequestResponse('Email does not match the selected directory user');
  return OkResponse({});
});

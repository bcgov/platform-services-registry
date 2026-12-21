import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import prisma from '@/core/prisma';
import { NotFoundResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
import {
  getPrivateCloudProductWebhookPermissions,
  webhookProductSelect,
} from '@/services/db/models/private-cloud-product-webhook';
import { getPathParamSchema } from '../[licencePlate]/schema';

export default async function readOp({
  session,
  pathParams,
}: {
  session: Session;
  pathParams: TypeOf<typeof getPathParamSchema>;
}) {
  const { licencePlate } = pathParams;

  const product = await prisma.privateCloudProduct.findUnique({
    where: { licencePlate },
    select: webhookProductSelect,
  });

  if (!product) {
    return session.permissions.viewPrivateProductWebhook
      ? NotFoundResponse('Private Cloud product not found')
      : UnauthorizedResponse();
  }

  const webhookPermissions = getPrivateCloudProductWebhookPermissions(product, session);
  if (!webhookPermissions.view) {
    return UnauthorizedResponse();
  }

  const { data: webhook } = await models.privateCloudProductWebhook.get({ where: { licencePlate } }, session);

  if (webhook) {
    return OkResponse(webhook);
  }

  return OkResponse({
    id: '',
    licencePlate,
    url: null,
    secret: null,
    username: null,
    password: null,
    _permissions: webhookPermissions,
  });
}

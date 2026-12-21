import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import prisma from '@/core/prisma';
import { NotFoundResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
import {
  getPrivateCloudProductWebhookPermissions,
  webhookProductSelect,
} from '@/services/db/models/private-cloud-product-webhook';
import { PrivateCloudProductWebhookBody } from '@/validation-schemas/private-cloud';
import { putPathParamSchema } from '../[licencePlate]/schema';

export default async function updateOp({
  session,
  body,
  pathParams,
}: {
  session: Session;
  body: PrivateCloudProductWebhookBody;
  pathParams: TypeOf<typeof putPathParamSchema>;
}) {
  const { licencePlate } = pathParams;

  const product = await prisma.privateCloudProduct.findUnique({
    where: { licencePlate },
    select: webhookProductSelect,
  });

  if (!product) {
    return session.permissions.editPrivateProductWebhook
      ? NotFoundResponse('Private Cloud product not found')
      : UnauthorizedResponse();
  }

  const webhookPermissions = getPrivateCloudProductWebhookPermissions(product, session);
  if (!webhookPermissions.edit) {
    return UnauthorizedResponse();
  }

  const { data: webhook } = await models.privateCloudProductWebhook.upsert(
    { where: { licencePlate }, update: body, create: { ...body, licencePlate } },
    session,
  );

  if (!webhook) {
    return UnauthorizedResponse();
  }

  return OkResponse(webhook);
}

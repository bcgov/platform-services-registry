import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import { NotFoundResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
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
  const result = await models.privateCloudProductWebhook.upsertByLicencePlate({ licencePlate, data: body }, session);

  if (result.status === 'not_found') {
    return session.permissions.editPrivateProductWebhook
      ? NotFoundResponse('Private Cloud product not found')
      : UnauthorizedResponse();
  }

  if (result.status === 'forbidden') {
    return UnauthorizedResponse();
  }

  return OkResponse(result.data);
}

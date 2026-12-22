import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import { NotFoundResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
import { getPathParamSchema } from '../[licencePlate]/schema';

export default async function readOp({
  session,
  pathParams,
}: {
  session: Session;
  pathParams: TypeOf<typeof getPathParamSchema>;
}) {
  const { licencePlate } = pathParams;
  const result = await models.privateCloudProductWebhook.getByLicencePlate(licencePlate, session);

  if (result.status === 'not_found') {
    return session.permissions.viewPrivateProductWebhook
      ? NotFoundResponse('Private Cloud product not found')
      : UnauthorizedResponse();
  }

  if (result.status === 'forbidden') {
    return UnauthorizedResponse();
  }

  return OkResponse(result.data);
}

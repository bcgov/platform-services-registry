import { Session } from 'next-auth';
import { TypeOf } from 'zod';
import { NotFoundResponse, OkResponse, UnauthorizedResponse } from '@/core/responses';
import { models } from '@/services/db';
import { encryptWebhookSecret } from '@/utils/node/webhook-crypto';
import { PrivateCloudProductWebhookBody } from '@/validation-schemas/private-cloud';
import { putPathParamSchema } from '../[licencePlate]/schema';

function resolveUpdatedCredential(
  value: string | null | undefined,
  clearFlag: boolean | undefined,
  licencePlate: string,
): string | null | undefined {
  if (typeof value === 'string' && value.length > 0) {
    return encryptWebhookSecret(value, licencePlate);
  }
  if (clearFlag || value === null) {
    return null;
  }
  return undefined;
}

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

  const normalizedUrl = body.url === undefined ? undefined : body.url ? body.url.trim() : null;
  const normalizedUsername = body.username === undefined ? undefined : body.username || null;
  const updatedSecret = resolveUpdatedCredential(body.secret, body.clearSecret, licencePlate);
  const updatedPassword = resolveUpdatedCredential(body.password, body.clearPassword, licencePlate);

  const updateData = {
    ...(normalizedUrl !== undefined ? { url: normalizedUrl } : {}),
    ...(normalizedUsername !== undefined ? { username: normalizedUsername } : {}),
    ...(updatedSecret !== undefined ? { secret: updatedSecret } : {}),
    ...(updatedPassword !== undefined ? { password: updatedPassword } : {}),
  };

  const createData = {
    url: normalizedUrl ?? null,
    username: normalizedUsername ?? null,
    secret: body.clearSecret || !body.secret ? null : encryptWebhookSecret(body.secret, licencePlate),
    password: body.clearPassword || !body.password ? null : encryptWebhookSecret(body.password, licencePlate),
  };

  const result = await models.privateCloudProductWebhook.upsertByLicencePlate(
    { licencePlate, update: updateData, create: createData },
    session,
  );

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

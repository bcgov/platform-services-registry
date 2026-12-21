import {
  GET as _getPrivateCloudProductWebhook,
  PUT as _upsertPrivateCloudProductWebhook,
} from '@/app/api/private-cloud/webhooks/[licencePlate]/route';
import { PrivateCloudProductWebhookDetailDecorated } from '@/types/private-cloud';
import { PrivateCloudProductWebhookBody } from '@/validation-schemas/private-cloud';
import { createRoute } from '../core';

const webhookRoute = createRoute('/private-cloud/webhooks');

export async function getPrivateCloudProductWebhook(licencePlate: string) {
  return webhookRoute.get<PrivateCloudProductWebhookDetailDecorated>(
    _getPrivateCloudProductWebhook,
    '/{{licencePlate}}',
    {
      pathParams: { licencePlate },
    },
  );
}

export async function upsertPrivateCloudProductWebhook(licencePlate: string, data: PrivateCloudProductWebhookBody) {
  return webhookRoute.put<
    PrivateCloudProductWebhookDetailDecorated & { success?: boolean; message?: string; error?: unknown }
  >(_upsertPrivateCloudProductWebhook, '/{{licencePlate}}', data, {
    pathParams: { licencePlate },
  });
}

import { BASE_URL } from '@/config';
import { GlobalPermissions } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { logger } from '@/core/logging';
import { ForbiddenResponse, InternalServerErrorResponse, OkResponse } from '@/core/responses';
import { fixUsersMissingIdirGuid } from '@/services/db';

export const POST = createApiHandler({
  permissions: [GlobalPermissions.EditUsers],
})(async ({ headers }) => {
  const origin = headers.get('origin');
  if (origin !== null && origin !== new URL(BASE_URL).origin) {
    return ForbiddenResponse('Cross-origin cleanup is not allowed');
  }

  try {
    return OkResponse(await fixUsersMissingIdirGuid());
  } catch (error) {
    logger.error('Incomplete user cleanup failed', error);
    return InternalServerErrorResponse('Unable to complete user cleanup');
  }
});

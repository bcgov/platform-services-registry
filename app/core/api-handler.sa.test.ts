import { expect } from '@jest/globals';
import { NextRequest } from 'next/server';
import { BASE_URL } from '@/config';
import { GlobalRole, TEAM_SA_PREFIX, USER_SA_PREFIX } from '@/constants';
import createApiHandler from '@/core/api-handler';
import prisma from '@/core/prisma';
import { OkResponse } from '@/core/responses';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { SERVICE_ACCOUNT_DATA } from '@/jest.mock';
import { mockedGetServerSession } from '@/services/api-test/core';

const TEST_USER = mockNoRoleUsers[0];

function makeAuthorizedRequest() {
  return new NextRequest(`${BASE_URL}/api/v1/test-sa`, {
    method: 'GET',
    headers: {
      Authorization: 'Bearer dummy-service-account-token',
    },
  });
}

describe('createApiHandler service account checks', () => {
  const saHandler = createApiHandler({
    roles: [GlobalRole.ServiceAccount],
    useServiceAccount: true,
  })(async ({ session }) =>
    OkResponse({
      userId: session.user.id,
      roles: session.roles,
      requiresRelogin: session.requiresRelogin,
    }),
  );

  beforeEach(async () => {
    mockedGetServerSession.mockResolvedValue(null);
    SERVICE_ACCOUNT_DATA.jwtData = null;
    SERVICE_ACCOUNT_DATA.user = null;
    SERVICE_ACCOUNT_DATA.team = null;

    await prisma.user.update({
      where: { idirGuid: TEST_USER.idirGuid },
      data: { archived: false },
    });
  });

  afterAll(async () => {
    await prisma.user.update({
      where: { idirGuid: TEST_USER.idirGuid },
      data: { archived: false },
    });
  });

  describe('personal service account (saType === "user")', () => {
    it('succeeds for an enabled Keycloak user with valid user SA azp prefix and active DB user', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-user-1',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: true,
        authRoleNames: [GlobalRole.PrivateReader],
        attributes: { idir_user_guid: TEST_USER.idirGuid },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.userId).toBe(TEST_USER.id);
      expect(data.requiresRelogin).toBe(false);
      expect(data.roles).toEqual(
        expect.arrayContaining([GlobalRole.ServiceAccount, GlobalRole.User, GlobalRole.PrivateReader]),
      );
    });

    it('normalizes array-valued idir_user_guid attributes from Keycloak', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-user-1',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: true,
        authRoleNames: [],
        attributes: { idir_user_guid: [TEST_USER.idirGuid] },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.userId).toBe(TEST_USER.id);
    });

    it.each([{ idirGuid: '' }, { idirGuid: [] }, { idirGuid: 'unknown-guid' }])(
      'rejects missing or unknown Registry owners (%p)',
      async ({ idirGuid }) => {
        SERVICE_ACCOUNT_DATA.jwtData = {
          azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
          service_account_type: 'user',
          'kc-userid': 'kc-user-1',
        };
        SERVICE_ACCOUNT_DATA.user = {
          email: TEST_USER.email,
          enabled: true,
          authRoleNames: [GlobalRole.Admin],
          attributes: { idir_user_guid: idirGuid },
        };

        expect((await saHandler(makeAuthorizedRequest(), {})).status).toBe(401);
      },
    );

    it('rejects with 401 when Keycloak user is not found', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-missing',
      };
      SERVICE_ACCOUNT_DATA.user = null;

      const res = await saHandler(makeAuthorizedRequest(), {});
      expect(res.status).toBe(401);
    });

    it('rejects with 401 when Keycloak user is disabled (enabled: false)', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-disabled',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: false,
        authRoleNames: [GlobalRole.Admin],
        attributes: { idir_user_guid: TEST_USER.idirGuid },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      expect(res.status).toBe(401);
    });

    it('rejects with 401 when Keycloak user enabled flag is omitted', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-unknown-enabled',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        authRoleNames: [GlobalRole.Admin],
        attributes: { idir_user_guid: TEST_USER.idirGuid },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      expect(res.status).toBe(401);
    });

    it('rejects with 401 when the Keycloak owner GUID attribute is missing', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-user-1',
      };

      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: true,
        authRoleNames: [GlobalRole.Admin],
        attributes: {},
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(401);
      expect(data.error).toBe('missing service account owner');
    });

    // Archiving is bookkeeping (e.g. the Azure AD sync), not an access flag.
    it('allows a service account whose Registry DB user is archived', async () => {
      await prisma.user.update({
        where: { idirGuid: TEST_USER.idirGuid },
        data: { archived: true },
      });

      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${USER_SA_PREFIX}${TEST_USER.id}`,
        service_account_type: 'user',
        'kc-userid': 'kc-archived',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: true,
        authRoleNames: [GlobalRole.Admin],
        attributes: { idir_user_guid: [TEST_USER.idirGuid] },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      expect(res.status).toBe(200);
    });

    // Existing Keycloak clients are not required to follow the Registry naming convention.
    it.each([
      ['missing azp', undefined],
      ['unrelated client id', 'some-other-client'],
    ])('accepts a user SA regardless of client id (%s)', async (_label, azp) => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        ...(azp !== undefined ? { azp } : {}),
        service_account_type: 'user',
        'kc-userid': 'kc-user-1',
      };
      SERVICE_ACCOUNT_DATA.user = {
        email: TEST_USER.email,
        enabled: true,
        authRoleNames: [GlobalRole.PrivateReader],
        attributes: { idir_user_guid: TEST_USER.idirGuid },
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.userId).toBe(TEST_USER.id);
    });
  });

  describe('team service account (saType === "team")', () => {
    it('succeeds with valid team SA azp prefix', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: `${TEAM_SA_PREFIX}team123`,
        service_account_type: 'team',
        roles: `${GlobalRole.PrivateAdmin}, ${GlobalRole.PublicReader}`,
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.requiresRelogin).toBe(false);
      expect(data.roles).toEqual(
        expect.arrayContaining([GlobalRole.ServiceAccount, GlobalRole.PrivateAdmin, GlobalRole.PublicReader]),
      );
    });

    // e.g. the existing provisioner and finance-ingest clients, which predate the naming convention.
    it.each([
      ['missing azp', undefined],
      ['unrelated client id', 'provision-service-account-id'],
    ])('accepts a team SA regardless of client id (%s)', async (_label, azp) => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        ...(azp !== undefined ? { azp } : {}),
        service_account_type: 'team',
        roles: GlobalRole.PrivateAdmin,
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data.roles).toEqual(expect.arrayContaining([GlobalRole.ServiceAccount, GlobalRole.PrivateAdmin]));
    });

    it('rejects with 401 for an unknown service account type', async () => {
      SERVICE_ACCOUNT_DATA.jwtData = {
        azp: 'some-other-client',
        service_account_type: 'unknown',
        roles: GlobalRole.Admin,
      };

      const res = await saHandler(makeAuthorizedRequest(), {});
      expect(res.status).toBe(401);
    });
  });
});

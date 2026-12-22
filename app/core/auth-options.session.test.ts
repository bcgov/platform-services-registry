import { expect } from '@jest/globals';
import axios, { AxiosError } from 'axios';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { Session } from 'next-auth';
import { AUTH_RESOURCE, BASE_URL } from '@/config';
import { GlobalRole, TEAM_SA_PREFIX } from '@/constants';
import createApiHandler from '@/core/api-handler';
import { authOptions, generateSession } from '@/core/auth-options';
import prisma from '@/core/prisma';
import { OkResponse } from '@/core/responses';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { EventType } from '@/prisma/client';
import { mockedGetServerSession } from '@/services/api-test/core';

const TEST_USER = mockNoRoleUsers[0];

function createAccessToken(payload: {
  idir_guid: string;
  email: string;
  sub: string;
  roles?: string[];
  teamClientId?: string;
  teamRoles?: string[];
  exp?: number;
}) {
  const resourceAccess: Record<string, { roles: string[] }> = {
    [AUTH_RESOURCE]: { roles: payload.roles ?? [] },
  };
  if (payload.teamClientId) {
    resourceAccess[payload.teamClientId] = { roles: payload.teamRoles ?? [] };
  }

  return jwt.sign(
    {
      idir_guid: payload.idir_guid,
      email: payload.email,
      sub: payload.sub,
      resource_access: resourceAccess,
      ...(payload.exp === undefined ? {} : { exp: payload.exp }),
    },
    'test-signing-secret',
  );
}

describe('auth-options session lifecycle', () => {
  beforeEach(async () => {
    await prisma.userSession.deleteMany();
    await prisma.event.deleteMany({ where: { userId: TEST_USER.id } });
    mockedGetServerSession.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.userSession.deleteMany();
  });

  const login = async () =>
    authOptions.callbacks!.jwt!({
      token: {},
      account: {
        access_token: createAccessToken({
          idir_guid: TEST_USER.idirGuid,
          email: TEST_USER.email,
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
        }),
        refresh_token: 'refresh',
        id_token: 'id',
      },
    } as any);

  it('keeps an old cookie revoked after a new login, including a late sign-out', async () => {
    const token = await login();
    expect((await generateSession({ session: {} as Session, token })).isAdmin).toBe(true);
    await authOptions.events!.signOut!({ token } as any);

    const next = await login();
    expect((await generateSession({ session: {} as Session, token })).requiresRelogin).toBe(true);
    await authOptions.events!.signOut!({ token } as any);
    expect((await generateSession({ session: {} as Session, token: next })).isAdmin).toBe(true);
  });

  it('does not restore credentials when a refresh finishes after logout', async () => {
    const token = await login();
    await prisma.userSession.update({
      where: { idirGuid: TEST_USER.idirGuid },
      data: { nextTokenRefreshTime: new Date(0) },
    });
    const post = jest.spyOn(axios, 'post').mockImplementationOnce(async () => {
      await authOptions.events!.signOut!({ token } as any);
      return {
        data: {
          access_token: createAccessToken({
            idir_guid: TEST_USER.idirGuid,
            email: TEST_USER.email,
            sub: 'kc-sub-1',
          }),
        },
      };
    });

    await authOptions.callbacks!.jwt!({ token, account: null } as any);
    expect(post).toHaveBeenCalledTimes(1);
    const record = await prisma.userSession.findUniqueOrThrow({ where: { idirGuid: TEST_USER.idirGuid } });
    expect(record).toMatchObject({ accessToken: '', refreshToken: '', idToken: '', roles: [] });
  });

  it('keeps existing credentials when Keycloak returns only a new access token', async () => {
    const token = await login();
    const where = { idirGuid: TEST_USER.idirGuid };
    await prisma.userSession.update({ where, data: { nextTokenRefreshTime: new Date(0) } });
    const accessToken = createAccessToken({
      idir_guid: TEST_USER.idirGuid,
      email: TEST_USER.email,
      sub: 'kc-sub-1',
      roles: [GlobalRole.Reader],
    });
    jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: { access_token: accessToken } });
    await authOptions.callbacks!.jwt!({ token, account: null } as any);
    const record = await prisma.userSession.findUniqueOrThrow({ where });
    expect(record).toMatchObject({ accessToken, refreshToken: 'refresh', idToken: 'id', roles: [GlobalRole.Reader] });
    expect((await generateSession({ session: {} as Session, token })).requiresRelogin).toBe(false);
  });

  it('revokes a session if a successful refresh response lacks a valid identity', async () => {
    const token = await login();
    await prisma.userSession.update({
      where: { idirGuid: TEST_USER.idirGuid },
      data: { nextTokenRefreshTime: new Date(0) },
    });
    jest.spyOn(axios, 'post').mockResolvedValueOnce({ data: {} });
    await authOptions.callbacks!.jwt!({ token, account: null } as any);
    expect((await generateSession({ session: {} as Session, token })).requiresRelogin).toBe(true);
    expect(await prisma.userSession.count()).toBe(1);
  });

  // Archiving is bookkeeping (e.g. the Azure AD sync), not an access flag.
  it('keeps privileges when a browser session owner is archived', async () => {
    const token = await login();
    const where = { idirGuid: TEST_USER.idirGuid };
    await prisma.user.update({ where, data: { archived: true } });
    try {
      const session = await generateSession({ session: {} as Session, token });
      expect(session.requiresRelogin).toBe(false);
      expect(session.roles).toContain(GlobalRole.User);
    } finally {
      await prisma.user.update({ where, data: { archived: false } });
    }
  });

  describe('callbacks.jwt', () => {
    const jwtCallback = authOptions.callbacks!.jwt!;

    it('returns token unchanged when idirGuid is missing even if email is set', async () => {
      const postSpy = jest.spyOn(axios, 'post');
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.email,
          nextTokenRefreshTime: new Date(Date.now() - 60_000),
          accessToken: 'existing-access',
          refreshToken: 'existing-refresh',
          idToken: 'existing-id',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [],
        },
      });

      const token = { email: TEST_USER.email };
      const result = await jwtCallback({ token, account: null } as any);

      expect(result).toEqual(token);
      expect(postSpy).not.toHaveBeenCalled();
    });

    it('refreshes UserSession by token.idirGuid and updates stored tokens and roles', async () => {
      const expiredTime = new Date(Date.now() - 60_000);
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: expiredTime,
          accessToken: 'old-access-token',
          refreshToken: 'old-refresh-token',
          idToken: 'old-id-token',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Reader],
          teams: [],
        },
      });

      const refreshedAccessToken = createAccessToken({
        idir_guid: TEST_USER.idirGuid,
        email: TEST_USER.email,
        sub: 'kc-sub-1',
        roles: [GlobalRole.PrivateAdmin],
        teamClientId: `${TEAM_SA_PREFIX}alpha`,
        teamRoles: ['member'],
      });

      const postSpy = jest.spyOn(axios, 'post').mockResolvedValueOnce({
        data: {
          access_token: refreshedAccessToken,
          refresh_token: 'new-refresh-token',
          id_token: 'new-id-token',
        },
      });

      const result = await jwtCallback({
        token: {
          idirGuid: TEST_USER.idirGuid,
          email: 'different-email@example.com',
        },
        account: null,
      } as any);

      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(result.idirGuid).toBe(TEST_USER.idirGuid);

      const updated = await prisma.userSession.findUnique({
        where: { idirGuid: TEST_USER.idirGuid },
      });
      expect(updated).not.toBeNull();
      expect(updated?.accessToken).toBe(refreshedAccessToken);
      expect(updated?.refreshToken).toBe('new-refresh-token');
      expect(updated?.idToken).toBe('new-id-token');
      expect(updated?.roles).toEqual([GlobalRole.PrivateAdmin]);
      expect(updated?.teams).toEqual([{ clientId: `${TEAM_SA_PREFIX}alpha`, roles: ['member'] }]);
      expect(updated!.nextTokenRefreshTime.getTime()).toBeGreaterThan(Date.now());
    });

    it('ends UserSession keyed by token.idirGuid when token refresh fails', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(Date.now() - 60_000),
          accessToken: 'stale-access-token',
          refreshToken: 'revoked-refresh-token',
          idToken: 'stale-id-token',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [{ clientId: `${TEAM_SA_PREFIX}beta`, roles: ['member'] }],
        },
      });

      const postSpy = jest.spyOn(axios, 'post').mockRejectedValueOnce(new Error('invalid_grant'));

      await jwtCallback({
        token: {
          idirGuid: TEST_USER.idirGuid,
          email: TEST_USER.email,
        },
        account: null,
      } as any);

      expect(postSpy).toHaveBeenCalledTimes(1);

      const ended = await prisma.userSession.findUnique({
        where: { idirGuid: TEST_USER.idirGuid },
      });
      expect(ended).not.toBeNull();
      expect(ended?.accessToken).toBe('');
      expect(ended?.refreshToken).toBe('');
      expect(ended?.roles).toEqual([]);
      expect(ended?.teams).toEqual([]);

      // Ensure no stray session record was created under the user's email
      const emailSession = await prisma.userSession.findUnique({
        where: { idirGuid: TEST_USER.email },
      });
      expect(emailSession).toBeNull();
    });

    describe('when the refresh request fails', () => {
      const nowSeconds = () => Math.floor(Date.now() / 1000);

      const keycloakError = (status: number | undefined, error?: string) =>
        new AxiosError(
          'Request failed',
          status ? 'ERR_BAD_RESPONSE' : 'ECONNABORTED',
          undefined,
          undefined,
          status ? ({ status, data: error ? { error } : {} } as any) : undefined,
        );

      const createDueSession = async (accessTokenExp: number) => {
        const accessToken = createAccessToken({
          idir_guid: TEST_USER.idirGuid,
          email: TEST_USER.email,
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          exp: accessTokenExp,
        });
        await prisma.userSession.create({
          data: {
            idirGuid: TEST_USER.idirGuid,
            nextTokenRefreshTime: new Date(Date.now() - 60_000),
            accessToken,
            refreshToken: 'refresh-token',
            idToken: 'id-token',
            sub: 'kc-sub-1',
            roles: [GlobalRole.Admin],
            teams: [],
          },
        });
        return accessToken;
      };

      const runRefresh = () =>
        jwtCallback({ token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email }, account: null } as any);

      const readSession = () => prisma.userSession.findUniqueOrThrow({ where: { idirGuid: TEST_USER.idirGuid } });

      it('revokes immediately when Keycloak rejects the refresh token, even before the access token expires', async () => {
        await createDueSession(nowSeconds() + 300);
        jest.spyOn(axios, 'post').mockRejectedValueOnce(keycloakError(400, 'invalid_grant'));

        await runRefresh();

        expect(await readSession()).toMatchObject({ accessToken: '', refreshToken: '', idToken: '', roles: [] });
      });

      it.each([
        ['a timeout', keycloakError(undefined)],
        ['a 503 response', keycloakError(503)],
        ['an invalid_client response', keycloakError(401, 'invalid_client')],
        ['a non-HTTP error', new Error('socket hang up')],
      ])('keeps the session and retries soon after %s while the access token is unexpired', async (_, error) => {
        const accessToken = await createDueSession(nowSeconds() + 300);
        jest.spyOn(axios, 'post').mockRejectedValueOnce(error);

        await runRefresh();

        const record = await readSession();
        expect(record).toMatchObject({
          accessToken,
          refreshToken: 'refresh-token',
          idToken: 'id-token',
          roles: [GlobalRole.Admin],
        });
        const retryInMs = record.nextTokenRefreshTime.getTime() - Date.now();
        expect(retryInMs).toBeGreaterThan(0);
        expect(retryInMs).toBeLessThanOrEqual(30_000);
        const session = await generateSession({
          session: {} as Session,
          token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email },
        });
        expect(session.requiresRelogin).toBe(false);
        expect(session.isAdmin).toBe(true);
      });

      it('revokes after a temporary failure once the access token has expired', async () => {
        await createDueSession(nowSeconds() - 1);
        jest.spyOn(axios, 'post').mockRejectedValueOnce(keycloakError(503));

        await runRefresh();

        expect(await readSession()).toMatchObject({ accessToken: '', refreshToken: '', idToken: '', roles: [] });
      });
    });

    it('does not refresh when nextTokenRefreshTime is in the future', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(Date.now() + 300_000),
          accessToken: 'fresh-access-token',
          refreshToken: 'fresh-refresh-token',
          idToken: 'fresh-id-token',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [],
        },
      });

      const postSpy = jest.spyOn(axios, 'post');

      await jwtCallback({
        token: {
          idirGuid: TEST_USER.idirGuid,
          email: TEST_USER.email,
        },
        account: null,
      } as any);

      expect(postSpy).not.toHaveBeenCalled();

      const untouched = await prisma.userSession.findUnique({
        where: { idirGuid: TEST_USER.idirGuid },
      });
      expect(untouched?.accessToken).toBe('fresh-access-token');
      expect(untouched?.roles).toEqual([GlobalRole.Admin]);
    });
  });

  describe('events.signOut', () => {
    const signOutEvent = authOptions.events!.signOut!;

    it('invalidates UserSession in MongoDB and creates a LOGOUT event', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(Date.now() + 300_000),
          accessToken: 'active-access-token',
          refreshToken: 'active-refresh-token',
          idToken: 'active-id-token',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [{ clientId: `${TEAM_SA_PREFIX}gamma`, roles: ['member'] }],
        },
      });

      await signOutEvent({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email },
      } as any);

      const sessionRecord = await prisma.userSession.findUnique({
        where: { idirGuid: TEST_USER.idirGuid },
      });
      expect(sessionRecord).not.toBeNull();
      expect(sessionRecord?.accessToken).toBe('');
      expect(sessionRecord?.refreshToken).toBe('');
      expect(sessionRecord?.roles).toEqual([]);
      expect(sessionRecord?.teams).toEqual([]);

      const logoutEvent = await prisma.event.findFirst({
        where: { userId: TEST_USER.id, type: EventType.LOGOUT },
      });
      expect(logoutEvent).not.toBeNull();
    });
  });

  describe('generateSession and createApiHandler enforcement', () => {
    it('returns cleared session with requiresRelogin=true when DB session is invalidated', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(),
          accessToken: '',
          refreshToken: '',
          idToken: '',
          sub: 'kc-sub-1',
          roles: [],
          teams: [],
        },
      });

      const session = await generateSession({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email, name: TEST_USER.displayName },
      });

      expect(session.requiresRelogin).toBe(true);
      expect(session.roles).toEqual([]);
      expect(session.teams).toEqual([]);
      expect(session.user.id).toBe('');
      expect(session.userId).toBeNull();
      expect(session.permissionList).toEqual([]);
      expect(Object.values(session.permissions).every((val) => val === false)).toBe(true);
    });

    it('returns cleared session with requiresRelogin=true when DB session does not exist', async () => {
      const session = await generateSession({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email, name: TEST_USER.displayName },
      });

      expect(session.requiresRelogin).toBe(true);
      expect(session.roles).toEqual([]);
      expect(session.user.id).toBe('');
      expect(session.permissionList).toEqual([]);
    });

    it('preserves explicitly provided service account userSession even with empty accessToken', async () => {
      const session = await generateSession({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email },
        userSession: {
          roles: [GlobalRole.Admin, GlobalRole.ServiceAccount],
          idirGuid: TEST_USER.idirGuid,
          teams: [],
          sub: 'kc-sub-sa',
          accessToken: '',
          refreshToken: '',
          idToken: '',
        },
      });

      expect(session.requiresRelogin).toBe(false);
      expect(session.isAdmin).toBe(true);
      expect(session.isServiceAccount).toBe(true);
      expect(session.isUser).toBe(true);
      expect(session.user.id).toBe(TEST_USER.id);
    });

    it('rejects requests with 401 in createApiHandler when session has requiresRelogin=true', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(Date.now() + 300_000),
          accessToken: 'active-token',
          refreshToken: 'active-refresh',
          idToken: 'active-id',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [],
        },
      });

      // Sign out to invalidate the server-side session
      await authOptions.events!.signOut!({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email },
      } as any);

      const invalidatedSession = await generateSession({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email, name: TEST_USER.displayName },
      });
      mockedGetServerSession.mockResolvedValue(invalidatedSession);

      const unprotectedHandler = createApiHandler({})(async () => OkResponse({ ok: true }));
      const roleProtectedHandler = createApiHandler({ roles: [GlobalRole.User] })(async () => OkResponse({ ok: true }));

      const req = new NextRequest(`${BASE_URL}/api/test`, { method: 'GET' });
      const res1 = await unprotectedHandler(req, {});
      const res2 = await roleProtectedHandler(req, {});

      expect(res1.status).toBe(401);
      expect(res2.status).toBe(401);
    });

    it('allows requests in createApiHandler when DB session is active', async () => {
      await prisma.userSession.create({
        data: {
          idirGuid: TEST_USER.idirGuid,
          nextTokenRefreshTime: new Date(Date.now() + 300_000),
          accessToken: 'active-token',
          refreshToken: 'active-refresh',
          idToken: 'active-id',
          sub: 'kc-sub-1',
          roles: [GlobalRole.Admin],
          teams: [],
        },
      });

      const activeSession = await generateSession({
        session: {} as Session,
        token: { idirGuid: TEST_USER.idirGuid, email: TEST_USER.email, name: TEST_USER.displayName },
      });
      expect(activeSession.requiresRelogin).toBe(false);
      expect(activeSession.isAdmin).toBe(true);

      mockedGetServerSession.mockResolvedValue(activeSession);

      const handler = createApiHandler({ roles: [GlobalRole.Admin] })(async ({ session }) =>
        OkResponse({ userId: session.user.id }),
      );
      const req = new NextRequest(`${BASE_URL}/api/test`, { method: 'GET' });
      const res = await handler(req, {});
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.userId).toBe(TEST_USER.id);
    });
  });
});

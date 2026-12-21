import { generateKeyPairSync } from 'crypto';
import { expect } from '@jest/globals';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { Session } from 'next-auth';
import { getServerSession } from 'next-auth/next';
import { TEAM_SA_PREFIX } from '@/constants';
import { OkResponse } from '@/core/responses';
import * as nodeUtils from '@/utils/node';

const mockAxiosGet = jest.fn();

jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return {
    ...actual,
    __esModule: true,
    default: {
      ...actual.default,
      get: (...args: any[]) => mockAxiosGet(...args),
    },
    get: (...args: any[]) => mockAxiosGet(...args),
  };
});

type VerifyFn = typeof nodeUtils.verifyKeycloakJwtTokenSafe;
let activeVerifyImpl: VerifyFn;

jest.mock('@/utils/node', () => {
  const actual = jest.requireActual<typeof import('@/utils/node')>('@/utils/node');
  return {
    ...actual,
    verifyKeycloakJwtTokenSafe: jest.fn((...args: Parameters<VerifyFn>) => activeVerifyImpl(...args)),
  };
});

const mockedGetServerSession = jest.mocked(getServerSession);

function createTestRsaKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

  return {
    kid,
    jwk: {
      ...publicJwk,
      kid,
      alg: 'RS256',
      use: 'sig',
    },
    privatePem,
  };
}

function createUnsignedToken(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.`;
}

describe('createApiHandler JWT verification', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    mockAxiosGet.mockReset();
    mockedGetServerSession.mockResolvedValue(null);
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.restoreAllMocks();
  });

  it('requires the configured OAuth client even with a browser session', async () => {
    const handler = (await import('./api-handler')).default({ keycloakOauth2: { clientId: 'registry-gitops-ci' } })(
      async () => OkResponse({ ok: true }),
    );
    mockedGetServerSession.mockResolvedValue({ roles: ['admin'] } as Session);
    expect((await handler(new NextRequest('http://localhost/api/oauth'), {})).status).toBe(401);
  });

  it('does not export parseKeycloakJwtTokenSafe from @/utils/node', () => {
    expect('parseKeycloakJwtTokenSafe' in nodeUtils).toBe(false);
  });

  it.each(['test', 'localdev', 'dev', 'prod', undefined])(
    'invokes verifyKeycloakJwtTokenSafe when APP_ENV is %s',
    async (appEnv) => {
      if (appEnv === undefined) {
        delete process.env.APP_ENV;
      } else {
        process.env.APP_ENV = appEnv;
      }

      const verifySpy = jest.fn<ReturnType<VerifyFn>, Parameters<VerifyFn>>(async () => ({
        azp: `${TEAM_SA_PREFIX}test`,
        service_account_type: 'team',
        roles: 'admin',
      }));
      activeVerifyImpl = verifySpy;

      let createApiHandler!: typeof import('./api-handler').default;
      jest.isolateModules(() => {
        createApiHandler = require('./api-handler').default;
      });

      const serviceAccountHandler = createApiHandler({ useServiceAccount: true })(async ({ session }) =>
        OkResponse({ roles: session.roles }),
      );
      const saReq = new NextRequest('http://localhost/api/test-sa', {
        method: 'GET',
        headers: { authorization: 'Bearer test-token' },
      });

      const saRes = await serviceAccountHandler(saReq, {});
      expect(saRes.status).toBe(200);
      expect(verifySpy).toHaveBeenCalledTimes(1);
      expect(verifySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          jwtToken: 'Bearer test-token',
          requiredClaims: ['service_account_type'],
        }),
      );

      verifySpy.mockClear();
      verifySpy.mockResolvedValueOnce({ azp: 'registry-gitops-ci' });

      const oauth2Handler = createApiHandler({
        keycloakOauth2: { clientId: 'registry-gitops-ci' },
      })(async ({ jwtData }) => OkResponse({ azp: jwtData.azp }));
      const oauthReq = new NextRequest('http://localhost/api/test-oauth', {
        method: 'POST',
        headers: { authorization: 'Bearer oauth-token' },
      });

      const oauthRes = await oauth2Handler(oauthReq, {});
      expect(oauthRes.status).toBe(200);
      expect(verifySpy).toHaveBeenCalledTimes(1);
      expect(verifySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          jwtToken: 'Bearer oauth-token',
          authorizedPresenter: 'registry-gitops-ci',
        }),
      );
    },
  );

  describe('with unmocked verifyKeycloakJwtTokenSafe', () => {
    const authUrl = 'https://auth.example.test/auth';
    const realm = 'api-handler-jwt-test';
    const issuer = `${authUrl}/realms/${realm}`;
    const trustedKey = createTestRsaKey('trusted-key-1');
    const untrustedKey = createTestRsaKey('trusted-key-1');

    function loadHandlerWithRealVerifier(appEnv?: string) {
      if (appEnv === undefined) {
        delete process.env.APP_ENV;
      } else {
        process.env.APP_ENV = appEnv;
      }
      process.env.AUTH_SERVER_URL = authUrl;
      process.env.AUTH_RELM = realm;

      let createApiHandler!: typeof import('./api-handler').default;
      jest.isolateModules(() => {
        const realJwt = jest.requireActual<typeof import('@/utils/node/jwt')>('@/utils/node/jwt');
        activeVerifyImpl = realJwt.verifyKeycloakJwtTokenSafe;
        createApiHandler = require('./api-handler').default;
      });
      return createApiHandler;
    }

    beforeEach(() => {
      mockAxiosGet.mockResolvedValue({
        data: { keys: [trustedKey.jwk] },
      });
    });

    it.each(['test', 'localdev', undefined])(
      'rejects unsigned Bearer tokens with 401 when APP_ENV is %s',
      async (appEnv) => {
        const createApiHandler = loadHandlerWithRealVerifier(appEnv);

        const saHandler = createApiHandler({ useServiceAccount: true })(async () => OkResponse({ ok: true }));
        const unsignedSaToken = createUnsignedToken({
          service_account_type: 'team',
          roles: 'admin',
          iss: issuer,
        });
        const saRes = await saHandler(
          new NextRequest('http://localhost/api/sa', {
            headers: { authorization: `Bearer ${unsignedSaToken}` },
          }),
          {},
        );
        expect(saRes.status).toBe(401);

        const oauthHandler = createApiHandler({
          keycloakOauth2: { clientId: 'registry-gitops-ci' },
        })(async () => OkResponse({ ok: true }));
        const unsignedOauthToken = createUnsignedToken({
          azp: 'registry-gitops-ci',
          iss: issuer,
        });
        const oauthRes = await oauthHandler(
          new NextRequest('http://localhost/api/oauth', {
            headers: { authorization: `Bearer ${unsignedOauthToken}` },
          }),
          {},
        );
        expect(oauthRes.status).toBe(401);
        expect(mockAxiosGet).toHaveBeenCalled();
      },
    );

    it('rejects tokens signed with an untrusted key with 401', async () => {
      const createApiHandler = loadHandlerWithRealVerifier('test');
      const handler = createApiHandler({ useServiceAccount: true })(async () => OkResponse({ ok: true }));

      const invalidSignedToken = jwt.sign({ service_account_type: 'team', roles: 'admin' }, untrustedKey.privatePem, {
        algorithm: 'RS256',
        keyid: untrustedKey.kid,
        issuer,
        expiresIn: '5m',
      });

      const res = await handler(
        new NextRequest('http://localhost/api/sa', {
          headers: { authorization: `Bearer ${invalidSignedToken}` },
        }),
        {},
      );
      expect(res.status).toBe(401);
      expect(mockAxiosGet).toHaveBeenCalled();
    });

    it('rejects malformed Bearer tokens with 401', async () => {
      const createApiHandler = loadHandlerWithRealVerifier('test');
      const handler = createApiHandler({ useServiceAccount: true })(async () => OkResponse({ ok: true }));

      const res = await handler(
        new NextRequest('http://localhost/api/sa', {
          headers: { authorization: 'Bearer not-a-jwt' },
        }),
        {},
      );
      expect(res.status).toBe(401);
    });

    it('accepts validly signed RS256 Bearer tokens', async () => {
      const createApiHandler = loadHandlerWithRealVerifier('test');
      const handler = createApiHandler({ useServiceAccount: true })(async ({ session }) =>
        OkResponse({ roles: session.roles }),
      );

      const validToken = jwt.sign(
        { azp: `${TEAM_SA_PREFIX}test`, service_account_type: 'team', roles: 'private-admin' },
        trustedKey.privatePem,
        {
          algorithm: 'RS256',
          keyid: trustedKey.kid,
          issuer,
          expiresIn: '5m',
        },
      );

      const res = await handler(
        new NextRequest('http://localhost/api/sa', {
          headers: { authorization: `Bearer ${validToken}` },
        }),
        {},
      );
      expect(res.status).toBe(200);
      expect(mockAxiosGet).toHaveBeenCalledTimes(1);
      const data = await res.json();
      expect(data.roles).toContain('private-admin');
    });
  });
});

import { generateKeyPairSync } from 'crypto';
import { expect } from '@jest/globals';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import { logger } from '@/core/logging';
import * as jwtModule from './jwt';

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

describe('utils/node/jwt', () => {
  const authUrl = 'https://auth.example.test/auth';
  const realm = 'jwt-unit-test';
  const issuer = `${authUrl}/realms/${realm}`;
  const trustedKey = createTestRsaKey('jwt-unit-key-1');
  const untrustedKey = createTestRsaKey('jwt-unit-key-1');

  beforeEach(() => {
    jest.spyOn(axios, 'get').mockResolvedValue({
      data: { keys: [trustedKey.jwk] },
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not export parseKeycloakJwtTokenSafe', () => {
    expect('parseKeycloakJwtTokenSafe' in jwtModule).toBe(false);
  });

  it('returns decoded payload for a validly signed token', async () => {
    const token = jwt.sign({ service_account_type: 'team', azp: 'registry-gitops-ci' }, trustedKey.privatePem, {
      algorithm: 'RS256',
      keyid: trustedKey.kid,
      issuer,
      expiresIn: '5m',
    });

    const result = await jwtModule.verifyKeycloakJwtTokenSafe({
      authUrl,
      realm,
      jwtToken: `Bearer ${token}`,
      authorizedPresenter: 'registry-gitops-ci',
      requiredClaims: ['service_account_type'],
    });

    expect(result).toEqual(
      expect.objectContaining({
        service_account_type: 'team',
        azp: 'registry-gitops-ci',
        iss: issuer,
      }),
    );
  });

  it('returns null and omits raw token strings from logger.error on verification failure', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);

    const invalidToken = jwt.sign({ service_account_type: 'team' }, untrustedKey.privatePem, {
      algorithm: 'RS256',
      keyid: untrustedKey.kid,
      issuer,
      expiresIn: '5m',
    });
    const rawHeader = `Bearer ${invalidToken}`;

    const result = await jwtModule.verifyKeycloakJwtTokenSafe({
      authUrl,
      realm,
      jwtToken: rawHeader,
      requiredClaims: ['service_account_type'],
    });

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const [message, metadata] = errorSpy.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(message).toBe('verifyKeycloakJwtTokenSafe:');
    expect(metadata).toEqual({ errorType: 'JsonWebTokenError' });
    expect(metadata).not.toHaveProperty('token');

    const serializedArgs = JSON.stringify(errorSpy.mock.calls);
    expect(serializedArgs).not.toContain(invalidToken);
    expect(serializedArgs).not.toContain(rawHeader);
  });

  it('returns null for unsigned tokens without logging the raw token', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ service_account_type: 'team', iss: issuer })).toString('base64url');
    const unsignedToken = `${header}.${payload}.`;

    const result = await jwtModule.verifyKeycloakJwtTokenSafe({
      authUrl,
      realm,
      jwtToken: `Bearer ${unsignedToken}`,
      requiredClaims: ['service_account_type'],
    });

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(unsignedToken);
  });

  it('returns null when required claims are missing', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    const token = jwt.sign({ azp: 'registry-gitops-ci' }, trustedKey.privatePem, {
      algorithm: 'RS256',
      keyid: trustedKey.kid,
      issuer,
      expiresIn: '5m',
    });

    const result = await jwtModule.verifyKeycloakJwtTokenSafe({
      authUrl,
      realm,
      jwtToken: `Bearer ${token}`,
      requiredClaims: ['service_account_type'],
    });

    expect(result).toBeNull();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(token);
  });
});

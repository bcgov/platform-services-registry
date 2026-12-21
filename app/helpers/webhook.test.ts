import dns from 'node:dns';
import { expect, jest } from '@jest/globals';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { encodeBasicAuthorization, generateHubSignatures } from '@/utils/node';
import { decryptWebhookSecret, encryptWebhookSecret, isEncryptedWebhookSecret } from '@/utils/node/webhook-crypto';
import { createSafeWebhookHttpsAgent, sendWebhookMessage } from './webhook';

describe('sendWebhookMessage & DNS-pinned egress (SEC-29)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('blocks DNS resolution to private/reserved IPs while allowing public IPs', async () => {
    const privateLookup = ((
      _host: string,
      _opts: dns.LookupAllOptions,
      cb: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void,
    ) => {
      cb(null, [{ address: '10.96.0.15', family: 4 }]);
    }) as unknown as typeof dns.lookup;

    const blockedAgent = createSafeWebhookHttpsAgent(privateLookup);
    const blockedErr = await new Promise<Error | null>((resolve) => {
      blockedAgent.options.lookup!('evil-rebind.example.com', { all: false }, (err) => resolve(err));
    });
    expect(blockedErr?.message).toContain('Blocked webhook delivery to non-public IP address');

    const publicLookup = ((
      _host: string,
      _opts: dns.LookupAllOptions,
      cb: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void,
    ) => {
      cb(null, [{ address: '93.184.216.34', family: 4 }]);
    }) as unknown as typeof dns.lookup;

    const allowedAgent = createSafeWebhookHttpsAgent(publicLookup);
    const resolvedIp = await new Promise<string>((resolve, reject) => {
      allowedAgent.options.lookup!('hooks.example.com', { all: false }, (err, address) => {
        if (err) reject(err);
        else resolve(address as string);
      });
    });
    expect(resolvedIp).toBe('93.184.216.34');
  });

  it('decrypts stored credentials, disables redirects, opportunistically upgrades plaintext, and sanitizes error logs', async () => {
    const licencePlate = 'wh0029';
    await prisma.privateCloudProductWebhook.deleteMany({ where: { licencePlate } });

    // Seed a legacy plaintext secret + encrypted password to verify both decryption and opportunistic re-encryption
    await prisma.privateCloudProductWebhook.create({
      data: {
        licencePlate,
        url: 'https://hooks.example.gov.bc.ca/provisioned',
        secret: 'legacy-plain-secret', // pragma: allowlist secret
        username: 'hook-user',
        password: encryptWebhookSecret('hook-password', licencePlate),
      },
    });

    const postSpy = jest.spyOn(axios, 'post').mockResolvedValueOnce({ status: 200, data: { ok: true } });
    const payload = { action: 'EDIT', product: { licencePlate } };

    await sendWebhookMessage(licencePlate, payload);

    expect(postSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, calledBody, calledConfig] = postSpy.mock.calls[0];
    expect(calledUrl).toBe('https://hooks.example.gov.bc.ca/provisioned');
    expect(calledBody).toEqual(payload);
    expect(calledConfig?.maxRedirects).toBe(0);
    expect(calledConfig?.proxy).toBe(false);
    expect(calledConfig?.headers).toEqual({
      ...(() => {
        const sigs = generateHubSignatures(JSON.stringify(payload), 'legacy-plain-secret');
        return {
          'X-Hub-Signature': sigs.sha1,
          'X-Hub-Signature-256': sigs.sha256,
        };
      })(),
      Authorization: encodeBasicAuthorization('hook-user', 'hook-password'),
    });

    // Legacy plaintext secret was opportunistically upgraded to AES-256-GCM ciphertext in MongoDB
    const upgraded = await prisma.privateCloudProductWebhook.findUniqueOrThrow({ where: { licencePlate } });
    expect(isEncryptedWebhookSecret(upgraded.secret)).toBe(true);
    expect(decryptWebhookSecret(upgraded.secret, licencePlate)).toBe('legacy-plain-secret');

    // Simulate a failing webhook call and ensure Authorization / signature headers are never logged
    const axiosErr = new AxiosError(
      'Request failed with status code 502',
      'ERR_BAD_RESPONSE',
      {
        headers: new AxiosHeaders({
          Authorization: 'Basic super-sensitive-header',
          'X-Hub-Signature-256': 'sha256=super-sensitive-sig',
        }),
      },
      {},
      {
        status: 502,
        statusText: 'Bad Gateway',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: 'bad gateway',
      },
    );
    postSpy.mockRejectedValueOnce(axiosErr);
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);

    await sendWebhookMessage(licencePlate, payload);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const serializedLogArgs = JSON.stringify(errorSpy.mock.calls[0]);
    expect(serializedLogArgs).not.toContain('super-sensitive-header');
    expect(serializedLogArgs).not.toContain('super-sensitive-sig');
    expect(serializedLogArgs).toContain('502');
  });
});

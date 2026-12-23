import { expect } from '@jest/globals';
import { decryptWebhookSecret, encryptWebhookSecret, isEncryptedWebhookSecret } from './webhook-crypto';

describe('webhook-crypto AES-256-GCM encryption (SEC-29)', () => {
  const originalWebhookKey = process.env.WEBHOOK_ENCRYPTION_KEY;
  const originalNextAuthSecret = process.env.NEXTAUTH_SECRET;

  afterEach(() => {
    if (originalWebhookKey === undefined) {
      delete process.env.WEBHOOK_ENCRYPTION_KEY;
    } else {
      process.env.WEBHOOK_ENCRYPTION_KEY = originalWebhookKey;
    }

    if (originalNextAuthSecret === undefined) {
      delete process.env.NEXTAUTH_SECRET;
    } else {
      process.env.NEXTAUTH_SECRET = originalNextAuthSecret;
    }
  });

  it('encrypts with random IVs and binds ciphertext to licencePlate AAD', () => {
    process.env.WEBHOOK_ENCRYPTION_KEY = 'unit-test-dedicated-webhook-key-material';

    const first = encryptWebhookSecret('my-webhook-secret', 'ab12cd');
    const second = encryptWebhookSecret('my-webhook-secret', 'ab12cd');

    expect(isEncryptedWebhookSecret(first)).toBe(true);
    expect(isEncryptedWebhookSecret(second)).toBe(true);
    expect(first).not.toBe(second);
    expect(first).not.toContain('my-webhook-secret');

    expect(decryptWebhookSecret(first, 'ab12cd')).toBe('my-webhook-secret');
    expect(() => decryptWebhookSecret(first, 'ef34gh')).toThrow('Failed to authenticate or decrypt webhook credential');
  });

  it('rejects tampered ciphertexts and authentication tags', () => {
    process.env.WEBHOOK_ENCRYPTION_KEY = 'unit-test-dedicated-webhook-key-material';

    const encrypted = encryptWebhookSecret('top-secret-password', 'ab12cd')!;
    const parts = encrypted.split(':');
    const tamperedTag = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA:${parts[4]}`;

    expect(() => decryptWebhookSecret(tamperedTag, 'ab12cd')).toThrow();
  });

  it('supports key rotation from NEXTAUTH_SECRET fallback to WEBHOOK_ENCRYPTION_KEY and legacy plaintext reads', () => {
    delete process.env.WEBHOOK_ENCRYPTION_KEY;
    process.env.NEXTAUTH_SECRET = 'fallback-nextauth-secret-for-rotation'; // pragma: allowlist secret

    const encryptedUnderFallback = encryptWebhookSecret('rotating-secret', 'ab12cd');

    process.env.WEBHOOK_ENCRYPTION_KEY = 'new-dedicated-vault-webhook-key';
    expect(decryptWebhookSecret(encryptedUnderFallback, 'ab12cd')).toBe('rotating-secret');

    const encryptedUnderDedicated = encryptWebhookSecret('new-secret', 'ab12cd');
    expect(decryptWebhookSecret(encryptedUnderDedicated, 'ab12cd')).toBe('new-secret');

    // Legacy plaintext stored before encryption rollout remains readable until upgraded
    expect(decryptWebhookSecret('legacy-plaintext-secret', 'ab12cd')).toBe('legacy-plaintext-secret');
    expect(encryptWebhookSecret('', 'ab12cd')).toBeNull();
    expect(decryptWebhookSecret(null, 'ab12cd')).toBeNull();
  });
});

import crypto from 'node:crypto';

const ENCRYPTED_PREFIX = 'enc:v1:';
const IV_BYTE_LENGTH = 12;
const AUTH_TAG_BYTE_LENGTH = 16;
const KEY_BYTE_LENGTH = 32;
const HKDF_SALT = 'bcgov-pltsvc-webhook-salt-v1';
const HKDF_INFO = 'private-cloud-product-webhook:aes-256-gcm:v1';

function deriveAes256Key(secretMaterial: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(secretMaterial, 'utf8'), HKDF_SALT, HKDF_INFO, KEY_BYTE_LENGTH),
  );
}

function getWebhookEncryptionKeys(): { primary: Buffer; fallbacks: Buffer[] } {
  const dedicatedKey = process.env.WEBHOOK_ENCRYPTION_KEY?.trim() || '';
  const nextAuthSecret = process.env.NEXTAUTH_SECRET?.trim() || '';

  if (dedicatedKey) {
    const fallbacks = nextAuthSecret && nextAuthSecret !== dedicatedKey ? [deriveAes256Key(nextAuthSecret)] : [];
    return {
      primary: deriveAes256Key(dedicatedKey),
      fallbacks,
    };
  }

  if (nextAuthSecret) {
    return {
      primary: deriveAes256Key(nextAuthSecret),
      fallbacks: [],
    };
  }

  throw new Error('Webhook encryption key is not configured (set WEBHOOK_ENCRYPTION_KEY or NEXTAUTH_SECRET)');
}

export function isEncryptedWebhookSecret(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith(ENCRYPTED_PREFIX);
}

export function encryptWebhookSecret(plaintext: string | null | undefined, licencePlate: string): string | null {
  if (!plaintext) {
    return null;
  }

  const { primary } = getWebhookEncryptionKeys();
  const iv = crypto.randomBytes(IV_BYTE_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', primary, iv, { authTagLength: AUTH_TAG_BYTE_LENGTH });
  cipher.setAAD(Buffer.from(licencePlate, 'utf8'));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENCRYPTED_PREFIX}${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString(
    'base64url',
  )}`;
}

export function decryptWebhookSecret(storedValue: string | null | undefined, licencePlate: string): string | null {
  if (!storedValue) {
    return null;
  }

  if (!isEncryptedWebhookSecret(storedValue)) {
    return storedValue;
  }

  const payload = storedValue.slice(ENCRYPTED_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new Error('Malformed encrypted webhook credential');
  }

  const [ivB64, tagB64, ciphertextB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ciphertextB64, 'base64url');

  if (iv.length !== IV_BYTE_LENGTH || authTag.length !== AUTH_TAG_BYTE_LENGTH) {
    throw new Error('Invalid IV or authentication tag length in encrypted webhook credential');
  }

  const { primary, fallbacks } = getWebhookEncryptionKeys();
  const candidateKeys = [primary, ...fallbacks];
  const aad = Buffer.from(licencePlate, 'utf8');

  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTE_LENGTH });
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Try next fallback key if configured
    }
  }

  throw new Error('Failed to authenticate or decrypt webhook credential');
}

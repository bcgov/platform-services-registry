import dns from 'node:dns';
import https from 'node:https';
import axios from 'axios';
import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { isNonPublicIpAddress, validateWebhookUrlStructure } from '@/utils/js/webhook-url';
import { generateHubSignatures, encodeBasicAuthorization } from '@/utils/node';
import { decryptWebhookSecret, encryptWebhookSecret, isEncryptedWebhookSecret } from '@/utils/node/webhook-crypto';

export function createSafeWebhookHttpsAgent(lookupFn: typeof dns.lookup = dns.lookup) {
  return new https.Agent({
    lookup(hostname, options, callback) {
      lookupFn(hostname, { all: true, verbatim: true }, (err, addresses) => {
        if (err) {
          callback(err, '', 4);
          return;
        }

        if (!addresses || addresses.length === 0) {
          callback(new Error('Webhook hostname did not resolve to any IP address'), '', 4);
          return;
        }

        for (const record of addresses) {
          if (isNonPublicIpAddress(record.address)) {
            callback(new Error('Blocked webhook delivery to non-public IP address'), '', 4);
            return;
          }
        }

        if (typeof options === 'object' && options.all) {
          callback(null, addresses);
          return;
        }

        callback(null, addresses[0].address, addresses[0].family);
      });
    },
  });
}

export async function sendWebhookMessage(licencePlate: string, data: any) {
  const webhookInfo = await prisma.privateCloudProductWebhook.findUnique({ where: { licencePlate } });
  if (!webhookInfo?.url) return null;

  const urlCheck = validateWebhookUrlStructure(webhookInfo.url);
  if (!urlCheck.valid) {
    logger.warn('Skipped private cloud webhook delivery due to invalid URL', {
      licencePlate,
      reason: urlCheck.reason,
    });
    return null;
  }

  let secret: string | null = null;
  let password: string | null = null;

  try {
    secret = decryptWebhookSecret(webhookInfo.secret, licencePlate);
    password = decryptWebhookSecret(webhookInfo.password, licencePlate);
  } catch (error) {
    logger.error('Failed to decrypt private cloud webhook credentials', {
      licencePlate,
      message: error instanceof Error ? error.message : 'Decryption failed',
    });
    return null;
  }

  // Opportunistically encrypt legacy plaintext credentials at rest on first use
  const needsSecretUpgrade = Boolean(webhookInfo.secret && !isEncryptedWebhookSecret(webhookInfo.secret));
  const needsPasswordUpgrade = Boolean(webhookInfo.password && !isEncryptedWebhookSecret(webhookInfo.password));
  if (needsSecretUpgrade || needsPasswordUpgrade) {
    await prisma.privateCloudProductWebhook
      .update({
        where: { id: webhookInfo.id },
        data: {
          ...(needsSecretUpgrade ? { secret: encryptWebhookSecret(secret, licencePlate) } : {}),
          ...(needsPasswordUpgrade ? { password: encryptWebhookSecret(password, licencePlate) } : {}),
        },
      })
      .catch((error) => {
        logger.warn('Failed to re-encrypt legacy webhook credentials', {
          licencePlate,
          message: error instanceof Error ? error.message : 'Update failed',
        });
      });
  }

  let headers: Record<string, string> = {};
  if (secret) {
    const signatures = generateHubSignatures(JSON.stringify(data), secret);
    headers = {
      'X-Hub-Signature': signatures.sha1,
      'X-Hub-Signature-256': signatures.sha256,
    };
  }

  if (webhookInfo.username && password) {
    const basicAuth = encodeBasicAuthorization(webhookInfo.username, password);
    headers.Authorization = basicAuth;
  }

  return axios
    .post(webhookInfo.url, data, {
      signal: AbortSignal.timeout(5000),
      maxRedirects: 0,
      proxy: false,
      httpsAgent: createSafeWebhookHttpsAgent(),
      headers,
    })
    .catch((error) => {
      logger.error('Failed to deliver private cloud webhook', {
        licencePlate,
        status: axios.isAxiosError(error) ? error.response?.status : undefined,
        code: axios.isAxiosError(error) ? error.code : undefined,
        message: error instanceof Error ? error.message : 'Unknown webhook error',
      });
      return null;
    });
}

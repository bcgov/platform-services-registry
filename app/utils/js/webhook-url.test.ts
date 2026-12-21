import { expect } from '@jest/globals';
import { isNonPublicIpAddress, validateWebhookUrlStructure } from './webhook-url';

describe('webhook-url SSRF validation (SEC-29)', () => {
  it('accepts valid public HTTPS endpoints on default port 443', () => {
    expect(validateWebhookUrlStructure('https://hooks.example.gov.bc.ca/deploy').valid).toBe(true);
    expect(validateWebhookUrlStructure('https://hooks.example.com:443/v1/notify').valid).toBe(true);
    expect(validateWebhookUrlStructure('https://93.184.216.34/webhook').valid).toBe(true);
    expect(validateWebhookUrlStructure('https://[2606:2800:220:1:248:1893:25c8:1946]/webhook').valid).toBe(true);
  });

  it('rejects non-HTTPS schemes, non-443 ports, and embedded URL credentials', () => {
    expect(validateWebhookUrlStructure('http://hooks.example.com/webhook')).toEqual({
      valid: false,
      reason: 'The URL must start with https://',
    });
    expect(validateWebhookUrlStructure('https://hooks.example.com:8443/webhook')).toEqual({
      valid: false,
      reason: 'Webhook URL must use standard HTTPS port 443',
    });
    const urlWithCreds = 'https://user:pass@hooks.example.com/webhook'; // pragma: allowlist secret
    expect(validateWebhookUrlStructure(urlWithCreds)).toEqual({
      valid: false,
      reason: 'Webhook URL must not include embedded credentials',
    });
  });

  it('rejects internal Kubernetes, OpenShift, and local hostnames', () => {
    const internalUrls = [
      'https://localhost/hook',
      'https://weasyprint/render',
      'https://keycloak/auth',
      'https://weasyprint.101ed4-dev.svc/render',
      'https://secdash-airflow.101ed4-tools.svc.cluster.local/api',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://printer.local/hook',
      'https://api.internal/hook',
    ];

    for (const url of internalUrls) {
      expect(validateWebhookUrlStructure(url).valid).toBe(false);
    }
  });

  it('rejects private, loopback, link-local, CGNAT, and IPv6-mapped non-public IPs', () => {
    const blockedUrls = [
      'https://127.0.0.1/hook',
      'https://127.1/hook',
      'https://2130706433/hook',
      'https://0x7f000001/hook',
      'https://10.96.0.1/hook',
      'https://172.16.0.1/hook',
      'https://172.31.255.254/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data/',
      'https://100.64.0.10/hook',
      'https://0.0.0.0/hook',
      'https://[::1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[::ffff:169.254.169.254]/hook',
      'https://[64:ff9b::10.0.0.1]/hook',
      'https://[fd12:3456:789a::1]/hook',
      'https://[fe80::1]/hook',
      'https://[2002:0a00:0001::1]/hook',
    ];

    for (const url of blockedUrls) {
      expect(validateWebhookUrlStructure(url).valid).toBe(false);
    }
  });

  it('classifies public vs non-public IP literals accurately for DNS pinning', () => {
    expect(isNonPublicIpAddress('10.0.0.5')).toBe(true);
    expect(isNonPublicIpAddress('172.20.1.4')).toBe(true);
    expect(isNonPublicIpAddress('192.168.0.1')).toBe(true);
    expect(isNonPublicIpAddress('169.254.169.254')).toBe(true);
    expect(isNonPublicIpAddress('::1')).toBe(true);
    expect(isNonPublicIpAddress('::ffff:10.0.0.1')).toBe(true);
    expect(isNonPublicIpAddress('fe80::1%eth0')).toBe(true);
    expect(isNonPublicIpAddress('not-an-ip')).toBe(true);

    expect(isNonPublicIpAddress('172.15.255.255')).toBe(false);
    expect(isNonPublicIpAddress('172.32.0.1')).toBe(false);
    expect(isNonPublicIpAddress('93.184.216.34')).toBe(false);
    expect(isNonPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });
});

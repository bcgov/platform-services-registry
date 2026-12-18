import { NextRequest } from 'next/server';

const ORIGINAL_SECURE_HEADERS = process.env.SECURE_HEADERS;

async function loadMiddleware(secureHeaders: string) {
  jest.resetModules();
  process.env.SECURE_HEADERS = secureHeaders;
  const mod = await import('./middleware');
  return mod.middleware;
}

function createRequestWithSensitiveHeaders() {
  return new NextRequest('https://registry.example.gov.bc.ca/private-cloud/products/all', {
    headers: {
      cookie: '__Secure-next-auth.session-token=secret-jwt',
      authorization: 'Bearer secret',
      'x-custom-header': 'custom-request-value',
      'x-internal-token': 'internal-secret',
    },
  });
}

describe('middleware response headers', () => {
  afterAll(() => {
    if (ORIGINAL_SECURE_HEADERS === undefined) {
      delete process.env.SECURE_HEADERS;
    } else {
      process.env.SECURE_HEADERS = ORIGINAL_SECURE_HEADERS;
    }
  });

  it('does not reflect incoming request headers and sets CSP when SECURE_HEADERS is true', async () => {
    const middleware = await loadMiddleware('true');
    const request = createRequestWithSensitiveHeaders();

    const response = middleware(request);

    expect(response.headers.get('cookie')).toBeNull();
    expect(response.headers.get('authorization')).toBeNull();
    expect(response.headers.get('x-custom-header')).toBeNull();
    expect(response.headers.get('x-internal-token')).toBeNull();

    const csp = response.headers.get('content-security-policy');
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");

    // Upstream request rendering still receives forwarded CSP and nonce headers.
    expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(csp);
    expect(response.headers.get('x-middleware-request-x-nonce')).toBeTruthy();
  });

  it('does not reflect incoming request headers when SECURE_HEADERS is false', async () => {
    const middleware = await loadMiddleware('false');
    const request = createRequestWithSensitiveHeaders();

    const response = middleware(request);

    expect(response.headers.get('cookie')).toBeNull();
    expect(response.headers.get('authorization')).toBeNull();
    expect(response.headers.get('x-custom-header')).toBeNull();
    expect(response.headers.get('x-internal-token')).toBeNull();
    expect(response.headers.get('content-security-policy')).toBeNull();
  });
});

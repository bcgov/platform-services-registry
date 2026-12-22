import { signOut as appSignOut } from 'next-auth/react';
import { buildLogoutUrl, signOut } from './auth';

jest.mock('next-auth/react', () => ({ signOut: jest.fn() }));

const LOGOUT_URL = 'https://sso.example.com/auth/realms/test/protocol/openid-connect/logout';
const ORIGIN = 'https://registry.example.com';

describe('buildLogoutUrl', () => {
  it('sends the ID token and client ID when the session has an ID token', () => {
    const url = new URL(buildLogoutUrl(LOGOUT_URL, 'id-token', 'pltsvc', ORIGIN));

    expect(url.origin + url.pathname).toBe(LOGOUT_URL);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(ORIGIN);
    expect(url.searchParams.get('id_token_hint')).toBe('id-token');
    expect(url.searchParams.get('client_id')).toBe('pltsvc');
  });

  it('omits an empty ID token and still identifies the client', () => {
    const url = new URL(buildLogoutUrl(LOGOUT_URL, '', 'pltsvc', ORIGIN));

    expect(url.searchParams.has('id_token_hint')).toBe(false);
    expect(url.searchParams.get('client_id')).toBe('pltsvc');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(ORIGIN);
  });

  it('falls back to the app origin when the logout URL is not loaded', () => {
    expect(buildLogoutUrl('', 'id-token', 'pltsvc', ORIGIN)).toBe(ORIGIN);
  });

  it('encodes parameter values', () => {
    const url = buildLogoutUrl(LOGOUT_URL, 'a&b=c', 'pltsvc', ORIGIN);

    expect(url).toContain('id_token_hint=a%26b%3Dc');
    expect(new URL(url).searchParams.get('id_token_hint')).toBe('a&b=c');
  });
});

describe('signOut', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    globalThis.window = { location: { origin: ORIGIN, href: ORIGIN } } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it('allows a retry after the app sign-out fails, then ignores repeat calls', async () => {
    const appSignOutMock = jest.mocked(appSignOut);
    appSignOutMock.mockRejectedValueOnce(new Error('network error')).mockResolvedValue(undefined as never);

    await expect(signOut(LOGOUT_URL, 'id-token', 'pltsvc')).rejects.toThrow('network error');
    await signOut(LOGOUT_URL, 'id-token', 'pltsvc');
    await signOut(LOGOUT_URL, 'id-token', 'pltsvc');

    expect(appSignOutMock).toHaveBeenCalledTimes(2);
    expect(new URL(window.location.href).searchParams.get('client_id')).toBe('pltsvc');
  });
});

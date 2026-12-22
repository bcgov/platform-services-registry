import { signOut as appSignOut } from 'next-auth/react';

export function buildLogoutUrl(logoutUrl: string, idToken: string, clientId: string, origin: string) {
  const url = new URL(logoutUrl);
  url.searchParams.set('post_logout_redirect_uri', origin);
  // Keycloak needs id_token_hint or client_id to accept a post-logout redirect.
  // Revoked sessions have no ID token, so always identify the client.
  if (clientId) url.searchParams.set('client_id', clientId);
  if (idToken) url.searchParams.set('id_token_hint', idToken);
  return url.toString();
}

export async function signOut(logoutUrl: string, idToken: string, clientId: string) {
  // 1. Sign out from our App.
  await appSignOut({ redirect: false });
  // 2. Sign out from the Keycloak.
  window.location.href = buildLogoutUrl(logoutUrl, idToken, clientId, window.location.origin);
}

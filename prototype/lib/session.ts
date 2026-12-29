'use client';

import { useSyncExternalStore } from 'react';
import { findPersona, type Persona } from '@/lib/personas';

const SESSION_KEY = 'prototype.session';
export const POST_LOGIN_REDIRECT_KEY = 'postLoginRedirect';

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface Session {
  status: SessionStatus;
  persona: Persona | null;
}

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep other tabs in sync.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SESSION_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function readPersonaId() {
  try {
    return window.localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

const getServerPersonaId = () => null;

const subscribeNoop = () => () => {};

export function useSession(): Session {
  const personaId = useSyncExternalStore(subscribe, readPersonaId, getServerPersonaId);
  // False during the server render and hydration, so pages don't redirect before localStorage is read.
  const isClient = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );

  if (!isClient) return { status: 'loading', persona: null };

  const persona = findPersona(personaId) ?? null;
  return { status: persona ? 'authenticated' : 'unauthenticated', persona };
}

export function login(personaId: string) {
  if (!findPersona(personaId)) throw new Error(`Unknown persona: ${personaId}`);
  window.localStorage.setItem(SESSION_KEY, personaId);
  notify();
}

// Mock of the registry's signIn: the real one redirects to Keycloak, this one to the mock /login page.
export function signIn({ callbackUrl }: { callbackUrl: string }) {
  storePostLoginRedirect(callbackUrl);
  window.location.assign('/login/');
}

export function logout() {
  window.localStorage.removeItem(SESSION_KEY);
  window.localStorage.removeItem(POST_LOGIN_REDIRECT_KEY);
  notify();
}

export function storePostLoginRedirect(path: string) {
  window.localStorage.setItem(POST_LOGIN_REDIRECT_KEY, path);
}

// Returns a safe same-origin path, or the default, and clears the stored value.
export function takePostLoginRedirect(defaultPath = '/products') {
  const stored = window.localStorage.getItem(POST_LOGIN_REDIRECT_KEY);
  window.localStorage.removeItem(POST_LOGIN_REDIRECT_KEY);
  if (!stored || !stored.startsWith('/') || stored.startsWith('//') || stored.startsWith('/login')) {
    return defaultPath;
  }
  return stored;
}

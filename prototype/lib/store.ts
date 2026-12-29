'use client';

import { useSyncExternalStore } from 'react';
import { createSampleData, SAMPLE_DATA_VERSION } from '@/lib/sample-data';
import type { PrototypeData } from '@/lib/types';

const DATA_KEY = 'prototype.data';

const SAMPLE_DATA = createSampleData();

const listeners = new Set<() => void>();

// Cache the parsed snapshot by its raw string so useSyncExternalStore gets a stable reference.
let cachedRaw: string | null = null;
let cachedData: PrototypeData = SAMPLE_DATA;

function notify() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === DATA_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function parse(raw: string | null): PrototypeData {
  if (!raw) return SAMPLE_DATA;
  try {
    const data = JSON.parse(raw) as PrototypeData;
    return data?.version === SAMPLE_DATA_VERSION ? data : SAMPLE_DATA;
  } catch {
    return SAMPLE_DATA;
  }
}

function readData(): PrototypeData {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(DATA_KEY);
  } catch {
    return SAMPLE_DATA;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedData = parse(raw);
  }
  return cachedData;
}

const getServerData = () => SAMPLE_DATA;

export function usePrototypeData(): PrototypeData {
  return useSyncExternalStore(subscribe, readData, getServerData);
}

// The updater gets a copy, so it may either mutate it or return a new object.
export function updatePrototypeData(updater: (data: PrototypeData) => PrototypeData | void) {
  const draft = structuredClone(readData());
  const next = updater(draft) ?? draft;
  window.localStorage.setItem(DATA_KEY, JSON.stringify({ ...next, version: SAMPLE_DATA_VERSION }));
  notify();
}

// Restores the sample data. Leaves the mock login session alone.
export function resetDemoData() {
  window.localStorage.removeItem(DATA_KEY);
  notify();
}

export type IdPrefix = 'TM' | 'PD' | 'RS';

export function generateId(prefix: IdPrefix) {
  const data = readData();
  const existing = new Set([...data.teams, ...data.products, ...data.resources].map((record) => record.id));
  let id: string;
  do {
    id = `${prefix}-${String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0')}`;
  } while (existing.has(id));
  return id;
}

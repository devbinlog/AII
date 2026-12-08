/**
 * AII — Mock namespaces (E2E test isolation, WS-16)
 *
 * A namespace is a private, freshly seeded copy of the in-memory mock data (users, artists,
 * stage, campaigns, artworks, sessions … and the WS-13 builder drafts). Each Playwright test
 * gets its own, so tests never see each other's writes and can run in any order or project.
 *
 * Boundary (all three must hold, checked on the server for every request):
 * - NODE_ENV !== "production"
 * - NEXT_PUBLIC_DATA_MODE === "MOCK_ONLY"
 * - AII_E2E_MOCK_NAMESPACES === "1" (set only by the Playwright web server / `npm run dev:e2e`)
 * Otherwise the header is ignored and nothing here allocates anything.
 *
 * A namespace selects WHICH copy of the mock data a request reads; it never authenticates.
 * Sessions live inside the namespace, so the usual sign-in, role and ownership checks run
 * unchanged against that copy — and a session from one namespace is unknown in another.
 *
 * Request flow: browser pages, client fetches, RSC/navigation requests and Playwright
 * APIRequestContexts all carry the header (Playwright `extraHTTPHeaders`). Server code reads
 * it with `headers()` at the repository boundary (`withRequestNamespace`) and runs the
 * repository call inside an AsyncLocalStorage scope; the mock adapters resolve their store
 * from that scope. The app performs no server-side self-fetches, so there is no hop that
 * could drop the header. Requests without the header use the shared store and are counted
 * (`defaultAccesses`), so the E2E teardown can fail a run that leaked into shared data.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export const MOCK_NAMESPACE_HEADER = "x-aii-mock-ns";
/** Lower-case letters, digits and dashes; 1..96 chars; starts with a letter or digit. */
export const MOCK_NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,95}$/;
export const MAX_NAMESPACES = 64;
export const NAMESPACE_IDLE_MS = 20 * 60 * 1000;

export class InvalidMockNamespaceError extends Error {
  constructor() {
    super("INVALID_MOCK_NAMESPACE");
  }
}

interface NamespaceEntry {
  createdAt: number;
  lastUsed: number;
  slots: Map<string, unknown>;
}

interface NamespaceState {
  storage: AsyncLocalStorage<string>;
  entries: Map<string, NamespaceEntry>;
  stats: { created: number; evicted: number; expired: number; disposed: number; defaultAccesses: number; rejected: number };
}

// One state per process: Next evaluates modules once per bundle (route handlers, server
// components), so the AsyncLocalStorage and the map must be shared through globalThis.
const g = globalThis as typeof globalThis & { __aiiMockNamespaces?: NamespaceState };
const state: NamespaceState = (g.__aiiMockNamespaces ??= {
  storage: new AsyncLocalStorage<string>(),
  entries: new Map(),
  stats: { created: 0, evicted: 0, expired: 0, disposed: 0, defaultAccesses: 0, rejected: 0 },
});

export function mockNamespacesEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (
    env["NODE_ENV"] !== "production" &&
    (env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY") === "MOCK_ONLY" &&
    env["AII_E2E_MOCK_NAMESPACES"] === "1"
  );
}

export function isValidMockNamespace(value: unknown): value is string {
  return typeof value === "string" && MOCK_NAMESPACE_PATTERN.test(value);
}

/** The namespace of the running repository call, or undefined (shared store). */
export function currentMockNamespace(): string | undefined {
  return state.storage.getStore();
}

export function runInMockNamespace<T>(namespace: string, fn: () => T): T {
  if (!isValidMockNamespace(namespace)) throw new InvalidMockNamespaceError();
  return state.storage.run(namespace, fn);
}

function sweep(now: number) {
  for (const [id, e] of state.entries) {
    if (now - e.lastUsed > NAMESPACE_IDLE_MS) {
      state.entries.delete(id);
      state.stats.expired++;
    }
  }
  while (state.entries.size >= MAX_NAMESPACES) {
    // Map keeps insertion order and touch() re-inserts, so the first key is least recently used.
    const oldest = state.entries.keys().next().value as string;
    state.entries.delete(oldest);
    state.stats.evicted++;
  }
}

function touch(namespace: string): NamespaceEntry {
  const now = Date.now();
  let entry = state.entries.get(namespace);
  if (entry) {
    state.entries.delete(namespace);
  } else {
    sweep(now);
    entry = { createdAt: now, lastUsed: now, slots: new Map() };
    state.stats.created++;
  }
  entry.lastUsed = now;
  state.entries.set(namespace, entry);
  return entry;
}

/**
 * Per-namespace value for `key`, created on first use; outside a namespace, `fallback`.
 * Used by the mock adapters (key "mock") and the builder draft store (key "spatialDrafts").
 */
export function namespacedSlot<T>(key: string, create: () => T, fallback: T): T {
  const namespace = state.storage.getStore();
  if (namespace === undefined) return fallback;
  const entry = touch(namespace);
  if (!entry.slots.has(key)) entry.slots.set(key, create());
  return entry.slots.get(key) as T;
}

export function disposeMockNamespace(namespace: string): boolean {
  const existed = state.entries.delete(namespace);
  if (existed) state.stats.disposed++;
  return existed;
}

export function mockNamespaceStats() {
  return { live: state.entries.size, max: MAX_NAMESPACES, idleMs: NAMESPACE_IDLE_MS, ...state.stats };
}

/** Test helper: forget every namespace and zero the counters. */
export function resetMockNamespacesForTests(): void {
  state.entries.clear();
  for (const k of Object.keys(state.stats) as (keyof NamespaceState["stats"])[]) state.stats[k] = 0;
}

/**
 * The namespace named by the current request, validated; undefined when namespaces are off,
 * outside a request (unit tests, scripts) or when the header is absent (counted).
 * An invalid header is rejected, never mapped to the shared store.
 */
export async function requestMockNamespace(): Promise<string | undefined> {
  if (!mockNamespacesEnabled()) return undefined;
  let value: string | null;
  try {
    const { headers } = await import("next/headers");
    value = (await headers()).get(MOCK_NAMESPACE_HEADER);
  } catch {
    return undefined; // not inside a request
  }
  if (value === null) {
    state.stats.defaultAccesses++;
    return undefined;
  }
  if (!isValidMockNamespace(value)) {
    state.stats.rejected++;
    throw new InvalidMockNamespaceError();
  }
  return value;
}

/**
 * Wrap every async method of `target` (one level of nested objects, e.g. the repository
 * registry) so it runs in the request's namespace. With namespaces off the original object
 * is returned untouched.
 */
export function withRequestNamespace<T extends object>(target: T): T {
  if (!mockNamespacesEnabled()) return target;
  const wrap = (obj: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "function") {
        out[k] = async (...args: unknown[]) => {
          const ns = await requestMockNamespace();
          const call = () => (v as (...a: unknown[]) => unknown).apply(obj, args);
          return ns === undefined ? call() : state.storage.run(ns, call);
        };
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        out[k] = wrap(v as Record<string, unknown>);
      } else {
        out[k] = v;
      }
    }
    return out;
  };
  return wrap(target as Record<string, unknown>) as T;
}

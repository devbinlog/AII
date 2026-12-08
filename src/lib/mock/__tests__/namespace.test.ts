import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next/headers is replaced per test: the real one throws outside a Next request.
const headerValue = { current: null as string | null, throws: false };
vi.mock("next/headers", () => ({
  headers: async () => {
    if (headerValue.throws) throw new Error("outside a request");
    return new Headers(headerValue.current === null ? {} : { "x-aii-mock-ns": headerValue.current });
  },
}));

import {
  InvalidMockNamespaceError,
  MAX_NAMESPACES,
  NAMESPACE_IDLE_MS,
  disposeMockNamespace,
  isValidMockNamespace,
  mockNamespaceStats,
  mockNamespacesEnabled,
  namespacedSlot,
  requestMockNamespace,
  resetMockNamespacesForTests,
  runInMockNamespace,
  withRequestNamespace,
} from "../namespace";
import { mockRegistry, resetMockData } from "../adapters";
import { getSpatialDraftStore } from "@/lib/spatial/repository";
import { SPATIAL_SCENE_FIXTURES } from "@/lib/spatial/fixtures";

const ENV = { ...process.env };
function enable() {
  process.env["AII_E2E_MOCK_NAMESPACES"] = "1";
  process.env["NEXT_PUBLIC_DATA_MODE"] = "MOCK_ONLY";
}

beforeEach(() => {
  resetMockNamespacesForTests();
  headerValue.current = null;
  headerValue.throws = false;
});
afterEach(() => {
  process.env = { ...ENV };
  vi.useRealTimers();
});

describe("boundary: namespaces exist only on a development MOCK_ONLY server that opted in", () => {
  it("is off in production, outside MOCK_ONLY and without the switch", () => {
    const ok = { NODE_ENV: "development", NEXT_PUBLIC_DATA_MODE: "MOCK_ONLY", AII_E2E_MOCK_NAMESPACES: "1" };
    expect(mockNamespacesEnabled(ok)).toBe(true);
    expect(mockNamespacesEnabled({ ...ok, NODE_ENV: "production" })).toBe(false);
    expect(mockNamespacesEnabled({ ...ok, NEXT_PUBLIC_DATA_MODE: "production" })).toBe(false);
    expect(mockNamespacesEnabled({ ...ok, NEXT_PUBLIC_DATA_MODE: "SUPABASE" })).toBe(false);
    expect(mockNamespacesEnabled({ ...ok, AII_E2E_MOCK_NAMESPACES: undefined })).toBe(false);
    expect(mockNamespacesEnabled({ ...ok, AII_E2E_MOCK_NAMESPACES: "true" })).toBe(false);
  });

  it("when off, the header is ignored and the repository registry is returned untouched", async () => {
    process.env["AII_E2E_MOCK_NAMESPACES"] = "0";
    headerValue.current = "ns-a";
    expect(await requestMockNamespace()).toBeUndefined();
    const target = { a: async () => 1 };
    expect(withRequestNamespace(target)).toBe(target);
    expect(mockNamespaceStats().defaultAccesses).toBe(0);
  });

  it("in production the header never selects a store, even with the switch set", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env["AII_E2E_MOCK_NAMESPACES"] = "1";
    headerValue.current = "ns-a";
    expect(await requestMockNamespace()).toBeUndefined();
    vi.unstubAllEnvs();
  });
});

describe("namespace ids", () => {
  it("accepts only short lower-case slugs", () => {
    for (const ok of ["a", "e1abc-edge-w0-0123456789ab-r0", "x".repeat(96)]) expect(isValidMockNamespace(ok)).toBe(true);
    for (const bad of ["", "-a", "A", "ns_a", "ns a", "ns/../a", "x".repeat(97), "ns-ä", 7, null, undefined]) {
      expect(isValidMockNamespace(bad)).toBe(false);
    }
    expect(() => runInMockNamespace("Bad", () => 1)).toThrow(InvalidMockNamespaceError);
  });

  it("an invalid header is rejected (counted), never mapped to the shared store", async () => {
    enable();
    headerValue.current = "NOT_VALID";
    await expect(requestMockNamespace()).rejects.toBeInstanceOf(InvalidMockNamespaceError);
    expect(mockNamespaceStats().rejected).toBe(1);
  });

  it("a request without the header uses the shared store and is counted for the E2E teardown", async () => {
    enable();
    expect(await requestMockNamespace()).toBeUndefined();
    expect(mockNamespaceStats().defaultAccesses).toBe(1);
    headerValue.throws = true; // not inside a request (scripts, unit tests): not counted
    expect(await requestMockNamespace()).toBeUndefined();
    expect(mockNamespaceStats().defaultAccesses).toBe(1);
  });
});

describe("slots and lifecycle", () => {
  it("outside a namespace the fallback is used; inside, one value per namespace, kept across awaits", async () => {
    const shared = { n: 0 };
    expect(namespacedSlot("k", () => ({ n: 1 }), shared)).toBe(shared);
    const a1 = await runInMockNamespace("ns-a", async () => {
      const first = namespacedSlot("k", () => ({ n: 1 }), shared);
      await new Promise((r) => setTimeout(r, 1));
      expect(namespacedSlot("k", () => ({ n: 2 }), shared)).toBe(first);
      return first;
    });
    const b = runInMockNamespace("ns-b", () => namespacedSlot("k", () => ({ n: 1 }), shared));
    expect(a1).not.toBe(shared);
    expect(b).not.toBe(a1);
    expect(mockNamespaceStats()).toMatchObject({ live: 2, created: 2 });
  });

  it("dispose drops a namespace; the next use starts from fresh fixtures", () => {
    const first = runInMockNamespace("ns-a", () => namespacedSlot("k", () => ({}), null));
    expect(disposeMockNamespace("ns-a")).toBe(true);
    expect(disposeMockNamespace("ns-a")).toBe(false);
    const again = runInMockNamespace("ns-a", () => namespacedSlot("k", () => ({}), null));
    expect(again).not.toBe(first);
    expect(mockNamespaceStats()).toMatchObject({ disposed: 1, live: 1 });
  });

  it("memory is bounded: at most MAX_NAMESPACES live, least recently used evicted first", () => {
    for (let i = 0; i < MAX_NAMESPACES + 5; i++) runInMockNamespace(`ns-${i}`, () => namespacedSlot("k", () => ({}), null));
    const s = mockNamespaceStats();
    expect(s.live).toBe(MAX_NAMESPACES);
    expect(s.evicted).toBe(5);
    // The oldest went first; the newest is still there.
    expect(runInMockNamespace("ns-0", () => namespacedSlot("k", () => "fresh", null))).toBe("fresh");
  });

  it("idle namespaces expire", () => {
    vi.useFakeTimers();
    runInMockNamespace("ns-old", () => namespacedSlot("k", () => ({}), null));
    vi.advanceTimersByTime(NAMESPACE_IDLE_MS + 1);
    runInMockNamespace("ns-new", () => namespacedSlot("k", () => ({}), null));
    expect(mockNamespaceStats()).toMatchObject({ live: 1, expired: 1 });
  });
});

describe("mock repositories are isolated per namespace", () => {
  it("a write in one namespace is invisible to another namespace and to the shared store", async () => {
    await runInMockNamespace("ns-a", () => mockRegistry.auth.createUser({ email: "only-in-a@example.com", password: "x", displayName: "A" }));
    expect(await runInMockNamespace("ns-a", () => mockRegistry.auth.signIn("only-in-a@example.com", "x"))).toBeTruthy();
    await expect(runInMockNamespace("ns-b", () => mockRegistry.auth.signIn("only-in-a@example.com", "x"))).rejects.toThrow("INVALID_CREDENTIALS");
    await expect(mockRegistry.auth.signIn("only-in-a@example.com", "x")).rejects.toThrow("INVALID_CREDENTIALS");
    // The stage publication of a namespace starts empty, like the fixtures.
    expect(await runInMockNamespace("ns-b", () => mockRegistry.stage.getPublished("artist_001"))).toBeNull();
  });

  it("sessions belong to their namespace: a token from one is unknown in another and in the shared store", async () => {
    const { sessionToken } = await runInMockNamespace("ns-a", () => mockRegistry.auth.signIn("studio@freefallers.com", "demo"));
    expect(await runInMockNamespace("ns-a", () => mockRegistry.auth.getSession(sessionToken))).not.toBeNull();
    expect(await runInMockNamespace("ns-b", () => mockRegistry.auth.getSession(sessionToken))).toBeNull();
    expect(await mockRegistry.auth.getSession(sessionToken)).toBeNull();
  });

  it("ids are deterministic per namespace (fresh counter), so a test's data is the same every run", async () => {
    const make = (ns: string) =>
      runInMockNamespace(ns, () => mockRegistry.auth.createUser({ email: `new-${ns}@example.com`, password: "x", displayName: "N" }));
    const a = await make("ns-a");
    const b = await make("ns-b");
    expect(a.id).toBe(b.id);
  });

  it("ownership rules still apply inside a namespace (private artworks stay private)", async () => {
    await runInMockNamespace("ns-a", async () => {
      const { artworks } = await mockRegistry.artwork.listByCampaign("cmp_001", {});
      for (const a of artworks) expect(a.permission === "public" && a.status === "published").toBe(true);
    });
  });

  it("reset inside a namespace resets only that namespace", async () => {
    await runInMockNamespace("ns-a", () => mockRegistry.auth.createUser({ email: "keep-out@example.com", password: "x", displayName: "K" }));
    await mockRegistry.auth.createUser({ email: "shared-user@example.com", password: "x", displayName: "S" });
    runInMockNamespace("ns-a", () => resetMockData());
    const inA = await runInMockNamespace("ns-a", () => mockRegistry.auth.signIn("keep-out@example.com", "x").catch(() => null));
    expect(inA).toBeNull();
    expect(await mockRegistry.auth.signIn("shared-user@example.com", "x")).toBeTruthy();
    resetMockData(); // tidy the shared store for other suites
  });
});

describe("request routing (repository boundary)", () => {
  it("routes repository calls and builder drafts to the request's namespace", async () => {
    enable();
    const store = getSpatialDraftStore()!;
    const fixture = SPATIAL_SCENE_FIXTURES.find((s) => s.sceneType === "immersive")!;
    headerValue.current = "ns-a";
    const saved = await store.saveDraft({
      artistId: "artist_001",
      sceneType: "immersive",
      scene: fixture,
      assets: [],
      baseRevision: null,
      updatedBy: "usr_004",
      basedOnVersion: 1,
    });
    expect(saved.ok).toBe(true);
    expect(await store.getDraft("artist_001", "immersive")).not.toBeNull();
    headerValue.current = "ns-b";
    expect(await store.getDraft("artist_001", "immersive")).toBeNull();
    headerValue.current = null;
    expect(await store.getDraft("artist_001", "immersive")).toBeNull();
  });
});

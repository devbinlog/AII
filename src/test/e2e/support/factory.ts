import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from "@playwright/test";

/**
 * Test data factory (WS-16). Every helper goes through the app's real API — sign-in, role
 * and ownership checks, validation and versioning all apply — inside the calling test's mock
 * namespace (the request context carries the namespace header). Nothing here writes the mock
 * store directly, and there is no test-only data endpoint.
 *
 * Determinism: a namespace starts from the fixtures with a fresh id counter, so ids created
 * by a test are the same on every run (e.g. the first stage version is v1).
 */

export const ACCOUNTS = {
  artistAdmin: "studio@freefallers.com",
  artistEditor: "editor@freefallers.com",
  fan: "fan1@example.com",
  fan2: "fan2@example.com",
} as const;
export type Account = keyof typeof ACCOUNTS;

export const TEST_ARTIST = { id: "artist_001", slug: "freefallers" } as const;

export async function signInAs(api: APIRequestContext, account: Account): Promise<void> {
  const res = await api.post("/api/auth/signin", { data: { email: ACCOUNTS[account], password: "demo" } });
  expect(res.ok(), `sign in as ${account}`).toBe(true);
}

/**
 * A separate signed-in API client for the current test (shares the test's namespace, not
 * the page's cookies). Dispose it at the end of the test, or rely on Playwright's cleanup.
 */
export async function apiClient(playwright: PlaywrightWorkerArgs["playwright"], account: Account | null, baseURL?: string): Promise<APIRequestContext> {
  const api = await playwright.request.newContext(baseURL ? { baseURL } : {});
  if (account) await signInAs(api, account);
  return api;
}

// ── Stage ────────────────────────────────────────────────────

export async function getTestStageDraft(api: APIRequestContext): Promise<{ layout: Record<string, unknown> }> {
  const res = await api.get("/api/studio/stage");
  expect(res.ok(), "read stage draft").toBe(true);
  return (await res.json()) as { layout: Record<string, unknown> };
}

/** Save the artist's current (or given) layout as the draft. Requires an artist member. */
export async function saveTestStageDraft(api: APIRequestContext, layout?: Record<string, unknown>): Promise<void> {
  const body = layout ?? (await getTestStageDraft(api)).layout;
  expect((await api.put("/api/studio/stage", { data: body })).ok(), "save stage draft").toBe(true);
}

/** Save the draft and publish it as a new public stage version. Requires the artist admin. */
export async function publishTestStage(api: APIRequestContext): Promise<{ version: number }> {
  await saveTestStageDraft(api);
  const res = await api.post("/api/studio/stage/publish");
  expect(res.status(), "publish stage").toBe(201);
  const pub = await api.get(`/api/artists/${TEST_ARTIST.slug}/stage`);
  expect(pub.status(), "published stage is public").toBe(200);
  const { stage } = (await pub.json()) as { stage: { version: number } };
  return { version: stage.version };
}

export async function unpublishTestStage(api: APIRequestContext): Promise<void> {
  const res = await api.delete("/api/studio/stage/publish");
  expect([200, 204, 404], "unpublish stage").toContain(res.status());
}

// ── Spatial builder drafts (WS-13) ───────────────────────────

export interface TestSpatialDraft {
  scene: Record<string, unknown>;
  assets: unknown[];
  revision: number;
}

export async function getTestSpatialDraft(
  api: APIRequestContext
): Promise<{ draft: TestSpatialDraft | null; published: { sceneId: string; version: number } | null }> {
  const res = await api.get("/api/studio/space");
  expect(res.ok(), "read spatial draft").toBe(true);
  return (await res.json()) as { draft: TestSpatialDraft | null; published: { sceneId: string; version: number } | null };
}

/**
 * Save a builder draft through the validated save API (revision contract included). Without
 * a scene, the existing draft is saved again unchanged (a new revision).
 */
export async function saveTestSpatialDraft(
  api: APIRequestContext,
  document?: { scene: Record<string, unknown>; assets: unknown[] }
): Promise<{ revision: number }> {
  const current = await getTestSpatialDraft(api);
  const doc = document ?? (current.draft ? { scene: current.draft.scene, assets: current.draft.assets } : null);
  expect(doc, "a document to save (there is no draft yet)").toBeTruthy();
  const res = await api.put("/api/studio/space", { data: { document: doc, baseRevision: current.draft?.revision ?? null } });
  expect(res.ok(), `save spatial draft (${res.status()})`).toBe(true);
  const { draft } = (await res.json()) as { draft: { revision: number } };
  return { revision: draft.revision };
}

// ── Campaigns and artworks (WS-08/09) ────────────────────────

/** A live campaign on the published Moonwave experience, created and published by the artist admin. */
export async function createTestCampaign(
  api: APIRequestContext,
  { slug = "e2e-campaign", moderation = false }: { slug?: string; moderation?: boolean } = {}
): Promise<{ id: string; slug: string }> {
  const created = await api.post("/api/studio/campaigns", { data: { title: `Test ${slug}`, slug, experienceId: "exp_001" } });
  expect(created.status(), "create campaign").toBe(201);
  const { campaign } = (await created.json()) as { campaign: { id: string; participationPolicy: Record<string, unknown> } };
  const policy = { ...campaign.participationPolicy, maxArtworksPerUser: 0, moderationEnabled: moderation, autoPublishArtworks: false };
  expect((await api.patch(`/api/studio/campaigns/${campaign.id}`, { data: { participationPolicy: policy } })).ok(), "campaign policy").toBe(true);
  expect((await api.post(`/api/studio/campaigns/${campaign.id}/status`, { data: { action: "publish" } })).ok(), "publish campaign").toBe(true);
  return { id: campaign.id, slug };
}

/** A fan artwork saved through the artwork API (owned by whoever `api` is signed in as). */
export async function createTestArtwork(api: APIRequestContext, campaignId: string, title = "Test artwork"): Promise<{ id: string }> {
  const res = await api.post("/api/artworks", {
    data: {
      campaignId,
      experienceVersionId: "expv_001",
      title,
      customization: { versionId: "expv_001", editableParameters: {}, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 },
    },
  });
  expect(res.status(), "create artwork").toBe(201);
  const { artwork } = (await res.json()) as { artwork: { id: string } };
  return { id: artwork.id };
}

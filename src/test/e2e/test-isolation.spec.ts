import { test, expect, type APIRequestContext } from "./fixtures";
import { MOCK_NAMESPACE_HEADER } from "./support/namespace";
import {
  apiClient,
  createTestArtwork,
  createTestCampaign,
  getTestSpatialDraft,
  publishTestStage,
  saveTestSpatialDraft,
  signInAs,
  TEST_ARTIST,
} from "./support/factory";

/**
 * WS-16 test infrastructure: mock namespace isolation, its security boundary, and the test
 * data factory. API-level (no rendering), so it is cheap enough to run in every project.
 * "Other" namespaces are opened explicitly with their own header; they are namespaces too,
 * so nothing here touches the shared store.
 */

async function inNamespace(playwright: Parameters<typeof apiClient>[0], ns: string): Promise<APIRequestContext> {
  return playwright.request.newContext({ extraHTTPHeaders: { [MOCK_NAMESPACE_HEADER]: ns } });
}

const other = (mine: string) => `${mine.slice(0, 80)}-other`;

/** Dispose an explicitly opened namespace (server data and the client). */
async function close(api: APIRequestContext) {
  await api.delete("/api/dev/mock-ns");
  await api.dispose();
}

test.describe("Mock namespace isolation", { tag: ["@infra", "@security"] }, () => {
  test("the server reports this test's namespace; namespaces start from the fixtures", { tag: "@smoke" }, async ({ request, mockNamespace }) => {
    const res = await request.get("/api/dev/mock-ns");
    expect(res.status()).toBe(200);
    expect(res.headers()["set-cookie"]).toBeUndefined(); // the dev endpoint never creates sessions
    expect(await res.json()).toMatchObject({ enabled: true, namespace: mockNamespace });
    // Fixture state: no published stage until a test publishes one.
    expect((await request.get(`/api/artists/${TEST_ARTIST.slug}/stage`)).status()).toBe(404);
  });

  test("a published stage is visible only in its own namespace", async ({ request, playwright, mockNamespace }) => {
    await signInAs(request, "artistAdmin");
    const { version } = await publishTestStage(request);
    expect(version).toBe(1); // deterministic: a fresh namespace has no earlier versions
    const b = await inNamespace(playwright, other(mockNamespace));
    expect((await b.get(`/api/artists/${TEST_ARTIST.slug}/stage`)).status()).toBe(404);
    expect((await b.get(`/artists/${TEST_ARTIST.slug}/stage`)).status()).toBe(404);
    await close(b);
  });

  test("a session belongs to its namespace: the same cookie is unknown elsewhere", async ({ page, playwright, mockNamespace, baseURL }) => {
    await signInAs(page.request, "artistAdmin");
    expect((await page.request.get("/api/studio/stage")).status()).toBe(200);
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === "aii_session");
    expect(session).toBeTruthy();
    const b = await playwright.request.newContext({
      extraHTTPHeaders: { [MOCK_NAMESPACE_HEADER]: other(mockNamespace), cookie: `aii_session=${session!.value}` },
      ...(baseURL ? { baseURL } : {}),
    });
    expect((await b.get("/api/studio/stage")).status()).toBe(401);
    await close(b);
  });

  test("auth and roles are enforced inside a namespace exactly as before", async ({ playwright }) => {
    const anon = await apiClient(playwright, null);
    expect((await anon.get("/api/studio/stage")).status()).toBe(401);
    expect((await anon.get("/api/studio/space")).status()).toBe(401);
    const fan = await apiClient(playwright, "fan");
    expect((await fan.put("/api/studio/stage", { data: {} })).status()).toBe(403);
    expect((await fan.post("/api/studio/stage/publish")).status()).toBe(403);
    expect((await fan.get("/api/studio/space")).status()).toBe(403);
    const editor = await apiClient(playwright, "artistEditor");
    expect((await editor.post("/api/studio/stage/publish")).status()).toBe(403);
    await Promise.all([anon.dispose(), fan.dispose(), editor.dispose()]);
  });

  test("builder drafts are private to the namespace, even for the same artist admin", async ({ playwright, mockNamespace }) => {
    const admin = await apiClient(playwright, "artistAdmin");
    // A fresh namespace has no draft; drafts saved by other tests (factory test below,
    // builder-3d) never appear here or in any other namespace.
    expect((await getTestSpatialDraft(admin)).draft).toBeNull();
    const b = await inNamespace(playwright, other(mockNamespace));
    await signInAs(b, "artistAdmin");
    expect((await getTestSpatialDraft(b)).draft).toBeNull();
    await admin.dispose();
    await close(b);
  });

  test("a private artwork stays private: hidden from other fans here and absent in other namespaces", async ({ playwright, mockNamespace }) => {
    const studio = await apiClient(playwright, "artistAdmin");
    const campaign = await createTestCampaign(studio, { slug: "isolation-private" });
    const owner = await apiClient(playwright, "fan");
    const { id } = await createTestArtwork(owner, campaign.id, "Private draft");
    expect((await owner.get(`/api/artworks/${id}`)).status()).toBe(200);
    const stranger = await apiClient(playwright, "fan2");
    expect([403, 404]).toContain((await stranger.get(`/api/artworks/${id}`)).status());
    const anon = await apiClient(playwright, null);
    expect([401, 403, 404]).toContain((await anon.get(`/api/artworks/${id}`)).status());
    const b = await inNamespace(playwright, other(mockNamespace));
    await signInAs(b, "fan");
    expect((await b.get(`/api/artworks/${id}`)).status()).toBe(404);
    expect((await b.get(`/campaigns/${campaign.slug}`)).status()).toBe(404);
    await Promise.all([studio.dispose(), owner.dispose(), stranger.dispose(), anon.dispose()]);
    await close(b);
  });

  test("reset is scoped: resetting another namespace leaves this one untouched", async ({ request, playwright, mockNamespace }) => {
    await signInAs(request, "artistAdmin");
    await publishTestStage(request);
    const b = await inNamespace(playwright, other(mockNamespace));
    const reset = await b.post("/api/dev/reset-mock");
    expect(await reset.json()).toMatchObject({ ok: true, namespace: other(mockNamespace) });
    expect((await request.get(`/api/artists/${TEST_ARTIST.slug}/stage`)).status()).toBe(200);
    await close(b);
  });

  test("invalid namespace ids are refused, never served from the shared store", async ({ playwright, baseURL }) => {
    for (const bad of ["UPPER", "has_underscore", "../etc", "x".repeat(97)]) {
      const c = await playwright.request.newContext({ extraHTTPHeaders: { [MOCK_NAMESPACE_HEADER]: bad }, ...(baseURL ? { baseURL } : {}) });
      expect((await c.get("/api/dev/mock-ns")).status(), bad).toBe(400);
      expect((await c.get(`/api/artists/${TEST_ARTIST.slug}`)).ok(), bad).toBe(false);
      await c.dispose();
    }
  });
});

test.describe("Test data factory", { tag: ["@infra"] }, () => {
  test("creates valid domain data through the real API, owned by the signed-in account", async ({ playwright }) => {
    const studio = await apiClient(playwright, "artistAdmin");
    const campaign = await createTestCampaign(studio, { slug: "factory-campaign" });
    expect((await studio.get(`/campaigns/${campaign.slug}`)).status()).toBe(200);
    const fan = await apiClient(playwright, "fan");
    const artwork = await createTestArtwork(fan, campaign.id, "Factory artwork");
    const mine = (await (await fan.get("/api/me/artworks")).json()) as { artworks: { id: string }[] };
    expect(mine.artworks.map((a) => a.id)).toContain(artwork.id);
    await Promise.all([studio.dispose(), fan.dispose()]);
  });

  test("builder drafts follow the revision contract (seeded through the UI, re-saved through the API)", async ({ page }) => {
    await signInAs(page.request, "artistAdmin");
    await page.goto("/studio/space");
    await expect(page.locator("fieldset[data-hydrated]")).toHaveCount(1);
    await page.getByRole("button", { name: "Create draft" }).click();
    await expect(page.getByRole("status")).toContainText("Draft saved (revision 1)");
    expect(await saveTestSpatialDraft(page.request)).toEqual({ revision: 2 });
    expect((await getTestSpatialDraft(page.request)).draft?.revision).toBe(2);
  });

  test("ids are deterministic: the same steps give the same ids in every namespace", async ({ playwright, mockNamespace }) => {
    const make = async (api: APIRequestContext) => {
      await signInAs(api, "artistAdmin");
      return (await createTestCampaign(api, { slug: "same-steps" })).id;
    };
    const mine = await make(await apiClient(playwright, null));
    const b = await inNamespace(playwright, other(mockNamespace));
    expect(await make(b)).toBe(mine);
    await close(b);
  });
});

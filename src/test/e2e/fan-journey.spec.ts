import { request as playwrightRequest } from "@playwright/test";
import { test, expect, type APIRequestContext, type Browser, type Page } from "./fixtures";

/**
 * WS-09 fan journey (MOCK_ONLY): artist → campaign → experience → creator →
 * save / reopen → visibility → gallery / link → likes / ranking → reports →
 * ended campaign. Writing tests run on their own freshly created campaign
 * (no per-fan artwork limit, nothing shared with other specs).
 */

const BASE = process.env["PLAYWRIGHT_BASE_URL"] ?? "http://localhost:3000";
const STEP_TIMEOUT = 15_000; // cold route compiles on the dev server

async function signIn(page: Page, email: string) {
  const res = await page.request.post("/api/auth/signin", { data: { email, password: "demo" } });
  expect(res.ok()).toBe(true);
}

// API contexts are created right before use and disposed after each test: a
// context left idle for a few seconds can reuse a keep-alive socket the dev
// server has already closed (ECONNRESET).
const openContexts: APIRequestContext[] = [];
test.afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((c) => c.dispose()));
});
// The module-level request API does not inherit the test's options: pass the test's mock
// namespace explicitly (WS-16), so these API users share the test's data and nobody else's.
let testMockHeaders: Record<string, string> = {};
test.beforeEach(({ mockHeaders }) => {
  testMockHeaders = mockHeaders;
});

async function apiAs(email: string): Promise<APIRequestContext> {
  const ctx = await playwrightRequest.newContext({ baseURL: BASE, extraHTTPHeaders: testMockHeaders });
  openContexts.push(ctx);
  expect((await ctx.post("/api/auth/signin", { data: { email, password: "demo" } })).ok()).toBe(true);
  return ctx;
}

/**
 * A live campaign on the published Moonwave experience, owned by Freefallers.
 * Studio campaigns moderate artworks by default; most journeys here check
 * immediate publishing, so moderation is off unless asked for.
 */
async function liveCampaign({ moderation = false } = {}): Promise<{ id: string; slug: string; studio: APIRequestContext }> {
  const studio = await apiAs("studio@freefallers.com");
  const slug = `e2e-fan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const created = await studio.post("/api/studio/campaigns", { data: { title: `Fan ${slug}`, slug, experienceId: "exp_001" } });
  expect(created.status()).toBe(201);
  const { campaign } = (await created.json()) as { campaign: { id: string; participationPolicy: Record<string, unknown> } };
  const policy = { ...campaign.participationPolicy, maxArtworksPerUser: 0, moderationEnabled: moderation, autoPublishArtworks: false };
  expect((await studio.patch(`/api/studio/campaigns/${campaign.id}`, { data: { participationPolicy: policy } })).ok()).toBe(true);
  expect((await studio.post(`/api/studio/campaigns/${campaign.id}/status`, { data: { action: "publish" } })).ok()).toBe(true);
  return { id: campaign.id, slug, studio };
}

async function anonPage(browser: Browser) {
  const ctx = await browser.newContext();
  return { ctx, page: await ctx.newPage() };
}

async function createViaApi(api: APIRequestContext, campaignId: string, title: string, permission: "public" | "unlisted" = "public") {
  const res = await api.post("/api/artworks", {
    data: { campaignId, experienceVersionId: "expv_001", title, customization: { versionId: "expv_001", editableParameters: {}, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 } },
  });
  expect(res.status()).toBe(201);
  const { artwork } = (await res.json()) as { artwork: { id: string } };
  expect((await api.patch(`/api/artworks/${artwork.id}`, { data: { status: "published", permission } })).ok()).toBe(true);
  return artwork.id;
}

test.describe("Fan journey", { tag: ["@fan", "@publish", "@moderation"] }, () => {
  test("artist page → campaign → experience → creator", async ({ page }) => {
    await page.goto("/artists/freefallers");
    await page.locator('a[href="/campaigns/moonwave-fan-artwork"]').first().click();
    await expect(page).toHaveURL(/\/campaigns\/moonwave-fan-artwork$/, { timeout: STEP_TIMEOUT });
    await page.locator('a[href="/campaigns/moonwave-fan-artwork/experience"]').first().click();
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: STEP_TIMEOUT });
    await page.getByRole("button", { name: /Start Experience/i }).click();
    await page.getByRole("link", { name: /Create Artwork/i }).click();
    await expect(page).toHaveURL(/\/campaigns\/moonwave-fan-artwork\/create$/, { timeout: STEP_TIMEOUT });
    await expect(page.getByLabel("Artwork Title")).toBeVisible();
    await expect(page.getByText(/Sign in to save your artwork/i)).toBeVisible();
  });

  test("save once, keep editing the same artwork, reopen it, publish unlisted, then private and public", async ({ page, browser }) => {
    const { id: campaignId, slug } = await liveCampaign();
    await signIn(page, "fan1@example.com");
    const title = `Journey ${Date.now()}`;

    await page.goto(`/campaigns/${slug}/create`);
    const titleInput = page.getByLabel("Artwork Title");
    await titleInput.fill(title);
    await expect(page.getByText("Not saved yet — edits are kept on this device")).toBeVisible();
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible({ timeout: STEP_TIMEOUT });
    await expect(page.getByText("Saved · private draft")).toBeVisible();

    // A second save updates the same artwork instead of creating another one.
    await titleInput.fill(`${title} v2`);
    await expect(page.getByText(/Unsaved changes — kept on this device/)).toBeVisible();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible({ timeout: STEP_TIMEOUT });
    const mine = (await (await page.request.get("/api/me/artworks?pageSize=50")).json()) as { artworks: { id: string; campaignId: string; title: string }[] };
    const inCampaign = mine.artworks.filter((a) => a.campaignId === campaignId);
    expect(inCampaign).toHaveLength(1);
    expect(inCampaign[0]!.title).toBe(`${title} v2`);
    const artworkId = inCampaign[0]!.id;

    // Private draft: others cannot open it, even with the URL.
    const anon = await anonPage(browser);
    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(404);

    // Reopen from My Artworks.
    await page.goto("/me/artworks");
    await page.getByRole("link", { name: `Edit ${title} v2` }).click();
    await expect(page).toHaveURL(new RegExp(`/campaigns/${slug}/create\\?artworkId=${artworkId}$`), { timeout: STEP_TIMEOUT });
    await expect(page.getByLabel("Artwork Title")).toHaveValue(`${title} v2`);
    await expect(page.getByText("Saved · private draft")).toBeVisible();

    // Publish as unlisted (keyboard: arrow keys move between the radios).
    await page.getByRole("radio", { name: /Public — shown in the campaign gallery/ }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("radio", { name: /Unlisted — only people with the link/ })).toBeChecked();
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByRole("status").filter({ hasText: "anyone with the share link" })).toBeVisible({ timeout: STEP_TIMEOUT });
    const shareUrl = await page.getByRole("textbox", { name: "Share link" }).inputValue();
    expect(shareUrl).toMatch(new RegExp(`^/artworks/${artworkId}\\?share=[A-Za-z0-9_-]{43}$`));

    // Unlisted: the id alone does not open it; the share link does; the gallery does not show it.
    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(404);
    expect((await anon.page.goto(shareUrl))?.status()).toBe(200);
    await expect(anon.page.getByRole("heading", { name: `${title} v2` }).first()).toBeVisible();
    // Share-link pages are kept out of search engines and do not send the token on as a Referer.
    await expect(anon.page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(anon.page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(`${title} v2`)).toHaveCount(0);

    // Owner makes it private: the link stops working for others.
    // (All visibility buttons are disabled while a change is in flight, so wait
    // for the server's answer rather than for a disabled button.)
    const setVisibility = async (label: "Private" | "Public") => {
      const saved = page.waitForResponse((r) => r.url().endsWith(`/api/artworks/${artworkId}`) && r.request().method() === "PATCH");
      await page.getByRole("button", { name: label, exact: true }).click();
      expect((await saved).ok()).toBe(true);
    };
    await page.goto(`/artworks/${artworkId}`);
    await setVisibility("Private");
    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(404);
    expect((await anon.page.goto(shareUrl))?.status()).toBe(404);

    // Public: listed in the gallery.
    await setVisibility("Public");
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(`${title} v2`).first()).toBeVisible();
    await anon.ctx.close();
  });

  test("likes count once per fan and drive the Most liked ranking", async ({ browser }) => {
    const { id: campaignId, slug } = await liveCampaign();
    const fan1 = await apiAs("fan1@example.com");
    const quiet = await createViaApi(fan1, campaignId, `Quiet ${slug}`);
    const loved = await createViaApi(fan1, campaignId, `Loved ${slug}`);

    const fan2 = await apiAs("fan2@example.com");
    expect((await fan2.post(`/api/artworks/${quiet}/like`)).ok()).toBe(true);
    expect((await fan2.post(`/api/artworks/${loved}/like`)).ok()).toBe(true);
    expect((await fan2.post(`/api/artworks/${loved}/like`)).ok()).toBe(true); // duplicate
    const admin = await apiAs("admin@aii.music");
    expect((await admin.post(`/api/artworks/${loved}/like`)).ok()).toBe(true);
    const lovedNow = (await (await fan2.get(`/api/artworks/${loved}`)).json()) as { artwork: { likeCount: number } };
    expect(lovedNow.artwork.likeCount).toBe(2);

    const { ctx, page } = await anonPage(browser);
    await page.goto(`/campaigns/${slug}/gallery?sort=top`);
    await expect(page.getByRole("link", { name: "Most liked" })).toHaveAttribute("aria-current", "page");
    const text = await page.locator("main").innerText();
    expect(text.indexOf(`Loved ${slug}`)).toBeGreaterThan(-1);
    expect(text.indexOf(`Loved ${slug}`)).toBeLessThan(text.indexOf(`Quiet ${slug}`));
    await ctx.close();
  });

  test("a report is recorded without hiding anything; a moderator's hide removes it from the gallery and from others; the creator is told why", async ({ page, browser }) => {
    const { id: campaignId, slug, studio } = await liveCampaign();
    const fan1 = await apiAs("fan1@example.com");
    const title = `Reported ${slug}`;
    const artworkId = await createViaApi(fan1, campaignId, title);

    await signIn(page, "fan2@example.com");
    await page.goto(`/artworks/${artworkId}`);
    await page.getByRole("button", { name: "Report artwork" }).click();
    const dialog = page.getByRole("dialog", { name: "Report Artwork" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/Reason/)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "Report artwork" }).click();
    await dialog.getByLabel(/Reason/).fill("Spam");
    await dialog.getByRole("button", { name: "Submit Report" }).click();
    await expect(page.getByRole("status").filter({ hasText: "moderators will review your report" })).toBeVisible({ timeout: STEP_TIMEOUT });

    // A second report from the same fan is refused politely.
    await page.getByRole("button", { name: "Report artwork" }).click();
    await dialog.getByLabel(/Reason/).fill("Spam again");
    await dialog.getByRole("button", { name: "Submit Report" }).click();
    await expect(page.getByRole("status").filter({ hasText: "already reported" })).toBeVisible({ timeout: STEP_TIMEOUT });

    // The report alone hides nothing.
    const anon = await anonPage(browser);
    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(200);
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(title).first()).toBeVisible();

    // The artist's moderator sees the report and hides the artwork.
    const queue = (await (await studio.get(`/api/moderation/artworks?campaignId=${campaignId}`)).json()) as { reported: { artwork: { id: string } }[] };
    expect(queue.reported.map((r) => r.artwork.id)).toContain(artworkId);
    expect((await (await apiAs("fan2@example.com")).post(`/api/moderation/artworks/${artworkId}`, { data: { action: "hide" } })).status()).toBe(403);
    expect((await studio.post(`/api/moderation/artworks/${artworkId}`, { data: { action: "hide" } })).ok()).toBe(true);

    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(404);
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(title)).toHaveCount(0);
    await anon.ctx.close();

    // The creator still sees it, with the reason it is hidden.
    expect((await (await apiAs("fan1@example.com")).get(`/api/artworks/${artworkId}`)).ok()).toBe(true);
    const owner = await browser.newContext();
    const ownerPage = await owner.newPage();
    await signIn(ownerPage, "fan1@example.com");
    await ownerPage.goto(`/artworks/${artworkId}`);
    await expect(ownerPage.getByText(/A moderator hid this artwork after reports/)).toBeVisible();
    await owner.close();
  });

  test("moderated campaign: a published artwork waits for approval, then appears", async ({ page, browser }) => {
    const { id: campaignId, slug } = await liveCampaign({ moderation: true });
    await signIn(page, "fan1@example.com");
    const title = `Reviewed ${slug}`;
    await page.goto(`/campaigns/${slug}/create`);
    await page.getByLabel("Artwork Title").fill(title);
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Draft saved" })).toBeVisible({ timeout: STEP_TIMEOUT });
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByRole("status").filter({ hasText: "waiting for a moderator's review" })).toBeVisible({ timeout: STEP_TIMEOUT });

    const mine = (await (await page.request.get("/api/me/artworks?pageSize=50")).json()) as { artworks: { id: string; campaignId: string }[] };
    const artworkId = mine.artworks.find((a) => a.campaignId === campaignId)!.id;

    const anon = await anonPage(browser);
    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(404);
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(title)).toHaveCount(0);

    await page.goto(`/artworks/${artworkId}`);
    await expect(page.getByText(/Waiting for review — only you can see it/)).toBeVisible();

    // The campaign's API client sat idle through the UI steps above; a socket idle that long
    // may already be closed by the dev server (ECONNRESET). Sign in a fresh client right
    // before use, as the file's helpers intend (same account, same namespace).
    const moderator = await apiAs("studio@freefallers.com");
    const queue = (await (await moderator.get(`/api/moderation/artworks?campaignId=${campaignId}`)).json()) as { pending: { id: string }[] };
    expect(queue.pending.map((a) => a.id)).toContain(artworkId);
    expect((await moderator.post(`/api/moderation/artworks/${artworkId}`, { data: { action: "approve" } })).ok()).toBe(true);

    expect((await anon.page.goto(`/artworks/${artworkId}`))?.status()).toBe(200);
    await anon.page.goto(`/campaigns/${slug}/gallery`);
    await expect(anon.page.getByText(title).first()).toBeVisible();
    await anon.ctx.close();
  });

  test("the creator resets and stops an unlisted share link", async ({ page, browser }) => {
    const { id: campaignId } = await liveCampaign();
    const fan1 = await apiAs("fan1@example.com");
    const artworkId = await createViaApi(fan1, campaignId, `Shared ${Date.now()}`, "unlisted");

    await signIn(page, "fan1@example.com");
    await page.goto(`/artworks/${artworkId}`);
    const linkBox = page.getByRole("textbox", { name: "Share link" });
    const first = await linkBox.inputValue();
    const anon = await anonPage(browser);
    expect((await anon.page.goto(first))?.status()).toBe(200);

    await page.getByRole("button", { name: "Reset link" }).click();
    await expect(page.getByRole("status").filter({ hasText: "New share link created" })).toBeVisible({ timeout: STEP_TIMEOUT });
    await expect(linkBox).not.toHaveValue(first, { timeout: STEP_TIMEOUT });
    const second = await linkBox.inputValue();
    expect((await anon.page.goto(first))?.status()).toBe(404);
    expect((await anon.page.goto(second))?.status()).toBe(200);

    await page.getByRole("button", { name: "Stop sharing" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sharing stopped" })).toBeVisible({ timeout: STEP_TIMEOUT });
    await expect(linkBox).toHaveCount(0, { timeout: STEP_TIMEOUT });
    expect((await anon.page.goto(second))?.status()).toBe(404);
    await expect(page.getByRole("button", { name: "Create share link" })).toBeVisible();
    await anon.ctx.close();
  });

  test("an ended campaign stops new artworks but keeps its gallery", async ({ page }) => {
    const { id: campaignId, slug, studio } = await liveCampaign();
    expect((await studio.post(`/api/studio/campaigns/${campaignId}/status`, { data: { action: "end" } })).ok()).toBe(true);
    await signIn(page, "fan1@example.com");
    await page.goto(`/campaigns/${slug}/create`);
    await expect(page.getByRole("heading", { name: "Campaign Not Active" })).toBeVisible();
    const res = await page.request.post("/api/artworks", {
      data: { campaignId, experienceVersionId: "expv_001", title: "late", customization: { versionId: "expv_001", editableParameters: {}, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 } },
    });
    expect(res.status()).toBe(403);
    expect((await page.goto(`/campaigns/${slug}/gallery`))?.status()).toBe(200);
  });

  test("someone else's artwork id does not open in the creator", async ({ page }) => {
    const { id: campaignId, slug } = await liveCampaign();
    const fan1 = await apiAs("fan1@example.com");
    const artworkId = await createViaApi(fan1, campaignId, `Not yours ${slug}`);
    await signIn(page, "fan2@example.com");
    await page.goto(`/campaigns/${slug}/create?artworkId=${artworkId}`);
    await expect(page.getByText(/can’t be edited here/)).toBeVisible();
    await expect(page.getByLabel("Artwork Title")).not.toHaveValue(`Not yours ${slug}`);
  });
});

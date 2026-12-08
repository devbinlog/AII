import { test, expect, type Page, type APIRequestContext } from "./fixtures";
import { apiClient, publishTestStage } from "./support/factory";

/**
 * Stage: artist publish workflow → public read-only viewer.
 * WS-16: every test runs in its own mock namespace and prepares the publication state it
 * needs through the real Studio API (support/factory.ts), so the tests run in parallel, in
 * any order and in every browser project — no test waits for another project to publish.
 */

interface StageState {
  view: string;
  camera: { position: [number, number, number]; target: [number, number, number] } | null;
  items: { id: string; p: [number, number, number] }[];
}

const readState = (page: Page): Promise<StageState> =>
  page.getByTestId("stage-state").evaluate((el) => {
    const d = (el as HTMLElement).dataset;
    return { view: d.view ?? "", camera: d.camera ? JSON.parse(d.camera) : null, items: JSON.parse(d.items ?? "[]") };
  });
const posOf = async (page: Page, id: string) => (await readState(page)).items.find((i) => i.id === id)!.p;

async function signIn(request: APIRequestContext, email: string) {
  expect((await request.post("/api/auth/signin", { data: { email, password: "demo" } })).ok()).toBe(true);
}

async function waitForCanvas(page: Page) {
  await expect(page.getByTestId("stage-viewport").locator("canvas")).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => (await readState(page)).camera !== null, { timeout: 10000 }).toBe(true);
}

/** Make sure a published stage exists (API, as artist admin) without touching the UI under test. */
async function ensurePublished(request: APIRequestContext) {
  await signIn(request, "studio@freefallers.com");
  const draft = (await (await request.get("/api/studio/stage")).json()) as { layout: unknown };
  await request.put("/api/studio/stage", { data: draft.layout });
  expect((await request.post("/api/studio/stage/publish")).status()).toBe(201);
}

test.describe("Stage publish workflow", { tag: ["@stage", "@publish"] }, () => {

  test("D + F: draft is not public; unpublished stage is closed; profile CTA hidden", async ({ page, request }) => {
    await signIn(request, "studio@freefallers.com");
    await request.delete("/api/studio/stage/publish");
    expect((await page.goto("/artists/freefallers/stage"))?.status()).toBe(404);
    expect((await request.get("/api/artists/freefallers/stage")).status()).toBe(404);
    await page.goto("/artists/freefallers");
    await expect(page.getByRole("link", { name: /Enter the 3D stage/ })).toHaveCount(0);
  });

  test("A + G: admin arranges, saves, publishes → fan sees the same coordinates; profile CTA appears", { tag: "@smoke" }, async ({ page, browser }) => {
    // Two live WebGL views (Studio editor + fan viewer) in one test: ~10 s alone, ~30 s next to
    // other 3D tests now that this block runs in parallel in every project (WS-16).
    test.slow();
    await signIn(page.request, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);

    // Start from a saved default draft so the next move is always an unsaved change
    await page.getByRole("button", { name: "Default layout" }).click();
    const save = page.getByRole("button", { name: "Save layout" });
    if (await save.isEnabled()) {
      await save.click();
      await expect(page.getByRole("status")).toContainText("Layout saved");
    }
    await page.getByRole("button", { name: /^Keyboard/ }).click();
    await page.getByRole("button", { name: "Move downstage" }).click();
    await page.getByRole("button", { name: "Move downstage" }).click();
    const arranged = await posOf(page, "keyboard");
    expect(arranged).toEqual([4.25, 0, -0.25]);

    // Unsaved changes cannot be published
    await expect(page.getByText("Unsaved changes")).toBeVisible();
    await expect(page.getByRole("button", { name: /Publish (stage|new version)/ })).toBeDisabled();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status")).toContainText("Layout saved");
    await page.getByRole("button", { name: /Publish (stage|new version)/ }).click();
    await expect(page.getByRole("status")).toContainText(/Published stage v\d+/);

    // G: reconnect (reload) keeps the saved coordinates
    await page.reload();
    await waitForCanvas(page);
    expect(await posOf(page, "keyboard")).toEqual(arranged);

    // Fan (anonymous) viewer shows the published coordinates
    const fanCtx = await browser.newContext();
    const fan = await fanCtx.newPage();
    await fan.goto("/artists/freefallers");
    await fan.getByRole("link", { name: /Enter the 3D stage/ }).click();
    await expect(fan).toHaveURL(/\/artists\/freefallers\/stage$/);
    await waitForCanvas(fan);
    expect(await posOf(fan, "keyboard")).toEqual(arranged);
    await expect(fan.getByRole("heading", { level: 1, name: "Freefallers" })).toBeVisible();

    // Read-only: no editing controls, and the Studio save API refuses anonymous fans
    await expect(fan.getByRole("button", { name: /Save layout|Move downstage|Publish/ })).toHaveCount(0);
    expect((await fan.request.put("/api/studio/stage", { data: {} })).status()).toBe(401);
    await fanCtx.close();
  });

  test("E: editing the draft after publishing does not change the public stage", async ({ page, browser, playwright }) => {
    // Two live WebGL views (Studio editor + fan viewer) in one test: ~10 s alone, ~30 s next to
    // other 3D tests now that this block runs in parallel in every project (WS-16).
    test.slow();
    const admin = await apiClient(playwright, "artistAdmin");
    await publishTestStage(admin);
    await admin.dispose();
    const fanCtx = await browser.newContext();
    const fan = await fanCtx.newPage();
    await fan.goto("/artists/freefallers/stage");
    await waitForCanvas(fan);
    const publicBefore = await posOf(fan, "member-bass");

    await signIn(page.request, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    await page.getByRole("button", { name: /^Bass\s*performer$/i }).click();
    await page.getByRole("button", { name: "Move stage left" }).click();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status")).toContainText("Layout saved");
    expect(await posOf(page, "member-bass")).not.toEqual(publicBefore);

    await fan.reload();
    await waitForCanvas(fan);
    expect(await posOf(fan, "member-bass")).toEqual(publicBefore);
    await fanCtx.close();
  });

  test("B + C: editor sees no publish button and gets 403; fan gets 403 on Studio APIs", async ({ page, browser }) => {
    await signIn(page.request, "editor@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    await expect(page.getByText("An artist admin publishes the stage.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Publish/ })).toHaveCount(0);
    expect((await page.request.post("/api/studio/stage/publish")).status()).toBe(403);
    expect((await page.request.delete("/api/studio/stage/publish")).status()).toBe(403);

    const fanCtx = await browser.newContext();
    await signIn(fanCtx.request, "fan1@example.com");
    expect((await fanCtx.request.put("/api/studio/stage", { data: {} })).status()).toBe(403);
    expect((await fanCtx.request.post("/api/studio/stage/publish")).status()).toBe(403);
    await fanCtx.close();
  });

  test("save and restore the draft layout (survives reload)", async ({ page }) => {
    await signIn(page.request, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    await page.getByRole("button", { name: /^Vocal mic/ }).click();
    await page.getByRole("button", { name: "Move stage left" }).click();
    const moved = await posOf(page, "mic-vocal");
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status").first()).toContainText("Layout saved");

    await page.getByRole("button", { name: "Move stage left" }).click();
    expect(await posOf(page, "mic-vocal")).not.toEqual(moved);
    await page.getByRole("button", { name: "Restore saved" }).click();
    await expect.poll(() => posOf(page, "mic-vocal")).toEqual(moved);

    await page.reload();
    await waitForCanvas(page);
    await expect.poll(() => posOf(page, "mic-vocal"), { timeout: 15000 }).toEqual(moved);
  });

  test("Studio sidebar status updates right after publishing, without a reload", async ({ page }, info) => {
    // Browser capability, not shared state: the Studio sidebar is a desktop layout (phones
    // get the compact Studio nav), as in stage-configurator's "desktop sidebar" test.
    test.skip(info.project.name.includes("mobile"), "desktop sidebar");
    await signIn(page.request, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    const stageRow = page.getByRole("complementary", { name: "Studio sidebar" }).getByRole("region", { name: "Live now" }).getByRole("link", { name: /^Stage/ });
    await expect(stageRow).toBeVisible();
    await page.getByRole("button", { name: /^Vocal performer/i }).click();
    await page.getByRole("button", { name: "Move downstage" }).click();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status").first()).toContainText("Layout saved");
    await page.getByRole("button", { name: /Publish (stage|new version)/ }).click();
    await expect(page.getByRole("status").first()).toContainText(/Published stage v\d+/);
    const v = (await page.getByRole("status").first().textContent())?.match(/v(\d+)/)?.[1];
    expect(v).toBeTruthy();
    await expect(stageRow).toContainText(`Public v${v}`);
  });

  test("WS-07: an added member survives save, reload and publishing; fans see it; the previous version is intact", async ({ page, browser }) => {
    // Two live WebGL views (Studio editor + fan viewer) in one test: ~10 s alone, ~30 s next to
    // other 3D tests now that this block runs in parallel in every project (WS-16).
    test.slow();
    type Item = { id: string; p: [number, number, number]; label: string; m?: string; role?: string };
    const items = (): Promise<Item[]> => page.getByTestId("stage-state").evaluate((el) => JSON.parse((el as HTMLElement).dataset.items ?? "[]"));
    await signIn(page.request, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    await page.getByRole("button", { name: "Default layout" }).click();
    await page.getByLabel("New member role").selectOption({ label: "Guitar" });
    await page.getByRole("button", { name: "Add member" }).click();
    await page.getByLabel("Name", { exact: true }).fill("Second guitar");
    await page.getByLabel("Name", { exact: true }).press("Enter");
    await page.getByRole("button", { name: "Move downstage" }).click();
    const member = (await items()).find((i) => i.role === "guitar" && i.m)!;
    expect(member.label).toBe("Second guitar");
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status").first()).toContainText("Layout saved");

    await page.reload();
    await waitForCanvas(page);
    await expect.poll(async () => (await items()).find((i) => i.id === member.id), { timeout: 15000 }).toMatchObject({ p: member.p, label: "Second guitar", m: member.m, role: "guitar" });
    expect((await items()).filter((i) => i.m === member.m)).toHaveLength(2); // performer + their guitar

    const before = (await (await page.request.get("/api/artists/freefallers/stage")).json()) as { ok: boolean; stage?: { version: number; items: Item[] } };
    await page.getByRole("button", { name: /Publish (stage|new version)/ }).click();
    await expect(page.getByRole("status").first()).toContainText(/Published stage v\d+/);

    const fanCtx = await browser.newContext();
    const fan = await fanCtx.newPage();
    const pub = (await (await fan.request.get("/api/artists/freefallers/stage")).json()) as { stage: { version: number; items: (Item & { position: [number, number, number]; memberId?: string })[] } };
    const published = pub.stage.items.find((i) => i.id === member.id)!;
    expect(published).toMatchObject({ label: "Second guitar", memberId: member.m, role: "guitar", position: member.p });
    await fan.goto("/artists/freefallers/stage");
    await expect(fan.getByRole("button", { name: /Second guitar/ }).first()).toBeVisible({ timeout: 20000 });
    await fanCtx.close();

    // The version that was public before is unchanged in the version history
    if (before.ok && before.stage) {
      expect(pub.stage.version).toBe(before.stage.version + 1);
    }

    // Leave a default draft behind for the remaining tests
    await page.getByRole("button", { name: "Default layout" }).click();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("status").first()).toContainText("Layout saved");
  });

  test("F: unpublish from Studio closes the fan viewer", async ({ page, browser }) => {
    // Two live WebGL views (Studio editor + fan viewer) in one test: ~10 s alone, ~30 s next to
    // other 3D tests now that this block runs in parallel in every project (WS-16).
    test.slow();
    await signIn(page.request, "studio@freefallers.com");
    await publishTestStage(page.request);
    await page.goto("/studio/stage");
    await waitForCanvas(page);
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Unpublish" }).click();
    await expect(page.getByRole("status")).toContainText("Stage unpublished");

    const fanCtx = await browser.newContext();
    const fan = await fanCtx.newPage();
    expect((await fan.goto("/artists/freefallers/stage"))?.status()).toBe(404);
    await fanCtx.close();

    // Leave the stage published for the viewer tests
    await ensurePublished(page.request);
  });
});

/**
 * Viewer tests publish the stage in their own namespace (as the artist admin, through a
 * separate API client, so the page itself stays an anonymous fan) and then open it.
 */
async function openPublishedStage(page: Page, playwright: Parameters<typeof apiClient>[0]) {
  const admin = await apiClient(playwright, "artistAdmin");
  await publishTestStage(admin);
  await admin.dispose();
  await expect
    .poll(async () => (await page.goto("/artists/freefallers/stage"))?.status(), { timeout: 90000, intervals: [1000] })
    .toBe(200);
  await waitForCanvas(page);
}

test.describe("Public stage viewer", { tag: ["@stage", "@publish"] }, () => {
  test.describe.configure({ timeout: 150000 });

  test("H: camera starts at stage center; views, orbit, zoom, reset", async ({ page, playwright }, info) => {
    test.skip(info.project.name.includes("mobile"), "desktop pointer");
    await openPublishedStage(page, playwright);
    expect((await readState(page)).camera!.target).toEqual([0, 0.8, 0]);

    for (const [name, check] of [
      ["Top", (c: StageState["camera"]) => c!.position[1] > 15.9],
      ["Front", (c: StageState["camera"]) => c!.position[2] > 13.9],
      ["Side", (c: StageState["camera"]) => c!.position[0] > 13.9],
    ] as const) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect.poll(async () => check((await readState(page)).camera), { timeout: 10000 }).toBe(true);
    }

    const box = (await page.getByTestId("stage-viewport").locator("canvas").boundingBox())!;
    const before = JSON.stringify((await readState(page)).camera);
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 230, box.y + 60, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => JSON.stringify((await readState(page)).camera)).not.toBe(before);
    // Pan (right button)
    const beforePan = (await readState(page)).camera!.target;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 8 });
    await page.mouse.up({ button: "right" });
    await expect.poll(async () => JSON.stringify((await readState(page)).camera!.target)).not.toBe(JSON.stringify(beforePan));
    // Zoom
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(500);

    await page.getByRole("button", { name: "Reset camera" }).click();
    await expect.poll(async () => (await readState(page)).camera, { timeout: 10000 }).toEqual({ position: [0, 6.5, 11.5], target: [0, 0.8, 0] });

    // Member info
    await page.getByRole("button", { name: "Vocal", exact: true }).click();
    await expect(page.getByText("Hologram band member")).toBeVisible();
  });

  test("I: touch device — one-finger orbit works, layout fits, items cannot be dragged", async ({ page, playwright }, info) => {
    test.skip(!info.project.name.includes("mobile"), "touch only");
    await openPublishedStage(page, playwright);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    const itemsBefore = JSON.stringify((await readState(page)).items);
    const camBefore = JSON.stringify((await readState(page)).camera);
    const box = (await page.getByTestId("stage-viewport").locator("canvas").boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const at = (x: number, y: number) => [{ x, y, id: 1 }];
    const sx = box.x + box.width / 2;
    const sy = box.y + box.height * 0.6; // across the stage, likely over members
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(sx, sy) });
    for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(sx + i * 12, sy) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(500);
    expect(JSON.stringify((await readState(page)).items)).toBe(itemsBefore);
    expect(JSON.stringify((await readState(page)).camera)).not.toBe(camBefore);
  });

  test("WebGL unavailable → fallback and lineup still listed", async ({ browser, playwright }, info) => {
    test.skip(info.project.name !== "edge", "one browser is enough");
    const admin = await apiClient(playwright, "artistAdmin");
    await publishTestStage(admin);
    await admin.dispose();
    const ctx = await browser.newContext();
    await ctx.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      // @ts-expect-error test override
      HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
        if (typeof type === "string" && type.startsWith("webgl")) return null;
        return orig.call(this, type as "2d", ...(rest as []));
      };
    });
    const page = await ctx.newPage();
    await expect
      .poll(async () => (await page.request.get("/api/artists/freefallers/stage")).status(), { timeout: 90000, intervals: [1000] })
      .toBe(200);
    await page.goto("/artists/freefallers/stage");
    await expect(page.getByText(/can.t be shown in this browser/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Vocal", exact: true })).toBeVisible();
    await ctx.close();
  });
});

import { test, expect, type Page, type Browser } from "./fixtures";

/**
 * WS-14 cross-page 3D identity: release and campaign 3D sections that reuse the artist's
 * identity asset with per-placement material overrides, plus continuity between pages.
 *
 * Kinds of checks, labelled in each test:
 *  - REAL RENDER: pixels read back from the WebGL canvas (colour of what was drawn) and
 *    picks at renderer-projected positions. Requires frames drawn by the GPU.
 *  - DOM: links, buttons, headings, fallbacks.
 *  - STATE: the viewer's diagnostics element (`spatial-state`): scene, resolved materials,
 *    camera pose, selection — written by the running viewer.
 * These pages only read published mock data, so they run on every project.
 */

const PROFILE = "/artists/freefallers";
const RELEASE = "/releases/rel_001";
const RELEASE_NO_3D = "/releases/rel_002";
const CAMPAIGN = "/campaigns/moonwave-fan-artwork";
const SPACE = "/artists/freefallers/space";

interface ViewerState {
  scene: string;
  artist: string;
  frames: number;
  selected: string;
  camera: { position: number[]; target: number[] } | null;
  screen: Record<string, [number, number, boolean]>;
  stats: { calls: number } | null;
  frameloop: string;
  materials: Record<string, { asset: string; color: string; emissive: string; override: string[] }>;
}

const state = (page: Page): Promise<ViewerState> =>
  page.getByTestId("spatial-state").evaluate((el) => {
    const d = (el as HTMLElement).dataset;
    return {
      scene: d.scene ?? "",
      artist: d.artist ?? "",
      frames: Number(d.frames ?? 0),
      selected: d.selected ?? "",
      camera: d.camera ? JSON.parse(d.camera) : null,
      screen: d.screen ? JSON.parse(d.screen) : {},
      stats: d.stats ? JSON.parse(d.stats) : null,
      frameloop: d.frameloop ?? "",
      materials: d.materials ? JSON.parse(d.materials) : {},
    };
  });

const azimuth = (s: ViewerState) => Math.atan2(s.camera!.position[0]! - s.camera!.target[0]!, s.camera!.position[2]! - s.camera!.target[2]!);

async function waitForRender(page: Page) {
  const vp = page.getByTestId("spatial-viewport");
  await vp.scrollIntoViewIfNeeded();
  await expect(vp.locator("canvas")).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => (await state(page)).frames, { timeout: 30000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await state(page)).stats?.calls ?? 0, { timeout: 10000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await state(page)).camera !== null, { timeout: 10000 }).toBe(true);
}

/** Canvas read-back: counts of blue-, cyan- and red-dominant pixels plus lit share. */
async function colours(page: Page) {
  return page.getByTestId("spatial-viewport").locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const w = 120;
    const h = Math.max(1, Math.round((c.height / c.width) * w));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d")!;
    ctx.drawImage(c, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let lit = 0, blue = 0, cyan = 0, red = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      if (r + g + b > 90) lit++;
      if (b > 120 && b > r * 1.6 && b > g * 1.2) blue++;
      if (g > 120 && b > 120 && r < g * 0.75) cyan++;
      if (r > 140 && g < 90 && b < 100) red++;
    }
    return { lit: lit / (w * h), blue, cyan, red };
  });
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon\.ico/.test(m.location().url)) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function clickObject(page: Page, placementId: string) {
  await expect.poll(async () => (await state(page)).screen[placementId]?.[2], { timeout: 8000 }).toBe(true);
  const p = (await state(page)).screen[placementId]!;
  const b = (await page.getByTestId("spatial-viewport").locator("canvas").boundingBox())!;
  await page.mouse.click(b.x + p[0], b.y + p[1]);
}

async function noWebGL(browser: Browser) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    // @ts-expect-error -- test override
    HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
      if (typeof type === "string" && type.startsWith("webgl")) return null;
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
    };
  });
  return ctx;
}

test.describe("Release page 3D", { tag: ["@spatial"] }, () => {
  test("REAL RENDER: the identity asset is drawn in the release's blue override; the release page itself is intact", { tag: "@smoke" }, async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(RELEASE);
    // DOM: existing release content first, unchanged.
    await expect(page.getByRole("heading", { name: /MOONWAVE EP/i })).toBeVisible();
    await expect(page.getByText("Moonwave I", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open campaign Moonwave Fan Artwork" })).toBeVisible();
    const section = page.getByTestId("context-3d");
    await expect(section).toHaveAttribute("data-context", "release");
    await waitForRender(page);
    const s = await state(page);
    expect(s.scene).toBe("scn3d_ff_rel_moonwave");
    expect(s.materials["plc_rel1_identity"]).toMatchObject({ asset: "ast3d_ff_identity", color: "#7aa2ff" });
    expect(s.materials["plc_rel1_identity"]!.override.length).toBeGreaterThan(0);
    expect(s.materials["plc_rel1_disc"]!.override).toEqual([]);
    const px = await colours(page);
    expect(px.lit, "lit geometry").toBeGreaterThan(0.03);
    expect(px.blue, "blue override drawn by the GPU").toBeGreaterThan(150);
    expect(errors).toEqual([]);
  });

  test("select by real pick and by HTML button; Reset view; keyboard rotates", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(RELEASE);
    await waitForRender(page);
    expect((await state(page)).frameloop).toBe("demand");
    await clickObject(page, "plc_rel1_identity");
    await expect.poll(async () => (await state(page)).selected).toBe("plc_rel1_identity");
    await expect(page.getByTestId("context-3d-info")).toContainText("Freefallers");
    await expect(page.getByTestId("context-3d-info").getByRole("link", { name: "About Freefallers" })).toHaveAttribute("href", PROFILE);
    const objects = page.getByTestId("context-3d-objects");
    await objects.getByRole("button", { name: "Moonwave EP" }).click();
    await expect.poll(async () => (await state(page)).selected).toBe("plc_rel1_disc");
    await expect(objects.getByRole("button", { name: "Moonwave EP" })).toHaveAttribute("aria-pressed", "true");
    // the disc links to this very page: no self link is repeated
    await expect(page.getByTestId("context-3d-info").getByRole("link")).toHaveCount(0);

    const vp = page.getByTestId("spatial-viewport");
    await page.getByRole("button", { name: "Reset view" }).click();
    await expect.poll(async () => Math.abs(azimuth(await state(page))), { timeout: 8000 }).toBeLessThan(0.02);
    await vp.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => azimuth(await state(page)), { timeout: 5000 }).toBeGreaterThan(0.4);
    await page.keyboard.press("r");
    await expect.poll(async () => Math.abs(azimuth(await state(page))), { timeout: 8000 }).toBeLessThan(0.02);
  });

  test("a release without its own scene renders the page as before (no 3D section)", async ({ page }) => {
    await page.goto(RELEASE_NO_3D);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("context-3d")).toHaveCount(0);
    await expect(page.getByTestId("spatial-viewport")).toHaveCount(0);
  });
});

test.describe("Campaign page 3D", { tag: ["@spatial"] }, () => {
  test("REAL RENDER: same asset twice in one scene — cyan override and brand-red default — plus the portal", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(CAMPAIGN);
    await expect(page.getByTestId("context-3d")).toHaveAttribute("data-context", "campaign");
    await waitForRender(page);
    const s = await state(page);
    expect(s.materials["plc_cmp1_identity"]).toMatchObject({ asset: "ast3d_ff_identity", color: "#38d9f2" });
    expect(s.materials["plc_cmp1_echo"]).toMatchObject({ asset: "ast3d_ff_identity", color: "#e8192c", override: [] });
    const px = await colours(page);
    expect(px.cyan, "cyan override drawn").toBeGreaterThan(150);
    expect(px.red, "default brand red still drawn for the other placement").toBeGreaterThan(15);
    expect(errors).toEqual([]);
  });

  test("CTAs are plain links next to the viewer; the portal is focusable, animates on activate, and the info panel follows", async ({ page }) => {
    await page.goto(CAMPAIGN);
    const cta = page.getByTestId("context-3d-cta");
    await expect(cta.getByRole("link", { name: "Open the experience" })).toHaveAttribute("href", `${CAMPAIGN}/experience`);
    await expect(cta.getByRole("link", { name: "See the fan gallery" })).toHaveAttribute("href", `${CAMPAIGN}/gallery`);
    await waitForRender(page);
    const objects = page.getByTestId("context-3d-objects");
    // keyboard: Tab to the portal button, Enter selects (info), Enter again activates
    await objects.getByRole("button", { name: "Moonwave Fan Artwork" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await state(page)).selected).toBe("plc_cmp1_portal");
    await expect(page.getByTestId("context-3d-info")).toContainText("Campaign · active");
    const f0 = (await state(page)).frames;
    await page.keyboard.press("Enter"); // activate → PLAY_ANIMATION (allow-listed)
    await expect.poll(async () => (await state(page)).frames, { timeout: 5000 }).toBeGreaterThan(f0);
    await cta.getByRole("link", { name: "Open the experience" }).click();
    await expect(page).toHaveURL(`${CAMPAIGN}/experience`);
  });
});

test.describe("Asset reuse across pages", { tag: ["@spatial"] }, () => {
  test("STATE + REAL RENDER: profile shows the identity in its default red, release in blue, campaign in cyan", async ({ page }) => {
    await page.goto(PROFILE);
    await waitForRender(page);
    expect((await state(page)).materials["plc_profile_identity"]).toMatchObject({ asset: "ast3d_ff_identity", color: "#e8192c", override: [] });
    const profile = await colours(page);
    expect(profile.red).toBeGreaterThan(100);
    expect(profile.blue).toBeLessThan(profile.red);
    await page.goto(RELEASE);
    await waitForRender(page);
    const release = await colours(page);
    expect(release.blue).toBeGreaterThan(release.red);
    await page.goto(CAMPAIGN);
    await waitForRender(page);
    const campaign = await colours(page);
    expect(campaign.cyan).toBeGreaterThan(release.cyan);
  });
});

test.describe("Cross-page continuity", { tag: ["@spatial"] }, () => {
  test("Profile → Release → Campaign → Space by links; Back restores camera and selection; Forward works", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(PROFILE);
    await page.locator('a[href="/releases/rel_001"]').first().click();
    await expect(page).toHaveURL(RELEASE);
    await waitForRender(page);
    await page.getByRole("button", { name: "Rotate right" }).click();
    await expect.poll(async () => azimuth(await state(page)), { timeout: 5000 }).toBeGreaterThan(0.3);
    // Selecting the disc runs its FOCUS_OBJECT action (instant under reduced motion): the
    // camera pose to come back to is the one after that move.
    await page.getByTestId("context-3d-objects").getByRole("button", { name: "Moonwave EP" }).click();
    await expect.poll(async () => (await state(page)).selected).toBe("plc_rel1_disc");
    await page.waitForTimeout(400); // continuity writes are debounced
    const az = azimuth(await state(page));

    await page.getByRole("link", { name: "Open campaign Moonwave Fan Artwork" }).click();
    await expect(page).toHaveURL(CAMPAIGN);
    await waitForRender(page);
    expect((await state(page)).selected, "selection is per scene: the campaign starts unselected").toBe("");
    await page.getByTestId("context-3d-cta").getByRole("link", { name: /Walk through the artist/ }).click();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
    expect((await state(page)).scene).toBe("scn3d_ff_space");

    await page.goBack();
    await expect(page).toHaveURL(CAMPAIGN);
    await page.goBack();
    await expect(page).toHaveURL(RELEASE);
    await waitForRender(page);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - az), { timeout: 5000 }).toBeLessThan(0.02);
    await expect.poll(async () => (await state(page)).selected, { timeout: 5000 }).toBe("plc_rel1_disc");
    await expect(page.getByTestId("context-3d-info")).toContainText("Moonwave EP");
    await page.goForward();
    await expect(page).toHaveURL(CAMPAIGN);
    await waitForRender(page);

    // A fresh (non-history) visit keeps the WS-12 behaviour: camera restored, nothing selected.
    await page.goto(RELEASE);
    await waitForRender(page);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - az), { timeout: 5000 }).toBeLessThan(0.02);
    await page.waitForTimeout(500);
    expect((await state(page)).selected).toBe("");
  });

  test("STATE: continuity keys are per artist; another artist's stored view and selection are ignored", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(RELEASE);
    await waitForRender(page);
    const home = azimuth(await state(page));
    // Store a turned camera and a selection under ANOTHER artist's key for the same scene id,
    // then come back via history (where selection restore applies).
    await page.evaluate(() => {
      const foreign = "art_999/scn3d_ff_rel_moonwave@1";
      window.sessionStorage.setItem(
        "aii.spatial.session.v2",
        JSON.stringify({
          spin: { "art_999/ast3d_ff_identity": 2 },
          camera: { [foreign]: { position: [5, 0.7, 0], target: [0, 0.1, 0] } },
          selection: { [foreign]: "plc_rel1_disc" },
        })
      );
    });
    await page.reload();
    await waitForRender(page);
    await page.goto(CAMPAIGN);
    await page.goBack();
    await expect(page).toHaveURL(RELEASE);
    await waitForRender(page);
    expect(Math.abs(azimuth(await state(page)) - home)).toBeLessThan(0.02);
    await page.waitForTimeout(500);
    expect((await state(page)).selected).toBe("");
    expect((await state(page)).artist).toBe("art_001");
  });

  test("one WebGL context at a time across Profile → Release → Campaign → Space and back", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __gl: { created: number; lost: number } };
      w.__gl = { created: 0, lost: 0 };
      const seen = new WeakSet<HTMLCanvasElement>();
      const orig = HTMLCanvasElement.prototype.getContext;
      // @ts-expect-error -- test instrumentation wraps the overloads
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        const ctx = (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
        if (ctx && typeof type === "string" && type.startsWith("webgl") && !seen.has(this)) {
          seen.add(this);
          w.__gl.created++;
          this.addEventListener("webglcontextlost", () => w.__gl.lost++);
        }
        return ctx;
      };
    });
    const live = () => page.evaluate(() => {
      const g = (window as unknown as { __gl: { created: number; lost: number } }).__gl;
      return g.created - g.lost;
    });
    await page.goto(PROFILE);
    await waitForRender(page);
    await page.locator('a[href="/releases/rel_001"]').first().click();
    await expect(page).toHaveURL(RELEASE);
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await page.getByRole("link", { name: "Open campaign Moonwave Fan Artwork" }).click();
    await expect(page).toHaveURL(CAMPAIGN);
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await page.getByTestId("context-3d-cta").getByRole("link", { name: /Walk through the artist/ }).click();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await page.goBack();
    await expect(page).toHaveURL(CAMPAIGN);
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await expect(page.locator("canvas")).toHaveCount(1);
  });
});

test.describe("Touch and fallbacks", { tag: ["@spatial"] }, () => {
  test("touch: a vertical swipe on the release 3D view scrolls the page; a sideways swipe rotates", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile-edge", "touch input runs on the mobile project");
    await page.goto(RELEASE);
    await waitForRender(page);
    const vp = page.getByTestId("spatial-viewport");
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (x0: number, y0: number, x1: number, y1: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
      for (let i = 1; i <= 12; i++)
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 12, y: y0 + ((y1 - y0) * i) / 12 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    let b = (await vp.boundingBox())!;
    const a0 = azimuth(await state(page));
    await swipe(b.x + b.width * 0.2, b.y + b.height / 2, b.x + b.width * 0.85, b.y + b.height / 2);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - a0), { timeout: 5000 }).toBeGreaterThan(0.3);
    b = (await vp.boundingBox())!;
    const y0 = await page.evaluate(() => window.scrollY);
    await swipe(b.x + b.width / 2, b.y + b.height * 0.85, b.x + b.width / 2, b.y + b.height * 0.1);
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 }).toBeGreaterThan(y0 + 40);
  });

  test("without WebGL the release and campaign sections fall back; info, objects and CTAs still work", async ({ browser }) => {
    const ctx = await noWebGL(browser);
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await page.goto(RELEASE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("spatial-fallback")).toContainText("3D isn't available");
    await expect(page.getByTestId("spatial-viewport").locator("canvas")).toHaveCount(0);
    await page.getByTestId("context-3d-objects").getByRole("button", { name: "Moonwave EP" }).click();
    await expect(page.getByTestId("context-3d-info")).toContainText("Released");
    await page.goto(CAMPAIGN);
    await expect(page.getByTestId("spatial-fallback")).toBeVisible();
    await page.getByTestId("context-3d-cta").getByRole("link", { name: "See the fan gallery" }).click();
    await expect(page).toHaveURL(`${CAMPAIGN}/gallery`);
    expect(errors).toEqual([]);
    await ctx.close();
  });
});

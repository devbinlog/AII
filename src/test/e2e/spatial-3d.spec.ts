import { test, expect, type Page, type Locator } from "./fixtures";

/**
 * WS-12 Interactive 3D: embedded identity object (artist profile) + immersive space.
 *
 * Two kinds of checks, kept apart on purpose:
 *  - REAL RENDER: pixels are read back from the WebGL canvas (preserveDrawingBuffer) and
 *    must contain lit geometry; picks are real raycasts at projected object positions.
 *  - STATE: camera pose / selection / renderer stats come from the viewer's diagnostics
 *    element (`spatial-state`), written by the running render loop.
 * A canvas merely existing is never treated as success.
 */

const PROFILE = "/artists/freefallers";
const SPACE = "/artists/freefallers/space";

interface SpatialState {
  frames: number;
  camera: { position: [number, number, number]; target: [number, number, number] } | null;
  screen: Record<string, [number, number, boolean]>;
  stats: { fps: number; calls: number; triangles: number; geometries: number; textures: number; dpr: number } | null;
  selected: string;
  info: string;
  frameloop: string;
  paused: string;
  gltf: Record<string, { status: string; detail?: string }>;
}

const state = (page: Page): Promise<SpatialState> =>
  page.getByTestId("spatial-state").evaluate((el) => {
    const d = (el as HTMLElement).dataset;
    return {
      frames: Number(d.frames ?? 0),
      camera: d.camera ? JSON.parse(d.camera) : null,
      screen: d.screen ? JSON.parse(d.screen) : {},
      stats: d.stats ? JSON.parse(d.stats) : null,
      selected: d.selected ?? "",
      info: d.info ?? "",
      frameloop: d.frameloop ?? "",
      paused: d.paused ?? "",
      gltf: d.gltf ? JSON.parse(d.gltf) : {},
    };
  });

const azimuth = (s: SpatialState) => {
  const c = s.camera!;
  return Math.atan2(c.position[0] - c.target[0], c.position[2] - c.target[2]);
};
const distance = (s: SpatialState) => {
  const c = s.camera!;
  return Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1], c.position[2] - c.target[2]);
};

async function waitForRender(page: Page) {
  await expect(page.getByTestId("spatial-viewport").locator("canvas")).toBeVisible({ timeout: 30000 });
  // Under reduced motion the loop renders on demand, so only a frame or two may exist.
  await expect.poll(async () => (await state(page)).frames, { timeout: 30000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await state(page)).camera !== null, { timeout: 10000 }).toBe(true);
  await expect.poll(async () => (await state(page)).stats?.calls ?? 0, { timeout: 10000 }).toBeGreaterThan(0);
}

/** Reads the WebGL canvas back and summarises it: lit pixels, brand-red pixels, a coarse signature. */
async function pixels(page: Page) {
  return page.getByTestId("spatial-viewport").locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const w = 96;
    const h = Math.max(1, Math.round((c.height / c.width) * w));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d")!;
    ctx.drawImage(c, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let lit = 0;
    let red = 0;
    const sig: number[] = [];
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
      if (r + g + b > 90) lit++;
      if (r > 140 && g < 90 && b < 100) red++;
      sig.push((r + g + b) / 3);
    }
    return { total: w * h, lit, red, sig };
  });
}
const sigDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - (b[i] ?? 0)), 0) / a.length;

async function drag(page: Page, box: Locator, dx: number, dy = 0) {
  const b = (await box.boundingBox())!;
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10);
  await page.mouse.up();
}

/** Clicks a placement where the renderer projected it (a real raycast pick). */
async function clickObject(page: Page, placementId: string) {
  const s = await state(page);
  const p = s.screen[placementId];
  expect(p, `projected position for ${placementId}`).toBeTruthy();
  expect(p![2], `${placementId} on screen`).toBe(true);
  const b = (await page.getByTestId("spatial-viewport").locator("canvas").boundingBox())!;
  await page.mouse.click(b.x + p![0], b.y + p![1]);
}

/** Console errors, minus the project-wide missing favicon (pre-existing, unrelated). */
function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon\.ico/.test(m.location().url)) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test.describe("Artist profile — embedded 3D object", { tag: ["@spatial"] }, () => {
  test("renders a lit WebGL scene in brand colour while the profile content stays intact", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(PROFILE);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("heading", { name: "Make your sound visible" }).scrollIntoViewIfNeeded();
    await waitForRender(page);
    await expect.poll(async () => (await pixels(page)).red, { timeout: 10000 }).toBeGreaterThan(150);
    const px = await pixels(page);
    expect(px.lit / px.total).toBeGreaterThan(0.05);
    const s = await state(page);
    expect(s.stats?.triangles ?? 0).toBeGreaterThan(1000);
    // Content does not depend on 3D
    await expect(page.getByRole("heading", { name: "Discography" })).toBeVisible();
    await expect(page.locator('a[href="/releases/rel_001"]').first()).toBeVisible();
    await expect(page.locator('a[href="/campaigns/moonwave-fan-artwork"]').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("drag rotates the camera and changes the picture; Reset restores the view", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // no idle spin: pixel changes come from the camera only
    await page.goto(PROFILE);
    const vp = page.getByTestId("spatial-viewport");
    await vp.scrollIntoViewIfNeeded();
    await waitForRender(page);
    const before = await state(page);
    const px0 = await pixels(page);
    await drag(page, vp, 160);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - azimuth(before)), { timeout: 5000 }).toBeGreaterThan(0.3);
    await expect.poll(async () => sigDiff((await pixels(page)).sig, px0.sig), { timeout: 5000 }).toBeGreaterThan(1);
    await page.getByRole("button", { name: "Reset view" }).click();
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - azimuth(before)), { timeout: 5000 }).toBeLessThan(0.01);
  });

  test("keyboard: arrows rotate, + zooms, R resets; buttons do the same", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(PROFILE);
    const vp = page.getByTestId("spatial-viewport");
    await vp.scrollIntoViewIfNeeded();
    await waitForRender(page);
    const s0 = await state(page);
    await vp.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => azimuth(await state(page)) - azimuth(s0), { timeout: 5000 }).toBeGreaterThan(0.2);
    await page.keyboard.press("+");
    await expect.poll(async () => distance(await state(page)), { timeout: 5000 }).toBeLessThan(distance(s0) - 0.3);
    await page.keyboard.press("r");
    await expect.poll(async () => Math.abs(distance(await state(page)) - distance(s0)), { timeout: 5000 }).toBeLessThan(0.02);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await expect.poll(async () => distance(await state(page)), { timeout: 5000 }).toBeGreaterThan(distance(s0) + 0.3);
    await page.getByRole("button", { name: "Rotate left" }).click();
    await expect.poll(async () => azimuth(await state(page)) - azimuth(s0), { timeout: 5000 }).toBeLessThan(-0.2);
  });

  test("clicking the object selects it and shows artist information", async ({ page }) => {
    await page.goto(PROFILE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await waitForRender(page);
    await clickObject(page, "plc_profile_identity");
    await expect.poll(async () => (await state(page)).selected).toBe("plc_profile_identity");
    const info = page.getByTestId("identity-object-info");
    await expect(info).toContainText("Artist identity");
    await expect(info).toContainText("Freefallers");
    await expect(page.getByRole("button", { name: "Hide details" })).toHaveAttribute("aria-pressed", "true");
    // Empty space deselects
    const b = (await page.getByTestId("spatial-viewport").boundingBox())!;
    await page.mouse.click(b.x + 8, b.y + 8);
    await expect.poll(async () => (await state(page)).selected).toBe("");
  });

  test("mouse wheel over the embedded object scrolls the page instead of zooming", async ({ page }, info) => {
    test.skip(info.project.name === "mobile-edge", "wheel is a desktop input");
    await page.goto(PROFILE);
    const vp = page.getByTestId("spatial-viewport");
    await vp.scrollIntoViewIfNeeded();
    await waitForRender(page);
    const d0 = distance(await state(page));
    const y0 = await page.evaluate(() => window.scrollY);
    const b = (await vp.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 }).toBeGreaterThan(y0 + 100);
    expect(Math.abs(distance(await state(page)) - d0)).toBeLessThan(0.01);
  });

  test("touch: a sideways swipe rotates, a vertical swipe scrolls the page", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile-edge", "touch input runs on the mobile project");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(PROFILE);
    const vp = page.getByTestId("spatial-viewport");
    await vp.scrollIntoViewIfNeeded();
    await waitForRender(page);
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (x0: number, y0: number, x1: number, y1: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
      for (let i = 1; i <= 12; i++)
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 12, y: y0 + ((y1 - y0) * i) / 12 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    let b = (await vp.boundingBox())!;
    const s0 = await state(page);
    await swipe(b.x + b.width * 0.25, b.y + b.height / 2, b.x + b.width * 0.8, b.y + b.height / 2);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - azimuth(s0)), { timeout: 5000 }).toBeGreaterThan(0.3);

    b = (await vp.boundingBox())!;
    const s1 = await state(page);
    const y0 = await page.evaluate(() => window.scrollY);
    await swipe(b.x + b.width / 2, b.y + b.height * 0.85, b.x + b.width / 2, b.y + b.height * 0.1);
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 }).toBeGreaterThan(y0 + 40);
    expect(Math.abs(azimuth(await state(page)) - azimuth(s1))).toBeLessThan(0.05);
  });

  test("rendering pauses offscreen and idles on demand under reduced motion", async ({ page }) => {
    await page.goto(PROFILE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await waitForRender(page);
    expect((await state(page)).frameloop).toBe("always");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(async () => (await state(page)).paused).toBe("true");
    await expect.poll(async () => (await state(page)).frameloop).toBe("never");
    const f = (await state(page)).frames;
    await page.waitForTimeout(600);
    expect((await state(page)).frames).toBe(f);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect.poll(async () => (await state(page)).frameloop).toBe("demand");
    await page.waitForTimeout(300);
    const g = (await state(page)).frames;
    await page.waitForTimeout(600);
    expect((await state(page)).frames).toBe(g);
  });
});

test.describe("Artist immersive space", { tag: ["@spatial"] }, () => {
  test("profile link enters a gallery with at least three objects, rendered for real", { tag: "@smoke" }, async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(PROFILE);
    await page.getByRole("link", { name: "Enter the 3D space" }).click();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
    const objects = page.getByTestId("space-objects").locator("li");
    await expect(objects).toHaveCount(5);
    await expect(page.getByTestId("space-objects")).toContainText("Moonwave EP");
    await expect(page.getByTestId("space-objects")).toContainText("Static Dreams");
    await expect(page.getByTestId("space-objects")).toContainText("Moonwave Fan Artwork");
    const px = await pixels(page);
    expect(px.lit / px.total).toBeGreaterThan(0.04);
    expect(px.red).toBeGreaterThan(30);
    const s = await state(page);
    expect(Object.values(s.screen).filter((p) => p[2]).length).toBeGreaterThanOrEqual(3);
    expect(s.stats?.calls ?? 0).toBeGreaterThan(5);
    await expect.poll(async () => (await state(page)).gltf["plc_space_prism"]?.status).toBe("ready");
    expect(errors).toEqual([]);
  });

  test("picking a release focuses it; picking it again opens the release", async ({ page }) => {
    await page.goto(SPACE);
    await waitForRender(page);
    const t0 = (await state(page)).camera!.target;
    await clickObject(page, "plc_space_release_1");
    await expect.poll(async () => (await state(page)).selected).toBe("plc_space_release_1");
    await expect(page.getByTestId("space-info")).toContainText("Moonwave EP");
    // FOCUS_OBJECT moved the orbit target to the disc
    await expect.poll(async () => (await state(page)).camera!.target[0], { timeout: 8000 }).toBeLessThan(t0[0] - 2);
    await expect.poll(async () => (await state(page)).screen["plc_space_release_1"]?.[2], { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(800); // let the focus move settle before the second pick
    await clickObject(page, "plc_space_release_1");
    await expect(page).toHaveURL("/releases/rel_001");
  });

  test("the campaign portal opens the campaign; the DOM list links work without 3D", async ({ page }) => {
    await page.goto(SPACE);
    await waitForRender(page);
    await clickObject(page, "plc_space_campaign");
    await expect(page.getByTestId("space-info")).toContainText("Moonwave Fan Artwork");
    await page.getByTestId("space-info").getByRole("link", { name: "Open campaign →" }).click();
    await expect(page).toHaveURL("/campaigns/moonwave-fan-artwork");

    await page.goto(SPACE);
    await page.getByRole("button", { name: /Static Dreams/ }).click();
    await expect(page.getByTestId("space-info")).toContainText("Static Dreams");
    await page.getByRole("link", { name: "Open release Static Dreams" }).click();
    await expect(page).toHaveURL("/releases/rel_002");
  });

  test("the prism runs its one-shot animation; other objects differ in behaviour", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(SPACE);
    await waitForRender(page);
    await expect.poll(async () => (await state(page)).gltf["plc_space_prism"]?.status).toBe("ready");
    const t0 = (await state(page)).camera!.target;
    await clickObject(page, "plc_space_prism");
    await expect(page.getByTestId("space-info")).toContainText("Sound Prism");
    // The prism has no FOCUS_OBJECT interaction: the camera target stays put
    await page.waitForTimeout(500);
    expect((await state(page)).camera!.target).toEqual(t0);
    // Second pick on a decorative-only object does not navigate
    await clickObject(page, "plc_space_prism");
    await expect(page).toHaveURL(SPACE);
  });

  test("orbit and wheel zoom move the camera; Reset camera returns home", async ({ page }, info) => {
    await page.goto(SPACE);
    const vp = page.getByTestId("spatial-viewport");
    await waitForRender(page);
    const s0 = await state(page);
    await drag(page, vp, -180, 0);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - azimuth(s0)), { timeout: 5000 }).toBeGreaterThan(0.3);
    if (info.project.name !== "mobile-edge") {
      const b = (await vp.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      const d1 = distance(await state(page));
      await page.mouse.wheel(0, -500);
      await expect.poll(async () => distance(await state(page)), { timeout: 5000 }).toBeLessThan(d1 - 0.3);
    }
    await page.getByRole("button", { name: "Reset camera" }).click();
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - azimuth(s0)), { timeout: 8000 }).toBeLessThan(0.01);
    await expect.poll(async () => Math.abs(distance(await state(page)) - distance(s0)), { timeout: 8000 }).toBeLessThan(0.02);
  });

  test("Back/Forward between profile, space and a release re-renders and keeps the camera pose", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(PROFILE);
    await page.getByRole("link", { name: "Enter the 3D space" }).click();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
    await page.getByRole("button", { name: "Rotate right" }).click();
    await expect.poll(async () => azimuth(await state(page)), { timeout: 5000 }).toBeGreaterThan(0.3);
    const az = azimuth(await state(page));
    await page.getByRole("link", { name: "Open release Moonwave EP" }).click();
    await expect(page).toHaveURL("/releases/rel_001");
    await page.goBack();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
    await expect.poll(async () => Math.abs(azimuth(await state(page)) - az), { timeout: 5000 }).toBeLessThan(0.02);
    await page.goBack();
    await expect(page).toHaveURL(PROFILE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await waitForRender(page);
    await page.goForward();
    await expect(page).toHaveURL(SPACE);
    await waitForRender(page);
  });

  test("only one WebGL context is alive at a time across navigations", async ({ page }) => {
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
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await page.getByRole("link", { name: "Enter the 3D space" }).click();
    await waitForRender(page);
    await expect.poll(live).toBe(1);
    await page.getByRole("link", { name: "← Freefallers" }).click();
    await expect(page).toHaveURL(PROFILE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await waitForRender(page);
    await expect.poll(live).toBe(1);
  });
});

test.describe("3D fallback and failure handling", { tag: ["@spatial"] }, () => {
  test("without WebGL both pages fall back and every link still works", async ({ browser }) => {
    // Playwright Test applies the project's `use` options (viewport, touch, baseURL) to new contexts.
    const ctx = await browser.newContext();
    await ctx.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      // @ts-expect-error -- test override
      HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
        if (typeof type === "string" && type.startsWith("webgl")) return null;
        return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
      };
    });
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await page.goto(PROFILE);
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("spatial-fallback")).toContainText("3D isn't available");
    await expect(page.getByTestId("spatial-viewport").locator("canvas")).toHaveCount(0);
    await expect(page.locator('a[href="/releases/rel_001"]').first()).toBeVisible();

    await page.goto(SPACE);
    await expect(page.getByTestId("spatial-fallback")).toContainText("can't be shown");
    await page.getByRole("link", { name: "Open campaign Moonwave Fan Artwork" }).click();
    await expect(page).toHaveURL("/campaigns/moonwave-fan-artwork");
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test("a missing GLB falls back to the procedural shape; the rest of the space works", async ({ page }) => {
    await page.route("**/spatial/assets/aii-prism.glb", (r) => r.fulfill({ status: 404, body: "" }));
    await page.goto(SPACE);
    await waitForRender(page);
    await expect.poll(async () => (await state(page)).gltf["plc_space_prism"]?.status).toBe("failed");
    await expect(page.getByTestId("spatial-asset-warning")).toBeVisible();
    await clickObject(page, "plc_space_prism");
    await expect(page.getByTestId("space-info")).toContainText("Sound Prism");
  });

  test("a tampered GLB (wrong bytes, right content type) is refused before parsing", async ({ page }) => {
    await page.route("**/spatial/assets/aii-prism.glb", (r) =>
      r.fulfill({ status: 200, contentType: "model/gltf-binary", body: Buffer.from("glTF-not-really-a-model-0000000000") })
    );
    await page.goto(SPACE);
    await waitForRender(page);
    await expect.poll(async () => (await state(page)).gltf["plc_space_prism"]?.status).toBe("failed");
    expect((await state(page)).gltf["plc_space_prism"]?.detail).toMatch(/integrity|GLB/);
  });

  test("a loading indicator shows until the 3D code arrives", async ({ page }) => {
    await page.route("**/_next/static/chunks/**", async (r) => {
      await new Promise((res) => setTimeout(res, 1500));
      await r.continue();
    });
    await page.goto(SPACE, { waitUntil: "commit" });
    await expect(page.getByTestId("spatial-loading")).toBeVisible({ timeout: 15000 });
    await waitForRender(page);
    await expect(page.getByTestId("spatial-loading")).toHaveCount(0);
  });
});

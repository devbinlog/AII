import { test, expect, type Page, type Browser, type BrowserContext } from "./fixtures";

/**
 * WS-15 audio-reactive 3D (artist space + release page; builder mapping lives in builder-3d.spec).
 *
 * Kinds of checks, labelled in each test:
 *  - REAL AUDIO: a real AudioContext plays generated sound (or a pure test tone) and the real
 *    AnalyserNode measures it. Headless browsers run Web Audio without speakers.
 *  - INJECTED: deterministic features through the development hook `window.__aiiAudio.inject`
 *    (absent from production builds) — used where an exact input is needed.
 *  - REAL RENDER: pixels read back from the WebGL canvas.
 *  - STATE: the viewer's diagnostics (`spatial-state` data-audio) and the engine snapshot.
 * Pages only read published mock data, so every project runs these.
 */

const SPACE = "/artists/freefallers/space";
const RELEASE = "/releases/rel_001";
const RELEASE_NO_3D = "/releases/rel_002";
const CAMPAIGN = "/campaigns/moonwave-fan-artwork";
const PROFILE = "/artists/freefallers";

type Effects = Record<string, { scale: number; rotation: number; emissive: number }>;
interface AudioDiag {
  active: boolean;
  features: { bass: number; mid: number; treble: number; rms: number; peak: number };
  light: number;
  effects: Effects;
}
interface Snapshot {
  state: string;
  signal: string | null;
  owner: string | null;
  volume: number;
  muted: boolean;
  context: string;
  stats: { contextsCreated: number; sourcesStarted: number; samples: number; sampleMs: number };
}
type W = Window & { __aiiAudio?: { inject: (f: unknown) => void; snapshot: () => Snapshot; features: () => Record<string, number>; tone: (hz: number) => Promise<void> }; __ctxCount?: () => number };

/** Counts AudioContext constructions in the page (installed before any page script). */
async function countContexts(target: Page | BrowserContext) {
  await target.addInitScript(() => {
    const O = window.AudioContext;
    if (!O) return;
    let n = 0;
    (window as W).__ctxCount = () => n;
    window.AudioContext = class extends O {
      constructor(...a: ConstructorParameters<typeof AudioContext>) {
        super(...a);
        n += 1;
      }
    };
  });
}

const ctxCount = (page: Page) => page.evaluate(() => (window as W).__ctxCount?.() ?? -1);
const snapshot = (page: Page) => page.evaluate(() => (window as W).__aiiAudio!.snapshot());
const features = (page: Page) => page.evaluate(() => (window as W).__aiiAudio!.features());
const inject = (page: Page, f: Record<string, number> | null) => page.evaluate((x) => (window as W).__aiiAudio!.inject(x), f);
const diag = async (page: Page): Promise<AudioDiag | null> => {
  const raw = await page.getByTestId("spatial-state").getAttribute("data-audio");
  return raw ? (JSON.parse(raw) as AudioDiag) : null;
};
const screenPos = async (page: Page, id: string) => {
  const raw = await page.getByTestId("spatial-state").getAttribute("data-screen");
  return (JSON.parse(raw ?? "{}") as Record<string, [number, number, boolean]>)[id];
};
const panel = (page: Page) => page.getByTestId("audio-panel");

async function ready(page: Page) {
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!(window as W).__aiiAudio), { timeout: 15000 }).toBe(true);
}

async function waitForRender(page: Page) {
  const vp = page.getByTestId("spatial-viewport");
  await vp.scrollIntoViewIfNeeded();
  await expect(vp.locator("canvas")).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => Number((await page.getByTestId("spatial-state").getAttribute("data-frames")) ?? 0), { timeout: 30000 }).toBeGreaterThan(2);
}

async function play(page: Page) {
  await panel(page).getByRole("button", { name: /^(Play|Resume) sound$/ }).click();
  await expect(panel(page)).toHaveAttribute("data-state", "playing", { timeout: 10000 });
}

/**
 * REAL RENDER: averages, over a few frames, the bright-pixel count and mean brightness in a
 * box around a placement's projected position (id null = the whole canvas).
 */
async function region(page: Page, id: string | null, half = 70) {
  const pos = id ? await screenPos(page, id) : null;
  if (id) expect(pos?.[2], `${id} on screen`).toBe(true);
  const out = { bright: 0, mean: 0 };
  const n = 5;
  for (let i = 0; i < n; i++) {
    const r = await page.getByTestId("spatial-viewport").locator("canvas").evaluate(
      (c: HTMLCanvasElement, a: { x: number; y: number; half: number }) => {
        const k = c.width / c.getBoundingClientRect().width;
        const size = 48;
        const off = document.createElement("canvas");
        off.width = size;
        off.height = size;
        const ctx = off.getContext("2d")!;
        if (a.half > 0) ctx.drawImage(c, (a.x - a.half) * k, (a.y - a.half) * k, a.half * 2 * k, a.half * 2 * k, 0, 0, size, size);
        else ctx.drawImage(c, 0, 0, size, size);
        const d = ctx.getImageData(0, 0, size, size).data;
        let bright = 0;
        let sum = 0;
        for (let j = 0; j < d.length; j += 4) {
          const v = (d[j]! + d[j + 1]! + d[j + 2]!) / 3;
          sum += v;
          if (v > 40) bright++;
        }
        return { bright, mean: sum / (size * size) };
      },
      { x: pos?.[0] ?? 0, y: pos?.[1] ?? 0, half: id ? half : 0 }
    );
    out.bright += r.bright / n;
    out.mean += r.mean / n;
    await page.waitForTimeout(90);
  }
  return out;
}

async function noWebGL(browser: Browser) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (typeof type === "string" && type.startsWith("webgl")) return null;
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof orig;
  });
  return ctx;
}

function collectErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon\.ico/.test(m.location().url)) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test.describe("Autoplay policy and engine lifecycle", { tag: ["@audio", "@spatial"] }, () => {
  test("STATE: no AudioContext exists until Play is pressed — not on load, scroll, 3D input or keys", async ({ page }) => {
    await countContexts(page);
    const errors = collectErrors(page);
    await page.goto(SPACE);
    await ready(page);
    await waitForRender(page);
    await expect(panel(page)).toHaveAttribute("data-state", "idle");
    await expect(page.getByTestId("audio-status")).toContainText("Nothing plays until you press Play");
    // Other interactions are not consent to sound.
    const vp = page.getByTestId("spatial-viewport");
    await vp.focus();
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("button", { name: "Reset camera" }).click();
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(1500);
    expect(await ctxCount(page)).toBe(0);
    expect((await snapshot(page)).context).toBe("none");
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-audio-active", "false");

    await play(page);
    expect(await ctxCount(page)).toBe(1);
    const s = await snapshot(page);
    expect(s).toMatchObject({ state: "playing", signal: "spectrum", context: "running" });
    await expect(page.getByTestId("audio-status")).toContainText("Playing “Spectrum”, a generated test signal");
    expect(errors).toEqual([]);
  });

  test("REAL AUDIO: Play / Pause / Resume / Stop, volume and mute; muting keeps the 3D reacting", { tag: "@smoke" }, async ({ page }) => {
    await page.goto(RELEASE);
    await ready(page);
    await waitForRender(page);
    await expect(panel(page)).toHaveAttribute("data-signal", "pulse");
    await play(page);
    await expect.poll(async () => (await diag(page))?.active, { timeout: 10000 }).toBe(true);

    await panel(page).getByRole("button", { name: "Pause" }).click();
    await expect(panel(page)).toHaveAttribute("data-state", "paused");
    expect((await snapshot(page)).context).toBe("suspended");
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-audio-active", "false");
    await play(page); // "Resume sound"
    expect((await snapshot(page)).stats.sourcesStarted).toBe(1); // resumed, not restarted

    const volume = panel(page).getByRole("slider", { name: "Volume" });
    await expect(volume).toHaveAttribute("aria-valuetext", "60%");
    await volume.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await snapshot(page)).volume).toBeCloseTo(0.55, 5);
    await expect(volume).toHaveAttribute("aria-valuetext", "55%");

    await panel(page).getByRole("checkbox", { name: /Mute/ }).check();
    await expect.poll(async () => (await snapshot(page)).muted).toBe(true);
    // Hearing and seeing are separate: the analyser sits before the volume.
    await expect.poll(async () => (await features(page)).rms ?? 0, { timeout: 5000 }).toBeGreaterThan(0.02);
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-audio-active", "true");

    await panel(page).getByRole("button", { name: "Stop" }).click();
    await expect(panel(page)).toHaveAttribute("data-state", "idle");
    await expect.poll(async () => {
      const d = await diag(page);
      return d ? d.light + Object.values(d.effects).reduce((s, e) => s + e.scale + e.rotation + e.emissive, 0) : -1;
    }, { timeout: 8000 }).toBe(0);
  });

  test("REAL AUDIO: keyboard starts and pauses the sound (Enter / Space on the buttons)", async ({ page }) => {
    await page.goto(SPACE);
    await ready(page);
    await panel(page).getByRole("button", { name: "Play sound" }).focus();
    await page.keyboard.press("Enter");
    await expect(panel(page)).toHaveAttribute("data-state", "playing", { timeout: 10000 });
    await panel(page).getByRole("button", { name: "Pause" }).focus();
    await page.keyboard.press(" ");
    await expect(panel(page)).toHaveAttribute("data-state", "paused");
  });

  test("REAL AUDIO: touch — tapping Play starts the sound; the panel fits the screen", async ({ page }, info) => {
    await page.goto(RELEASE);
    await ready(page);
    const btn = panel(page).getByRole("button", { name: "Play sound" });
    if (info.project.use.hasTouch) await btn.tap();
    else await btn.click();
    await expect(panel(page)).toHaveAttribute("data-state", "playing", { timeout: 10000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });

  test("STATE: leaving the page stops the sound; one AudioContext is reused across pages", async ({ page }) => {
    await countContexts(page);
    await page.goto(RELEASE);
    await ready(page);
    await play(page);
    await page.getByTestId("context-3d-cta").getByRole("link", { name: /3D space/ }).click();
    await expect(page).toHaveURL(SPACE);
    await ready(page);
    await expect(panel(page)).toHaveAttribute("data-state", "idle");
    const left = await snapshot(page);
    expect(left).toMatchObject({ state: "idle", owner: null, context: "suspended" });
    await play(page);
    expect(await ctxCount(page)).toBe(1);
    expect((await snapshot(page)).stats.contextsCreated).toBe(1);
    await page.goBack();
    await expect(page).toHaveURL(RELEASE);
    await ready(page);
    await expect(panel(page)).toHaveAttribute("data-state", "idle");
    expect((await snapshot(page)).state).toBe("idle");
    expect(await ctxCount(page)).toBe(1);
  });

  test("STATE: hiding the tab pauses the sound with an explanation", async ({ page }) => {
    await page.goto(SPACE);
    await ready(page);
    await play(page);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(panel(page)).toHaveAttribute("data-state", "paused");
    await expect(page.getByTestId("audio-status")).toContainText("Paused because the tab was hidden");
    await page.evaluate(() => {
      delete (document as unknown as Record<string, unknown>)["visibilityState"];
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(panel(page).getByRole("button", { name: "Resume sound" })).toBeEnabled();
  });
});

test.describe("Frequency analysis", { tag: ["@audio", "@spatial"] }, () => {
  test("REAL AUDIO: pure tones at 100 Hz, 1 kHz and 5 kHz land in bass, mid and treble", async ({ page }) => {
    await page.goto(SPACE);
    await ready(page);
    await play(page); // the user gesture that allows sound
    // One band must exceed both others at least twofold while the tone plays. (A single tone
    // fills only a few bins of a wide band, so absolute band levels stay small: see the doc.)
    const dominates = async (hz: number, band: "bass" | "mid" | "treble") => {
      await page.evaluate((f) => (window as W).__aiiAudio!.tone(f), hz);
      await expect
        .poll(async () => {
          const f = await features(page);
          const others = (["bass", "mid", "treble"] as const).filter((b) => b !== band);
          return f[band]! > 0.01 && others.every((b) => f[band]! > f[b]! * 2);
        }, { timeout: 8000, message: `${hz} Hz → ${band}` })
        .toBe(true);
    };
    await dominates(100, "bass");
    await dominates(1000, "mid");
    await dominates(5000, "treble");
  });

  test("REAL AUDIO: the release's generated 'pulse' is bass-heavy and drives its bass mappings", async ({ page }) => {
    await page.goto(RELEASE);
    await ready(page);
    await waitForRender(page);
    await play(page);
    const acc = { bass: 0, treble: 0 };
    for (let i = 0; i < 15; i++) {
      const f = await features(page);
      acc.bass += f["bass"]!;
      acc.treble += f["treble"]!;
      await page.waitForTimeout(100);
    }
    expect(acc.bass).toBeGreaterThan(acc.treble * 2);
    // The real analyser output moves the identity's size (bass → OBJECT_SCALE) in the canvas runtime.
    await expect.poll(async () => (await diag(page))?.effects["plc_rel1_identity"]?.scale ?? 0, { timeout: 8000 }).toBeGreaterThan(0.03);
  });
});

test.describe("Visual reactivity (REAL RENDER with INJECTED features)", { tag: ["@audio", "@spatial"] }, () => {
  test("bass grows the release identity on screen; loudness raises its glow and the lights; stop restores the picture", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(RELEASE);
    await ready(page);
    await waitForRender(page);
    const materials = await page.getByTestId("spatial-state").getAttribute("data-materials");
    const base = await region(page, "plc_rel1_identity");
    const baseAll = await region(page, null);

    await inject(page, { bass: 1 });
    await expect.poll(async () => (await diag(page))?.effects["plc_rel1_identity"]?.scale ?? 0, { timeout: 8000 }).toBeGreaterThan(0.17);
    expect((await diag(page))!.effects["plc_rel1_identity"]!.emissive).toBe(0); // bass drives size only
    const grown = await region(page, null);
    expect(grown.bright, "more of the object is drawn").toBeGreaterThan(baseAll.bright * 1.12);

    await inject(page, { rms: 1 });
    await expect.poll(async () => (await diag(page))?.effects["plc_rel1_identity"]?.emissive ?? 0, { timeout: 8000 }).toBeGreaterThan(1.1);
    await expect.poll(async () => (await diag(page))?.effects["plc_rel1_identity"]?.scale ?? 1, { timeout: 8000 }).toBe(0);
    expect((await diag(page))!.light).toBeGreaterThan(0.5);
    const glowing = await region(page, "plc_rel1_identity");
    expect(glowing.mean, "the object is brighter").toBeGreaterThan(base.mean * 1.2);

    await inject(page, { mid: 1 });
    await expect.poll(async () => (await diag(page))?.effects["plc_rel1_disc"]?.rotation ?? 0, { timeout: 8000 }).toBeGreaterThan(0.5);

    await inject(page, null);
    await expect.poll(async () => {
      const d = await diag(page);
      return d ? d.light + Object.values(d.effects).reduce((s, e) => s + e.scale + e.rotation + e.emissive, 0) : -1;
    }, { timeout: 8000 }).toBe(0);
    // The idle spin keeps the silhouette changing, so "restored" is: clearly below the glowing
    // picture and back near the starting one.
    const after = await region(page, "plc_rel1_identity");
    expect(after.mean).toBeLessThan(glowing.mean * 0.85);
    expect(Math.abs(after.mean - base.mean)).toBeLessThan(base.mean * 0.25);
    // Static scene data never changed.
    expect(await page.getByTestId("spatial-state").getAttribute("data-materials")).toBe(materials);
    expect(errors).toEqual([]);
  });

  test("the artist space reacts per placement: bass → identity size, mid → disc turn, treble → prism glow, loudness → lights", async ({ page }) => {
    await page.goto(SPACE);
    await ready(page);
    await waitForRender(page);
    const baseMean = (await region(page, "plc_space_prism", 60)).mean;
    await inject(page, { bass: 1, mid: 1, treble: 1, rms: 1 });
    await expect.poll(async () => (await diag(page))?.effects["plc_space_prism"]?.emissive ?? 0, { timeout: 8000 }).toBeGreaterThan(1.5);
    const d = (await diag(page))!;
    expect(d.effects["plc_space_identity"]!.scale).toBeGreaterThan(0.2);
    expect(d.effects["plc_space_identity"]!.emissive).toBeGreaterThan(1.3);
    expect(d.effects["plc_space_release_1"]!.rotation).toBeGreaterThan(0.45);
    expect(d.light).toBeGreaterThan(0.75);
    expect(d.effects["plc_space_identity_base"], "objects without a mapping never react").toBeUndefined();
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-frameloop", "always");
    expect((await region(page, "plc_space_prism", 60)).mean, "the prism glows on screen").toBeGreaterThan(baseMean * 1.15);
    await inject(page, null);
  });

  test("the reactivity switch and effect strength control the visuals independently of the sound", async ({ page }) => {
    await page.goto(SPACE);
    await ready(page);
    await waitForRender(page);
    await inject(page, { bass: 1, treble: 1, rms: 1 });
    await expect.poll(async () => (await diag(page))?.light ?? 0, { timeout: 8000 }).toBeGreaterThan(0.7);
    await panel(page).getByRole("slider", { name: "Effect strength" }).fill("50");
    // On phones the panel is below the view; the canvas only draws (and reports) while visible.
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect.poll(async () => (await diag(page))?.light ?? 0, { timeout: 8000 }).toBeLessThan(0.45);
    await panel(page).getByRole("checkbox", { name: "3D reacts to the sound" }).uncheck();
    await page.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-audio-active", "false");
    await expect.poll(async () => (await diag(page))?.light ?? -1, { timeout: 8000 }).toBe(0);
    await inject(page, null);
  });

  test("reduced motion: no size or turn changes, glow and light softened; the panel says so", async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce" });
    const page = await ctx.newPage();
    await page.goto(SPACE);
    await ready(page);
    await waitForRender(page);
    await expect(page.getByTestId("audio-reduced-motion")).toBeVisible();
    await inject(page, { bass: 1, mid: 1, treble: 1, rms: 1 });
    await expect.poll(async () => (await diag(page))?.effects["plc_space_identity"]?.emissive ?? 0, { timeout: 8000 }).toBeGreaterThan(0.3);
    await page.waitForTimeout(800);
    const d = (await diag(page))!;
    expect(d.effects["plc_space_identity"]!.scale).toBe(0);
    expect(d.effects["plc_space_release_1"]!.rotation).toBe(0);
    expect(d.effects["plc_space_identity"]!.emissive).toBeLessThanOrEqual(1.4 * 0.35 + 0.001);
    expect(d.light).toBeLessThanOrEqual(0.8 * 0.35 + 0.001);
    await inject(page, null);
    await ctx.close();
  });
});

test.describe("Failures and fallbacks", { tag: ["@audio", "@spatial"] }, () => {
  test("Web Audio unavailable: a clear message; the 3D view and object list still work", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "AudioContext", { value: undefined, configurable: true });
      Object.defineProperty(window, "webkitAudioContext", { value: undefined, configurable: true });
    });
    await page.goto(RELEASE);
    await ready(page);
    await waitForRender(page);
    await panel(page).getByRole("button", { name: "Play sound" }).click();
    await expect(panel(page).getByRole("alert")).toContainText("can't play sound");
    await expect(panel(page)).toHaveAttribute("data-state", "unavailable");
    await page.getByTestId("context-3d-objects").getByRole("button", { name: "Moonwave EP" }).click();
    await expect(page.getByTestId("context-3d-info")).toContainText("Released");
  });

  test("autoplay blocked (simulated: the context stays suspended): guidance to press Play again", async ({ page }) => {
    await page.addInitScript(() => {
      const P = window.AudioContext.prototype;
      Object.defineProperty(P, "state", { get: () => "suspended", configurable: true });
      P.resume = () => Promise.resolve();
    });
    await page.goto(SPACE);
    await ready(page);
    await panel(page).getByRole("button", { name: "Play sound" }).click();
    await expect(panel(page)).toHaveAttribute("data-state", "blocked", { timeout: 10000 });
    await expect(panel(page).getByRole("alert")).toContainText("blocked the sound. Press Play again");
    await expect(panel(page).getByRole("button", { name: "Play sound" })).toBeEnabled();
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-audio-active", "false");
  });

  test("without WebGL the sound still works next to the 3D fallback", async ({ browser }) => {
    const ctx = await noWebGL(browser);
    const page = await ctx.newPage();
    const errors = collectErrors(page);
    await page.goto(SPACE);
    await ready(page);
    await expect(page.getByTestId("spatial-fallback")).toBeVisible();
    await play(page);
    await expect(page.getByTestId("audio-status")).toContainText("Playing");
    await page.getByTestId("space-objects").getByRole("button").first().click();
    await expect(page.getByTestId("space-info")).not.toContainText("Select an object");
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test("pages without sound show no sound controls (campaign, release without 3D, profile)", async ({ page }) => {
    await countContexts(page);
    for (const url of [CAMPAIGN, RELEASE_NO_3D, PROFILE]) {
      await page.goto(url);
      await expect(page.getByTestId("audio-panel")).toHaveCount(0);
    }
    await page.goto(CAMPAIGN);
    await expect(page.getByTestId("context-3d")).toBeVisible();
    expect(await ctxCount(page)).toBe(0);
  });
});

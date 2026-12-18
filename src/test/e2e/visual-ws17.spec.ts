import { readFileSync } from "node:fs";
import { test, expect, type Page } from "./fixtures";

/**
 * WS-17 visual experience — targeted checks for what this workstream added:
 *  - the sound ribbon is really drawn and each band drives a different deformation (injected features
 *    through the WS-15 development hook — no new analysis path), and it returns to rest when the sound stops;
 *  - the camera journey: `]` / `[` walk Identity → Release → Campaign, Esc flies back to the overview;
 *  - the Fan Creator "Wave Composition" scene: options change the picture, undo restores it, PNG export works.
 */

const SPACE = "/artists/freefallers/space";
const CREATE = "/campaigns/moonwave-fan-artwork/create";

type W = Window & { __aiiAudio?: { inject: (f: unknown) => void } };
interface Ribbon {
  drive: { form: number; rhythm: number; detail: number; pointer: number };
  metrics: { span: number; wave: number; ripple: number; push: number };
  resting: boolean;
}

const attr = (page: Page, name: string) => page.getByTestId("spatial-state").getAttribute(name);
const ribbon = async (page: Page): Promise<Ribbon | null> => {
  const raw = await attr(page, "data-ribbon");
  return raw ? (JSON.parse(raw) as Ribbon) : null;
};
const camera = async (page: Page) => {
  const raw = await attr(page, "data-camera");
  return raw ? (JSON.parse(raw) as { position: number[]; target: number[] }) : null;
};
const inject = (page: Page, f: Record<string, number> | null) => page.evaluate((x) => (window as W).__aiiAudio!.inject(x), f);

async function openSpace(page: Page) {
  await page.goto(SPACE);
  const vp = page.getByTestId("spatial-viewport");
  await vp.scrollIntoViewIfNeeded();
  await expect(vp.locator("canvas")).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => Number((await attr(page, "data-frames")) ?? 0), { timeout: 30000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await camera(page)) !== null, { timeout: 10000 }).toBe(true);
}

test.describe("WS-17 sound ribbon", { tag: ["@spatial", "@audio"] }, () => {
  test("bass shapes the form, mid sends a wave, treble adds ripple; silence returns it to rest", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await openSpace(page);
    await expect.poll(() => page.evaluate(() => !!(window as W).__aiiAudio), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    const rest = (await ribbon(page))!;
    expect(rest.metrics.wave).toBe(0);
    expect(rest.metrics.ripple).toBe(0);

    const band = async (f: Record<string, number>) => {
      await inject(page, f);
      await expect.poll(async () => (await ribbon(page))?.resting === false, { timeout: 8000 }).toBe(true);
      // Followers settle within ~1 s; sample once settled.
      await page.waitForTimeout(1200);
      return (await ribbon(page))!.metrics;
    };
    const bass = await band({ bass: 1, mid: 0, treble: 0, rms: 0.5 });
    const mid = await band({ bass: 0, mid: 1, treble: 0, rms: 0.5 });
    const treble = await band({ bass: 0, mid: 0, treble: 1, rms: 0.5 });

    // Each band owns one deformation, and it is the dominant change when that band plays alone.
    expect(bass.span - rest.metrics.span).toBeGreaterThan(0.15);
    expect(bass.wave).toBeLessThan(0.02);
    expect(mid.wave).toBeGreaterThan(0.06);
    expect(Math.abs(mid.span - rest.metrics.span)).toBeLessThan(0.05);
    expect(treble.ripple).toBeGreaterThan(0.015);
    expect(treble.wave).toBeLessThan(0.02);
    expect(Math.abs(treble.span - rest.metrics.span)).toBeLessThan(0.05);

    await inject(page, null);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    const back = (await ribbon(page))!;
    expect(back.metrics.span).toBeCloseTo(rest.metrics.span, 3);
    expect(back.metrics.wave).toBe(0);
    expect(errors).toEqual([]);
  });
});

/** REAL RENDER: a 96-px-wide luminance signature of what the GPU drew. */
const signature = (page: Page) =>
  page.getByTestId("spatial-viewport").locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const w = 96;
    const h = Math.max(1, Math.round((c.height / c.width) * w));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d")!;
    ctx.drawImage(c, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const sig: number[] = [];
    for (let i = 0; i < d.length; i += 4) sig.push((d[i]! + d[i + 1]! + d[i + 2]!) / 3);
    return sig;
  });
const sigDiff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - (b[i] ?? 0)), 0) / a.length;

test.describe("WS-17 sound ribbon (render, pointer, reduced motion)", { tag: ["@spatial", "@audio"] }, () => {
  test("REAL RENDER: sound visibly changes the drawn picture far more than the idle spin does", async ({ page }) => {
    await openSpace(page);
    await expect.poll(() => page.evaluate(() => !!(window as W).__aiiAudio), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    // Baseline: the scene keeps an idle spin, so two silent frames 1.2 s apart already differ a little.
    const a = await signature(page);
    await page.waitForTimeout(1200);
    const b = await signature(page);
    const drift = sigDiff(a, b);
    await inject(page, { bass: 1, mid: 1, treble: 1, rms: 0.8 });
    await expect.poll(async () => (await ribbon(page))?.resting === false, { timeout: 8000 }).toBe(true);
    await page.waitForTimeout(1200);
    const c = await signature(page);
    const change = sigDiff(b, c);
    expect(change, `sound change ${change.toFixed(2)} vs idle drift ${drift.toFixed(2)}`).toBeGreaterThan(Math.max(0.5, drift * 2));
    await inject(page, null);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
  });

  test("the pointer pushes the band locally and lets go when it leaves", async ({ page }) => {
    await openSpace(page);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    const screen = JSON.parse((await attr(page, "data-screen")) ?? "{}") as Record<string, [number, number, boolean]>;
    const [ix, iy] = screen["plc_space_identity"]!; // the ribbon encircles the identity sculpture
    const box = (await page.getByTestId("spatial-viewport").locator("canvas").boundingBox())!;
    // Sweep across the ribbon's loop; somewhere along the sweep the pointer is near the band.
    let pushed = 0;
    for (let i = 0; i <= 16 && pushed === 0; i++) {
      await page.mouse.move(box.x + ix + (i - 8) * (box.width / 40), box.y + iy - box.height * 0.05);
      await page.waitForTimeout(120);
      pushed = (await ribbon(page))?.metrics.push ?? 0;
    }
    expect(pushed, "largest pointer push (m)").toBeGreaterThan(0);
    // Leaving the canvas releases the ribbon back to its exact rest shape.
    await page.mouse.move(box.x + box.width / 2, box.y - 40);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    expect((await ribbon(page))!.metrics.push).toBe(0);
  });

  test("under reduced motion sound does not deform the ribbon", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openSpace(page);
    await expect(page.getByTestId("spatial-state")).toHaveAttribute("data-reduced-motion", "true");
    await expect.poll(() => page.evaluate(() => !!(window as W).__aiiAudio), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => (await ribbon(page))?.resting, { timeout: 10000 }).toBe(true);
    const rest = (await ribbon(page))!;
    await inject(page, { bass: 1, mid: 1, treble: 1, rms: 0.8 });
    await page.waitForTimeout(1500);
    const now = (await ribbon(page))!;
    expect(now.resting).toBe(true);
    expect(now.drive).toEqual({ form: 0, rhythm: 0, detail: 0, pointer: 0 });
    expect(now.metrics).toEqual(rest.metrics);
    await inject(page, null);
  });
});

test.describe("WS-17 camera flight (animated)", { tag: ["@spatial"] }, () => {
  test("a focus move is an eased flight with in-between poses, and Esc flies back to the same overview", async ({ page }) => {
    await openSpace(page);
    const start = (await camera(page))!;
    await page.getByTestId("spatial-viewport").focus();
    /** Camera poses read every animation frame for `ms` after pressing `key`. */
    const record = async (key: string, ms: number) => {
      const done = page.evaluate((ms) => new Promise<{ t: number; c: string }[]>((resolve) => {
        const out: { t: number; c: string }[] = [];
        const el = document.querySelector('[data-testid="spatial-state"]')!;
        const t0 = performance.now();
        const tick = () => {
          out.push({ t: performance.now() - t0, c: el.getAttribute("data-camera") ?? "" });
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }), ms);
      await page.keyboard.press(key);
      return (await done).map((s) => ({ t: s.t, c: JSON.parse(s.c) as { position: number[]; target: number[] } }));
    };
    const dist = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));

    const go = await record("]", 2500);
    await expect.poll(() => attr(page, "data-selected")).toBe("plc_space_identity");
    const end = go[go.length - 1]!.c;
    const total = dist(start.target, end.target) + dist(start.position, end.position);
    expect(total, "the focus moves the camera").toBeGreaterThan(0.3);
    // In-between poses exist (not a cut), and the camera settles before the 1.5 s cap + margin.
    const between = go.filter((s) => {
      const d = dist(start.position, s.c.position) + dist(start.target, s.c.target);
      return d > total * 0.1 && d < total * 0.9;
    });
    expect(between.length, "frames strictly between start and goal").toBeGreaterThan(2);
    const settledAt = go.find((s) => dist(s.c.position, end.position) + dist(s.c.target, end.target) < 0.01)!.t;
    expect(settledAt).toBeLessThan(2000);

    const back = await record("Escape", 2500);
    await expect.poll(() => attr(page, "data-selected")).toBe("");
    expect(back.filter((s) => dist(s.c.position, end.position) > 0.05 && dist(s.c.position, start.position) > 0.05).length).toBeGreaterThan(2);
    const home = back[back.length - 1]!.c;
    expect(Math.max(...home.position.map((v, i) => Math.abs(v - start.position[i]!)), ...home.target.map((v, i) => Math.abs(v - start.target[i]!)))).toBeLessThan(0.05);
  });
});

test.describe("WS-17 camera journey", { tag: ["@spatial"] }, () => {
  test("] and [ walk the story in order, Esc flies back to the overview", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // instant moves: assertions read final poses
    await openSpace(page);
    const start = (await camera(page))!;
    await expect(page.getByTestId("space-chapters")).toBeVisible();

    const vp = page.getByTestId("spatial-viewport");
    await vp.focus();
    await page.keyboard.press("]");
    await expect.poll(() => attr(page, "data-selected")).toBe("plc_space_identity");
    await page.keyboard.press("]");
    await expect.poll(() => attr(page, "data-selected")).toBe("plc_space_release_1");
    await expect.poll(async () => (await camera(page))!.target.join(",")).not.toBe(start.target.join(","));
    await page.keyboard.press("[");
    await expect.poll(() => attr(page, "data-selected")).toBe("plc_space_identity");

    await page.keyboard.press("Escape");
    await expect.poll(() => attr(page, "data-selected")).toBe("");
    await expect.poll(async () => {
      const c = (await camera(page))!;
      return Math.max(...c.target.map((v, i) => Math.abs(v - start.target[i]!)), ...c.position.map((v, i) => Math.abs(v - start.position[i]!)));
    }, { timeout: 5000 }).toBeLessThan(0.05);
  });
});

test.describe("WS-17 Fan Creator wave composition", { tag: ["@fan"] }, () => {
  const picture = (page: Page) =>
    page.evaluate(() => {
      const c = document.querySelector("canvas") as HTMLCanvasElement;
      return c.toDataURL("image/png").length + ":" + c.toDataURL("image/png").slice(-64);
    });

  /** The picture once two reads 400 ms apart agree (scene switch and first draw finished). */
  const settled = async (page: Page) => {
    let prev = "";
    for (let i = 0; i < 30; i++) {
      const cur = await picture(page);
      if (cur === prev) return cur;
      prev = cur;
      await page.waitForTimeout(400);
    }
    throw new Error("the creator picture never settled");
  };

  test("options change the picture, undo restores it, and PNG export works", async ({ page }) => {
    await page.goto(CREATE);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Scene 3" }).click();
    const form = page.getByLabel("Form", { exact: true });
    const palette = page.getByLabel("Palette", { exact: true });
    await expect(form).toHaveValue("ribbons");
    // Paused, every edit redraws frame 0, so pictures are comparable exactly.
    await page.getByRole("button", { name: "Pause" }).click();
    await form.selectOption("lattice");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(form).toHaveValue("ribbons");
    const ribbons = await settled(page);

    await form.selectOption("rings");
    const rings = await settled(page);
    expect(rings).not.toBe(ribbons);
    await palette.selectOption("tide");
    await expect.poll(() => settled(page), { timeout: 15000 }).not.toBe(rings);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(palette).toHaveValue("ember");
    await expect.poll(() => settled(page), { timeout: 15000 }).toBe(rings);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(form).toHaveValue("ribbons");
    await expect.poll(() => settled(page), { timeout: 15000 }).toBe(ribbons);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(form).toHaveValue("rings");
    await expect.poll(() => settled(page), { timeout: 15000 }).toBe(rings);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(form).toHaveValue("ribbons");

    const download = page.waitForEvent("download", { timeout: 15000 });
    await page.getByRole("button", { name: /Export PNG/i }).first().click();
    expect((await download).suggestedFilename()).toMatch(/\.png$/i);
  });

  test("a scene switch right after load shows that scene, not the previous one", async ({ page }) => {
    await page.goto(CREATE);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    const scene1 = await picture(page);
    await page.getByRole("button", { name: "Scene 3" }).click();
    await page.waitForTimeout(1200); // past the 300 ms parameter debounce scheduled on mount
    // The switched-to scene is still playing: the debounced preview refresh must not stop it.
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Play", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Pause" }).click();
    const shown = await settled(page);
    // Scene 3 fills the frame with dozens of strokes; Scene 1 at rest is a title on black.
    expect(shown).not.toBe(scene1);
    expect(Number(shown.split(":")[0])).toBeGreaterThan(Number(scene1.split(":")[0]) * 3);
  });

  test("PNG export is reproducible for the same composition and changes with it", async ({ page }) => {
    await page.goto(CREATE);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Scene 3" }).click();
    await page.getByRole("button", { name: "Pause" }).click();
    await page.getByLabel("Form", { exact: true }).selectOption("rings");
    await settled(page);
    const exportBytes = async () => {
      const dl = page.waitForEvent("download", { timeout: 15000 });
      await page.getByRole("button", { name: /Export PNG/i }).first().click();
      const file = await (await dl).path();
      return readFileSync(file!);
    };
    const first = await exportBytes();
    const second = await exportBytes();
    expect(first.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a"); // PNG signature
    expect(first.length).toBeGreaterThan(10000);
    expect(second.equals(first), "same composition, same capture time → identical PNG").toBe(true);
    await page.getByLabel("Palette", { exact: true }).selectOption("aurora");
    await settled(page);
    const third = await exportBytes();
    expect(third.equals(first)).toBe(false);
  });

  test("a wave composition draft is restored after a reload", async ({ page }) => {
    await page.goto(CREATE);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Scene 3" }).click();
    await page.getByLabel("Form", { exact: true }).selectOption("lattice");
    await page.getByLabel("Palette", { exact: true }).selectOption("dusk");
    // The device draft is written 300 ms after the last edit.
    await expect
      .poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("aii_draft_")).map((k) => localStorage.getItem(k)).join("")), { timeout: 5000 })
      .toContain("dusk");
    await page.reload();
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Scene 3" }).click();
    await expect(page.getByLabel("Form", { exact: true })).toHaveValue("lattice");
    await expect(page.getByLabel("Palette", { exact: true })).toHaveValue("dusk");
  });

  test("scene 1 still offers only the original controls", async ({ page }) => {
    await page.goto(CREATE);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("Waveform Color")).toBeVisible();
    await expect(page.getByLabel("Form", { exact: true })).toHaveCount(0);
  });
});

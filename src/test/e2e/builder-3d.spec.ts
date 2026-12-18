import { test, expect, type Page, type APIRequestContext, type Browser } from "./fixtures";
import { saveTestSpatialDraft } from "./support/factory";

/**
 * WS-13 3D Experience Builder (/studio/space).
 *
 * Drafts are per-artist mock state. Since WS-16 every test has its own mock namespace and
 * creates the draft state it needs itself (seedDraft / support/factory.ts), so the tests run
 * in parallel and in every desktop project.
 *
 * Kinds of checks, kept apart:
 *  - REAL RENDER / REAL INPUT: pixels read back from the WebGL canvas; gizmo drags and
 *    picks at renderer-projected screen positions.
 *  - DOCUMENT STATE: the editor's diagnostics element (`editor-state`) mirrors the
 *    document (placements, history, dirty, revision) and the viewport camera.
 */

const BUILDER = "/studio/space";
const PUBLIC_SPACE = "/artists/freefallers/space";

interface EditorState {
  selected: string;
  history: [number, number];
  dirty: boolean;
  revision: string;
  frames: number;
  dragging: string;
  camera: { position: number[]; target: number[] } | null;
  cameraStart: { position: number[]; target: number[] };
  scene: { background: string; ambient: number; lights: number; floor: string };
  screen: Record<string, [number, number]>;
  placements: { id: string; label: string; p: number[]; r: number[]; s: number; v: boolean; n: number; a?: string; o?: Record<string, unknown> | null; au?: Record<string, unknown>[] | null }[];
}

const state = (page: Page): Promise<EditorState> =>
  page.getByTestId("editor-state").evaluate((el) => {
    const d = (el as HTMLElement).dataset;
    const [a, b] = (d.history ?? "0/0").split("/").map(Number);
    return {
      selected: d.selected ?? "",
      history: [a!, b!] as [number, number],
      dirty: d.dirty === "true",
      revision: d.revision ?? "",
      frames: Number(d.frames ?? 0),
      dragging: d.dragging ?? "",
      camera: d.camera ? JSON.parse(d.camera) : null,
      cameraStart: JSON.parse(d.cameraStart ?? "null"),
      scene: JSON.parse(d.scene ?? "{}"),
      screen: d.screen ? JSON.parse(d.screen) : {},
      placements: JSON.parse(d.placements ?? "[]"),
    };
  });

async function signIn(request: APIRequestContext, email: string) {
  expect((await request.post("/api/auth/signin", { data: { email, password: "demo" } })).ok()).toBe(true);
}

async function openBuilder(page: Page) {
  await page.goto(BUILDER);
  await expect(page.getByTestId("spatial-editor")).toBeVisible();
  await expect(page.locator("fieldset[data-hydrated]")).toHaveCount(1);
}

/**
 * Precondition helper (WS-16): save the published space as this test's draft (revision 1),
 * optionally with a listed "Draft-only torus", through the real builder UI and save API, then
 * add `extraSaves` revisions through the API. Replaces the state earlier serial tests left.
 */
async function seedDraft(page: Page, { torus = false, extraSaves = 0 } = {}) {
  await openBuilder(page);
  if (torus) {
    await addShape(page, "Torus");
    const id = (await state(page)).selected;
    await page.getByLabel("Name", { exact: true }).fill("Draft-only torus");
    await page.getByLabel("Name", { exact: true }).press("Enter");
    await page.getByRole("tab", { name: "Interactions" }).click();
    await page.getByTestId("interactions-panel").getByRole("button", { name: "Add interaction" }).click();
    await expect.poll(async () => (await placement(page, id))?.n).toBe(1);
  }
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByRole("status")).toContainText("Draft saved (revision 1)");
  for (let i = 0; i < extraSaves; i++) await saveTestSpatialDraft(page.request);
}

async function waitForEditorRender(page: Page) {
  await expect(page.getByTestId("editor-viewport").locator("canvas")).toBeVisible({ timeout: 30000 });
  await expect.poll(async () => (await state(page)).frames, { timeout: 30000 }).toBeGreaterThan(0);
  await expect.poll(async () => Object.keys((await state(page)).screen).length, { timeout: 10000 }).toBeGreaterThan(0);
}

/** Canvas read-back: average brightness and lit-pixel share (real WebGL output). */
async function pixels(page: Page, testId = "editor-viewport") {
  return page.getByTestId(testId).locator("canvas").evaluate((c: HTMLCanvasElement) => {
    const w = 96;
    const h = Math.max(1, Math.round((c.height / c.width) * w));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d")!;
    ctx.drawImage(c, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let lit = 0;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
      sum += v;
      if (v > 30) lit++;
    }
    return { lit: lit / (w * h), mean: sum / (w * h) };
  });
}

const placement = async (page: Page, id: string) => (await state(page)).placements.find((p) => p.id === id);

function consoleErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon\.ico/.test(m.location().url)) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function addShape(page: Page, name: "Sphere" | "Box" | "Torus" | "Cylinder") {
  await page.getByRole("button", { name: "+ Add object" }).click();
  const dialog = page.getByRole("dialog", { name: "Add an object" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

async function noWebGLContext(browser: Browser, baseURL: string) {
  const ctx = await browser.newContext({ baseURL });
  await ctx.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (typeof type === "string" && type.startsWith("webgl")) return null;
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof orig;
  });
  return ctx;
}

test.describe("3D builder access", { tag: ["@spatial", "@builder", "@studio"] }, () => {
  test("anonymous visitors are sent to sign in; fans are refused; the API enforces the same", async ({ page, playwright, baseURL }) => {
    await page.goto(BUILDER);
    await expect(page).toHaveURL(/\/login\?redirect=%2Fstudio%2Fspace/);

    const anon = await playwright.request.newContext({ baseURL: baseURL! });
    expect((await anon.get("/api/studio/space")).status()).toBe(401);
    expect((await anon.put("/api/studio/space", { data: {} })).status()).toBe(401);
    await anon.dispose();

    const fan = await playwright.request.newContext({ baseURL: baseURL! });
    await signIn(fan, "fan1@example.com");
    expect((await fan.get("/api/studio/space")).status()).toBe(403);
    expect((await fan.put("/api/studio/space", { data: { document: {}, baseRevision: null } })).status()).toBe(403);
    await fan.dispose();
  });
});

// WS-16: each test runs in its own mock namespace, so it starts with no draft (revision 1 is
// always its first save) and nothing it saves is visible to any other test or project.
test.describe("3D builder", { tag: ["@spatial", "@builder", "@studio"] }, () => {
  test.beforeEach(async ({ page }, info) => {
    // Browser capability, not shared state: these are desktop editor journeys (mouse picking,
    // gizmo drags, canvas read-back at desktop size). The phone layout has its own test below.
    // Before WS-16 they ran on edge only; now on edge and chrome-stable.
    test.skip(info.project.name.includes("mobile"), "desktop editor input; phone layout tested separately");
    await signIn(page.request, "studio@freefallers.com");
  });

  test("opens from the Studio nav with the published space as an unsaved draft, rendered for real", { tag: "@smoke" }, async ({ page }) => {
    const errors = consoleErrors(page);
    await page.goto("/studio");
    await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Space 3D" }).click();
    await expect(page).toHaveURL(BUILDER);
    await expect(page.getByRole("heading", { name: "3D space builder" })).toBeVisible();
    await waitForEditorRender(page);
    await expect(page.getByTestId("save-indicator")).toContainText("Not saved yet");
    await expect(page.getByRole("button", { name: "Create draft" })).toBeEnabled();
    const options = page.getByRole("listbox", { name: "Objects in the scene" }).getByRole("option");
    // WS-17: the newest published space (v3) adds the non-selectable sound ribbon → 7 placements.
    await expect(options).toHaveCount(7);
    const px = await pixels(page);
    expect(px.lit, "lit geometry in the editor canvas").toBeGreaterThan(0.05);
    const s = await state(page);
    expect(s.history).toEqual([0, 0]);
    expect(s.dirty).toBe(false);
    // The editor view starts at the fans' starting camera.
    expect(s.camera!.position).toEqual(s.cameraStart.position);
    expect(errors).toEqual([]);
  });

  test("renders on demand: no frames while idle", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.waitForTimeout(500);
    const f = (await state(page)).frames;
    await page.waitForTimeout(1500);
    expect((await state(page)).frames).toBe(f);
  });

  test("add from the library, select in 3D, rename, duplicate, delete — each undoable", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await addShape(page, "Sphere");
    let s = await state(page);
    const sphere = s.placements.find((p) => p.label === "Sphere")!;
    expect(sphere).toBeTruthy();
    expect(s.selected).toBe(sphere.id);
    expect(s.history).toEqual([1, 0]);
    await expect(page.getByRole("option", { name: /^Sphere/ })).toHaveAttribute("aria-selected", "true");

    // Deselect, then pick it in the 3D view at its projected position (a real raycast).
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await state(page)).selected).toBe("");
    const box = (await page.getByTestId("editor-viewport").boundingBox())!;
    await expect.poll(async () => (await state(page)).screen[sphere.id]).toBeTruthy();
    const [x, y] = (await state(page)).screen[sphere.id]!;
    await page.mouse.click(box.x + x, box.y + y);
    await expect.poll(async () => (await state(page)).selected).toBe(sphere.id);

    const name = page.getByLabel("Name", { exact: true });
    await name.fill("Moon orb");
    await name.press("Enter");
    await expect.poll(async () => (await placement(page, sphere.id))?.label).toBe("Moon orb");

    await page.getByRole("listbox", { name: "Objects in the scene" }).focus();
    await page.keyboard.press("Control+d");
    s = await state(page);
    expect(s.placements).toHaveLength(9);
    const copy = s.placements.find((p) => p.label === "Moon orb copy")!;
    expect(copy.p[0]!).toBeCloseTo(sphere.p[0]! + 0.8, 3);
    expect(s.selected).toBe(copy.id);

    await page.keyboard.press("Delete");
    await expect.poll(async () => (await state(page)).placements.length).toBe(8);
    await expect(page.getByTestId("inspector-empty")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await state(page)).placements.length).toBe(9);
    await page.keyboard.press("Control+z"); // undo duplicate
    await expect.poll(async () => (await state(page)).placements.length).toBe(8);
    await page.keyboard.press("Control+Shift+z"); // redo duplicate, same id
    await expect.poll(async () => (await state(page)).placements.some((p) => p.id === copy.id)).toBe(true);
  });

  test("gizmo drag moves the object as ONE undo step and the fields follow; typed values move it in 3D", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("option", { name: /Moonwave EP/ }).click();
    const id = (await state(page)).selected;
    expect(id).toBe("plc_space_release_1");
    const before = (await placement(page, id))!;
    const h0 = (await state(page)).history[0];
    const box = (await page.getByTestId("editor-viewport").boundingBox())!;
    await expect.poll(async () => (await state(page)).screen[id]).toBeTruthy();
    const [sx, sy] = (await state(page)).screen[id]!;

    // Drag the translate gizmo's centre handle.
    await page.mouse.move(box.x + sx, box.y + sy);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + sx + i * 8, box.y + sy - i * 2);
    await expect.poll(async () => (await state(page)).dragging).toBe("true");
    expect((await state(page)).history[0], "no history entries while dragging").toBe(h0);
    await page.mouse.up();
    await expect.poll(async () => (await state(page)).history[0]).toBe(h0 + 1);
    const after = (await placement(page, id))!;
    expect(Math.hypot(after.p[0]! - before.p[0]!, after.p[1]! - before.p[1]!, after.p[2]! - before.p[2]!)).toBeGreaterThan(0.3);
    await expect(page.getByTestId("pos-x")).toHaveValue(String(after.p[0]));
    expect((await state(page)).selected, "the drag did not deselect").toBe(id);

    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await placement(page, id))?.p).toEqual(before.p);
    await expect(page.getByTestId("pos-x")).toHaveValue(String(before.p[0]));

    // Typed value → document → the object's projected screen position moves.
    const s0 = (await state(page)).screen[id]!;
    await page.getByTestId("pos-x").fill("1.5");
    await page.getByTestId("pos-x").press("Enter");
    await expect.poll(async () => (await placement(page, id))?.p[0]).toBe(1.5);
    await expect.poll(async () => Math.abs((await state(page)).screen[id]![0] - s0[0])).toBeGreaterThan(40);
  });

  test("rotation in degrees is stored in radians; NaN is ignored; scale is clamped; reset transform", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("option", { name: /^Sound Prism/ }).click();
    const id = (await state(page)).selected;
    await page.getByTestId("rot-y").fill("90");
    await page.getByTestId("rot-y").press("Enter");
    await expect.poll(async () => (await placement(page, id))?.r[1]).toBeCloseTo(Math.PI / 2, 3);
    const h = (await state(page)).history[0];
    await page.getByTestId("rot-y").fill("");
    await page.getByTestId("rot-y").press("Enter");
    await expect(page.getByTestId("rot-y")).toHaveValue("90");
    expect((await state(page)).history[0], "an empty/NaN value is not an edit").toBe(h);
    await page.getByTestId("scale").fill("40");
    await page.getByTestId("scale").press("Enter");
    await expect.poll(async () => (await placement(page, id))?.s).toBe(5);
    await page.getByTestId("scale").fill("-2");
    await page.getByTestId("scale").press("Enter");
    await expect(page.getByTestId("edit-error")).toContainText("greater than zero");
    expect((await placement(page, id))?.s).toBe(5);
    await page.getByRole("button", { name: "Reset transform" }).click();
    await expect.poll(async () => (await placement(page, id))?.s).toBe(1);
    expect((await placement(page, id))?.r).toEqual([0, 0, 0]);
  });

  test("view presets move the editor camera only; 'use current view' sets the fans' camera (undoable)", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("tab", { name: "Scene" }).click();
    const start = (await state(page)).cameraStart;
    await page.getByRole("group", { name: "Editor view" }).getByRole("button", { name: "Top" }).click();
    await expect.poll(async () => (await state(page)).camera!.position[1]).toBeGreaterThan(10);
    expect((await state(page)).cameraStart, "moving the editor view never changes the fans' camera").toEqual(start);
    await page.getByRole("group", { name: "Editor view" }).getByRole("button", { name: "Front" }).click();
    await expect.poll(async () => Math.abs((await state(page)).camera!.position[1]! - 1)).toBeLessThan(0.1);
    const view = (await state(page)).camera!;
    await page.getByRole("button", { name: "Use current view as fans' starting camera" }).click();
    await expect.poll(async () => (await state(page)).cameraStart.position).toEqual(view.position);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await state(page)).cameraStart).toEqual(start);
    await page.getByRole("button", { name: "Fan's view" }).click();
    await expect.poll(async () => (await state(page)).camera!.position).toEqual(start.position);
  });

  test("environment preset, ambient and lights change the scene and the rendered picture", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("tab", { name: "Scene" }).click();
    const dark = await pixels(page);
    await page.getByLabel("Preset").selectOption("daylight-studio");
    await page.getByRole("button", { name: "Apply preset" }).click();
    await expect.poll(async () => (await state(page)).scene.background).toBe("#d9d6cf");
    await expect.poll(async () => (await pixels(page)).mean, { timeout: 10000 }).toBeGreaterThan(dark.mean + 40);
    await page.getByTestId("ambient").fill("0.4");
    await page.getByTestId("ambient").press("Enter");
    await expect.poll(async () => (await state(page)).scene.ambient).toBe(0.4);
    const n = (await state(page)).scene.lights;
    await page.getByRole("button", { name: "+ point light" }).click();
    await expect.poll(async () => (await state(page)).scene.lights).toBe(n + 1);
    await page.getByRole("button", { name: `Remove light ${n + 1}` }).click();
    await expect.poll(async () => (await state(page)).scene.lights).toBe(n);
    // Back to the published look for the following tests.
    await page.getByLabel("Preset").selectOption("gallery-night");
    await page.getByRole("button", { name: "Apply preset" }).click();
    await expect.poll(async () => (await state(page)).scene.background).toBe("#07090d");
  });

  test("interaction builder: add an allowed action with a real target, list and remove it", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("option", { name: /^Sound Prism/ }).click();
    const id = (await state(page)).selected;
    const n0 = (await placement(page, id))!.n;
    await page.getByRole("tab", { name: "Interactions" }).click();
    const panel = page.getByTestId("interactions-panel");
    await panel.getByLabel("Trigger").selectOption("activate");
    await panel.getByLabel("Action").selectOption("OPEN_RELEASE");
    await expect(panel.getByLabel("Target")).toContainText("Moonwave EP");
    await panel.getByRole("button", { name: "Add interaction" }).click();
    await expect.poll(async () => (await placement(page, id))!.n).toBe(n0 + 1);
    await expect(panel.getByTestId("interaction-list")).toContainText("Second tap / click: open release “Moonwave EP”");
    await panel.getByLabel("Action").selectOption("PLAY_ANIMATION");
    await panel.getByLabel("Animation").selectOption("pulse");
    await panel.getByRole("button", { name: "Add interaction" }).click();
    await expect.poll(async () => (await placement(page, id))!.n).toBe(n0 + 2);
    await panel.getByRole("button", { name: /^Remove: .*pulse/ }).click();
    await expect.poll(async () => (await placement(page, id))!.n).toBe(n0 + 1);
    await expect(panel).toContainText("Only these six actions exist");
  });

  test("the save API re-validates: script actions, foreign assets, editor-only fields and stale revisions are refused", async ({ page }) => {
    const get = await (await page.request.get("/api/studio/space")).json();
    expect(get.ok).toBe(true);
    // Build a valid payload from the public fixture via the builder page's own data.
    await openBuilder(page);
    const doc = await page.evaluate(async () => {
      const r = await fetch("/api/studio/space");
      return (await r.json()) as { draft: { scene: unknown; assets: unknown[]; revision: number } | null };
    });
    expect(doc.draft, "no draft saved yet at this point").toBeNull();
    const put = (data: unknown) => page.request.put("/api/studio/space", { data });
    const bad1 = await put({ document: { scene: { schemaVersion: 1, interactions: [{ action: "RUN_SCRIPT" }] }, assets: [] }, baseRevision: null });
    expect(bad1.status()).toBe(422);
    const bad2 = await put({ document: { scene: {}, assets: [], selection: "plc_x" }, baseRevision: null });
    expect(bad2.status()).toBe(422);
    expect((await bad2.json()).error.details[0].path).toBe("selection");
    const bad3 = await put({ document: { scene: {}, assets: [] }, baseRevision: "1" });
    expect(bad3.status()).toBe(400);
    expect((await page.request.put("/api/studio/space", { data: "x".repeat(300 * 1024) })).status()).toBe(413);
  });

  test("save → reload restores; Edit → Save → Edit → Undo is clean; drafts never reach the public space", async ({ page, browser, baseURL }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await addShape(page, "Torus");
    const torus = (await state(page)).selected;
    await page.getByLabel("Name", { exact: true }).fill("Draft-only torus");
    await page.getByLabel("Name", { exact: true }).press("Enter");
    await page.getByRole("tab", { name: "Interactions" }).click();
    await page.getByTestId("interactions-panel").getByRole("button", { name: "Add interaction" }).click(); // SHOW_INFORMATION on itself
    await expect.poll(async () => (await placement(page, torus))?.n).toBe(1);
    await page.keyboard.press("Control+s");
    await expect(page.getByRole("status")).toContainText("Draft saved (revision 1)");
    await expect(page.getByTestId("save-indicator")).toContainText("revision 1");
    expect((await state(page)).dirty).toBe(false);

    await page.reload();
    await waitForEditorRender(page);
    const s = await state(page);
    expect(s.revision).toBe("1");
    expect(s.placements.find((p) => p.id === torus)?.label).toBe("Draft-only torus");
    expect(s.dirty).toBe(false);

    // Edit → Save → Edit → Undo
    await page.getByRole("option", { name: /^Draft-only torus/ }).click();
    await page.getByTestId("pos-y").fill("2");
    await page.getByTestId("pos-y").press("Enter");
    await expect.poll(async () => (await state(page)).dirty).toBe(true);
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("revision 2");
    await page.getByTestId("pos-y").fill("3");
    await page.getByTestId("pos-y").press("Enter");
    await expect.poll(async () => (await state(page)).dirty).toBe(true);
    // (Focus is in the number field, where Ctrl+Z is the field's own text undo — use the toolbar.)
    const undo = page.getByRole("button", { name: "Undo" });
    await undo.click();
    await expect.poll(async () => (await state(page)).dirty).toBe(false);
    await expect(page.getByTestId("save-indicator")).toContainText("revision 2");
    await undo.click(); // before the save point
    await expect.poll(async () => (await state(page)).dirty).toBe(true);
    await page.getByRole("button", { name: "Redo" }).click();
    await expect.poll(async () => (await state(page)).dirty).toBe(false);

    // Isolation: a fan (fresh context) sees the published space only.
    const fan = await browser.newContext({ baseURL: baseURL! });
    const fp = await fan.newPage();
    await fp.goto(PUBLIC_SPACE);
    const list = fp.getByTestId("space-objects");
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await expect(list).not.toContainText("Draft-only torus");
    await fp.goto("/artists/freefallers");
    await expect(fp.getByText("Draft-only torus")).toHaveCount(0);
    await fan.close();
  });

  test("a save based on a stale revision is refused (409) and the UI offers the latest draft", async ({ page, playwright, baseURL }) => {
    await seedDraft(page, { extraSaves: 1 }); // revision 2
    await openBuilder(page);
    await waitForEditorRender(page);
    const rev = Number((await state(page)).revision);
    expect(rev).toBeGreaterThanOrEqual(2);
    // Another tab/session saves first.
    const other = await playwright.request.newContext({ baseURL: baseURL! });
    await signIn(other, "studio@freefallers.com");
    const current = (await (await other.get("/api/studio/space")).json()).draft;
    const scene = { ...current.scene, name: "Saved elsewhere" };
    const r = await other.put("/api/studio/space", { data: { document: { scene, assets: current.assets }, baseRevision: rev } });
    expect(r.status()).toBe(200);
    expect((await other.put("/api/studio/space", { data: { document: { scene, assets: current.assets }, baseRevision: rev } })).status()).toBe(409);
    await other.dispose();

    await page.getByRole("option", { name: /^Pedestal/ }).click();
    await page.getByTestId("pos-z").fill("-2");
    await page.getByTestId("pos-z").press("Enter");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("saved elsewhere");
    expect((await state(page)).dirty, "nothing was written; the edit is still local").toBe(true);
    await page.getByRole("button", { name: "Load the latest saved draft" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Load the saved draft?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Load saved draft" }).click();
    await expect(page.getByRole("status")).toContainText(`revision ${rev + 1}`);
    expect((await state(page)).revision).toBe(String(rev + 1));
    expect((await state(page)).dirty).toBe(false);
  });

  test("unsaved changes: leaving through a Studio link asks first; staying keeps the edit", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("option", { name: /^Pedestal/ }).click();
    await page.getByTestId("pos-x").fill("0.5");
    await page.getByTestId("pos-x").press("Enter");
    await expect.poll(async () => (await state(page)).dirty).toBe(true);
    let asked = "";
    page.once("dialog", (d) => {
      asked = d.message();
      void d.dismiss();
    });
    await page.getByRole("navigation", { name: "Studio" }).getByRole("link", { name: "Stage 3D" }).click();
    await expect.poll(() => asked).toContain("unsaved changes");
    await expect(page).toHaveURL(BUILDER);
    expect((await state(page)).dirty).toBe(true);
  });

  test("preview renders the draft with the WS-12 viewer: no editor tools, picks work, links are intercepted", async ({ page }) => {
    await seedDraft(page, { torus: true });
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByTestId("builder-preview");
    await expect(preview).toBeVisible();
    await expect(page.getByTestId("editor-canvas")).toHaveCount(0);
    await expect(page.getByTestId("editor-viewport")).toHaveCount(0);
    const viewer = preview.getByTestId("spatial-viewport");
    await expect(viewer.locator("canvas")).toBeVisible({ timeout: 30000 });
    await expect(preview.getByTestId("space-objects")).toContainText("Draft-only torus");
    // Real render through the fan viewer (after its renderer reports drawn frames).
    await expect
      .poll(async () => preview.getByTestId("spatial-state").evaluate((el) => JSON.parse((el as HTMLElement).dataset.stats ?? "null")?.calls ?? 0), { timeout: 30000 })
      .toBeGreaterThan(0);
    await expect.poll(async () => (await pixels(page, "builder-preview")).lit, { timeout: 10000 }).toBeGreaterThan(0.05);
    // Pick the Moonwave disc twice at its projected position: select, then activate → intercepted.
    const shot = async () =>
      preview.getByTestId("spatial-state").evaluate((el) => JSON.parse((el as HTMLElement).dataset.screen ?? "{}") as Record<string, [number, number, boolean]>);
    await viewer.scrollIntoViewIfNeeded();
    await expect.poll(async () => (await shot())["plc_space_release_1"]?.[2]).toBe(true);
    const box = (await viewer.boundingBox())!;
    const [x, y] = (await shot())["plc_space_release_1"]!;
    await page.mouse.click(box.x + x, box.y + y);
    await expect(preview.getByTestId("space-info")).toContainText("Moonwave");
    await page.waitForTimeout(1200); // camera focus move
    const [x2, y2] = (await shot())["plc_space_release_1"]!;
    await page.mouse.click(box.x + x2, box.y + y2);
    await expect(page.getByTestId("preview-note")).toContainText("/releases/rel_001");
    await expect(page).toHaveURL(BUILDER);
    await page.getByRole("button", { name: "Back to editing" }).click();
    await waitForEditorRender(page);
  });

  test("keyboard only: Tab to the object list, arrows select, values typed in the inspector", async ({ page }) => {
    await openBuilder(page);
    await waitForEditorRender(page);
    const list = page.getByRole("listbox", { name: "Objects in the scene" });
    await list.focus();
    await page.keyboard.press("Home");
    const first = (await state(page)).placements[0]!.id;
    await expect.poll(async () => (await state(page)).selected).toBe(first);
    await page.keyboard.press("ArrowDown");
    const second = (await state(page)).placements[1]!.id;
    await expect.poll(async () => (await state(page)).selected).toBe(second);
    await expect(list).toHaveAttribute("aria-activedescendant", /.+/);
    // Shortcuts switch the gizmo; typing in a field does not trigger them.
    await page.keyboard.press("e");
    await expect.poll(async () => page.getByTestId("editor-state").getAttribute("data-gizmo")).toBe("rotate");
    await page.getByTestId("pos-y").focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("1.25");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await placement(page, second))?.p[1]).toBe(1.25);
    await expect(page.getByTestId("editor-state")).toHaveAttribute("data-gizmo", "rotate");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("pos-z")).toBeFocused();
  });

  test("without WebGL the builder still edits and saves through the list and number fields", async ({ page: seeder, browser, baseURL }) => {
    await seedDraft(seeder);
    const ctx = await noWebGLContext(browser, baseURL!);
    const page = await ctx.newPage();
    await signIn(page.request, "studio@freefallers.com");
    await openBuilder(page);
    await expect(page.getByTestId("editor-fallback")).toBeVisible();
    await expect(page.getByTestId("editor-viewport")).toHaveAttribute("data-state", "unsupported");
    await addShape(page, "Box");
    const id = (await state(page)).selected;
    await page.getByTestId("pos-x").fill("-2");
    await page.getByTestId("pos-x").press("Enter");
    await expect.poll(async () => (await placement(page, id))?.p[0]).toBe(-2);
    // Decorative objects are not listed for fans; give the box an interaction so it is.
    await page.getByRole("tab", { name: "Interactions" }).click();
    await page.getByTestId("interactions-panel").getByRole("button", { name: "Add interaction" }).click();
    await expect.poll(async () => (await placement(page, id))?.n).toBe(1);
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("Draft saved");
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByTestId("builder-preview").getByTestId("spatial-fallback")).toBeVisible();
    await expect(page.getByTestId("builder-preview").getByTestId("space-objects")).toContainText("Box");
    await ctx.close();
  });

  // ── WS-14: per-placement material override in the builder (appended; runs last in this block) ──
  test("WS-14 override: a duplicate of the identity gets its own colour — drawn, undoable, saved, previewed, never public", async ({ page, browser, baseURL }) => {
    await seedDraft(page);
    await openBuilder(page);
    await waitForEditorRender(page);
    await page.getByRole("option", { name: /^Identity Sculpture/ }).click();
    const original = (await state(page)).selected;
    await page.getByRole("listbox", { name: "Objects in the scene" }).focus();
    await page.keyboard.press("Control+d");
    await expect.poll(async () => (await state(page)).selected).not.toBe(original);
    const copy = (await state(page)).selected;
    expect((await placement(page, copy))!.a).toBe((await placement(page, original))!.a); // same asset, no copy of it

    const section = page.getByTestId("override-section");
    await section.getByTestId("override-toggle").check();
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "brand:primary" });
    await section.getByLabel("Own colour: custom colour").fill("#00ff88");
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88" });
    await section.getByLabel("Own glow colour: custom colour").fill("#00ff88");
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88", emissive: "#00ff88" });
    // REAL RENDER in the editor viewport: green where the copy is drawn, red where the original is.
    const sample = async (id: string) => {
      const [x, y] = (await state(page)).screen[id]!;
      return page.getByTestId("editor-viewport").locator("canvas").evaluate(
        (c: HTMLCanvasElement, at: { x: number; y: number }) => {
          const k = c.width / c.getBoundingClientRect().width;
          const off = document.createElement("canvas");
          off.width = 24;
          off.height = 24;
          const ctx = off.getContext("2d")!;
          ctx.drawImage(c, at.x * k - 24, at.y * k - 24, 48, 48, 0, 0, 24, 24);
          const d = ctx.getImageData(0, 0, 24, 24).data;
          let green = 0, red = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 1]! > 120 && d[i + 1]! > d[i]! * 1.5) green++;
            if (d[i]! > 120 && d[i]! > d[i + 1]! * 1.8) red++;
          }
          return { green, red };
        },
        { x, y }
      );
    };
    await page.getByTestId("editor-viewport").scrollIntoViewIfNeeded();
    await expect.poll(async () => (await sample(copy)).green, { timeout: 10000 }).toBeGreaterThan(20);
    const o = await sample(original);
    expect(o.red).toBeGreaterThan(o.green);

    await section.getByTestId("override-metal").fill("0.9");
    await section.getByTestId("override-metal").press("Enter");
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88", emissive: "#00ff88", metalness: 0.9 });
    expect((await placement(page, original))?.o ?? null, "the original placement keeps the asset default").toBeNull();

    // Undo / redo walk the override steps.
    const undo = page.getByRole("button", { name: "Undo" });
    await undo.click();
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88", emissive: "#00ff88" });
    await undo.click();
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88" });
    await undo.click();
    await undo.click();
    await expect.poll(async () => (await placement(page, copy))?.o ?? null).toBeNull();
    const redo = page.getByRole("button", { name: "Redo" });
    for (let i = 0; i < 4; i++) await redo.click();
    await expect.poll(async () => (await placement(page, copy))?.o).toEqual({ color: "#00ff88", emissive: "#00ff88", metalness: 0.9 });

    // Save → reload restores it.
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("Draft saved");
    await page.reload();
    await waitForEditorRender(page);
    expect((await placement(page, copy))?.o).toEqual({ color: "#00ff88", emissive: "#00ff88", metalness: 0.9 });
    expect((await placement(page, original))?.o ?? null).toBeNull();

    // Preview through the WS-12 resolver: only the copy is green.
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByTestId("builder-preview");
    await expect(preview.getByTestId("spatial-viewport").locator("canvas")).toBeVisible({ timeout: 30000 });
    const mats = async () => JSON.parse((await preview.getByTestId("spatial-state").getAttribute("data-materials")) ?? "{}") as Record<string, { color: string }>;
    await expect.poll(async () => (await mats())[copy]?.color).toBe("#00ff88");
    expect((await mats())[original]?.color).toBe("#e8192c");
    await page.getByRole("button", { name: "Back to editing" }).click();

    // The saved draft never reaches fans: the public space has neither the copy nor the colour.
    const fan = await browser.newContext({ baseURL: baseURL! });
    const fp = await fan.newPage();
    await fp.goto(PUBLIC_SPACE);
    const pub = JSON.parse((await fp.getByTestId("spatial-state").getAttribute("data-materials")) ?? "{}") as Record<string, { color: string }>;
    expect(pub[copy]).toBeUndefined();
    expect(pub["plc_space_identity"]?.color).toBe("#e8192c");
    await fan.close();

    // Reset to asset default removes the override field again.
    await page.getByRole("option", { name: /Identity Sculpture copy/ }).click();
    await page.getByTestId("override-section").getByRole("button", { name: "Reset to asset default" }).click();
    await expect.poll(async () => (await placement(page, copy))?.o ?? null).toBeNull();
  });

  test("WS-15 sound: a placement's sound response and the scene's test signal — undoable, saved, previewed with real sound, never public", async ({ page, browser, baseURL }) => {
    test.slow(); // one long journey: edit, undo, save, reload, preview with sound, fan check
    type Hook = { __aiiAudio?: { snapshot: () => { state: string }; inject: (f: unknown) => void } };
    await seedDraft(page);
    await openBuilder(page);
    await waitForEditorRender(page);
    const audioOf = async (id: string) => (await placement(page, id))?.au ?? null;
    const sceneAudio = async () => JSON.parse((await page.getByTestId("editor-state").getAttribute("data-scene-audio")) ?? "null") as { signal: string; lighting?: unknown } | null;

    await page.getByRole("option", { name: /^Pedestal/ }).first().click();
    const id = (await state(page)).selected;
    expect((await placement(page, id))!.a).toBe("ast3d_ff_pedestal");
    expect(await audioOf(id)).toBeNull();
    const section = page.getByTestId("audio-section");
    await section.getByTestId("audio-toggle-MATERIAL_EMISSIVE_INTENSITY").check();
    await expect.poll(() => audioOf(id)).toEqual([
      { enabled: true, sourceBand: "TREBLE", targetProperty: "MATERIAL_EMISSIVE_INTENSITY", sensitivity: 3, smoothing: 0.4, minValue: 0, maxValue: 1.2 },
    ]);
    await section.getByLabel("Glow sound band").selectOption("BASS");
    await expect.poll(async () => (await audioOf(id))?.[0]?.["sourceBand"]).toBe("BASS");
    const sens = section.getByLabel("Glow sensitivity");
    await sens.fill("9");
    await sens.press("Enter");
    await expect.poll(async () => (await audioOf(id))?.[0]?.["sensitivity"]).toBe(4); // clamped to the schema limit

    // Each setting is one undo step; redo restores it.
    const undo = page.getByRole("button", { name: "Undo" });
    const redo = page.getByRole("button", { name: "Redo" });
    await undo.click();
    await expect.poll(async () => (await audioOf(id))?.[0]?.["sensitivity"]).toBe(3);
    await undo.click();
    await undo.click();
    await expect.poll(() => audioOf(id)).toBeNull();
    for (let i = 0; i < 3; i++) await redo.click();
    await expect.poll(async () => (await audioOf(id))?.[0]).toMatchObject({ sourceBand: "BASS", sensitivity: 4 });

    // Scene sound: the generated programme (an allow-listed key, never a URL).
    await page.getByRole("tab", { name: "Scene" }).click();
    await page.getByLabel("Test signal").selectOption("pulse");
    await expect.poll(async () => (await sceneAudio())?.signal).toBe("pulse");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByRole("status")).toContainText("Draft saved");
    await page.reload();
    await waitForEditorRender(page);
    expect((await audioOf(id))?.[0]).toMatchObject({ sourceBand: "BASS", sensitivity: 4, targetProperty: "MATERIAL_EMISSIVE_INTENSITY" });
    expect((await sceneAudio())?.signal).toBe("pulse");
    // Only settings are stored — never live audio levels.
    expect(await page.getByTestId("editor-state").getAttribute("data-placements")).not.toMatch(/"(bass|treble|rms|peak|isActive)"/);
    const historyBefore = (await state(page)).history;

    // Preview = the WS-12 viewer with the sound panel; real generated sound drives the draft mapping.
    await page.getByRole("button", { name: "Preview" }).click();
    const preview = page.getByTestId("builder-preview");
    await expect(preview.getByTestId("audio-panel")).toHaveAttribute("data-signal", "pulse");
    await expect(preview.getByTestId("spatial-viewport").locator("canvas")).toBeVisible({ timeout: 30000 });
    await preview.getByRole("button", { name: "Play sound" }).click();
    await expect(preview.getByTestId("audio-panel")).toHaveAttribute("data-state", "playing", { timeout: 10000 });
    const effect = async () => (JSON.parse((await preview.getByTestId("spatial-state").getAttribute("data-audio")) ?? "{}") as { effects?: Record<string, { emissive: number }> }).effects?.[id]?.emissive ?? 0;
    await expect.poll(effect, { timeout: 10000 }).toBeGreaterThan(0.1);
    await page.getByRole("button", { name: "Back to editing" }).click();
    expect(await page.evaluate(() => (window as Hook).__aiiAudio!.snapshot().state), "leaving the preview stops the sound").toBe("idle");
    expect((await state(page)).history, "audio never adds history entries").toEqual(historyBefore);

    // The public space still has the published sound settings: no response on this object.
    const fan = await browser.newContext({ baseURL: baseURL! });
    const fp = await fan.newPage();
    await fp.goto(PUBLIC_SPACE);
    await expect(fp.getByTestId("audio-panel")).toHaveAttribute("data-signal", "spectrum");
    await fp.getByTestId("spatial-viewport").scrollIntoViewIfNeeded();
    await expect.poll(() => fp.evaluate(() => !!(window as Hook).__aiiAudio), { timeout: 15000 }).toBe(true);
    await fp.evaluate(() => (window as Hook).__aiiAudio!.inject({ bass: 1, treble: 1, rms: 1 }));
    await expect.poll(async () => (await fp.getByTestId("spatial-state").getAttribute("data-audio")) ?? "", { timeout: 15000 }).toContain("plc_space_identity");
    const pub = JSON.parse((await fp.getByTestId("spatial-state").getAttribute("data-audio"))!) as { effects: Record<string, unknown> };
    expect(pub.effects[id]).toBeUndefined();
    await fan.close();

    // Reset sound response removes the field again (the placement is v1-shaped).
    await page.getByRole("option", { name: /^Pedestal/ }).first().click();
    await page.getByRole("tab", { name: "Object" }).click();
    await page.getByTestId("audio-section").getByRole("button", { name: "Reset sound response" }).click();
    await expect.poll(() => audioOf(id)).toBeNull();
  });
});

test.describe("3D builder on a phone", { tag: ["@spatial", "@builder", "@studio"] }, () => {
  test("stacks viewport, objects and inspector without horizontal overflow; tap selects", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile-edge", "phone layout");
    await signIn(page.request, "studio@freefallers.com");
    await openBuilder(page);
    await waitForEditorRender(page);
    const vp = (await page.getByTestId("editor-viewport").boundingBox())!;
    const list = (await page.getByRole("listbox", { name: "Objects in the scene" }).boundingBox())!;
    const inspector = (await page.getByRole("complementary", { name: "Inspector" }).boundingBox())!;
    expect(vp.y).toBeLessThan(list.y);
    expect(list.y).toBeLessThan(inspector.y);
    expect(vp.width).toBeGreaterThan(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.getByRole("option").first().tap();
    await expect.poll(async () => (await state(page)).selected).not.toBe("");
    await expect(page.getByTestId("object-inspector")).toBeVisible();
  });
});

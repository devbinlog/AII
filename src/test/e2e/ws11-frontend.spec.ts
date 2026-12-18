import { test, expect, type Page } from "./fixtures";

/**
 * WS-11 frontend refinement (MOCK_ONLY). Leave protection on every Studio editor
 * (links and browser Back), the fan creator on a phone, labelled creator
 * controls, modal focus handling and owner-facing artwork states.
 * Nothing here saves shared fixtures: edits are left unsaved and discarded.
 */

const STEP_TIMEOUT = 15_000; // cold route compiles on the dev server

async function signIn(page: Page, email: string) {
  const res = await page.request.post("/api/auth/signin", { data: { email, password: "demo" } });
  expect(res.ok()).toBe(true);
}

const studioNav = (page: Page) => page.getByRole("navigation", { name: "Studio" });

test.describe("Studio leave protection", { tag: ["@studio"] }, () => {
  test("Identity: unsaved edits are shown and protected from links and Back", async ({ page }) => {
    await signIn(page, "studio@freefallers.com");
    await page.goto("/studio/releases");
    await page.goto("/studio/identity");
    const name = page.getByLabel("Artist name");
    await expect(name).toBeEnabled({ timeout: STEP_TIMEOUT });
    const original = await name.inputValue();
    await expect(page.getByText("All changes saved")).toBeVisible();

    await name.fill(`${original} (unsaved)`);
    await expect(page.getByText("Unsaved changes")).toBeVisible();

    // Sidebar link: dismiss keeps the edit.
    page.once("dialog", (d) => void d.dismiss());
    await studioNav(page).getByRole("link", { name: "Scenes" }).click();
    await expect(page).toHaveURL(/\/studio\/identity$/);
    await expect(name).toHaveValue(`${original} (unsaved)`);

    // Browser Back: dismiss keeps the page and the edit.
    page.once("dialog", (d) => void d.dismiss());
    await page.goBack();
    await expect(page).toHaveURL(/\/studio\/identity$/);
    await expect(name).toHaveValue(`${original} (unsaved)`);

    // The guard is re-armed: Back asks again, and accepting leaves to the previous page.
    page.once("dialog", (d) => void d.accept());
    await page.goBack();
    await expect(page).toHaveURL(/\/studio\/releases$/, { timeout: STEP_TIMEOUT });

    // Nothing was saved.
    await page.goto("/studio/identity");
    await expect(page.getByLabel("Artist name")).toHaveValue(original, { timeout: STEP_TIMEOUT });
  });

  test("a clean editor never swallows a Back press", async ({ page }) => {
    await signIn(page, "studio@freefallers.com");
    await page.goto("/studio/releases");
    await page.goto("/studio/identity");
    const name = page.getByLabel("Artist name");
    await expect(name).toBeEnabled({ timeout: STEP_TIMEOUT });
    const original = await name.inputValue();
    // Edit, then undo the edit by hand: the page is clean again.
    await name.fill(`${original}!`);
    await expect(page.getByText("Unsaved changes")).toBeVisible();
    await name.fill(original);
    await expect(page.getByText("All changes saved")).toBeVisible();

    let asked = false;
    page.on("dialog", (d) => {
      asked = true;
      void d.dismiss();
    });
    await page.goBack();
    await expect(page).toHaveURL(/\/studio\/releases$/, { timeout: STEP_TIMEOUT });
    expect(asked).toBe(false);
  });

  test("Scene editor: in-app links ask before unsaved edits are lost", async ({ page }) => {
    await signIn(page, "studio@freefallers.com");
    await page.goto("/studio/scenes/scn_001");
    const sceneName = page.getByLabel("Scene name");
    await expect(sceneName).toBeVisible({ timeout: STEP_TIMEOUT });
    await expect(page.getByRole("heading", { level: 1, name: /Scene editor/ })).toBeAttached();
    const original = await sceneName.inputValue();
    await sceneName.fill(`${original} (unsaved)`);
    await expect(page.getByText("Unsaved", { exact: true })).toBeVisible();

    page.once("dialog", (d) => void d.dismiss());
    await page.getByRole("link", { name: "← Scenes" }).click();
    await expect(page).toHaveURL(/\/studio\/scenes\/scn_001$/);
    await expect(sceneName).toHaveValue(`${original} (unsaved)`);

    page.once("dialog", (d) => void d.accept());
    await page.getByRole("link", { name: "← Scenes" }).click();
    await expect(page).toHaveURL(/\/studio\/scenes$/, { timeout: STEP_TIMEOUT });
  });

  test("3D Stage: in-app links ask before an unsaved layout is lost", async ({ page }) => {
    await signIn(page, "studio@freefallers.com");
    await page.goto("/studio/stage");
    await expect(page.getByTestId("stage-viewport").locator("canvas")).toBeVisible({ timeout: 20_000 });
    const objects = page.getByRole("complementary", { name: "Stage objects" });
    await objects.getByRole("button", { name: /performer$/i }).first().click();
    await page.getByRole("button", { name: "Move upstage" }).click();
    await expect(page.getByRole("group", { name: "Layout status" }).getByText("Unsaved changes")).toBeVisible();

    page.once("dialog", (d) => void d.dismiss());
    await studioNav(page).getByRole("link", { name: "Releases" }).click();
    await expect(page).toHaveURL(/\/studio\/stage$/);
    await expect(page.getByRole("group", { name: "Layout status" }).getByText("Unsaved changes")).toBeVisible();

    page.once("dialog", (d) => void d.accept());
    await studioNav(page).getByRole("link", { name: "Releases" }).click();
    await expect(page).toHaveURL(/\/studio\/releases$/, { timeout: STEP_TIMEOUT });
  });
});

test.describe("Fan creator", { tag: ["@fan"] }, () => {
  test("on a phone the preview stays usable above the controls", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/campaigns/moonwave-fan-artwork/create");
    // The play/pause control: the scene plays on load (WS-17 fixed a stale-closure reset that
    // used to stop it ~300 ms later), so it may read either label.
    const play = page.getByRole("button", { name: /^(Play|Pause)$/ });
    await expect(play).toBeVisible({ timeout: STEP_TIMEOUT });
    const preview = page.locator("main").filter({ has: play });
    const box = (await preview.boundingBox())!;
    expect(box.width).toBeGreaterThan(360);
    // Play/Pause and Export are fully inside the viewport.
    for (const control of [play, page.getByRole("button", { name: "Export PNG" })]) {
      const b = (await control.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The preview stays in view while the fan scrolls to the controls.
    await page.getByLabel("Artwork Title").scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "Reset All" }).scrollIntoViewIfNeeded();
    await expect(play).toBeInViewport();
  });

  test("parameter controls are labelled and a hex colour can be typed", async ({ page }) => {
    await page.goto("/campaigns/moonwave-fan-artwork/create");
    await expect(page.getByRole("heading", { level: 1, name: "Moonwave Fan Artwork" })).toBeVisible({ timeout: STEP_TIMEOUT });
    const color = page.getByLabel("Waveform Color", { exact: true });
    const hex = page.getByLabel("Waveform Color hex value");
    await expect(hex).toBeEnabled({ timeout: STEP_TIMEOUT });
    await expect(page.getByLabel("Title Opacity", { exact: true })).toHaveAttribute("type", "range");
    await expect(page.getByLabel("Title Opacity value")).toHaveAttribute("type", "number");

    await hex.click();
    await hex.press("ControlOrMeta+a");
    await hex.pressSequentially("#12ab34", { delay: 20 });
    await expect(hex).toHaveValue("#12ab34");
    await expect(color).toHaveValue("#12ab34");
    // An incomplete value is not applied and is dropped on blur.
    await hex.press("Backspace");
    await expect(hex).toHaveValue("#12ab3");
    await expect(hex).toHaveAttribute("aria-invalid", "true");
    await page.getByLabel("Artwork Title").focus();
    await expect(hex).toHaveValue("#12ab34");
  });
});

test.describe("Modals", { tag: ["@fan", "@moderation"] }, () => {
  test("report dialog keeps focus inside, closes on Escape and returns focus", async ({ page }) => {
    await signIn(page, "fan2@example.com");
    await page.goto("/artworks/art_fw_001");
    const report = page.getByRole("button", { name: /Report/ });
    await expect(report).toBeEnabled({ timeout: STEP_TIMEOUT });
    await report.click();
    const dialog = page.getByRole("dialog", { name: "Report Artwork" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/Reason/)).toBeFocused();
    // The page behind is inert: Tab cycles through the dialog (and, natively, the
    // browser's own UI) but never reaches a control behind the dialog.
    let insideCount = 0;
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      const where = await dialog.evaluate((d) => {
        const a = document.activeElement;
        return !a || a === document.body ? "none" : d.contains(a) ? "inside" : "behind";
      });
      expect(where).not.toBe("behind");
      if (where === "inside") insideCount++;
    }
    expect(insideCount).toBeGreaterThan(2);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(report).toBeFocused();
  });

  test("my artworks: delete confirmation is a modal alert dialog", async ({ page }) => {
    await signIn(page, "fan1@example.com");
    await page.goto("/me/artworks");
    const del = page.getByRole("button", { name: /^Delete / }).first();
    await expect(del).toBeVisible({ timeout: STEP_TIMEOUT });
    await del.click();
    const dialog = page.getByRole("alertdialog", { name: "Delete artwork?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(del).toBeFocused();
  });
});

test.describe("Public pages", { tag: ["@public"] }, () => {
  test("sign-in heading is readable on paper", async ({ page }) => {
    await page.goto("/login");
    const colors = await page.getByRole("heading", { level: 1, name: "Sign In" }).evaluate((h) => {
      const fg = getComputedStyle(h).color;
      const bg = getComputedStyle(document.body).backgroundColor;
      return { fg, bg };
    });
    expect(colors.fg).not.toBe(colors.bg);
    expect(colors.fg).toBe("rgb(16, 17, 20)"); // Core Ink on Paper
  });

  test("footer has no dead links", async ({ page }) => {
    await page.goto("/explore");
    const links = page.getByRole("navigation", { name: "Footer navigation" }).getByRole("link");
    const hrefs = await links.evaluateAll((as) => as.map((a) => a.getAttribute("href")!));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      const res = await page.request.get(href, { maxRedirects: 0 });
      expect([200, 307, 308], href).toContain(res.status());
    }
  });
});

import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./src/test/e2e",
  // WS-16: every test runs in its own mock namespace (src/test/e2e/fixtures.ts). Setup only
  // checks that the server isolates namespaces; teardown fails the run if any request
  // reached the shared mock store. The shared dev data is never reset by E2E.
  globalSetup: "./src/test/e2e/global-setup.ts",
  globalTeardown: "./src/test/e2e/global-teardown.ts",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 2 : 0,
  ...(process.env["CI"] ? { workers: 1 } : {}),
  // Compact console output (dots + failures) and machine-readable results for the summary
  // script; the HTML report is written but never opened automatically.
  reporter: [
    ["dot"],
    ["json", { outputFile: "test-results/e2e-results.json" }],
    ["html", { open: "never" }],
  ],
  use: {
    baseURL: process.env["PLAYWRIGHT_BASE_URL"] ?? "http://localhost:3000",
    // Evidence only for failures: trace + screenshot are kept when a test fails (also
    // without retries), and discarded for passing tests.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 5"] },
    },
    {
      name: "mobile-safari",
      use: { ...devices["iPhone 13"] },
    },
    // System-installed browsers — used where Playwright's bundled browser
    // download is unavailable (e.g. TLS-inspecting corporate networks).
    // Run with: npx playwright test --project=edge --project=chrome-stable --project=mobile-edge
    {
      name: "edge",
      use: { ...devices["Desktop Edge"], channel: "msedge" },
    },
    {
      name: "chrome-stable",
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
    },
    {
      name: "mobile-edge",
      use: { ...devices["Pixel 5"], channel: "msedge" },
    },
  ],
  webServer: {
    // Start Next directly (not via `npm run dev`): npm → cmd → node wrappers leave the
    // dev server orphaned on Windows when only the wrapper is killed, and an orphaned
    // server later fails with EPIPE. A single node process tree exits with its parent.
    command: "node node_modules/next/dist/bin/next dev --turbopack",
    // Development-only switch that lets the mock repositories honour the per-test namespace
    // header (ignored in production and outside MOCK_ONLY).
    env: { AII_E2E_MOCK_NAMESPACES: "1" },
    url: "http://localhost:3000",
    reuseExistingServer: !process.env["CI"],
    timeout: 120 * 1000,
  },
});

import { test as base, expect } from "@playwright/test";
import { MOCK_NAMESPACE_HEADER, namespaceFor, runId } from "./support/namespace";

/**
 * Shared E2E entry point (WS-16). Every test runs in its own mock namespace: a fresh copy of
 * the fixtures on the dev server, selected by the `x-aii-mock-ns` header that Playwright adds
 * to every request of the test — the page, `page.request`, `request`, and contexts the test
 * creates with `browser.newContext()` / `playwright.request.newContext()` (they inherit the
 * test's options). A context created with its own `extraHTTPHeaders` must spread
 * `mockHeaders` in, or its requests fall back to shared data (counted and failed at teardown).
 *
 * Nothing here signs in or grants anything: tests authenticate through the real API.
 */
export const test = base.extend<{ mockNamespace: string; mockHeaders: Record<string, string> }>({
  mockNamespace: [
    async ({ playwright, baseURL }, provide, info) => {
      const ns = namespaceFor(info, runId());
      await provide(ns);
      // Cleanup: drop the namespace (data, sessions, drafts). Best effort; idle expiry and the
      // server's cap clean up anything a crashed worker leaves behind.
      const api = await playwright.request.newContext({ ...(baseURL ? { baseURL } : {}), extraHTTPHeaders: { [MOCK_NAMESPACE_HEADER]: ns } });
      await api.delete("/api/dev/mock-ns").catch(() => undefined);
      await api.dispose();
    },
    { auto: true },
  ],
  mockHeaders: async ({ mockNamespace }, provide) => {
    await provide({ [MOCK_NAMESPACE_HEADER]: mockNamespace });
  },
  extraHTTPHeaders: async ({ extraHTTPHeaders, mockHeaders }, provide) => {
    await provide({ ...extraHTTPHeaders, ...mockHeaders });
  },
});

export { expect };
export type { Page, APIRequestContext, Browser, BrowserContext, Locator, TestInfo } from "@playwright/test";

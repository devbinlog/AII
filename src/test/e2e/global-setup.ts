import type { FullConfig } from "@playwright/test";
import { MOCK_NAMESPACE_HEADER } from "./support/namespace";

/**
 * WS-16: tests no longer share the dev server's mock data, so a run does NOT reset it (your
 * own dev data survives E2E). Instead every test gets a private namespace (fixtures.ts).
 * This setup only proves the server isolates namespaces, creates the run id, and records the
 * shared-store access counter so global-teardown can detect requests that missed the header.
 */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:3000";
  const probe = `probe-${Date.now().toString(36)}`;
  const res = await fetch(new URL("/api/dev/mock-ns", baseURL), { headers: { [MOCK_NAMESPACE_HEADER]: probe } });
  const body = (await res.json().catch(() => null)) as { enabled?: boolean; namespace?: string; stats?: { defaultAccesses: number } } | null;
  if (!res.ok || !body?.enabled || body.namespace !== probe) {
    throw new Error(
      "This dev server does not isolate E2E mock namespaces. Stop it and let Playwright start one, " +
        "or start it with `npm run dev:e2e` (AII_E2E_MOCK_NAMESPACES=1, MOCK_ONLY, development only)."
    );
  }
  process.env["AII_E2E_RUN_ID"] ??= `e${Date.now().toString(36)}`;
  process.env["AII_E2E_DEFAULT_ACCESSES_START"] = String(body.stats?.defaultAccesses ?? 0);
}

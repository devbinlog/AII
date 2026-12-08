import type { FullConfig } from "@playwright/test";

/**
 * Fails the run when any repository call during it used the shared store, i.e. a request
 * reached the server without a mock namespace (a context created with its own headers, or a
 * fetch outside Playwright). Isolation must not degrade silently.
 * Set AII_E2E_ALLOW_SHARED=1 only to investigate while you browse the same dev server.
 */
export default async function globalTeardown(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:3000";
  const res = await fetch(new URL("/api/dev/mock-ns", baseURL), { headers: { "x-aii-mock-ns": "teardown-probe" } }).catch(() => null);
  if (!res?.ok) return; // server already gone: nothing to check
  const body = (await res.json()) as { stats: { defaultAccesses: number; live: number; rejected: number } };
  const start = Number(process.env["AII_E2E_DEFAULT_ACCESSES_START"] ?? 0);
  const leaked = body.stats.defaultAccesses - start;
  console.log(`[mock-ns] shared-store accesses during run: ${leaked}; live namespaces: ${body.stats.live}; rejected headers: ${body.stats.rejected}`);
  if (leaked > 0 && process.env["AII_E2E_ALLOW_SHARED"] !== "1") {
    throw new Error(`${leaked} repository call(s) used the shared mock store during the E2E run: a request was sent without the mock namespace header.`);
  }
}

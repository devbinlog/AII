import { createHash } from "node:crypto";
import type { TestInfo } from "@playwright/test";

/** Must match src/lib/mock/namespace.ts. */
export const MOCK_NAMESPACE_HEADER = "x-aii-mock-ns";
export const MOCK_NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,95}$/;

/**
 * Isolation key: run · project · worker · test · retry. The worker alone is not enough (a
 * worker runs many tests in sequence) and a retry must not inherit the failed attempt's data,
 * so every test attempt gets its own namespace. Deterministic for a given run, so failures are
 * traceable from the id in the report.
 */
export function namespaceFor(info: Pick<TestInfo, "testId" | "retry" | "workerIndex" | "project">, runId: string): string {
  const project = info.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 16);
  const test = createHash("sha1").update(info.testId).digest("hex").slice(0, 12);
  const id = `${runId}-${project}-w${info.workerIndex}-${test}-r${info.retry}`;
  if (!MOCK_NAMESPACE_PATTERN.test(id)) throw new Error(`Invalid mock namespace ${id}`);
  return id;
}

export function runId(): string {
  const id = process.env["AII_E2E_RUN_ID"];
  if (!id) throw new Error("AII_E2E_RUN_ID is not set: run Playwright with the repository config (globalSetup sets it).");
  return id;
}

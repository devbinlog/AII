#!/usr/bin/env node
/**
 * Start the dev server for E2E runs: MOCK_ONLY data with per-test mock namespaces
 * (AII_E2E_MOCK_NAMESPACES=1, development only). Playwright starts the same server itself
 * when nothing listens on :3000; use this to keep one server across several runs.
 * Runs Next directly in this process tree (see playwright.config.ts on orphaned servers).
 */
import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--turbopack"], {
  stdio: "inherit",
  env: { ...process.env, AII_E2E_MOCK_NAMESPACES: "1" },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));

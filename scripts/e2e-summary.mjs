#!/usr/bin/env node
/**
 * Prints a short summary of the last Playwright run from test-results/e2e-results.json
 * (written by the JSON reporter in playwright.config.ts): totals per project, flaky tests,
 * retries, failures with their first error line, skips grouped by reason, and duration.
 * Passing tests are counted, never listed — read the HTML report for details.
 *
 *   node scripts/e2e-summary.mjs [path/to/e2e-results.json]
 */
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? "test-results/e2e-results.json";
const report = JSON.parse(readFileSync(file, "utf8"));

const perProject = {};
const failures = [];
const flaky = [];
const skipReasons = {};
let retries = 0;

function walk(suite, path) {
  for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests) {
      const p = (perProject[t.projectName] ??= { passed: 0, failed: 0, flaky: 0, skipped: 0 });
      retries += Math.max(0, t.results.length - 1);
      const title = `[${t.projectName}] ${spec.file}:${spec.line} › ${spec.title}`;
      if (t.status === "skipped") {
        p.skipped++;
        const reason = t.annotations.find((a) => a.type === "skip")?.description ?? "(no reason)";
        skipReasons[reason] = (skipReasons[reason] ?? 0) + 1;
      } else if (t.status === "flaky") {
        p.flaky++;
        flaky.push(title);
      } else if (t.status === "expected") p.passed++;
      else {
        p.failed++;
        const err = t.results.at(-1)?.error?.message?.split("\n").find((l) => l.trim()) ?? "";
        failures.push(`${title}\n      ${err.replace(/\u001b\[[0-9;]*m/g, "").slice(0, 200)}`);
      }
    }
  }
}
for (const s of report.suites) walk(s, [s.title]);

const total = Object.values(perProject).reduce((a, p) => ({ passed: a.passed + p.passed, failed: a.failed + p.failed, flaky: a.flaky + p.flaky, skipped: a.skipped + p.skipped }), { passed: 0, failed: 0, flaky: 0, skipped: 0 });
const minutes = (report.stats.duration / 60000).toFixed(1);
console.log(`E2E: ${total.passed} passed, ${total.failed} failed, ${total.flaky} flaky, ${total.skipped} skipped — ${total.passed + total.failed + total.flaky + total.skipped} tests, ${minutes} min, workers ${report.config.metadata?.actualWorkers ?? report.config.workers}, retries ${retries}`);
for (const [name, p] of Object.entries(perProject)) console.log(`  ${name}: ${p.passed} passed, ${p.failed} failed, ${p.flaky} flaky, ${p.skipped} skipped`);
if (flaky.length) console.log(`Flaky:\n  ${flaky.join("\n  ")}`);
if (failures.length) console.log(`Failed:\n  ${failures.join("\n  ")}`);
const reasons = Object.entries(skipReasons).sort((a, b) => b[1] - a[1]);
if (reasons.length) console.log(`Skipped by reason:\n  ${reasons.map(([r, n]) => `${n}× ${r}`).join("\n  ")}`);
process.exitCode = total.failed ? 1 : 0;

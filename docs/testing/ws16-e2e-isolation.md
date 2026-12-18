# WS-16 — E2E Test Isolation & Developer Experience

Branch `feat/ws16-e2e-isolation`, worktree `AII-ws16`, from `main` `9297650` (WS-11…15).
No user feature changed; no Supabase/database file touched; no new package.

## 1. Existing test architecture (before)

- 18 Playwright specs, 774 cases over three system-browser projects (`edge`,
  `chrome-stable`, `mobile-edge`), `fullyParallel`, one Next dev server in MOCK_ONLY.
- All tests read and wrote ONE in-memory mock store (`globalThis.__aiiMockStore`) plus the
  builder draft map (`__aiiSpatialDrafts`). `globalSetup` reset that shared store once per run
  (wiping the developer's own dev data).
- Shared-state workarounds: `public-stage` "Stage publish workflow" (8 tests) and
  `builder-3d` "3D builder" (16 tests) ran `serial` and only on `edge`
  ("publication state is global; run once", "drafts are server-wide state; run once");
  the stage viewer tests in the other projects polled up to 90 s until the edge workflow had
  published (cross-project dependency).
- Reporters `html` + `list` (every test printed), traces only `on-first-retry` (so never
  locally, where retries are 0).

## 2. Dependency audit

| Spec | Writes (API / UI) | Shared-state risk before | Constraint skips | Strategy now |
|---|---|---|---|---|
| public-stage | stage draft, publish, unpublish | serial + edge-only; viewers waited for edge | desktop pointer, touch only, one browser | namespace per test; factory publishes |
| builder-3d | builder drafts (save, 409 conflict) | serial + edge-only; tests relied on earlier saves | phone layout | namespace per test; `seedDraft` precondition |
| artist-studio | scenes, experiences (publish exp_001), campaigns | parallel writers of exp_001 in 3 projects | — | namespace |
| scene-editor-canvas | PUT scn_001, new scenes | concurrent writers of scn_001 | CDP touch | namespace |
| fan-journey | campaigns, artworks, likes, reports, moderation | own campaign per test (already scoped) | — | namespace |
| studio-creation-flow | experiences, publish | parallel writers | — | namespace |
| stage-configurator / stage-members | stage draft (UI) | same draft as public-stage | desktop/touch splits | namespace |
| navbar-auth, ws11-frontend, studio-hydration, brand-kit | sessions, artworks, drafts | sessions in the shared store | menu/desktop/one-browser | namespace |
| public-discovery, fan-experience(-hydration), spatial-3d, cross-page-3d, audio-reactive-3d | none (reads) | read fixtures that others could change | device splits | namespace |

Skips (baseline 112): 48 were caused by shared state (the two `run once` blocks in two
projects); the rest are browser capability (desktop pointer vs touch, phone layout, CDP touch,
server-render timing checked in one browser). Hidden order dependencies found once tests were
isolated: stage "E" and "F" needed an earlier publish; builder "stale revision" needed
revision ≥ 2, "preview" needed a saved "Draft-only torus", three save tests needed an existing
draft ("Save draft" vs "Create draft").

## 3. Isolation design

| Option | Effort | Isolation | Runtime cost | Verdict |
|---|---|---|---|---|
| A. Test-scoped namespace | low (store resolver + header) | per test attempt, server side | fresh fixture copy per test (≈ms) | **chosen** |
| B. Worker-scoped namespace | low | not between tests of one worker | none | rejected (order dependence stays) |
| C. Per-test disposable repository | high (inject repo into every route) | full | low | rejected (touches every route) |
| D. Separate test server | none in code | per server | +1 dev server per project (RAM ~1–2 GB each) | rejected on this 16 GB machine |

Key = run id · project · worker · sha1(testId) · retry, e.g.
`e1abc-chrome-stable-w1-0f3c…-r0`. A retry gets a new namespace, so it never inherits the
failed attempt's data. Implementation:

- `src/lib/mock/namespace.ts`: boundary check, id validation, AsyncLocalStorage scope,
  per-namespace slots, LRU cap, idle expiry, counters, `withRequestNamespace()`.
- `src/lib/mock/adapters.ts`: `store` is a proxy to the active store (namespace slot
  `mock`, created from the fixtures; otherwise the shared store) — no repository method changed.
- `src/lib/repository.ts` / `src/lib/spatial/repository.ts`: with namespaces enabled, each
  repository call reads the header via `headers()` and runs inside the namespace scope.
- Request flow checked: page navigations, RSC requests, client `fetch` (all browser
  originated), route handlers and server components all carry/see the header; the app has no
  server-side self-fetch. Playwright: `page`, `page.request`, `request`, `browser.newContext()`
  and `playwright.request.newContext()` inherit the test's `extraHTTPHeaders` (verified by a
  probe); a context created with its own `extraHTTPHeaders` does not (spread `mockHeaders`),
  and the module-level `request` API never does (fan-journey passes the headers).

## 4. Namespace lifecycle

created on first repository use → touched on each use → disposed by the fixture after the test
(`DELETE /api/dev/mock-ns`) → otherwise expired after 20 min idle → at most 64 live (least
recently used evicted). Shared-store accesses (requests without a header) are counted;
`globalTeardown` fails the run if any happened (`AII_E2E_ALLOW_SHARED=1` to investigate while
browsing the same server). Measured: 0 shared accesses in every run.

## 5. Fixture factory (`src/test/e2e/support/factory.ts`)

`signInAs`, `apiClient`, `getTestStageDraft`, `saveTestStageDraft`, `publishTestStage`,
`unpublishTestStage`, `getTestSpatialDraft`, `saveTestSpatialDraft`, `createTestCampaign`,
`createTestArtwork`. All go through the real API (auth, roles, validation, versioning); there
is no test-only data endpoint. Fresh namespace ⇒ fresh id counter ⇒ deterministic ids (first
stage version is v1; the same steps give the same campaign id in any namespace — tested).
The single fixture artist is no longer a problem: each test has its own copy of it.

## 6. Security boundary

- Enabled only when `NODE_ENV !== "production"`, `MOCK_ONLY`, and
  `AII_E2E_MOCK_NAMESPACES=1` (set by the Playwright web server / `npm run dev:e2e`). Otherwise
  the header is ignored and the registry is returned unchanged. `/api/dev/*` is also blocked
  in production by `src/proxy.ts`, and both dev routes 404 in production / non-mock modes.
- A namespace selects data, it never authenticates: sessions live inside it; a session cookie
  from namespace A is unknown in B (401); anonymous 401 / fan 403 / editor 403 unchanged.
- Ids: `^[a-z0-9][a-z0-9-]{0,95}$`; invalid → 400 on dev routes, request error elsewhere,
  never the shared store. Memory bounded (64, 20 min).
- Tests: Vitest `namespace.test.ts` (16) and E2E `test-isolation.spec.ts` (11 × 3 projects):
  cross-namespace stage/draft/artwork/campaign invisibility, private artwork visibility rules,
  scoped reset, no cookies from the dev endpoint, invalid ids.

## 7. Stage independence

Each test publishes what it needs through the factory (as the artist admin in a separate API
client, so the page stays an anonymous fan). Verified: each project alone, viewer tests alone
in chrome-stable + mobile-edge (no edge run), reversed project order with 1 worker, file alone.
"Studio sidebar status" now skips on the phone project ("desktop sidebar", like
stage-configurator); the two-view journeys (Studio editor + fan viewer) are `test.slow()`.

## 8. Builder independence

Serial mode and the edge-only skip are gone; each test signs in and, where it needs an existing
draft, creates it with `seedDraft()` (real builder UI + save API; extra revisions via the
factory). Revision-conflict (409) and dirty-state checks are unchanged; the conflict test
shares its namespace explicitly between the page and a second API client. The desktop editor
journeys skip on the phone project ("desktop editor input; phone layout tested separately");
they now run on edge AND chrome-stable (before: edge only).

## 9. Smoke / Feature / Full

- Smoke (`@smoke`, 13 tests × edge + mobile-edge): home, artist profile, Studio access, scene
  editor, stage publish → fan, artist space, 3D builder, release 3D, campaign, fan creator,
  gallery privacy, audio playback, namespace check.
- Feature tags on top-level describes: `@spatial @builder @audio @stage @studio @scene @fan
  @publish @moderation @public @auth @infra @security`.
- Full: every spec, three projects, 2 workers. Tags are additive; specs run unchanged.

## 10. Playwright configuration

Reporters `dot` + JSON (`test-results/e2e-results.json`) + HTML (never auto-opened); trace
`retain-on-failure`, screenshot `only-on-failure`, video off; retries unchanged (0 local, 2 CI);
web server gets `AII_E2E_MOCK_NAMESPACES=1`; `globalTeardown` added. Workers: Playwright's
default here is 3 (6 cores); with 3D suites that saturated the CPU (97 %) and two stage tests
timed out, so all scripts use `--workers=2` (stage feature then 61/61 passed).

## 11. Benchmarks (same machine, system Edge/Chrome, dev server)

| Scope | Before (main 9297650) | After | Note |
|---|---|---|---|
| Full regression | 774 cases: 662 passed / 112 skipped, 13.6–13.9 min (WS-15, ×2) | see §13 | after runs 31 more cases (the former shared-state skips) |
| Stage files (public-stage + configurator + members), 3 projects, 2 workers | 46 passed / 41 skipped, 2.1 min, CPU avg 78 %, peak RAM 9.0 GB | 61 passed / 26 skipped, 4.3 min, CPU 93 %, peak 12.2 GB | +15 executed tests (workflow in 2 more projects) |
| Builder spec, 3 projects | edge-only serial block | 38 passed / 19 skipped, 1.8 min | |
| Smoke | — (did not exist) | 25 passed / 1 skipped, 1.0 min | |
| Audio feature | 48 passed (WS-15) | 48 passed, 2.0 min | |

Honest reading: isolation did not make the full run faster on this machine — it is CPU-bound
(software WebGL; 90–97 % CPU with 2 workers) and now executes more tests. What improved: no
cross-project waiting (the viewer's 90 s poll), any file/project/order runs alone, and a
1-minute smoke run instead of a 14-minute full run during development.

## 12. Token optimization

Dot reporter (one character per test) instead of one line per test; `npm run
test:e2e:summary` prints totals, per-project counts, flaky, failures (first error line) and
skips by reason; traces/screenshots only for failures; feature scripts run only the affected
area. A full-run console log fell from ~800 lines to a few lines plus failures.

## 13. Regression results

Final source HEAD de2610c (2026-12-18, risk-based policy: one full run, targeted reruns only):

| Check | Result |
|---|---|
| Full mock E2E, 3 projects, 2 workers (once) | 807 tests: 726 passed / 1 failed / 80 skipped, 20.2 min; `[mock-ns]` shared-store accesses 0, rejected headers 0 |
| The failure | edge `public-stage.spec.ts:102` (E): "Layout saved" not shown within the 5 s expect timeout; the button was still "Saving…" (save in flight under ~95 % CPU), no app error |
| Rerun: that test alone | 1/1 passed (22 s) |
| Rerun: directly connected `@stage` area | 61 passed / 0 failed / 26 skipped, 4.1 min |
| Vitest / TypeScript / ESLint | 574 passed / pass / 0 errors, 36 warnings (no source change since) |
| Production build | passes |
| npm audit (at de2610c) | 1 low (minimatch), 1 moderate (semver), 1 critical (vite 7.3.7): lockfile identical to main 9297650 → pre-existing; patched in §16 |

The full-run failure is kept as recorded: the run counts 1 failure. Follow-up investigation:
the page snapshot shows the save request still in flight ("Saving…", button disabled) with no
error message or failed response, while the machine ran two 3D projects at ~95 % CPU. The test
passed alone (22 s) and in the `@stage` area run, and again in the post-patch stage run (§16).
No test, assertion or timeout was changed. Verdict: load-dependent timing, not an app defect;
not repeated further because it did not recur.

Test independence, compared with main (774 tests, 662 passed / 112 skipped, 13.6–13.9 min):
807 tests (+33), 80 skipped (−32): the former shared-state skips now run in every project; the
full run took 20.2 min (more tests, CPU-bound — see §11); every run reported 0 shared-store
accesses and 0 rejected namespace headers.

## 14. Remaining risks

- CPU-bound machine: 3D suites need `--workers=2`; more workers will not help here.
- Requests without the header (a hand-made context with its own headers) are caught only at
  teardown, not per test.
- Invalid namespace on ordinary routes surfaces as a request error (500), not 400.
- Other long-idle API clients in fan-journey (report/hide, end campaign) could hit the same
  keep-alive reset; only the one that failed was changed.
- Firefox/WebKit still not run on this machine.
- Stage save under full-run CPU load can exceed the default 5 s expect timeout (seen once in
  test E; passes alone and in the stage area run). Watch for recurrence before changing it.
- Security: npm audit is clean after §16, but main 9297650 still carries the vulnerable
  versions until this branch (or the lockfile commit alone) is merged. Advisories keep
  arriving: rerun `npm audit` before each integration. Other worktrees (WS-10 and older) were
  not patched.

## 15. Developer commands

| Purpose | Command |
|---|---|
| Dev server for E2E (keep between runs) | `npm run dev:e2e` |
| Smoke (~1 min) | `npm run test:e2e:smoke` |
| One feature area | `npm run test:e2e:spatial` · `:audio` · `:stage` · `:studio` · `:fan` · `:infra` |
| Any tag | `npm run test:e2e:feature -- @moderation` |
| Full regression | `npm run test:e2e:full` |
| Summary of the last run | `npm run test:e2e:summary` |

A plain `npm run dev` server (no namespace switch) is refused by globalSetup with a message:
stop it or use `npm run dev:e2e`.

## 16. Development dependency patch (security gate)

Minimal patch bumps inside the current majors; no `npm audit fix --force`, no `package.json`
change, no major upgrade. Only `version` / `resolved` / `integrity` of six lockfile entries
changed (18 lines); the new versions declare the same dependencies and engines, the 52
platform `libc` fields are intact, and `npm ci` installs the lock unchanged.

| Package (lock path) | Pulled in by | Before | After | Advisory |
|---|---|---|---|---|
| `vite` | `vitest`, `@vitejs/plugin-react` (dev) | 7.3.7 | 7.3.8 | GHSA-p4f5-76q4-ffq7 / CVE-2026-140097, critical: network-exposed dev server RCE (<7.3.8) |
| `semver` (root) | Babel / ESLint plugin chain (dev) | 6.3.1 | 6.3.2 | GHSA-rfgr-cjwv-66j6, moderate: ReDoS in range parsing |
| `…/typescript-estree/node_modules/semver` | typescript-eslint (dev) | 7.8.5 | 7.8.6 | same |
| `…/is-bun-module/node_modules/semver` | eslint-import-resolver-typescript (dev) | 7.8.5 | 7.8.6 | same |
| `…/sharp/node_modules/semver` | `sharp` (Next image; not dev) | 7.8.5 | 7.8.6 | same |
| `…/typescript-estree/node_modules/minimatch` | typescript-eslint (dev) | 11.0.9 | 11.0.10 | GHSA-3924-r96c-gp9w, low |

Exposure before the patch was small: the app is served by Next/Turbopack, not a Vite dev
server; Vite runs only inside Vitest. The patch removes it anyway.

Validation after the patch (targeted; the full 807-test run was not repeated because only test
tooling and lint dependencies changed, and no app source):

| Check | Result |
|---|---|
| npm audit | 0 vulnerabilities |
| Vitest (Vite is its engine, so all of it) | 46 files, 574 passed |
| TypeScript / ESLint | pass / 0 errors, 36 warnings (unchanged) |
| Production build | passes |
| Playwright smoke | 25 passed / 1 skipped, 1.1 min |
| Playwright `@stage` feature | 61 passed / 0 failed / 26 skipped, 4.0 min (includes test E) |

## 17. Risk-based testing policy

Applies to every WS and to main-integration decisions:

1. Decide the impact scope from the changed files and their dependency graph.
2. Run the related unit / contract / feature E2E first.
3. No full E2E for docs-only or simple UI changes.
4. Consider a full regression only when shared runtime, auth, visibility or data contracts change.
5. A main merge does not mechanically require a full E2E.
6. When a full E2E is needed, run it once.
7. After the last source change, judge from the change scope whether earlier passing runs remain valid.
8. On failure, rerun that test and its directly connected regression tests first.
9. Repeat runs only for a real flaky or nondeterministic failure.
10. Keep passing logs in files; print summaries.
11. Never weaken assertions, delete tests or skip without approval to make a run pass.
12. Final reports list what ran, what was skipped, why, and the remaining risks.

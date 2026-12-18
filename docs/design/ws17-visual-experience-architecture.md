# WS-17 — Visual Experience Architecture

"Make Your Sound Visible", made visible: one shared visual vocabulary for the 3D Artist Space
and the 2D Fan Creator, an audio-reactive sculpture in the space, eased camera flights with a
story order, and a generative wave composition fans can shape.

Branch `feat/ws17-visual-experience-architecture`, worktree `AII-ws17`, from `main` `63d9429`
(WS-11…16). Mock data mode only. No Supabase, database, migration, package or WS-10 file
touched. No external asset, no uploaded or network audio.

## 1. The visual problem before WS-17

Measured on `main` (screenshots in [`docs/screenshots/ws17`](../screenshots/ws17)):

- **Artist Space**: a dark room of six primitives (torus knot on a plinth, two discs, a
  portal ring, a prism). Sound (WS-15) changed only emissive brightness and scale offsets, so
  at full level the picture was the same composition, a little brighter
  (`desktop-space-audio-before.png`).
- **No reading order**: the space had no notion of "start here, then releases, then the
  campaign"; the only navigation was free orbit or the object list below the canvas.
- **Camera**: focus moves were an exponential lerp of position and target in a straight line
  — the camera could cut through the scene and had no defined duration.
- **Fan Creator**: two scenes, one colour parameter each. Scene 2 at rest is an empty black
  frame (`desktop-creator-scene2-before.png`). Every fan artwork of a scene looked the same
  apart from one colour.

## 2. Art direction

- Dark gallery, one hero. Light carries hierarchy: the hero (identity sculpture + ribbon) is
  the brightest, releases and campaign recede.
- Sound is shape, not only light. Each band owns one *visually distinct* deformation, so
  bass, mid and treble can be told apart by eye:
  - **bass → form**: the large, slow change of the whole shape;
  - **mid → rhythm**: a wave travelling along the form;
  - **treble → detail**: a fine surface ripple and brighter edges.
- Curated palettes only (ember, tide, aurora, dusk, mono): background plus three inks from
  base to highlight. Fans choose among them; they never type colours into generative scenes.
- Motion respects `prefers-reduced-motion`: no shape deformation and no camera animation,
  only a small brightness response.

## 3. Shared visual contract — `src/lib/visual/contract.ts`

Framework-free (no React, three.js or canvas). The 3D and 2D renderers keep their own data
models; what they share is this vocabulary:

| Export | Purpose |
|---|---|
| `VISUAL_PALETTES`, `paletteOf(id)` | Curated palettes; unknown ids (incl. `__proto__`) fall back to `ember`. |
| `AudioResponseProfile`, `responseProfile()`, `audioResponseSchema` | Per-role weights, clamped to `0..RESPONSE_MAX` (1.5); strict zod object. |
| `roleDrive(levels, profile)` | Band level × weight per role, each `0..1`; non-finite input reads as silence. |
| `follow()`, `followLevels()`, `isResting()` | Frame-rate independent attack/release follower that snaps to exactly 0, so a silent visual is bit-identical to its rest shape (and stops costing frames). |
| `bounded(v, lo, hi, fallback)` | The one number guard used everywhere: never NaN/±Infinity. |

Everything stored is bounded numbers or allow-listed keys; nothing can name code, a URL or an
external asset. `WAVE_FIELD_PALETTES` in `src/types/domain.ts` must equal the contract's palette
ids — a unit test enforces it.

## 4. Sound Ribbon (3D) — `src/lib/spatial/ribbon.ts`, `src/components/spatial/spatial-ribbon.tsx`

New procedural generator `sound-ribbon` (additive to `PROCEDURAL_GENERATORS`; schema stays v1).
A closed band swept along a (p, q) torus-knot curve with a twist; asset params are the existing
bounded number record (`knotP, knotQ, radius, height, width, twist, form, rhythm, detail,
speed`), clamped again by `ribbonShape()`.

- **Allocation**: one `BufferGeometry` + one material per mount. `createRibbonBuffers()`
  allocates once; `writeRibbon()` rewrites positions in place (`DynamicDrawUsage`), allocation
  free. Fixed bounding sphere at the maximum possible extent (no per-frame recompute, culling
  stays correct). Geometry disposed on unmount; the JSX material is disposed by R3F.
- **Idle cost**: positions are rewritten only while sound, the pointer or the glide back to
  rest drives the ribbon; a resting ribbon costs nothing per frame.
- **Quality**: `(pointer: coarse)` devices get 224 × 5 samples instead of 384 × 9 (same shape):
  +1,792 triangles on phones vs +6,144 on desktop.
- **Pointer**: pointer over the canvas → ray against a sphere around the ribbon → local push
  (Gaussian, 0.6 m radius). Feedback only: the ribbon is not selectable and never takes a pick
  (picking stays on the invisible hit spheres of selectable placements). It does not call
  `preventDefault`, so touch orbit / pinch are unaffected. The push is released 1.4 s after
  the pointer stops or immediately when it leaves.
- **Audio**: reads band levels from `SpatialLiveContext`, published once per frame by the
  existing WS-15 `AudioDriver` from the same `AudioFeatureSource` and the same viewer
  strength. No second analysis path, no second `AudioContext`.
- **Diagnostics**: `data-ribbon` on `spatial-state` (drive, measured span/wave/ripple/push,
  resting) for E2E.

Placed in **version 3** of the immersive space (`SPATIAL_SCENE_CINEMATIC_VERSIONS`): same
content, ids, interactions and sound mappings as v2; adds the decorative ribbon around the
identity sculpture, a lower/closer opening shot, re-positioned releases/campaign and
key/rim/fill/top lighting. Versions 1 and 2 are untouched and still served by repositories that
list only them (unit-tested).

## 5. Camera flight and story order — `src/lib/spatial/camera.ts`, `narrative.ts`

- `interpolatePose(a, b, k)`: the target moves in a straight line while the camera orbits
  around the moving target (radius, azimuth along the shorter arc, polar) — a dolly-and-orbit
  instead of a cut through the scene. `k = 1` lands exactly on `b`.
- `easeInOutCubic`; `flightDuration()`: 0.65–1.5 s by travel, quick nudges (arrow keys, zoom
  buttons) 0.22–0.45 s.
- Any direct input (drag, wheel, pinch → OrbitControls `start`) stops a running flight at once
  and forgets the way back.
- `unfocus`: Esc / "Back to overview" flies back to the view the first focus started from
  (chained focus moves keep the original overview).
- Reduced motion: every move is a single step.
- `narrativeOrder()`: identity → releases → campaigns → other selectable objects. `]` / `[`
  step through it; chapter chips (01 Identity / 02 Releases / 03 Campaign) jump to a chapter;
  a focused campaign offers "Create your artwork" (internal route only, regex-checked).

## 6. Fan Creator Wave Composition — `src/lib/engine/renderer/objects/wave-field.ts`

New scene object type `wave_field` (`SceneObjectData` union) with `WaveFieldConfig`:
form (ribbons / rings / lattice), density 4–48, distortion 0–1, direction −90…90°, palette,
speed 0–1, reactivity 0–1, composition (centered / thirds / diagonal). Validated by
`WaveFieldConfigZod` (strict object, enums, bounds).

- `wavePaths()` is pure and deterministic for (config, size, levels, time) → PNG export at a
  capture time is reproducible. `drawWaveField()` only strokes what it returns.
- Bands use the shared contract roles (reactivity scales the shared profile).
- Fan parameters reach the config only through `withWaveFieldParam()`: allow-listed keys,
  numbers clamped, selects must be one of the options; anything else leaves the config
  unchanged.
- **Versioning**: the Moonwave experience gets version **2.0.0** (`expv_002`, current) with
  the third scene and eight new controls. Version **1.0.0** now freezes its three original
  parameters explicitly (before, it fell back to the experience's live list, which now holds
  the new controls). Artworks saved on 1.0.0 keep opening on 1.0.0; wave values are refused
  there (unit-tested).

### Fix made while finalising: playback stopped by the parameter debounce

The creator's 300 ms parameter debounce called `runtime.reset()` when the `isPlaying` value
*captured when the timer was armed* was false. After mount and after a scene switch that value
is stale (playback starts in the same commit), so the freshly started scene stopped ~300 ms
later. On `main` this already stopped Scene 1 after load (probe: "Play" shown 2 s after load);
WS-17's `currentSceneIdx` dependency (needed so a pending update cannot overwrite a just-loaded
scene) made every scene switch stop too, which failed the WS-17 E2E on edge/chrome-stable.
Fix: the timer reads the runtime's live status (`getSnapshot().status !== "playing"`). Probe
after the fix: playing after load and after every switch; paused edits still render a preview
frame (E2E "options change the picture…").

## 7. Spatial schema compatibility

- Schema version stays 1. `sound-ribbon` is an added enum value; its params use the existing
  bounded `params` record (`/^[a-zA-Z]{1,24}$/` keys, −1000…1000) — nothing new to parse.
- v3 keeps every v2 placement id, interaction and audio mapping; the ribbon is appended last
  (existing order unchanged) with no interactions → `selectable: false`, not in the object
  list, never in `narrativeOrder`.
- Material overrides (WS-14) are untouched; the ribbon resolves its material through the same
  resolver (`brand:primary` emissive).
- Fixtures stay frozen and unmodified by repositories (unit-tested).
- Builder (WS-13) now edits v3: 7 placements instead of 6 (two count assertions in
  `builder-3d.spec.ts` updated accordingly — counts follow the published data, behaviour
  checks unchanged).

## 8. Audio engine integration

WS-15's engine, analysis, single `AudioContext`, throttled FFT and `window.__aiiAudio` dev hook
are reused as they are; `src/lib/audio` is not changed by WS-17. `AudioDriver` additionally
publishes `{bass, mid, treble}` × viewer strength into `SpatialLiveContext.levels` (mutable,
read in `useFrame`, never through React state). A scene with a `sound-ribbon` counts as
sound-reactive even without placement mappings.

## 9. Before / After (real screenshots)

Same viewport (desktop 1440 × 900; phone 412 × 915 @ 2.625, touch), same route, camera from
the scene's opening pose, same injected sound (all bands 1.0 through the WS-15 dev hook),
system Edge. `before` = `main` 63d9429 (worktree AII-ws16), `after` = this branch.

| # | State | Before | After |
|---|---|---|---|
| 1 | Artist Space opening | `desktop-space-initial-before.png` | `desktop-space-initial-after.png` |
| 2 | Ribbon at rest | — (no ribbon) | `desktop-space-initial-after.png` |
| 3 | Sound, all bands | `desktop-space-audio-before.png` | `desktop-space-audio-after.png`, `mobile-space-audio-after.png` |
| 4 | Focus on identity | `desktop-space-focus-before.png` | `desktop-space-focus-after.png` |
| 5 | Fan Creator Scene 1 | `desktop-creator-scene1-before.png` | `desktop-creator-scene1-after.png` |
| 6 | Wave Composition | `desktop-creator-scene2-before.png` (best existing scene) | `desktop-creator-wave-after.png`, `-variant1..3-after.png`, `mobile-creator-wave-after.png` |
| 7 | Phone | `mobile-space-page-before.png` | `mobile-space-page-after.png` |

Assessment (honest, per criterion):

| Criterion | Change | Verdict |
|---|---|---|
| Sculptural complexity / precision | A real new procedural form (twisted knot band, 3,456 / 1,120 vertices) encircling the hero; edges shaded by vertex colour. The other five objects are the same primitives as before. | Improved for the hero only |
| Spatial composition | Lower/closer opening shot, ribbon makes the centre read as one hero group. Release/campaign repositioning and the new key/rim/fill lighting are **barely visible** in the screenshots — the room still reads as "primitives on a dark floor". | Minor |
| Visual hierarchy | Hero group clearly dominant; chapter chips add an explicit order. | Improved |
| Camera movement | Eased dolly-and-orbit flights with in-between poses and a return to the overview (E2E-measured), instead of an unbounded lerp. | Improved |
| Audio expressiveness | Before: same picture, brighter. After: the ribbon visibly swells, carries travelling waves and ripples (`desktop-space-audio-after.png`); bands are separable (E2E-measured). | Clearly improved |
| Fan output variety | Before: one colour per scene. After: 3 forms × 5 palettes × 3 compositions × 5 continuous controls; the three variants are visibly different works. | Clearly improved |
| Mobile legibility | Chips and lighter ribbon fit; the canvas still has a large empty upper half on phones (unchanged framing). | Unchanged / minor |
| Interaction naturalness | Flights interruptible by direct input, pointer push on the ribbon, keyboard story order. | Improved |

**Not done, not claimed**: no post-processing (bloom, DOF), no new GLB sculptures, no
environment map, no shadows; the "cinematic composition" of v3 is a weak effect on screen. I
did not tune it further in this pass: every tweak to v3 positions/lights changes the published
data that the spatial E2E reads, and needs its own visual iteration (follow-up 15).

## 10. Performance (changed rendering only)

System Edge, this PC, dev server (`next start` refuses MOCK_ONLY, so production-mode numbers
cannot be taken in mock mode). Renderer counters from `spatial-state[data-stats]`, frame
times from `requestAnimationFrame` over 3 s.

| Measure | Before desktop | After desktop | Before phone | After phone |
|---|---|---|---|---|
| Space idle fps (rAF mean / p95 ms) | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.7 / 16.8) |
| Space with sound, all bands | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.7 / 16.8) |
| Draw calls | 34 | 35 | 34 | 35 |
| Triangles | 16,620 | 22,764 | 16,620 | 18,412 (low quality) |
| Programs | 6 | 7 | 6 | 7 |
| Frames drawn in 3 s, reduced motion, idle | 0 | 0 | 0 | 0 |
| Geometries after 3 leave/return cycles | 33, 33, 33 | 30, 30, 30 | 33, 33, 33 | 12, 12, 12 |
| Fan Creator Scene 1 fps (mean / p95 ms) | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.6 / 16.8) | 60 (16.7 / 16.8) |
| Wave Composition fps | — | 60 (16.6 / 16.8) | — | 60 (16.6 / 16.8) |

Reading: no measurable frame-time cost on this machine at vsync (60 Hz cap); +1 draw call,
+1 program; idle rendering stays at zero frames under reduced motion; geometry counts are flat
across remounts (no leak). The absolute geometry count after remount differs from the first
mount on both versions (lazily created helper geometries) — only the flatness is meaningful.
Not measured: CPU-throttled devices, real phones, production build GPU timings.

## 11. Targeted test results

Unit (Vitest), WS-17 files: `visual/contract` (7, incl. the added schema-boundary rejection
test), `spatial/ribbon` (8), `spatial/camera-flight` (6), `engine/wave-field` (10) — **31/31
pass**. Final full Vitest on the final tree: **605/605 pass, 50 files**.

E2E `visual-ws17.spec.ts` — 11 tests × edge / chrome-stable / mobile-edge (system browsers):

| Requirement | Test | Kind |
|---|---|---|
| Ribbon really drawn, sound changes the picture | "REAL RENDER: sound visibly changes the drawn picture far more than the idle spin does" | GPU pixels vs idle drift |
| Bands distinct, return to rest | "bass shapes the form, mid sends a wave, treble adds ripple…" | diagnostics |
| Pointer response | "the pointer pushes the band locally and lets go when it leaves" | diagnostics |
| Reduced motion | "under reduced motion sound does not deform the ribbon" | diagnostics |
| Camera flight | "a focus move is an eased flight with in-between poses, and Esc flies back…" | per-frame camera poses |
| Keyboard navigation | "] and [ walk the story in order, Esc flies back to the overview" | state |
| Wave Composition, Undo / Redo, export | "options change the picture, undo restores it, and PNG export works" | canvas pixels |
| PNG determinism | "PNG export is reproducible for the same composition and changes with it" | byte compare |
| Draft restore | "a wave composition draft is restored after a reload" | localStorage + reload |
| Scene switch + playback | "a scene switch right after load shows that scene…" (now also asserts it keeps playing) | canvas pixels |
| Version 1.0.0 controls | "scene 1 still offers only the original controls" | DOM |

The first run (5 original tests + 6 added) failed 2/33: the Undo/Export test on edge and
chrome-stable — the playback bug in section 6. After the fix, the related subset below ran
the file again: **33/33 pass**.

Related subset, once, because WS-17 changes published mock data that other spatial and fan
specs read (v3 space, experience 2.0.0, Fan Creator playback): `--grep "@spatial|@audio|@fan"`,
3 projects, 2 workers — 411 tests: **380 passed, 3 failed, 28 skipped** (project-conditional
skips of existing specs), 13.4 min. The 3 failures were one test,
`ws11-frontend.spec.ts` "on a phone the preview stays usable above the controls", which located
the play control by the label "Play" — the label it only had because of the playback bug. The
locator now matches the control in either state (`/^(Play|Pause)$/`); every position
assertion is unchanged. Rerun of that test: **3/3 pass**. The full E2E suite was not run.

TypeScript `tsc --noEmit` pass; ESLint on changed files 0 errors, 4 warnings (the same 4
React Compiler warnings `fan-creator-client.tsx` has on `main`); `next build` pass.

## 12. Not verified

- Real phones / tablets and touch hardware (only Chromium mobile emulation).
- Firefox / WebKit (no browsers installable on this network; see WS-12 notes).
- Production-mode rendering (MOCK_ONLY refused by `next start`).
- Real audio playback through speakers (E2E injects features through the WS-15 dev hook; the
  Web Audio path itself is covered by WS-15 tests).
- The full E2E suite (not run by policy; the related `@spatial`, `@audio`, `@fan` subset was).
- Supabase data mode (no WS-17 adapter changes; the new scene and experience version exist
  in mock fixtures only).

## 13. Existing Vitest timeout

`src/lib/audio/__tests__/signals.test.ts` › "are deterministic, exactly one loop long and
peak-normalised to 0.8" timed out (5 s) once in a full Vitest run; alone it passes 3/3
(~6.5 s file time, the case renders every generated signal). WS-17 does not change
`src/lib/audio` (`git diff --stat -- src/lib/audio` is empty). The likely cause is CPU
contention in the parallel full run, but that is **not confirmed**; the test was not skipped
and its timeout was not raised. The final full Vitest run on the final tree passed 605/605
including this case — one passing run does not prove the flake is gone.

## 14. Technical debt

1. `wavePaths()` allocates one `Float32Array` per line per frame (≤ 48 × 120 points); fine at
   60 fps here, a pooled buffer would remove GC pressure on low-end phones.
2. `computeVertexNormals()` runs every driven ribbon frame (3,456 vertices desktop); could be
   replaced by analytic normals from the stored frame.
3. `WAVE_FIELD_PALETTES` duplicates the contract's palette ids (kept equal by a test).
4. Supabase adapters do not yet carry the new scene/version (mock only).
5. The pre-existing playback stop after load is fixed, but `isPlaying` remains React state
   mirrored from runtime events; other stale closures may exist in that component.

## 15. Follow-up directions

1. Visual pass on the v3 composition with screenshot iteration: stronger rim/key contrast,
   depth fog tuned to separate planes, release objects that are more than discs.
2. Post-processing (selective bloom on emissive edges) behind a quality tier.
3. Wave field → 3D: the same `wave_field` config rendered as a 3D surface in the space.
4. Fan artworks shown in the space (curated wall) using the shared palettes.
5. Analytic ribbon normals + pooled 2D buffers (debt 1–2).
6. Real-device performance pass (mid-range Android, iPhone) with CPU throttling.

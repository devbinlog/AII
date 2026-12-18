# WS-18 — Cinematic Spatial Experience

The Artist Space as a dark, lit stage. The hero sits in a pool of light with a brand-coloured
rim. Releases read as record sleeves and the campaign as a gate you walk through. On a phone
the content now fills the frame instead of a thin band in the middle.

Branch `feat/ws18-cinematic-spatial-experience`, worktree `AII-ws18`, from `main` `c95d438`
(WS-11…17). Mock data mode only. No Supabase, database, migration, auth, package or WS-10 file
was touched. No external GLB, HDRI, texture, font or script was added, and no postprocessing
library was installed. Every new surface is procedural or a canvas texture drawn at runtime.

## 1. Audit: why the space looked plain

The audit looked at the published v3 space at 1440×900 and at 390×844 (emulated phone), then
read the code behind each problem.

| Area | Finding | Cause in code |
| --- | --- | --- |
| Geometry | Releases are flat discs and the campaign is a ring portal: three of five objects are circles | `release-disc`, `portal` generators |
| Layout | Objects sit on one ring at similar height and size, so the hero does not dominate | v3 placements |
| Camera | **Phone: content sits in a band at y 233–292 of a 523 px canvas; the top half is empty** | `fitToAspect` backs off by `1.35 / aspect` (≈1.8× at 0.75) and never moves the target |
| Material | Metal and roughness have nothing to reflect, so every surface reads as flat colour | no environment map in the scene |
| Lighting | Even, frontal light with no key/rim/fill separation | v3 light rig |
| Render order | No problem found (transparent membrane and ribbon sort correctly) | — |
| UI composition | Chips at top-left and hint at bottom are fine on desktop. On the phone the chips sit over empty space | follows from the camera problem |
| Responsive | The canvas is `62vh` on every viewport, which is tall and narrow on a phone | `immersive-3d-space.tsx` |

## 2. Art direction

- **Dark cinematic:** near-black room (`#05060a`), fog from 10 to 26 m, a satin stage floor with
  a radial pool of light under the hero, and contact shadows baked once.
- **Kinetic sculpture:** the hero (identity knot plus sound ribbon) is the brightest and largest
  object on the stage. Everything else is darker and smaller, grouped by kind: releases on the
  left, the campaign on the right, the prism set back.
- **Audio-reactive identity:** sound drives forms, not the room. Only the rim light breathes
  with loudness (see §8).
- **Artist-generic:** the stage takes every colour from `brand:primary` and `brand:accent`. A
  test swaps the palette and checks that the reflection tint and the rim light follow, with no
  code change.

## 3. Hero sculpture: approach C (identity + ribbon)

Of the three options (A: refine the ribbon only, B: a new curve composite, C: identity + ribbon
combined), **C** was chosen. The identity knot and the WS-17 ribbon share one centre
`[0, 2.45, -1.6]` at scales 1.2 and 1.3 (v3: 1.05, ribbon apart). The hero stands on the
pedestal at the focal point of the key, top and rim lights. The studio reflections (§5) give
the knot's metal (`metalness 0.55`, unchanged asset) real highlights.

A per-placement override that made the knot polished metal (`emissive 0.1, metal 0.85`) looked
better on screen. It was **removed** because the builder E2E duplicates the identity in this
scene and asserts that a fresh override starts from the asset colour. The fixture assumption
belongs to that test, so the scene was changed instead of the assertion. Hero scale 1.35 was
reduced to 1.2 for the same reason: the duplicate placed +0.8 m away covered the original in
the builder's colour sample.

## 4. Content objects: new silhouettes, no scene forced to use them

Two procedural generators were added to the allow-list (`PROCEDURAL_GENERATORS`):

- **`release-sleeve`** (`arcs` 2–9, `slide` 0–1): a square sleeve with a canvas-drawn cover
  (concentric brand arcs, self-lit through `emissiveMap`), and a black record with groove rings
  and a thin lit edge. On hover or selection the record slides out further and spins. It
  invalidates only while moving.
- **`campaign-gate`** (`steps` 3–7): dark metal pillars and a half-torus arch, an emissive inner
  edge line, a faint membrane, a threshold and path tiles toward the viewer. A pulse travels
  along the path to the gate while the gate is hovered or selected.

Only the **v4 space** uses them. Release and campaign pages, v1–v3 and every other scene keep
`release-disc` and `portal`. The builder lists the two new assets like any other.

## 5. Lighting and reflections (no new library)

- **`environment.reflections`** (new, optional): drei `<Environment>` with **children and no
  files**, so there is no network fetch. It holds four `<Lightformer>` panels: a warm key above
  the front, a white strip on the right, a cool fill on the left, and a ring tinted with the
  palette behind the stage. It renders **once** (`frames={1}`) at 128 px (64 px on the low
  tier), and drei disposes the FBO on unmount.
- **`environment.floor: "stage"`** (new enum value): a satin disc (r 18 m), a radial pool
  CanvasTexture (256 px, disposed on unmount) and drei `ContactShadows` baked once
  (`frames={1}`, 512 px; 256 px on the low tier).
- **Light rig (v4):** warm key spot, white top spot, a cool weak fill, two neutral side washes
  for the releases, and a brand-coloured **rim point light** behind the hero. The rim was first
  a spot light, but spot lights in this runtime aim at the origin and it washed the floor red,
  so it became a point light.
- **Bloom:** not used. There is no postprocessing package in the project, and installing one
  was out of scope. Glow comes from `toneMapped={false}` edge lines and emissive surfaces only.

## 6. Camera and composition

`framePose` (`src/lib/spatial/camera.ts`) replaces `fitToAspect` in the canvas `home()`:

- **Aspect ≥ 1.35 or no items:** identical to `fitToAspect`, so desktop framing is unchanged
  (unit-tested equal).
- **Portrait:** the camera rises by up to 0.4 rad. The distance is the closest that keeps
  every selectable object's centre in view; edge objects may be cropped up to 30 % of their
  radius. It starts at 85 % of the authored distance and never goes beyond the old back-off or
  `maxDistance`. The target is then shifted along the camera's up axis so the content block is
  centred slightly below the middle (the chips sit above it). The shift is kept only if
  everything still fits.
- The canvas is now `h-[min(62vh,112vw)]`. On desktop it is still 62vh. On a 390 px phone it is
  437 px instead of 523 px, so the frame is less tall and narrow (aspect 0.89 instead of 0.75).

`home()` depends on `scene.camera` and `scene.placements`. Both come from the same resolved
scene, which is a server prop on public pages and a `useMemo` in the builder preview, so they
change only when the scene does. A ref-based variant tried during the investigation made no
difference and was reverted. The camera-restore failure is explained in §12.

One scene data set serves every viewport. There is no separate mobile scene.

## 7. Mobile framing (emulated 390×844 @3, touch, mobile-edge)

| | Before (v3, main) | After (v4) |
| --- | --- | --- |
| Canvas | 390×523 | 390×437 |
| Camera distance | 16.5 m (back-off) | 12.9 m |
| Content vertical spread (object centres) | y 233–292 (11 % of height) | y 145–286 (32 %) |
| Hero on screen | small, in the middle band | fills the centre third |

These numbers come from emulation. **No real phone was used.**

## 8. Audio integration

The bands follow the brief, and the mappings stay data (WS-15 schema; v4 copies v3's mappings
unchanged, unit-tested):

- **Bass → large form:** hero `OBJECT_SCALE`.
- **Mid → flowing curve:** WS-17 ribbon form and rhythm, plus release `OBJECT_ROTATION_OFFSET`.
- **Treble → fine surface:** hero and prism `MATERIAL_EMISSIVE_INTENSITY`, plus the ribbon detail.
- **RMS → limited space light:** the scene lighting mapping now applies **only to lights
  marked `audioReactive: true`**. In v4 that is the rim light only. Scenes that mark no light
  keep WS-15 behaviour (all lights react), so v1–v3 are unchanged (unit-tested both ways).

Evidence: `desktop-audio-after.png` and `mobile-audio-after.png` (injected bass 1, mid 0.8,
treble 0.8, RMS 0.8 through the WS-15 dev hook). The existing real-render audio E2E tests
(`audio-reactive-3d`, `visual-ws17`) pass on all three projects.

## 9. Before / After

Screenshots are in `docs/screenshots/ws18/` (`*-before.png` from `main` `c95d438`, `*-after.png`
from this branch, same script, same viewport, mock data):

| Comparison | Files |
| --- | --- |
| Desktop initial | `desktop-initial-{before,after}.png` |
| Hero close-up | `desktop-focus-hero-*`, `mobile-focus-hero-*` |
| Release focus | `desktop-focus-release-*` |
| Campaign focus | `desktop-focus-campaign-*` |
| Audio state | `desktop-audio-*`, `mobile-audio-*` |
| Mobile initial | `mobile-initial-*` |
| Mobile object focus | `mobile-focus-hero-*` |

What changed on screen: the floor became a lit stage with a pool and contact shadows; the
three circles (two discs and a ring) became two sleeves and a gate; the hero sits higher and
larger; the phone frame is filled.

Camera flight and audio reaction are animations, and still screenshots do not prove their
quality. They are covered by the WS-17 E2E metrics (flight midpoint differs from both ends;
drift and reaction measured in rendered pixels). Their smoothness was not judged by eye
frame by frame.

## 10. Performance

Same script, Edge, dev server, mock data. Desktop 1440×900 dpr 1; phone emulated 390×844 dpr 2.

| Metric | Before desktop | After desktop | Before phone | After phone |
| --- | --- | --- | --- | --- |
| FPS (rAF) / mean / p95 frame | 60 / 16.6 / 16.8 ms | 60 / 16.7 / 16.8 ms | 60 / 16.6 / 16.8 | 60 / 16.7 / 16.8 |
| Draw calls | 35 | 55 | 35 | 55 |
| Triangles | 22,764 | 26,548 | 18,412 | 22,196 |
| Geometries / textures / programs | 34 / 1 / 7 | 58 / 9 / 18 | 34 / 1 / 7 | 58 / 9 / 18 |
| JS heap | 33 MB | 44 MB | 33 MB | 44 MB |
| WebGL contexts | 1 | 1 | 1 | 1 |
| Reduced-motion idle frames (3 s) | 0 | 0 | 0 | 0 |
| Remount ×3 (geo/tex/prog) | stable 35/1/7 | stable 59/9/18 | stable | stable |

The extra programs come from shadow and depth materials and the environment's cube camera.
Both bakes run once, so they add nothing per frame. Remounts stay flat, so nothing leaks.
**Quality tiers:** desktop "high" (128 px env, 512 px shadows, dpr up to 2), touch "low"
(64 px env, 256 px shadows; ribbon low tier from WS-17), reduced motion (no idle loop:
0 frames in 3 s). The FPS figures come from a desktop GPU. A real mid-range phone was not
measured.

## 11. Schema compatibility

All changes are additive and optional:

- `environment.floor` gains `"stage"`;
- `environment.reflections` is `{ intensity 0–2, tint colorRef }`, strict, with no URL field;
- `lights[].audioReactive?: boolean`;
- two generators are added to the allow-list.

v4 is a **new published version** made with `structuredClone` of v3. v1–v3 are untouched and
still validate. v4 keeps every placement id, interaction id, content binding and audio mapping
of v3 (unit-tested). The repository serves v4 as the newest, and a test pins `upToV3` to
version 3.

## 12. Tests (risk-based)

**Unit (Vitest).**
- `src/lib/spatial`: 152 passed. Of these, 11 are new in `stage.test.ts` (framing, schema
  bounds, generators, v4 compatibility, palette independence). Two version-pinning assertions
  were updated from v3 to v4, and checks that v1–v3 are still served were added.
- Full Vitest, run once on the final tree: **615 passed, 1 failed**. The failure is
  `src/lib/audio/__tests__/signals.test.ts` › "are deterministic, exactly one loop long and
  peak-normalised to 0.8". This is the case recorded in WS-17 §13 as an intermittent timeout.
  WS-18 changes nothing under `src/lib/audio`. The test was not rerun, skipped or given a
  longer timeout, and the error type in this run was not re-inspected.

**TypeScript, ESLint, build.** `tsc --noEmit` is clean. ESLint on `src/components/spatial`
and `src/lib/spatial` is clean. `next build` exited 0.

**E2E `@spatial`.** Covers builder-3d, spatial-3d (including the WebGL fallback),
cross-page-3d, audio-reactive-3d and visual-ws17, on edge, chrome-stable and mobile-edge.

- First run: 5 failures.
  - Builder override ×2: caused by the v4 hero override; the override was removed (§3).
  - Mobile Back-restore: after a dependency change (§6) it passed alone. It is not resolved;
    see below.
  - Campaign CTA (edge) and mobile release-audio brightness: both passed on a rerun without a
    code change. They coincided with a hot reload I triggered during the run, so they are
    recorded as unconfirmed flakes, not as fixed.
- **Final run before the camera fix: 185 passed, 1 failed, 24 skipped** (skips are existing
  project-specific skips).

**Camera restore after Back (mobile-edge): failure and fix.**
`cross-page-3d.spec.ts:225` › "Profile → Release → Campaign → Space by links; Back restores
camera and selection; Forward works". In the final run it failed with an azimuth difference of
0.2375 rad (tolerance 0.02).

Reproduction conditions before the fix:
- Alone, and with the whole `cross-page-3d` spec: PASS.
- After `spatial-3d` or `builder-3d` in the same mobile-edge run: FAIL, the same value every
  time.
- After `audio-reactive-3d` or `visual-ws17`: PASS.
- `main` with `spatial-3d` + `cross-page-3d`: PASS (one warm run).

Mechanism, from code and logs:
1. The camera diagnostic (`data-camera`) is written only inside `useFrame` (`Probe`), that is,
   only when a frame is rendered.
2. On the phone, clicking the "Moonwave EP" list button scrolls the canvas off-screen
   (logged: top −631 px). The IntersectionObserver in `spatial-viewport.tsx` then pauses the
   canvas (`frameloop "never"`, `data-paused="true"`).
3. Under reduced motion the focus command sets the camera and stores it at once
   (sessionStorage held the focus pose), but `invalidate()` renders nothing while paused.
4. Whether the focus frame renders before the pause lands depends on timing. In one logged run
   the diagnostic still showed the rotate pose (azimuth 0.3927) while the session held the
   focus pose (azimuth 0.6302 with the clamped target). The difference, 0.2375 rad, is exactly
   the failure value.
5. After Back, the stored focus pose is restored and rendered, so the test compares a
   correctly restored pose with a stale "before" reading.

**What restored the camera was correct throughout.** The failure came from a stale diagnostic
on a paused canvas. Why WS-18's run order makes the race go this way (on `main` it did not, in
one run) is **not confirmed**. The WS-18 code paths involved (restore, `home()`, the focus
command, `spatial-viewport`) are unchanged apart from `home()`, which is not used when a pose
is stored.

**Fix** (`spatial-canvas.tsx`, `CameraRig`): after an instant (reduced-motion) camera move,
the camera diagnostic is also written directly, from the pose actually set after the pan clamp.
A paused canvas therefore reports the real camera. No assertion, tolerance, timeout, wait or
skip was changed.

Validation after the fix:
- the test alone: PASS;
- `spatial-3d` + `cross-page-3d` on mobile-edge: 28/28;
- `builder-3d` + `cross-page-3d` on mobile-edge: 13/13;
- camera unit tests (camera-flight, glb-and-camera, stage): 26/26;
- `tsc`, ESLint and `next build` all clean.

The full `@spatial` suite was not rerun after the fix.

No assertion was removed or weakened, and no test was skipped.

## 13. Not verified / risks / technical debt

- **Camera restore after Back on mobile-edge (§12):** fixed and validated on the failing
  combinations. The full `@spatial` suite was not rerun afterwards. Why the run order affected
  the timing is not confirmed.
- **Real devices:** none. Every "mobile" number is emulation.
- **Bloom and real postprocessing:** not available without a new package.
- **Spot lights:** they aim at the origin (no `target` in the schema), so a rim spot is
  impossible today. A light `target` field would fix this.
- **Programs:** 7 → 18 per scene. This is acceptable on desktop but should be measured on a
  real low-end phone.
- **Hero material:** the polished-metal look needs an asset version (e.g. an identity asset v2)
  instead of a placement override, because the builder test owns the override assumption.

## 14. WS-19 proposal

1. Add `target` to spot lights (additive schema) and move the rim back to a real spot.
2. Identity asset v2 with a stage material, selectable per scene, so v4's hero can be polished
   metal without touching the builder contract.
3. Measure the space on real mid-range Android and iOS devices; tune dpr, shadow and env
   resolution per tier from those numbers.
4. A small, audited postprocessing step (bloom limited to the ribbon and edge lines), only
   after an explicit package decision.
5. Let the builder edit `floor`, `reflections` and `audioReactive` per light, so artists can
   light their own stage.

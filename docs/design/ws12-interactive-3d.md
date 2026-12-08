# WS-12 — Interactive 3D experience system

Branch `feat/ws12-interactive-3d-experience`, worktree `AII-ws12`, based on the WS-11
head `030347d` (WS-11 is **not** on `main` yet: local and remote `main` are still
`57d1e37`). Merging WS-12 therefore also brings WS-11 along; merge WS-11 first.

Scope: an additive, read-only 3D layer for fans. No API, repository-registry, schema,
Supabase, auth/RLS or Stage-editor change. No new dependency (three 0.187, R3F 9.8,
drei 10.7, zod 4 were already installed). No DB migration.

## 1. Architecture

```
src/lib/spatial/            framework-free core (no React, no three.js)
  types.ts                  Asset3D · Scene3D · Placement3D · Interaction3D
  schema.ts                 strict zod schemas + reference validation
  resolve.ts                Scene + Assets + public content → ResolvedScene (pure)
  glb.ts                    structural GLB inspector (pure, over bytes)
  assets-registry.ts        trusted glTF registry: key → pinned path / SHA-256 / limits
  camera.ts                 orbit / dolly / pan clamp / focus / aspect fit (pure)
  fixtures.ts               mock scenes + assets (Freefallers)
  repository.ts             SpatialRepository seam (fixture impl, deep-frozen reads)
  server.ts                 loadResolvedScene() for server components
src/components/three/
  webgl-support.tsx         WebGL probe, CanvasBoundary, reduced-motion hook (shared with Stage viewer)
src/components/spatial/     shared viewer runtime
  spatial-viewport.tsx      DOM shell: capability check, lazy mount, pause, loading, errors, a11y, diagnostics
  spatial-canvas.tsx        the one R3F canvas: lights, floor, objects, OrbitControls, camera rig
  spatial-objects.tsx       procedural generators + trusted-GLB object
  gltf-loader.ts            fetch → integrity → inspect → GLTFLoader.parse, cached per key
  use-spatial-controller.ts selection/hover state + allow-listed action dispatcher + keyboard
  spatial-session.ts        per-tab continuity (idle spin per asset, camera pose per scene)
  embedded-3d-object.tsx    profile surface
  immersive-3d-space.tsx    space surface
src/app/artists/[slug]/page.tsx        + optional "Identity Object" section
src/app/artists/[slug]/space/page.tsx  new route
```

Data flow: server component → `loadResolvedScene()` (repository → validate → resolve
against **public** releases/campaigns) → serialisable `ResolvedScene` prop → client
surface → `SpatialViewport` → dynamically imported `SpatialCanvas`. The client never
sees stored scene data, unresolved ids or URLs from data.

### Existing 3D audit (what was found)

| Area | Where | Finding |
|---|---|---|
| Stage editor / viewer | `components/stage/stage-canvas.tsx` (`mode: "edit" \| "view"`), `stage-viewer.tsx`, `stage-configurator.tsx` | One R3F canvas for the band stage; editing = custom ground-plane drag (no TransformControls), `OrbitControls` + `CAMERA_VIEWS` presets, `frameloop` always. Domain is a fixed stage (`StageItem`, `StageLayout`, footprints, member roles). |
| Stage core | `lib/stage/*` (`Vec3`, camera limits, `history.ts` undo/redo, `serialize.ts`) | Pure, well-tested; undo/redo is a generic reducer. |
| Creative Engine | `lib/engine/*` (`renderer/canvas2d.ts`, `runtime/scene-runtime.ts`) | **2D Canvas**, not three.js. `SceneSchema` / `ExperienceVersion.snapshot.sceneSchemas` are frozen 2D scenes. |
| Published snapshots | `types/domain.ts` `ExperienceVersion`, stage publication | Immutable snapshots; WS-12 does not write into either. |
| GLB / assets | — | None existed. |

**Q1 reusable:** `Vec3` (`lib/stage`), the WebGL probe and `CanvasBoundary` (moved out of
`stage-viewer.tsx` into `components/three/webgl-support.tsx`, Stage viewer now imports
them; behaviour unchanged), the `ControlsLike` / OrbitControls pattern, reduced-motion
handling. `StageCanvas` itself is **not** reused: its props, footprints and drag logic
are stage-specific.

**Q2 must not share:** editor tooling (drag, snapping, undo/redo history, draft saving,
dirty/leave guards, publishing) stays in Stage/Studio. Viewer-only concerns (public
content resolution, fan actions like OPEN_RELEASE, page-scroll gesture policy) stay in
spatial. Stage layouts are owned by the stage publication; spatial scenes by their own
repository.

**Q3 Experience runtime:** the Experience runtime renders 2D `SceneSchema` on Canvas2D
with fan-editable parameters; there is no three.js path to merge. Integration is at the
page level (links between surfaces), not the runtime. A later "3D scene inside an
experience" would add a scene kind that references a `Scene3D` id/version — not merge
the engines.

**Q4 separation:** see section 3 — Asset (what), Placement (where, in one scene),
Interaction (what a fan action does), Scene (context). Content bindings are references
resolved at render time.

**Q5 snapshots:** spatial data lives in its own store with its own `version`; nothing is
added to `ExperienceVersion` or the stage publication. Repository reads return
deep-frozen clones (unit-tested), and a published scene is replaced by a new version,
never edited.

**Q6 reuse:** yes — `ast3d_ff_identity` is placed by both `scn3d_ff_profile` and
`scn3d_ff_space` with different camera, lights, scale and idle speed (section 6).

**Q7/Q8 persistent canvas:** see section 7. Short answer: not without a shared layout
and a portal/`View` architecture; implemented here as a state-continuity prototype.

## 2. Shared 3D runtime

- **Canvas management:** one `<Canvas>` per viewport, mounted only when WebGL is
  available and (embedded) when scrolled within 200 px. Unmount disposes the renderer;
  R3F disposes geometries/materials it created.
- **Rendering strategy:** `frameloop="always"` while visible **and** an object has idle
  motion **and** reduced motion is off; `"demand"` otherwise (input, camera moves and
  one-shot animations call `invalidate()`); `"never"` while offscreen
  (IntersectionObserver) or the tab is hidden. Demand alone was not enough because the
  idle spin/float/pulse animate continuously.
- **DPR:** `dpr=[1, maxDpr]` (embedded 1.5, immersive 2); drei `PerformanceMonitor`
  drops to 1 on decline.
- **Camera:** OrbitControls for pointer/touch; `camera.ts` pure functions for keyboard,
  buttons, focus and reset; pan target clamped to `panRadius`; narrow viewports back the
  camera off (`fitToAspect`).
- **Interaction registry:** `use-spatial-controller.ts` executes only the six resolved
  action kinds; `OPEN_*` additionally checks the href against
  `^/(releases|campaigns|artists)/[A-Za-z0-9_%-]+$` before `router.push`.
- **Picking:** invisible bounding-sphere hit meshes (only for selectable placements);
  drags (`delta > 6px`) are not picks; first pick = select, second = activate.
- **Errors:** WebGL missing → static fallback; render error → `CanvasBoundary` with
  "Retry 3D view"; `webglcontextlost` → same retry view; GLB failure → procedural
  fallback + notice.
- **Editor vs viewer:** the runtime is viewer-only by design; there is no editing code.
- **Diagnostics:** a hidden `<output data-testid="spatial-state">` receives frames,
  camera pose, projected object positions and renderer counters via direct dataset
  writes (no React state per frame). Used by E2E and the perf probe.

## 3. Asset / Scene / Placement / Interaction model

Defined in `src/lib/spatial/types.ts`, validated by `schema.ts`
(`SPATIAL_SCHEMA_VERSION = 1`, unknown versions rejected).

- **Asset3D** `{assetId, artistId, assetType, name, source, material, bounds.radius, metadata?, version}`.
  `source` is either `procedural` (one of five built-in generators + numeric params) or
  `gltf` (a registry **key** + a procedural fallback). Colours may be `brand:*` refs.
- **Scene3D** `{schemaVersion, sceneId, artistId, sceneType: embedded|immersive, environment, camera (limits), lighting (≤6 lights), placements (≤32), interactions, version}`.
- **Placement3D** `{placementId, assetId, position, rotation, scale, visible, label, content?, idle?, interactionIds}`.
  `content` binds to `artist | release(id) | campaign(id)`.
- **Interaction3D** discriminated union on `action` ∈ `OPEN_RELEASE, OPEN_CAMPAIGN,
  FOCUS_OBJECT, PLAY_ANIMATION, RESET_CAMERA, SHOW_INFORMATION`, `trigger` ∈ `select |
  activate`. Every object is `strictObject`: a `script`, `code`, `url` or `href` key is a
  validation error. There is no string-evaluating path anywhere.

Validation (`validateScene`): duplicate placement/interaction ids, placements → known
assets of the same artist, `interactionIds` → known interactions, placement targets →
known placements, camera min < max and initial distance inside, fog near < far.

Resolution (`resolveScene`): rejects a scene of another artist; hides placements whose
release/campaign is no longer public and drops interactions whose target vanished
(reported in `issues`, never thrown); builds every href from ids/slugs; resolves brand
colours; copies all asset data per placement (no shared mutable objects); maps
unregistered GLB keys to the fallback generator.

Shared with existing types: only `Vec3` (from `lib/stage`) and the public-visibility
predicates. `SceneSchema`, `StageItem` and `Experience*` are untouched.

## 4. Embedded 3D usage

```tsx
const r = await loadResolvedScene(artist, releases, campaigns, "embedded");
{r?.ok && r.scene.placements.length > 0 && <Embedded3DObject scene={r.scene} artistName={artist.name} spaceHref={...} />}
```

Profile section "Identity Object" sits between the bio and the Live Stage. Gestures:
horizontal drag rotates; vertical swipe and mouse wheel scroll the page (`touch-action:
pan-y`, zoom disabled in `page-scroll` mode); buttons rotate/zoom/reset/show details;
keyboard on the focused viewport. "Enter the 3D space" is a normal link shown only if the
artist has an immersive scene. Without a scene the section is absent; without WebGL a
text fallback replaces the canvas; nothing else on the profile depends on it.

## 5. Artist immersive space

`/artists/[slug]/space` (sibling of the existing `/artists/[slug]/stage`; no route
conflict). Gallery fixture for Freefallers:

| Placement | Asset | Behaviour |
|---|---|---|
| Identity Sculpture | `ast3d_ff_identity` (same as profile) | select: info + focus; activate: reset camera; idle spin |
| Pedestal | `ast3d_ff_pedestal` | decorative, not selectable |
| Moonwave / Static Dreams discs | `ast3d_ff_release_disc` ×2 | select: focus + info; activate: open release; idle float |
| Campaign portal | `ast3d_ff_portal` | select: focus + info; activate: open campaign; idle pulse |
| AII Prism | `ast3d_ff_prism` (trusted GLB) | select: info + one-shot spin |

Orbit / right-drag or two-finger pan / wheel or pinch zoom, Reset camera, rotate/zoom
buttons, "How to explore" help, info panel with a plain link, "In this space" DOM list
(select buttons + Open links), loading indicator, retry on error, empty state for an
artist without a space, WebGL fallback. No walking, physics or multiplayer.

## 6. Multi-page asset reuse

Both scenes reference `ast3d_ff_identity`. Verified by unit tests
(`spatial-model.test.ts`: same asset id/version in both resolved scenes, different
position/scale/camera/lighting, resolved copies are distinct objects and mutating one
does not change the other or the frozen stored asset) and by E2E (both pages render the
sculpture in brand red, read back from the canvas). Each mount builds its own
geometries/materials, so no material is shared between views; GLB geometry is shared via
the parse cache, materials are created per instance and disposed on unmount.

## 7. Persistent 3D feasibility

What exists in AII: `app/artists/[slug]/` has **no layout**; profile, stage and space are
sibling pages, so every soft navigation unmounts the page tree and its canvas.

| Option | Verdict |
|---|---|
| Keep the WebGL canvas alive across routes | Needs a layout that owns one canvas (e.g. `app/artists/[slug]/layout.tsx` or root) + drei `View`/portals so each page only renders a tracking DOM box. Changes every artist page's structure, makes the Stage viewer share the canvas, and couples their lifecycles. Out of scope (spec: no large App Router restructuring). → follow-up WS. |
| Single canvas + multiple views on one page | Technically fine with drei `View`, but each page has at most one 3D surface today, so it buys nothing now. Worth it once a page hosts several objects. |
| **State continuity (implemented)** | `spatial-session.ts`: idle spin angle per **asset** and camera pose per `sceneId@version`, in module state (soft navigation) + `sessionStorage` (reload / hard Back). The identity object resumes its angle on the other page; Back/Forward returns to the same camera pose (E2E). |

Canvas lifetime is per page: E2E asserts at most one live WebGL context after
profile → space → release → Back → Back (contexts are released on leave).

Cost of the full persistent canvas: one context for the whole site (good for the
context cap), but a global R3F tree must know every scene, route transitions must
hand objects over, and every page with 3D must render through the shared tree — high
maintenance relative to the gain at this stage.

## 8. Asset loading security

- Data names a **key**, never a URL. `assets-registry.ts` is the only key → path map;
  paths must match `^/spatial/assets/[a-z0-9-]+\.glb$` (same origin) and are pinned by
  SHA-256 and per-asset limits.
- Browser pipeline (`gltf-loader.ts`): path regex again → `fetch(redirect:"error",
  credentials:"same-origin")` → HTTP 200 → content type ∈ `model/gltf-binary |
  application/octet-stream` → declared and actual size ≤ limit → SHA-256 match (when
  SubtleCrypto exists, i.e. secure contexts incl. localhost) → `inspectGlb` → then
  `GLTFLoader.parseAsync` with a dead resource path.
- `inspectGlb` rejects: bad magic/version/length, unknown chunks, truncation, any
  `buffers[].uri` / `images[].uri` (incl. `data:`), any `extensionsRequired`, and meshes /
  materials / textures / triangles above limits (default 2 MB, 60k tris, 32 meshes,
  16 materials, 4 textures; the prism: 64 KB, 5k tris, 0 textures).
- GLB materials are replaced by per-instance standard materials (no embedded shaders or
  textures are used). No custom shader or code upload exists.
- Failures fall back to the procedural generator; failures are not cached (Retry works).
- The only GLB is project-made (`scripts/spatial/build-prism-glb.mjs`, 12 triangles,
  1904 bytes). No external file is downloaded. User upload is out of scope.

## 9. Performance findings

Measured 2026-12-08 with `perf.mjs` (Playwright, headless **Edge 155**, `next dev`),
reading the viewer's renderer counters after 4 s. Machine: i5-9600K, 16 GB,
**Intel UHD Graphics 630** (ANGLE D3D11, hardware). Mobile = Pixel 5 *emulation* on
the same PC, not a phone. FPS is rAF-limited by the browser (60).

| Viewport | Page | frameloop | FPS | draw calls | triangles | geometries | programs | DPR |
|---|---|---|---|---|---|---|---|---|
| Desktop 1280×800 | profile | always | 60 | 4 | 9,856 | 4 | 1 | 1 |
| Desktop 1280×800 | space | always | 60 | 34 | 16,620 | 33 | 6 | 1 |
| Pixel 5 emu (dpr 2.75) | profile | always | 60 | 4 | 9,856 | 4 | 1 | 1.5 (capped) |
| Pixel 5 emu (dpr 2.75) | space | always | 60 | 34 | 16,620 | 33 | 6 | 2 (capped) |
| Both, reduced motion | profile / space | demand | — | same | same | | | |

- Reduced motion: 0 frames (profile) and 1–2 frames (space) rendered in 4 s idle.
- Offscreen: Pixel 5 profile scrolled away → `frameloop="never"`, 0 frames in 2 s.
  (On the 1280×800 desktop the section stayed within the 200 px margin, so that probe
  did not apply; the E2E offscreen test covers it on every project.)
- Textures: 1 (drei/three internal); no texture assets.
- WebGL contexts: one live per page (probe context is released immediately).
- JS heap after load: 29 MB (profile), 37–38 MB (space), dev build.
- **Bundle:** production build — three.js / R3F / drei are only in lazily loaded
  chunks (two chunks containing `WebGLRenderer`, 562 KB / 383 KB raw, 148 KB / 101 KB
  gzip). The profile page's entry chunks (158.9 KB raw / 51.9 KB gzip) contain no
  three.js; the canvas is fetched only when the section scrolls near. A before/after
  entry-size comparison against `030347d` was **not run**.
- `preserveDrawingBuffer` is on only outside production builds (E2E pixel readback).
- Not measured: real phones, low-end GPUs, Firefox/Safari, long-session memory.
  No 60 FPS guarantee is claimed.

## 10. Accessibility findings

- The viewport is a focusable `role="group"` with `aria-roledescription="3D viewer"`,
  label and `aria-describedby` help; arrows rotate, `+`/`−` zoom, `R`/`0` reset, `Esc`
  clears selection; focus ring visible.
- Every action has a button (rotate, zoom, reset, details); every object in the space
  is in a DOM list with a select button and a plain "Open" link. Releases and campaigns
  remain plain HTML links on the profile and in the list — 3D is never the only path
  (E2E: all links work with WebGL disabled).
- Selection and camera reset are announced in an `aria-live="polite"` region (not
  `role="status"`, which Studio E2E reserve for save messages).
- Reduced motion: idle animations and one-shot animations off, camera moves jump,
  damping off, frameloop demand.
- Touch: embedded = `touch-action: pan-y` (vertical swipes scroll the page, horizontal
  drags rotate, no pinch zoom); immersive = full gestures inside a bounded 62vh box.
- Targets: 44 px (embedded) / 40 px (space toolbar) buttons.
- axe-core (WCAG 2.1 A/AA tags, injected ad hoc from the existing transitive copy, no
  new dependency) on profile and space at 1366 px and 390 px (iPhone 13 emulation),
  system Edge: two `color-contrast` hits were ours — brand red `#e8192c` caption text on
  the dark section (4.34:1) and on the space header (4.14:1). Captions now use the
  neutral muted colour with the brand colour as a left rule; re-scan: **0 violations** on
  the space page, and on the profile only the pre-existing `label-content-name-mismatch`
  on the WS-09 "Join campaign →" link (aria-label "Open campaign …"), left untouched.
  No horizontal overflow at either width.
- Not run: screen-reader testing, real-device touch testing.

## 11. Supabase integration requirements

`SpatialRepository` (in `lib/spatial/repository.ts`) is a separate seam; outside
`MOCK_ONLY` it returns no scenes, so the 3D sections hide and the space page shows its
empty state. A persistent adapter needs:

- Tables `assets_3d (id, artist_id, version, data jsonb, created_at)` and
  `scenes_3d (id, artist_id, scene_type, version, data jsonb, status draft|published,
  published_at)`; unique `(artist_id, scene_type)` for the current published pointer or
  a `published_scene_versions` table; published rows immutable (trigger or no UPDATE
  policy).
- RLS: public SELECT only for published scenes and the assets they reference; artist
  members write drafts of their own artist only; publish via a server route that
  validates with `validateScene` and copies referenced asset versions into the snapshot.
- Server-side validation on write with the same zod schemas; reject unknown versions.
- Asset files (when uploads arrive): private bucket → server-side inspection
  (`inspectGlb` + size + hash) → registry row (key, path, sha256, limits) written by the
  server; the browser still receives only registry-resolved paths. CSP `connect-src`
  must cover the bucket origin.
- Adapter returns deep-frozen copies, same as the fixture repository.

## 12. Remaining risks

- WS-11 is unmerged; WS-12 sits on top of it.
- Performance measured on one desktop GPU and emulated mobile only.
- R3F 9.8 logs a `THREE.Clock` deprecation **warning** (three 0.187) in the console;
  not an error, not ours to fix.
- Idle animation keeps `frameloop="always"` while the section is visible (by design);
  low-end phones may want an auto-pause after N seconds.
- Hit targets are bounding spheres: concave shapes (portal) pick slightly outside the
  mesh.
- SHA-256 check is skipped where SubtleCrypto is unavailable (insecure HTTP contexts);
  structural checks still run.
- The mock store has a single artist (Freefallers), so the space page's empty state
  (artist without a scene) is implemented but not exercised by E2E.
- `npm audit`: 1 low advisory (GHSA-3924-r96c-gp9w, minimatch 11.0.6–11.0.9 under
  `@typescript-eslint/typescript-estree`, dev-only); WS-12 changes no dependency. Fix in a
  separate lockfile bump (Windows `npm audit fix` damages the lockfile here).
- Persistent canvas not implemented (section 7).

## 13. Future 3D editor roadmap

1. Spatial draft/publish API + Supabase adapter (section 11), versioned like Stage.
2. Studio "3D Space" editor: reuse `lib/stage/history.ts` for undo/redo and the
   `useUnsavedChanges` / `HydrationGate` patterns; placement drag on the floor plane
   like the Stage editor; asset library from procedural generators first.
3. Interaction editor limited to the allow-list (form-based, no code).
4. Server-side GLB intake (validation, hash, registry row) and per-artist quotas.
5. Shared-layout persistent canvas with drei `View` once more pages host 3D.
6. 3D scene kind inside Experiences (reference by scene id + version in the snapshot).
7. Real-device performance matrix and Firefox/WebKit E2E (macOS/CI).

## Tests

- Vitest: `lib/spatial/__tests__/spatial-model.test.ts`, `glb-and-camera.test.ts`,
  `components/spatial/__tests__/internal-href.test.ts` (35 cases: schema strictness,
  duplicate ids, missing assets, cross-artist assets, unknown interactions/placements,
  action allow-list, version handling, resolution of non-public content, GLB
  rejection cases, camera math, href allow-list).
- E2E: `src/test/e2e/spatial-3d.spec.ts`, 18 tests × 3 projects. Real-render checks
  read pixels from the canvas and pick at renderer-projected positions; state checks
  use the diagnostics element. A canvas existing is never counted as success.

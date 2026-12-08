# WS-14 — Interactive 3D Identity Across Pages

Branch `feat/ws14-cross-page-3d-identity`, worktree `AII-ws14`, from `main`
`df53b60` (WS-11 + WS-12 + WS-13). Mock data mode only: no Supabase, no database, no
migration, no WS-10 file touched, no new package, no external asset, no upload.

## 1. Architecture

Nothing new renders 3D: release and campaign pages use the WS-12 runtime exactly as the
profile and the space do.

```
Scene3D (sceneType + optional subject) ─┐
Asset3D (shared, unchanged)             ├─ resolveScene() ── ResolvedScene ── SpatialViewport + useSpatialController
public content (releases, campaigns)  ──┘   (override applied here)            ├─ Embedded3DObject   /artists/[slug]          (WS-12)
                                                                                ├─ Immersive3DSpace   /artists/[slug]/space    (WS-12)
                                                                                └─ Context3DSection   /releases/[id], /campaigns/[slug]  (WS-14)
```

### Audit (what existed, verdict)

| # | Component | Where | Verdict | Evidence / reason |
|---|---|---|---|---|
| 1 | Spatial Asset | `lib/spatial/types.ts` `Asset3D` | REUSE | Already reusable across scenes; no change. |
| 2 | Spatial Scene | `types.ts` `Scene3D`, `SCENE_TYPES` | EXTEND | Was keyed by (artist, `embedded`/`immersive`). Added `release`/`campaign` and optional `subject`. |
| 3 | Placement | `types.ts` `Placement3D` | EXTEND | Optional `materialOverride`. |
| 4 | Interaction | `types.ts` `Interaction3D`, `schema.ts` | REUSE | The six allow-listed actions, unchanged. |
| 5 | Material resolution | `resolve.ts` `resolveMaterial` | EXTEND | New pure `effectiveMaterial(asset, override)` in front of it. |
| 6 | Asset registry | `assets-registry.ts`, `glb.ts`, `gltf-loader.ts` | REUSE | Untouched (keys, SHA-256, MIME, size and complexity limits). |
| 7 | Embedded3DObject | `components/spatial/embedded-3d-object.tsx` | REUSE | Profile unchanged. |
| 8 | Immersive3DSpace | `immersive-3d-space.tsx` | REUSE | Unchanged. |
| 9 | Shared runtime | `spatial-canvas.tsx`, `spatial-viewport.tsx`, `use-spatial-controller.ts`, `spatial-objects.tsx` | EXTEND (small) | Artist-namespaced continuity keys, selection restore on Back/Forward, two diagnostics attributes. Materials were already per mount (procedural: declarative per mesh; glTF: cloned + disposed), so overrides needed no lifecycle change. |
| 10 | Spatial Builder (WS-13) | `lib/spatial/editor/document.ts`, `components/spatial/editor/*` | EXTEND | Three override operations, an inspector section, canvas uses the effective material. |
| 11 | Artist profile route | `app/artists/[slug]/page.tsx` | REUSE | Not modified. |
| 12 | Release route | `app/releases/[id]/page.tsx` | EXTEND | Additive 3D section; no 3D section when the release has no scene. |
| 13 | Campaign route | `app/campaigns/[slug]/page.tsx` | EXTEND | Additive 3D section, after the existing draft/ended early return. |
| 14 | Layout structure | `app/layout.tsx` | NOT APPLICABLE (kept) | Profile and release share only the root layout (see §7). |
| 15 | Cross-page state | `components/spatial/spatial-session.ts` | EXTEND | v2 storage, per-artist keys, selection. |

Questions from the brief:

- **Q1** Release and campaign pages had no 3D (SVG placeholders, CTAs only).
- **Q2** Profile and space were two scenes placing the same `ast3d_ff_identity` asset; the repository looked scenes up by `(artistId, sceneType)`.
- **Q3** Smallest change to reach other pages: two additive scene types plus a `subject` that names the release/campaign, and a `subjectId` argument on `getPublishedScene`. Assets stay as they are.
- **Q4** The material lives on the asset; a per-placement material conflicts only with the strict schemas, so `materialOverride` is an optional, strict field. Old readers would reject data that uses it (forward-incompatible), but every stored v1 document is still valid (backward-compatible).
- **Q5** Yes, otherwise the builder could not save what fans see; done for the scene it edits (the immersive space).
- **Q6** No without moving a canvas into the root layout (§7).
- **Q7** A shared canvas would keep a context alive on every page and add DOM-tracking; measured per-page mounts are cheap (§7, §9).
- **Q8** Before WS-14 the spin state was keyed by asset id only and the camera by scene id: two artists with equal ids would have shared state. Keys are now prefixed with the artist id.

## 2. Reusable asset model

- One `Asset3D` record per artist object. A scene places it with its own transform, camera,
  lights, environment, interactions and (now) look. Fixture: the identity sculpture
  appears in four scenes — profile (`embedded`), space (`immersive`), Moonwave EP
  (`release`) and the Moonwave fan campaign (`campaign`), twice in the last one.
- `subject` binds a release/campaign scene to exactly one release/campaign of the same
  artist; the schema requires it for those types and forbids it for the others.
- `getPublishedScene(artistId, sceneType, subjectId?)`: for `release`/`campaign` a
  missing subject id returns null; other types ignore it (WS-12 lookups unchanged).
- The resolver refuses a release/campaign scene whose subject is not public content of
  this artist (draft release or campaign → no 3D), and keeps all existing ownership checks
  (assets of another artist, scene of another artist).
- Pages without a scene (e.g. Static Dreams) render exactly as before; any loading
  error is caught and the page renders without its 3D section.

## 3. Placement material override

| Level | Field | Who changes it |
|---|---|---|
| A. Asset default | `Asset3D.material` (color, emissive, emissiveIntensity, metalness, roughness, opacity) | asset edits; every placement without an override follows |
| B. Placement override | `Placement3D.materialOverride` ⊂ {color, emissive, emissiveIntensity, metalness, roughness} | one placement in one scene |

- **Opacity is not overridable**: a per-placement transparent material changes sort order
  and fights the selection ring; it remains an asset property.
- Strict zod object, at least one field, the same ranges and colour format as the asset
  material (`#rrggbb` or `brand:*`). Unknown keys (`shader`, `map`, `url`, `code` …) fail.
- `effectiveMaterial` copies the asset material and applies defined override fields; the
  inputs are never mutated (tested with deep-frozen fixtures). `ResolvedPlacement` gets
  its own material object plus `materialOverride` (keys) for diagnostics.
- Runtime lifecycle is the WS-12 one: procedural generators create declarative
  `meshStandardMaterial`s per mesh (R3F disposes on unmount), glTF instances clone their
  materials and dispose them on unmount. No `THREE.Material` is shared between placements,
  so an override cannot leak into another placement.
- **Schema version stays 1**: the field is optional and absent in all existing data.
  If a future reader must reject unknown fields from newer writers, bump to 2 at that
  point with a read-both, write-new migration; none is needed now.

## 4. Release integration (`/releases/[id]`)

Section "The release, as an object" between the header and the tracklist, only when the
release has a scene. Moonwave EP: identity sculpture with a blue chrome override plus the
release disc. Pointer drag (sideways), keyboard (arrows, +/−, R, Esc), touch (sideways
rotates, vertical scrolls the page), Reset view, object buttons (HTML) for select/activate,
information panel (aria-live), link to the artist profile when the identity is selected,
link to the artist's 3D space, WebGL fallback text. The canvas is lazy (mounted near the
viewport, `next/dynamic` chunk) and pauses offscreen.

## 5. Campaign integration (`/campaigns/[slug]`)

Section "Step into the campaign" after the campaign details, only for viewable campaigns
(the page returns early for draft/ended ones, and the resolver re-checks visibility).
Identity sculpture in the campaign's cyan, the same asset again without override (brand
red) and the campaign portal. Select the portal (info + focus), select again to play the
allow-listed animation. CTAs are plain links next to the viewer — "Open the experience",
"Make fan art", "See the fan gallery" — plus the existing page CTAs, so nothing requires
the canvas. No new action type, no URL action.

## 6. Cross-page state

| State | Scope | Behaviour |
|---|---|---|
| Idle spin angle | artist + asset | shared: the identity keeps turning from the same angle on the next page |
| Camera pose | artist + scene version | restored on return (WS-12 behaviour), cleared by Reset |
| Selected object | artist + scene version | restored only on Back/Forward (popstate or `back_forward` load); fresh visits start unselected; ignored if the placement is not selectable in that scene |
| Info panel, hover, one-shot animations, CTA state | page | reset per page |

Storage: module memory + `sessionStorage` key `aii.spatial.session.v2` (per tab), parsed
defensively (malformed values dropped, ids pattern-checked). v1 data is not read.

## 7. Canvas persistence findings

- **STATE_PERSISTENCE**: implemented (above) and verified by E2E.
- **CANVAS_PERSISTENCE**: **not implemented (design only)**.

Why: `/artists/[slug]`, `/releases/[id]`, `/campaigns/[slug]` share only the root
layout, so a canvas that survives these navigations has to live in the root layout and
draw into per-page placeholders (drei `View` / scissor rendering, a single event source).
That means a WebGL context on every page (Studio, Fan Creator, Stage editor included,
which have their own canvases), DOM-tracking of placeholder rects on scroll, a shared event
layer that must not swallow page scroll or the Stage/Builder pointer handling, and
re-checking every existing 3D page. Measured cost of the current approach (dev server,
Edge, Intel UHD 630):

- navigation → first 3D frame: 306–444 ms (15 navigations, includes route data);
- live WebGL contexts after 5 Profile→Release→Campaign→Space loops: 1; canvases in the
  DOM: 1; renderer geometries/programs back to the profile's values each loop;
- capability probes create and immediately release a tiny context per mount (counted
  in "created", always lost right away).

The benefit (skipping ~0.3 s of mount per page) does not justify the global cost and
risk. A future attempt would start with a layout group that only the public artist pages
share, a single canvas with `View`s, and the same E2E suite (context count, scroll,
Back/Forward, Studio regressions) as the gate.

## 8. Security

- Unchanged: trusted glTF registry (keys, SHA-256, MIME, size/complexity), no external
  URIs, interaction allow-list, strict schemas, artist ownership, draft/published split.
- Override field: strict, numeric/colour values only, no textures or URLs, no opacity;
  validated by the shared schema in the resolver and by the WS-13 save API
  (`validateDocument`) on every draft save.
- Release/campaign scenes only resolve while their subject is public; draft campaigns
  return 404 before any 3D code runs.
- These checks run in the mock server. They are not a substitute for RLS on real tables
  (see §12).

## 9. Performance (dev server, Windows 10, system Microsoft Edge via Playwright, Intel UHD 630; "mobile" = Pixel 5 emulation, not a device)

| Measure | Release | Campaign | Profile | Space |
|---|---|---|---|---|
| Draw calls | 13 | 12 | 4 | 34 |
| Triangles | 10 960 | 23 104 | 9 856 | 16 620 |
| Textures | 1 | 1 | 1 | 1 |
| FPS while animating | 60 | 60 | 60 | 60 |
| Idle frames, reduced motion (2 s) | 0 | 0 | — | — |
| Offscreen (1.5 s) | 0 frames, `frameloop=never` | | | |

- Entry JS (gzip) vs main `df53b60`: release 46.4 → 52.7 KB, campaign 47.2 → 53.2 KB
  (viewer shell + controller); three.js is not in any entry chunk (lazy chunk).
- Mobile emulation: same draw calls, dpr 1.5, no horizontal overflow.
- Route-loop JS heap on the dev server grows ~0.6 MB per soft navigation on the WS-12
  route (profile↔space) and on the WS-14 route alike; pages without 3D also grow
  (noisy). Not attributable to WS-14; a production-mode measurement is not possible in
  MOCK_ONLY (the production server refuses mock mode), so the root cause is open.
- Event listeners on window/document: no net growth across loops (removals ≥ additions).

## 10. Accessibility

- HTML everywhere: object buttons (`aria-pressed`), plain CTA links, info panel
  (`aria-live`), help text referenced by the viewer (`aria-describedby`), visible focus.
- Keyboard and touch as in WS-12; vertical swipes scroll the page (`touch-action: pan-y`).
- Reduced motion: no idle animation, demand rendering. Loading, empty (no section), error
  (Retry 3D view) and WebGL fallback states come from `SpatialViewport`.
- axe-core (WCAG 2.1 A/AA) at 1366 px and 390 px on the release and campaign pages with
  an object selected: no violation from WS-14 markup after fixing one caption contrast;
  remaining hits are pre-existing (release header artist link, campaign red captions,
  `label-content-name-mismatch` on existing links).

## 11. Regression results

See the final report for the run results on the final HEAD (TypeScript, ESLint, Vitest,
build, audit, new E2E, full mock E2E twice).

## 12. Remaining risks

- Mock only: release/campaign scenes are fixtures; there is no builder for them yet (the
  WS-13 builder edits the immersive space, including overrides).
- One artist in the mock store: cross-artist isolation is covered by unit tests and an
  E2E that plants another artist's keys, not by a second real artist.
- Selection restore relies on popstate timing (4 s window after a Back/Forward).
- Override semantics for future asset versions (asset v2 changes the default under an
  existing override) need a publish-time rule.
- Dev-server heap growth per navigation (pre-existing, cause open).
- Real devices, Firefox/WebKit and screen readers: not run.

## 13. Future spatial roadmap

1. Builder support for release/campaign scenes (scene picker, subject selection).
2. Publish flow (draft → immutable published version) with server validation.
3. Supabase tables: `spatial_scenes(artist_id, scene_type, subject_id, version, …)`,
   unique per (artist, type, subject, version); RLS: published rows readable when the
   subject is public, drafts only by artist editors.
4. Optional shared-canvas experiment limited to public artist pages (§7).
5. Asset versioning with override compatibility rules.

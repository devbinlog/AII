# WS-13 — 3D Experience Builder

Branch `feat/ws13-3d-experience-builder`, worktree `AII-ws13`, from `main` `398b29c`
(WS-11 + WS-12 merged). Studio route **`/studio/space`** ("Space 3D" in the Studio nav,
next to "Stage 3D"). Scope ends at **draft save + preview**: nothing here publishes, and
the public `/artists/[slug]/space` keeps reading the published scene only.

No new dependency. No change to WS-10 files (`src/lib/mock/adapters.ts`,
`src/lib/repository.ts`, auth, RLS, migrations). No database, no Supabase call.

## 1. Audit of what existed

| # | Area | Where | Verdict | Why |
|---|---|---|---|---|
| 1 | Spatial contracts | `src/lib/spatial/{types,schema,resolve}.ts` | **EXTEND** | Builder stores exactly `Scene3D` + `Asset3D[]`. Added 4 primitive generators (additive enum values) and exported `resolveColor/resolveMaterial/resolveSource` so the editor draws with the viewer's own functions. |
| 2 | Spatial rendering | `src/components/spatial/*` | **REUSE / EXTEND** | `ProceduralObject`, `GltfObject` reused; background/fog/lights/floor moved to `spatial-scene-parts.tsx` and used by both canvases. `SpatialCanvas` (viewer: picking, idle animation, fan camera rig) is not reused for editing. |
| 3 | SpatialRepository | `src/lib/spatial/repository.ts` | **EXTEND** | Added a separate `SpatialDraftStore` (draft get/save with revisions, asset library). Published reads untouched. |
| 4 | Mock fixtures | `src/lib/spatial/fixtures.ts` | **REUSE** | Library = the artist's fixture assets; a new draft starts from the published fixture scene. |
| 5 | Artist space route | `src/app/artists/[slug]/space` | **KEEP SEPARATE** | Never reads drafts. Only additive change in its component: optional `onNavigate` on `Immersive3DSpace` (unused there). |
| 6 | Stage editor | `components/stage/stage-canvas.tsx`, `stage-configurator.tsx` | **KEEP SEPARATE** (patterns reused) | Stage-specific domain (footprints, backline, members). Reused patterns: dirty = compare with saved JSON, `HydrationGate`, `useUnsavedChanges`, keyboard undo. |
| 7 | Scene editor (2D) | `src/app/studio/scenes` | **NOT APPLICABLE** | Canvas2D Creative Engine schemas. |
| 8 | Undo / redo | `src/lib/stage/history.ts` | **REUSE** | Generic pure reducer (`set`/`replace`/`commit`/`undo`/`redo`/`reset`, limit 100) used as is. |
| 9 | Publish / draft contracts | Stage `stage.save` vs `stage.publish`, `ExperienceVersion` | **KEEP SEPARATE** | Builder drafts have their own store and revision; publishing spatial scenes is a later step. |
| 10 | Route authorization | `lib/studio/session.ts` (`getStudioAccess`), `lib/studio/api.ts` (`requireStudio`) | **REUSE** | Page: Studio role required, `content.edit` to edit. API: `studio.view` to read, `content.edit` to save; artistId always from the session. |

### WS-12 schema vs builder needs

| Builder need | WS-12 schema | Decision |
|---|---|---|
| Sphere / Box / Torus / Cylinder | generators: identity-sculpture, release-disc, campaign-portal, pedestal, crystal | **Added 4 generator values**; viewer renders them via the same `ProceduralObject`. Old data stays valid; `SPATIAL_SCHEMA_VERSION` stays 1. |
| Rename | `Placement3D.label` | used |
| Visibility | `Placement3D.visible` | used (hidden = ghost in editor, skipped by viewer) |
| Transform | position (±100), rotation Euler radians (±2π), uniform `scale` > 0 | used; editor policy is stricter (below) |
| Hierarchy / parenting | none (flat list) | **not added** — flat object list, no parent transforms |
| Material per object | material lives on the **asset** | kept: editing a material changes every placement of that asset; the inspector says how many |
| Environment presets | none | presets only fill normal fields; no `preset` key stored |
| Scene camera | `Scene3DCamera` | used; editor camera is separate, never stored |
| Interactions | 6 allow-listed actions, triggers select/activate | used unchanged |
| Selection, gizmo mode, grid, snap, panel tab, editor camera | — | **not stored** (ephemeral editor state) |
| Draft revision / author | — | in the draft record, not in `Scene3D` |

## 2. Editor architecture

```
src/lib/spatial/editor/
  document.ts     SpatialDocument {scene, assets}; pure edit operations; serialise; validate
  server.ts       loadBuilderState(): draft, published, library, public content, targets
src/app/studio/space/page.tsx          access check → HydrationGate → SpatialEditor
src/app/api/studio/space/route.ts      GET draft · PUT draft (full server validation)
src/components/spatial/editor/
  spatial-editor.tsx   state owner: history + savepoint, ephemeral state, save/reload, shortcuts, preview
  editor-canvas.tsx    R3F viewport: shared scene parts, TransformControls, grid, selection, view presets
  editor-panels.tsx    ObjectHierarchy, ObjectInspector, ScenePanel (env/lights/camera), InteractionsPanel, LibraryDialog
  editor-fields.tsx    NumberField / Vec3Fields / ColorField (commit-once inputs)
```

State separation:

- **A. Document** (`history.present`): `{ scene: Scene3D, assets: Asset3D[] }`. Every
  operation in `document.ts` is pure, never mutates its input (unit-tested on deep-frozen
  documents), shares unchanged placements, and returns the *same reference* when an edit
  is refused or changes nothing.
- **B. Ephemeral**: selection, hover, gizmo mode, world/local axes, snap, grid, view
  command, active tab, preview flag, dialogs. Never serialised.
- **C. History**: `historyReducer` from the Stage editor. Savepoint = canonical JSON
  (sorted keys) of the serialised document at the last save/load. `dirty = canonical(present) !== savepoint`,
  so undoing back to the saved state is clean again, and undoing past it is dirty.

## 3. Object library and hierarchy

- Library dialog (native `<dialog>` via `ModalDialog`): 4 shapes + the artist's assets.
  A shape creates a new artist-owned procedural asset in brand primary; a library asset
  is copied into the document once and **reused** by every placement of it.
- Add / select (list or 3D pick) / rename / duplicate / delete / visibility / focus.
- Duplicate: same asset, offset +0.8 m on x and z, own interactions cloned with new ids;
  FOCUS/INFO/ANIMATION interactions that targeted the source now target the copy.
- Delete: removes the placement, interactions that target it, and interactions no other
  placement uses. Unused assets remain in the editor document (so Undo restores them)
  and are pruned when saving.
- Ids: `prefix_xxxxxxxx` base36, checked against every id in the document.
- Limits: 32 placements, 8 interactions per object, 6 lights (schema limits).

## 4. Transform editing

- drei `TransformControls` on the selected object: move / rotate / scale (W/E/R), world
  or local axes, optional snap (0.25 m, 15°, 0.1), grid toggle.
- OrbitControls is the default control, so TransformControls disables it while
  dragging; a click that ends a drag does not deselect (250 ms guard).
- During a drag, values go to the document with `replace` (no history step) so the
  number fields follow live; mouse-up records **one** `commit` step. Verified by E2E
  (history count unchanged mid-drag, +1 after).
- Units: stored radians normalised to (-π, π]; the inspector shows degrees. Positions
  rounded to 1 mm, angles to 1e-4 rad.
- Policy: NaN/±Infinity refused; scale ≤ 0 refused with a message; scale clamped to
  0.1–5; position clamped to x,z ∈ [-12, 12], y ∈ [-1, 8]. The gizmo's per-axis scale is
  turned into uniform scale (the axis moved most wins).
- Reset transform: rotation 0, scale 1, position kept.
- Deleting / undoing away the selected object clears the selection, which unmounts the
  gizmo.

## 5. Camera and environment

- **Editor camera**: OrbitControls + presets (perspective, front, top, side), focus
  selected (F), "Fan's view" (jump to the stored scene camera). Starts at the fans'
  camera, then moves independently. Never stored.
- **Scene camera**: changed only by explicit edits — "Use current view as fans' starting
  camera" (widens min/max distance to fit), field of view, max tilt, zoom limits, pan
  range, pan on/off. All undoable.
- Environment: preset (Gallery night, Daylight studio, Neon void), background colour
  (brand colour or custom), floor, fog. Lighting: ambient, per-light colour / intensity /
  position, add/remove directional, point and spot lights.

## 6. Interaction builder

Per selected object: list (plain-language descriptions), remove, add with trigger
(first / second tap), action (the six WS-12 actions), target (releases and campaigns of
the artist, marked "not public"; objects of the scene) and parameters (animation,
duration 100–10 000 ms). Every interaction is validated with the WS-12 strict zod schema
and target check before it enters the document, and again on the server. There is no
script, URL, `eval` or `Function` path; unknown keys are rejected.

## 7. Undo / redo

Covered: add, remove, duplicate, transform (gizmo and fields), rename, visibility,
content link, material, environment, lights, scene camera, interactions, start blank /
from published. Not history: selection, view, panels. A new edit after undo clears redo;
history keeps 100 steps. Tested: Edit → Save → Edit → Undo (clean), undo before the save
point (dirty), Add → Transform → Undo → Redo (same object, same id), Delete → Undo,
Duplicate → Undo, rejected edits add no step.

## 8. Mock draft storage

- **Where**: server process memory (`globalThis.__aiiSpatialDrafts`, a Map keyed by
  artist + scene type) — not files, not browser storage.
- **Survives**: browser reload, navigation, other tabs (verified by E2E: save → reload).
  **Does not survive**: a dev server restart; `/api/dev/reset-mock` clears it (the route
  now also calls `resetSpatialDrafts()`).
- Other data modes: `getSpatialDraftStore()` returns null; the API answers 503 and the
  editor says saving is unavailable. Nothing pretends to persist.
- Record: `{ scene, assets, revision, updatedAt, updatedBy, basedOnVersion }`. Returned
  copies are deep-frozen.
- **Revision contract**: `PUT { document, baseRevision }` — `null` creates, a number
  must equal the stored revision, otherwise **409** and nothing is written. The editor
  shows "saved elsewhere" and offers to load the latest draft (with a confirm dialog).
  A database adapter would implement the same with a conditional update on `revision`.
  No locking.
- UI: save indicator (unsaved / not saved yet / saved time + revision), single
  `role="status"` result line, validation problems listed before sending, Ctrl+S,
  "Revert to saved", leave protection through `useUnsavedChanges` (reload, tab close,
  in-app links, Back).

## 9. Preview and the publish boundary

Preview serialises the current document (saved or not) and runs it through the exact
WS-12 path: `resolveScene()` against the **public** content → `Immersive3DSpace`. So it
shows what fans would see: non-public releases/campaigns hidden (counted in a note),
decorative objects not listed. Editor tools (gizmo, grid, selection marker, editor
camera) live only in `editor-canvas.tsx`, which preview unmounts. OPEN_RELEASE /
OPEN_CAMPAIGN are intercepted in preview (`onNavigate`) and described instead of
navigating, so a click cannot drop unsaved edits.

Isolation: drafts are only returned by `/api/studio/space` (Studio auth) and the Studio
page; the public space and profile read `getPublishedScene()` only. E2E saves a draft
with a uniquely named object and checks a signed-out visitor never sees it.

Publishing (copying a validated draft into a new immutable published version, with
server checks and approval) is a follow-up.

## 10. UX and accessibility

- Toolbar with labelled buttons and `aria-pressed` toggles; `aria-keyshortcuts`.
- Object list is a `listbox` (Tab in, arrows / Home / End select, `aria-activedescendant`).
- Inspector is a tablist (arrow keys between Object / Interactions / Scene); every input
  has a visible label; numbers commit on Enter/blur (Esc restores).
- Shortcuts outside text fields: W/E/R, F, Esc, Delete, Ctrl+D, Ctrl+Z / Ctrl+Shift+Z /
  Ctrl+Y, Ctrl+S. Inside a field, the keys edit the field.
- Dialogs: native modal `<dialog>` (focus trapped, Esc closes); confirmations use
  `alertdialog`.
- No WebGL: the viewport shows a fallback; list + fields still edit and save; preview
  shows the WS-12 fallback and DOM list.
- Phone (Pixel 5 emulation): viewport, then objects, then inspector, no horizontal
  overflow; the gizmo works with touch but the number fields are the precise path.
- Reduced motion: the editor has no idle animation (demand rendering); preview uses the
  WS-12 reduced-motion handling.
- axe-core (WCAG 2.1 A/AA) on the editor, each tab, the library dialog and preview at
  1366 px and 390 px: no violation from WS-13 markup; the only hit is the pre-existing
  navbar account button (`label-content-name-mismatch`).

## 11. Performance and security

- Lazy: `editor-canvas` is `next/dynamic` (`ssr: false`); three.js is not in the entry
  chunks of `/studio/space`, `/artists/[slug]` or `/artists/[slug]/space`.
- Rendering: `frameloop="demand"` — measured 0 frames over 3 s idle. Draw calls 32,
  triangles ≈16.7k for the fixture scene (Edge 155, Intel UHD 630, `next dev`).
- One WebGL context: editor and preview never coexist (measured: 1 live context after
  three preview round trips).
- History memory: 110 edits → history capped at 100, JS heap +1.6 MB. Saved payload of
  the fixture scene ≈6.8 KB; the API refuses bodies over 256 KB (413).
- Server re-validation on every save: body size, `baseRevision` type, top-level keys
  (`scene`, `assets` only), every asset (strict schema, owner = session artist, glTF key
  in the trusted registry, no duplicates, no unused assets), scene (strict schema,
  references, camera/fog consistency, owner, scene type). Client checks are UX only.
- GLB loader untouched (same registry, hashes, limits). No uploads, shaders or scripts.

## 12. Tests

- Unit (`src/lib/spatial/editor/__tests__/document.test.ts`, 36 cases): creation, ids,
  placement + reuse, limits, transforms (units, NaN, scale policy, clamps, no-op),
  duplicate / remove / rename / visibility / content, no mutation of frozen input,
  structural sharing, materials, environment, lights, presets, scene camera,
  interactions (allowed, refused, update, remove), undo/redo with savepoints, redo
  invalidation, history cap, serialisation (no editor-only fields), invalid references,
  untrusted models, preview parity with the published scene, draft store (create /
  update / restore / conflict / library).
- E2E (`src/test/e2e/builder-3d.spec.ts`): access (anonymous / fan, page and API); a
  serial edge-only block for everything that saves; a read-only phone layout test.

## 13. Supabase integration requirements

- Tables: `spatial_scene_drafts (artist_id, scene_type, scene jsonb, assets jsonb,
  revision int, updated_at, updated_by, based_on_version)`, PK `(artist_id, scene_type)`;
  published versions as immutable rows (see WS-12 doc).
- Save = `UPDATE … SET …, revision = revision + 1 WHERE artist_id = $1 AND scene_type = $2
  AND revision = $base` (0 rows → 409); create = `INSERT … ON CONFLICT DO NOTHING`
  (conflict → 409).
- RLS: drafts readable and writable only by members of the artist with `content.edit`;
  never by anon or fans. The API route must keep validating (RLS does not check scene
  structure).
- Asset library from an `assets_3d` table filtered by artist; glTF keys must still
  resolve through the trusted registry (server-written).
- Publish: server route, `stage.publish`-like permission, validates the draft, copies it
  into a new published version, never edits an old one.

## 14. Remaining risks

- Mock drafts are lost on server restart (by design; stated in the UI copy and here).
- Single scene per artist (the immersive space); the profile's embedded object is not
  editable yet.
- Material edits are per asset; editing a shared library asset in a draft changes every
  placement of it in that draft (stated in the inspector). Asset versioning on publish
  is a follow-up.
- Touch editing with the gizmo was verified only in emulation; precise editing on phones
  relies on the number fields.
- TransformControls gizmo handles are hard to hit on very small objects; the number
  fields are the fallback.
- Real-device performance, screen readers and Firefox/WebKit: not run.

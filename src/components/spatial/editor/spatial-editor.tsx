"use client";

// WS-13 3D Experience Builder.
//
// State is kept in three separate places on purpose:
//   A. Document (persisted): history.present — a Scene3D + Asset3D[] (WS-12 contract)
//   B. Ephemeral editor state: selection, gizmo mode, grid, snap, view, tab, preview
//   C. History: the Stage editor's undo/redo reducer + a savepoint (canonical JSON of
//      the last saved document) for dirty tracking. Undoing back to the saved state is clean.

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { historyReducer, initHistory, type HistoryState } from "@/lib/stage/history";
import {
  addInteraction,
  addLight,
  addPlacement,
  applyEnvironmentPreset,
  canonicalJson,
  createBlankDocument,
  documentFromPublished,
  duplicatePlacement,
  removeInteraction,
  removeLight,
  removePlacement,
  renamePlacement,
  resetTransform,
  serializeDocument,
  setAmbient,
  setAssetMaterial,
  setMaterialOverride,
  enableMaterialOverride,
  clearMaterialOverride,
  setPlacementAudio,
  clearPlacementAudio,
  setSceneAudio,
  setCameraSettings,
  setContent,
  setEnvironment,
  setLight,
  setStartingCamera,
  setTransform,
  setVisibility,
  validateDocument,
  type Edit,
  type SpatialDocument,
} from "@/lib/spatial/editor/document";
import type { BuilderState } from "@/lib/spatial/editor/server";
import { resolveScene } from "@/lib/spatial/resolve";
import type { CameraPose } from "@/lib/spatial/camera";
import type { SpatialDraft } from "@/lib/spatial/repository";
import type { ValidationIssue } from "@/lib/spatial/schema";
import { describeDetails, studioFetch } from "@/components/studio/client-api";
import { useUnsavedChanges } from "@/components/studio/use-unsaved-changes";
import { ModalDialog } from "@/components/ui/modal-dialog";
import { CanvasBoundary, useWebGLSupport } from "@/components/three/webgl-support";
import { Immersive3DSpace } from "../immersive-3d-space";
import type { EditorViewCommand, GizmoMode, LiveTransform } from "./editor-canvas";
import { btnCls } from "./editor-fields";
import { contentSubtitle, InteractionsPanel, LibraryDialog, ObjectHierarchy, ObjectInspector, ScenePanel } from "./editor-panels";

const EditorCanvas = dynamic(() => import("./editor-canvas").then((m) => m.EditorCanvas), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 grid place-items-center text-sm text-[rgba(245,245,240,0.7)]" data-testid="editor-loading">
      Loading 3D editor…
    </div>
  ),
});

type Tab = "object" | "interactions" | "scene";

const docOf = (d: Pick<SpatialDraft, "scene" | "assets">): SpatialDocument => structuredClone({ scene: d.scene, assets: d.assets }) as SpatialDocument;
const savepoint = (doc: SpatialDocument) => canonicalJson(serializeDocument(doc));

function initialDocument(state: BuilderState, artistId: string): SpatialDocument {
  if (state.draft) return docOf(state.draft);
  if (state.published) return documentFromPublished(state.published);
  return createBlankDocument(artistId, "immersive");
}

export interface SpatialEditorProps {
  artist: { id: string; name: string; slug: string };
  state: BuilderState;
  canEdit: boolean;
}

export function SpatialEditor({ artist, state, canEdit }: SpatialEditorProps) {
  const palette = state.content.artist.palette;
  const [history, dispatch] = useReducer(historyReducer<SpatialDocument>, undefined, () => initHistory(initialDocument(state, artist.id)));
  const doc = history.present;
  const [saved, setSaved] = useState(() => ({
    json: savepoint(history.present),
    revision: state.draft?.revision ?? null,
    at: state.draft?.updatedAt ?? null,
  }));
  const dirty = canEdit && savepoint(doc) !== saved.json;
  const isNew = saved.revision === null;
  useUnsavedChanges(dirty);

  // B. Ephemeral editor state — never saved.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [gizmo, setGizmo] = useState<GizmoMode>("translate");
  const [space, setSpace] = useState<"world" | "local">("world");
  const [snap, setSnap] = useState(false);
  const [grid, setGrid] = useState(true);
  const [view, setView] = useState<EditorViewCommand | null>(null);
  const [tab, setTab] = useState<Tab>("object");
  const [preview, setPreview] = useState(false);
  const [library, setLibrary] = useState(false);
  const [confirm, setConfirm] = useState<null | "blank" | "published" | "reload">(null);
  const [busy, setBusy] = useState<null | "save" | "reload">(null);
  const [status, setStatus] = useState<{ ok: boolean; message: string; details?: string[]; conflict?: boolean } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const nonce = useRef(0);
  const poseRef = useRef<(() => CameraPose) | null>(null);
  const dragFrom = useRef<SpatialDocument | null>(null);
  const webgl = useWebGLSupport();
  const probe = useRef<HTMLOutputElement>(null);
  const diagnostics = useCallback((key: string, value: string) => {
    const el = probe.current;
    if (el && el.dataset[key] !== value) el.dataset[key] = value;
  }, []);

  const selected = selectedId ? doc.scene.placements.find((p) => p.placementId === selectedId) ?? null : null;
  // A selection whose object vanished (delete, undo of an add) is dropped, so the gizmo detaches.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep ephemeral selection consistent with the document
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  /** Applies an edit as one history step (no step when refused or unchanged). */
  const apply = useCallback((edit: Edit, select?: string | null) => {
    setEditError(edit.error);
    if (edit.error) return false;
    dispatch({ type: "set", value: edit.doc });
    if (select !== undefined) setSelectedId(select);
    return true;
  }, []);

  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  const focusSelected = useCallback(() => setView({ kind: "focus", nonce: ++nonce.current }), []);

  const add = (item: Parameters<typeof addPlacement>[1]) => {
    setLibrary(false);
    const e = addPlacement(doc, item);
    if (apply(e, e.id ?? null)) setTab("object");
  };
  const duplicate = useCallback(() => {
    if (!selectedId) return;
    const e = duplicatePlacement(history.present, selectedId);
    apply(e, e.id ?? selectedId);
  }, [apply, history.present, selectedId]);
  const remove = useCallback(() => {
    if (!selectedId) return;
    apply(removePlacement(history.present, selectedId), null);
  }, [apply, history.present, selectedId]);

  // Gizmo drag: live values replace the present (no step); the release commits ONE step.
  const onDragStart = useCallback(() => {
    dragFrom.current = history.present;
  }, [history.present]);
  const onDrag = useCallback(
    (t: LiveTransform) => {
      if (!selectedId) return;
      const e = setTransform(history.present, selectedId, t);
      if (!e.error && e.doc !== history.present) dispatch({ type: "replace", value: e.doc });
    },
    [history.present, selectedId]
  );
  const onDragEnd = useCallback(() => {
    const from = dragFrom.current;
    dragFrom.current = null;
    if (from) dispatch({ type: "commit", from });
  }, []);

  // ── Save / restore ──
  const save = useCallback(async () => {
    if (!canEdit || busy) return;
    const payload = serializeDocument(history.present);
    const check = validateDocument(payload, artist.id);
    if (!check.ok) {
      setStatus({ ok: false, message: "Fix these problems before saving:", details: check.issues.map((i: ValidationIssue) => `${i.path}: ${i.message}`) });
      return;
    }
    setBusy("save");
    const r = await studioFetch<{ draft: SpatialDraft }>("/api/studio/space", "PUT", { document: payload, baseRevision: saved.revision });
    setBusy(null);
    if (r.ok) {
      setSaved({ json: canonicalJson(payload), revision: r.data.draft.revision, at: r.data.draft.updatedAt });
      setStatus({ ok: true, message: `Draft saved (revision ${r.data.draft.revision}). Fans still see the published space.` });
    } else {
      setStatus({ ok: false, message: r.message, details: describeDetails(r.details), conflict: r.status === 409 });
    }
  }, [artist.id, busy, canEdit, history.present, saved.revision]);

  const reload = async () => {
    setConfirm(null);
    setBusy("reload");
    const r = await studioFetch<{ draft: SpatialDraft | null }>("/api/studio/space");
    setBusy(null);
    if (!r.ok) {
      setStatus({ ok: false, message: r.message });
      return;
    }
    const next = r.data.draft ? docOf(r.data.draft) : state.published ? documentFromPublished(state.published) : createBlankDocument(artist.id, "immersive");
    dispatch({ type: "reset", value: next });
    setSaved({ json: savepoint(next), revision: r.data.draft?.revision ?? null, at: r.data.draft?.updatedAt ?? null });
    setSelectedId(null);
    setStatus({ ok: true, message: r.data.draft ? `Loaded the saved draft (revision ${r.data.draft.revision}).` : "No saved draft yet." });
  };

  const startOver = (from: "blank" | "published") => {
    setConfirm(null);
    const base = history.present.scene;
    const next = from === "published" && state.published ? documentFromPublished(state.published) : createBlankDocument(artist.id, "immersive");
    // Keep the scene id stable within a draft so revisions describe one scene.
    apply({ doc: { ...next, scene: { ...next.scene, sceneId: base.sceneId, version: base.version } }, error: null }, null);
  };

  // ── Keyboard shortcuts (ignored while typing in a field or a dialog is open) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (preview || library || confirm) return;
      if (t && (t.closest("input, select, textarea, [contenteditable=true]") || t.closest("dialog"))) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (mod && k === "s") {
        e.preventDefault();
        void save();
      } else if (mod && k === "d") {
        e.preventDefault();
        if (canEdit) duplicate();
      } else if (!mod && !e.altKey) {
        if ((k === "delete" || k === "backspace") && selectedId && canEdit) {
          e.preventDefault();
          remove();
        } else if (k === "w") setGizmo("translate");
        else if (k === "e") setGizmo("rotate");
        else if (k === "r") setGizmo("scale");
        else if (k === "f" && selectedId) focusSelected();
        else if (k === "escape" && selectedId) setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, confirm, duplicate, focusSelected, library, preview, redo, remove, save, selectedId, undo]);

  // ── Preview: the exact WS-12 resolution + viewer, fed the serialised draft ──
  const resolved = useMemo(() => {
    if (!preview) return null;
    const d = serializeDocument(doc);
    return resolveScene(d.scene, d.assets, state.content);
  }, [preview, doc, state.content]);

  const statusLine = dirty ? "Unsaved changes" : isNew ? "Not saved yet — this draft is only in your browser" : `Saved${saved.at ? ` ${new Date(saved.at).toLocaleTimeString()}` : ""} · revision ${saved.revision}`;

  return (
    <div className="flex flex-col gap-4" data-testid="spatial-editor">
      {state.storage === "unavailable" && (
        <p role="alert" className="border border-[var(--color-border-strong)] p-3 text-sm">
          Saving 3D drafts needs persistent storage, which this data mode does not have yet. You can edit and preview, but not save.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2" role="toolbar" aria-label="3D builder">
        <button type="button" className={btnCls} disabled={!canEdit || preview} onClick={() => setLibrary(true)}>
          + Add object
        </button>
        <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
        <button type="button" className={btnCls} disabled={!history.past.length || preview} onClick={undo} aria-keyshortcuts="Control+Z">
          Undo
        </button>
        <button type="button" className={btnCls} disabled={!history.future.length || preview} onClick={redo} aria-keyshortcuts="Control+Shift+Z">
          Redo
        </button>
        <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
        <div role="group" aria-label="Transform tool" className="flex gap-1">
          {(
            [
              ["translate", "Move", "W"],
              ["rotate", "Rotate", "E"],
              ["scale", "Scale", "R"],
            ] as const
          ).map(([m, label, key]) => (
            <button key={m} type="button" className={btnCls} aria-pressed={gizmo === m} disabled={preview} onClick={() => setGizmo(m)} aria-keyshortcuts={key} title={`${label} (${key})`}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className={btnCls} aria-pressed={space === "local"} disabled={preview || gizmo === "scale"} onClick={() => setSpace((s) => (s === "world" ? "local" : "world"))}>
          {space === "world" ? "World axes" : "Local axes"}
        </button>
        <button type="button" className={btnCls} aria-pressed={snap} disabled={preview} onClick={() => setSnap((s) => !s)}>
          Snap
        </button>
        <button type="button" className={btnCls} aria-pressed={grid} disabled={preview} onClick={() => setGrid((g) => !g)}>
          Grid
        </button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-fg-muted)]" data-testid="save-indicator">
            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: dirty ? "#e0a100" : isNew ? "#888" : "#2fbf71" }} />
            {statusLine}
          </span>
          <button type="button" className={btnCls} aria-pressed={preview} onClick={() => setPreview((p) => !p)}>
            {preview ? "Back to editing" : "Preview"}
          </button>
          <button type="button" className={`${btnCls} font-semibold`} disabled={!canEdit || busy !== null || state.storage === "unavailable" || (!dirty && !isNew)} onClick={() => void save()} aria-keyshortcuts="Control+S">
            {busy === "save" ? "Saving…" : isNew ? "Create draft" : "Save draft"}
          </button>
        </div>
      </div>

      <div role="status" className="min-h-6 text-sm" data-testid="save-status">
        {status && (
          <div className={status.ok ? "" : "text-[var(--color-error,#c0392b)]"}>
            <p>{status.message}</p>
            {status.details && status.details.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-xs">
                {status.details.slice(0, 8).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
            {status.conflict && (
              <button type="button" className={`${btnCls} mt-2`} onClick={() => setConfirm("reload")}>
                Load the latest saved draft
              </button>
            )}
          </div>
        )}
      </div>

      {preview ? (
        <section aria-label="Preview" data-testid="builder-preview" className="flex flex-col gap-3">
          <p className="border border-dashed border-[var(--color-border-strong)] px-3 py-2 text-sm">
            <strong>Preview</strong> — exactly what fans would see if this draft were published. It is not public; publishing comes later.
            {resolved?.ok && resolved.scene.issues.length > 0 && (
              <span className="block text-xs text-[var(--color-fg-muted)]" data-testid="preview-issues">
                {resolved.scene.issues.length} item(s) hidden from fans (content not public or target unavailable).
              </span>
            )}
          </p>
          <p aria-live="polite" className="min-h-5 text-sm" data-testid="preview-note">
            {previewNote}
          </p>
          {resolved && !resolved.ok ? (
            <div role="alert" className="text-sm">
              This draft can&apos;t be previewed: {resolved.issues[0]?.path} {resolved.issues[0]?.message}
            </div>
          ) : resolved && resolved.scene.placements.length === 0 ? (
            <p className="border border-dashed border-[var(--color-border-strong)] px-6 py-12 text-center text-sm" data-testid="preview-empty">
              Fans would see an empty space. Add objects first.
            </p>
          ) : resolved ? (
            <Immersive3DSpace
              scene={resolved.scene}
              artistName={artist.name}
              onNavigate={(href) => setPreviewNote(`In the published space this opens ${href}. Links are disabled in preview.`)}
            />
          ) : null}
        </section>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)_340px]">
          <div className="order-2 flex flex-col gap-3 lg:order-1">
            <ObjectHierarchy placements={doc.scene.placements} selectedId={selectedId} onSelect={setSelectedId} disabled={false} subtitle={(p) => contentSubtitle(p, state.targets)} />
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className={btnCls} disabled={!canEdit} onClick={() => setConfirm("published")}>
                {state.published ? "Start from published" : "Start over"}
              </button>
              <button type="button" className={btnCls} disabled={!canEdit} onClick={() => setConfirm("blank")}>
                Start blank
              </button>
              <button type="button" className={btnCls} disabled={busy !== null || isNew} onClick={() => (dirty ? setConfirm("reload") : void reload())}>
                Revert to saved
              </button>
            </div>
            <details className="border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm">
              <summary className="cursor-pointer font-medium">Keyboard shortcuts</summary>
              <ul className="mt-2 space-y-1 text-xs text-[var(--color-fg-muted)]">
                <li>Arrows in the object list: select · Tab to the inspector to type values</li>
                <li>W / E / R: move, rotate, scale tool · F: focus selected · Esc: deselect</li>
                <li>Delete: remove selected · Ctrl+D: duplicate</li>
                <li>Ctrl+Z / Ctrl+Shift+Z: undo / redo · Ctrl+S: save draft</li>
                <li>Inside a text or number field these keys edit the field itself; Enter applies a value.</li>
              </ul>
            </details>
          </div>

          <div
            className="relative order-1 h-[48vh] min-h-[320px] overflow-hidden border border-[var(--color-border)] bg-[#07090d] lg:order-2 lg:h-[68vh]"
            data-testid="editor-viewport"
            data-state={webgl === false ? "unsupported" : webgl ? "mounted" : "pending"}
          >
            {webgl === false ? (
              <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[rgba(245,245,240,0.8)]" data-testid="editor-fallback">
                <div>
                  <p className="font-medium text-[#f5f5f0]">3D isn&apos;t available in this browser.</p>
                  <p className="mt-1">You can still build the scene with the object list and the number fields, and save it.</p>
                </div>
              </div>
            ) : webgl ? (
              <CanvasBoundary
                key={attempt}
                fallback={
                  <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[rgba(245,245,240,0.8)]" role="alert">
                    <div>
                      <p className="font-medium text-[#f5f5f0]">The 3D view stopped working. Your edits are safe.</p>
                      <button type="button" className="mt-3 h-9 border border-[rgba(245,245,240,0.4)] px-3 text-[#f5f5f0]" onClick={() => setAttempt((n) => n + 1)}>
                        Retry 3D view
                      </button>
                    </div>
                  </div>
                }
              >
                <EditorCanvas
                  scene={doc.scene}
                  assets={doc.assets}
                  palette={palette}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  gizmo={gizmo}
                  space={space}
                  snap={snap}
                  showGrid={grid}
                  view={view}
                  onDragStart={onDragStart}
                  onDrag={onDrag}
                  onDragEnd={onDragEnd}
                  poseRef={poseRef}
                  diagnostics={diagnostics}
                />
              </CanvasBoundary>
            ) : (
              <div className="absolute inset-0 grid place-items-center text-sm text-[rgba(245,245,240,0.7)]">Loading 3D editor…</div>
            )}
            <p className="pointer-events-none absolute bottom-2 left-2 right-2 text-[11px] text-[rgba(245,245,240,0.62)]">
              Click an object to select · drag the gizmo to {gizmo === "translate" ? "move" : gizmo} · drag empty space to orbit · scroll to zoom
            </p>
          </div>

          <aside className="order-3 flex flex-col gap-3" aria-label="Inspector">
            <div role="tablist" aria-label="Inspector sections" className="grid grid-cols-3 border border-[var(--color-border)]">
              {(
                [
                  ["object", "Object"],
                  ["interactions", "Interactions"],
                  ["scene", "Scene"],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  id={`tab-${t}`}
                  aria-selected={tab === t}
                  aria-controls={`panel-${t}`}
                  tabIndex={tab === t ? 0 : -1}
                  onClick={() => setTab(t)}
                  onKeyDown={(e) => {
                    const order: Tab[] = ["object", "interactions", "scene"];
                    const i = order.indexOf(tab);
                    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                      e.preventDefault();
                      const next = order[(i + (e.key === "ArrowRight" ? 1 : 2)) % 3]!;
                      setTab(next);
                      document.getElementById(`tab-${next}`)?.focus();
                    }
                  }}
                  className={`h-10 text-sm ${tab === t ? "bg-[var(--color-fg)] font-semibold text-[var(--color-bg)]" : "hover:bg-[var(--color-bg-secondary)]"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3">
              {tab === "scene" ? (
                <ScenePanel
                  scene={doc.scene}
                  palette={palette}
                  disabled={!canEdit}
                  on={{
                    preset: (id) => apply(applyEnvironmentPreset(doc, id)),
                    environment: (p) => apply(setEnvironment(doc, p)),
                    ambient: (n) => apply(setAmbient(doc, n)),
                    light: (i, p) => apply(setLight(doc, i, p)),
                    addLight: (k) => apply(addLight(doc, k)),
                    removeLight: (i) => apply(removeLight(doc, i)),
                    cameraSettings: (p) => apply(setCameraSettings(doc, p)),
                    view: (v) => setView({ kind: "preset", view: v, nonce: ++nonce.current }),
                    viewScene: () => setView({ kind: "scene", nonce: ++nonce.current }),
                    sound: (p) => apply(setSceneAudio(doc, p)),
                    saveStartingCamera: () => {
                      const pose = poseRef.current?.();
                      if (pose) apply(setStartingCamera(doc, pose));
                      else setEditError("The 3D view isn't available, so there is no view to copy.");
                    },
                  }}
                />
              ) : !selected ? (
                <p className="text-sm text-[var(--color-fg-muted)]" data-testid="inspector-empty">
                  Select an object in the list or in the 3D view.
                </p>
              ) : tab === "object" ? (
                <ObjectInspector
                  key={selected.placementId}
                  doc={doc}
                  placement={selected}
                  palette={palette}
                  targets={state.targets}
                  disabled={!canEdit}
                  on={{
                    rename: (l) => apply(renamePlacement(doc, selected.placementId, l)),
                    transform: (t) => apply(setTransform(doc, selected.placementId, t)),
                    resetTransform: () => apply(resetTransform(doc, selected.placementId)),
                    visibility: (v) => apply(setVisibility(doc, selected.placementId, v)),
                    content: (c) => apply(setContent(doc, selected.placementId, c)),
                    material: (id, m) => apply(setAssetMaterial(doc, id, m)),
                    override: (m) =>
                      apply(
                        m === null
                          ? clearMaterialOverride(doc, selected.placementId)
                          : Object.keys(m).length === 0
                            ? enableMaterialOverride(doc, selected.placementId)
                            : setMaterialOverride(doc, selected.placementId, m)
                      ),
                    audio: (target, patch) => apply(setPlacementAudio(doc, selected.placementId, target, patch)),
                    clearAudio: () => apply(clearPlacementAudio(doc, selected.placementId)),
                    duplicate,
                    remove,
                    focus: focusSelected,
                  }}
                />
              ) : (
                <InteractionsPanel
                  key={selected.placementId}
                  doc={doc}
                  placement={selected}
                  targets={state.targets}
                  disabled={!canEdit}
                  error={editError}
                  onAdd={(d) => apply(addInteraction(doc, selected.placementId, d))}
                  onRemove={(id) => apply(removeInteraction(doc, selected.placementId, id))}
                />
              )}
              {editError && tab !== "interactions" && (
                <p className="mt-3 text-sm text-[var(--color-error,#c0392b)]" data-testid="edit-error" aria-live="polite">
                  {editError}
                </p>
              )}
            </div>
          </aside>
        </div>
      )}

      {library && <LibraryDialog library={state.library} onPick={add} onClose={() => setLibrary(false)} />}
      {confirm && (
        <ModalDialog alert onClose={() => setConfirm(null)} labelledBy="builder-confirm-title" describedBy="builder-confirm-desc" className="w-[min(92vw,440px)] border border-[var(--color-border-strong)] bg-[var(--color-bg)] p-5 text-[var(--color-fg)]">
          <h2 id="builder-confirm-title" className="text-lg font-semibold">
            {confirm === "reload" ? "Load the saved draft?" : confirm === "blank" ? "Start with an empty scene?" : "Start from the published space?"}
          </h2>
          <p id="builder-confirm-desc" className="mt-2 text-sm text-[var(--color-fg-muted)]">
            {confirm === "reload"
              ? "Your unsaved changes in this tab will be replaced by the last saved draft."
              : "This replaces the scene in the editor. You can undo it, and nothing is saved until you save the draft."}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={btnCls} onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button type="button" className={`${btnCls} font-semibold`} onClick={() => (confirm === "reload" ? void reload() : startOver(confirm))}>
              {confirm === "reload" ? "Load saved draft" : confirm === "blank" ? "Start blank" : "Use published space"}
            </button>
          </div>
        </ModalDialog>
      )}

      <output
        ref={probe}
        hidden
        aria-hidden="true"
        data-testid="editor-state"
        data-selected={selectedId ?? ""}
        data-gizmo={gizmo}
        data-history={`${history.past.length}/${history.future.length}`}
        data-dirty={String(dirty)}
        data-revision={saved.revision ?? ""}
        data-placements={JSON.stringify(doc.scene.placements.map((p) => ({ id: p.placementId, label: p.label, p: p.position, r: p.rotation, s: p.scale, v: p.visible, n: p.interactionIds.length, a: p.assetId, o: p.materialOverride ?? null, au: p.audio ?? null })))}
        data-scene-audio={JSON.stringify(doc.scene.audio ?? null)}
        data-camera-start={JSON.stringify({ position: doc.scene.camera.position, target: doc.scene.camera.target })}
        data-scene={JSON.stringify({ background: doc.scene.environment.background, ambient: doc.scene.lighting.ambient, lights: doc.scene.lighting.lights.length, floor: doc.scene.environment.floor })}
      />
    </div>
  );
}

export type { HistoryState };

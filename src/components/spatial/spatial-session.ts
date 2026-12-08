// Cross-page continuity for the 3D views (WS-12 Phase 7, extended in WS-14).
//
// What persists (per browser tab):
//   spin       per artist + asset — the identity object keeps turning from the same angle
//              when it reappears on another page (profile → release → campaign → space).
//   camera     per artist + scene version — the view a fan left is restored on return.
//   selection  per artist + scene version — restored ONLY on Back/Forward (history
//              traversal), so a fresh visit still opens with nothing selected (WS-12 behaviour).
// Every key starts with the artist id, so nothing carries over from artist A to artist B.
// A stored selection is ignored when the placement is not (or no longer) selectable in the
// scene being shown.
//
// What does NOT persist: the WebGL canvas/context itself — each page mounts its own
// canvas and disposes it on leave (see docs/design/ws14-cross-page-3d-identity.md §7).
//
// Module state survives App Router soft navigations; sessionStorage additionally covers a
// reload or a hard Back/Forward. Everything is best-effort.

import type { CameraPose } from "@/lib/spatial/camera";
import type { Vec3 } from "@/lib/spatial/types";

interface SessionShape {
  spin: Record<string, number>; // artistId/assetId → radians
  camera: Record<string, CameraPose>; // artistId/sceneId@version → pose
  selection: Record<string, string>; // artistId/sceneId@version → placementId
}

/** Pure key builders (unit-tested): the artist id always comes first. */
export const spatialKeys = {
  spin: (artistId: string, assetId: string) => `${artistId}/${assetId}`,
  scene: (s: { artistId: string; sceneId: string; version: number }) => `${s.artistId}/${s.sceneId}@${s.version}`,
};

// v2: keys are artist-namespaced (v1 keyed spin by asset id alone); v1 data is simply not read.
const KEY = "aii.spatial.session.v2";
let state: SessionShape | null = null;

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Parses stored data defensively: anything malformed is dropped, never trusted. */
export function parseSession(raw: unknown): SessionShape {
  const out: SessionShape = { spin: {}, camera: {}, selection: {} };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Partial<Record<keyof SessionShape, Record<string, unknown>>>;
  for (const [k, v] of Object.entries(r.spin ?? {})) if (typeof v === "number" && Number.isFinite(v)) out.spin[k] = v;
  for (const [k, v] of Object.entries(r.camera ?? {}))
    if (v && isVec3((v as CameraPose).position) && isVec3((v as CameraPose).target)) out.camera[k] = v as CameraPose;
  for (const [k, v] of Object.entries(r.selection ?? {})) if (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v)) out.selection[k] = v;
  return out;
}

function read(): SessionShape {
  if (state) return state;
  state = { spin: {}, camera: {}, selection: {} };
  if (typeof window === "undefined") return state;
  try {
    state = parseSession(JSON.parse(window.sessionStorage.getItem(KEY) ?? "null"));
  } catch {
    /* corrupt or unavailable storage: start fresh */
  }
  return state;
}

let timer: ReturnType<typeof setTimeout> | null = null;
function write() {
  if (typeof window === "undefined" || timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(read()));
    } catch {
      /* storage full or blocked: continuity is best-effort */
    }
  }, 250);
}

// Back/Forward detection: popstate fires only on history traversal (Link navigations use
// pushState). A hard Back/Forward load reports navigation type "back_forward".
let lastTraversal = -Infinity;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    lastTraversal = performance.now();
  });
  const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (nav?.type === "back_forward") lastTraversal = performance.now();
}
const TRAVERSAL_WINDOW_MS = 4000;

export const spatialSession = {
  getSpin: (artistId: string, assetId: string): number | undefined => read().spin[spatialKeys.spin(artistId, assetId)],
  setSpin(artistId: string, assetId: string, radians: number) {
    read().spin[spatialKeys.spin(artistId, assetId)] = radians % (Math.PI * 2);
    write();
  },
  getCamera: (sceneKey: string): CameraPose | undefined => read().camera[sceneKey],
  setCamera(sceneKey: string, pose: CameraPose) {
    read().camera[sceneKey] = pose;
    write();
  },
  clearCamera(sceneKey: string) {
    delete read().camera[sceneKey];
    write();
  },
  getSelection: (sceneKey: string): string | undefined => read().selection[sceneKey],
  setSelection(sceneKey: string, placementId: string | null) {
    if (placementId) read().selection[sceneKey] = placementId;
    else delete read().selection[sceneKey];
    write();
  },
  /** True right after a Back/Forward navigation (soft or hard). */
  isHistoryTraversal: (): boolean => typeof window !== "undefined" && performance.now() - lastTraversal < TRAVERSAL_WINDOW_MS,
};

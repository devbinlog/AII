// Cross-page continuity for the 3D views (WS-12 Phase 7 prototype).
//
// What persists: per-asset idle rotation (the identity object keeps turning from the same
// angle when it reappears on another page) and per-scene camera pose (Back/Forward returns
// to the view the fan left). What does NOT persist: the WebGL canvas/context itself — each
// page mounts its own canvas and disposes it on leave.
//
// Module state survives App Router soft navigations; sessionStorage additionally covers a
// reload or a hard Back/Forward. Everything is per tab and best-effort.

import type { CameraPose } from "@/lib/spatial/camera";
import type { Vec3 } from "@/lib/spatial/types";

interface SessionShape {
  spin: Record<string, number>; // assetId → radians
  camera: Record<string, CameraPose>; // sceneId@version → pose
}

const KEY = "aii.spatial.session.v1";
let state: SessionShape | null = null;

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

function read(): SessionShape {
  if (state) return state;
  state = { spin: {}, camera: {} };
  if (typeof window === "undefined") return state;
  try {
    const raw = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as Partial<SessionShape> | null;
    for (const [k, v] of Object.entries(raw?.spin ?? {})) if (typeof v === "number" && Number.isFinite(v)) state.spin[k] = v;
    for (const [k, v] of Object.entries(raw?.camera ?? {}))
      if (v && isVec3((v as CameraPose).position) && isVec3((v as CameraPose).target)) state.camera[k] = v as CameraPose;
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

export const spatialSession = {
  getSpin: (assetId: string): number | undefined => read().spin[assetId],
  setSpin(assetId: string, radians: number) {
    read().spin[assetId] = radians % (Math.PI * 2);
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
};

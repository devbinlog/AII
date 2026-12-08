// Spatial (3D) read repository — a separate seam from the main RepositoryRegistry on purpose:
// WS-12 does not touch the WS-10 adapter interfaces. A Supabase adapter can implement
// `SpatialRepository` later (see docs/design/ws12-interactive-3d.md, "Supabase integration").
//
// Fans only read PUBLISHED scenes. Returned data is a deep-frozen copy, so no caller can
// mutate the stored snapshot (published versions are immutable).

import { SPATIAL_ASSET_FIXTURES, SPATIAL_PUBLISHED_SCENES } from "./fixtures";
import type { Asset3D, Scene3D, SceneType } from "./types";
import { namespacedSlot, withRequestNamespace } from "../mock/namespace";

export interface PublishedSpatialScene {
  scene: Scene3D;
  /** The assets the scene references (and only those). */
  assets: Asset3D[];
}

export interface SpatialRepository {
  /**
   * The published scene of one artist and scene type. "release" / "campaign" scenes also
   * need the subject id (a release or campaign of that artist); without it they are null.
   */
  getPublishedScene(artistId: string, sceneType: SceneType, subjectId?: string): Promise<PublishedSpatialScene | null>;
}

const subjectIdOf = (s: Scene3D): string | null =>
  s.subject ? (s.subject.kind === "release" ? s.subject.releaseId : s.subject.campaignId) : null;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

export function createFixtureSpatialRepository(scenes: readonly Scene3D[], assets: readonly Asset3D[]): SpatialRepository {
  return {
    async getPublishedScene(artistId, sceneType, subjectId) {
      const needsSubject = sceneType === "release" || sceneType === "campaign";
      if (needsSubject && !subjectId) return null;
      // Several published versions may exist (each immutable); fans see the newest.
      const scene = scenes
        .filter((s) => s.artistId === artistId && s.sceneType === sceneType && (!needsSubject || subjectIdOf(s) === subjectId))
        .reduce<Scene3D | undefined>((best, s) => (!best || s.version > best.version ? s : best), undefined);
      if (!scene) return null;
      const used = new Set(scene.placements.map((p) => p.assetId));
      return deepFreeze(
        structuredClone({ scene, assets: assets.filter((a) => a.artistId === artistId && used.has(a.assetId)) })
      );
    },
  };
}

// ── Drafts (WS-13 builder) ─────────────────────────────────────
//
// Mock semantics, stated plainly: drafts live in this server process's memory (kept on
// globalThis so dev hot reloads don't drop them). They survive browser reloads and
// navigation, NOT a server restart, and /api/dev/reset-mock clears them. Drafts are
// never read by public pages — those only call getPublishedScene().
//
// Concurrency contract: every save names the revision it was based on (null = "no draft
// yet"). A mismatch is a conflict and nothing is written — the same contract a database
// adapter would implement with a conditional UPDATE … WHERE revision = $base.

export interface SpatialDraft {
  artistId: string;
  sceneType: SceneType;
  scene: Scene3D;
  assets: Asset3D[];
  /** 1, 2, 3 … per (artist, scene type); bumps on every successful save. */
  revision: number;
  updatedAt: string;
  updatedBy: string;
  /** Published scene version the draft started from (null = started blank). */
  basedOnVersion: number | null;
}

export type SaveDraftResult =
  | { ok: true; draft: SpatialDraft }
  | { ok: false; reason: "conflict"; current: { revision: number; updatedAt: string } | null };

export interface SpatialDraftStore {
  getDraft(artistId: string, sceneType: SceneType): Promise<SpatialDraft | null>;
  saveDraft(input: {
    artistId: string;
    sceneType: SceneType;
    scene: Scene3D;
    assets: Asset3D[];
    baseRevision: number | null;
    updatedBy: string;
    basedOnVersion: number | null;
  }): Promise<SaveDraftResult>;
  /** Assets the artist may place (their library), deep-frozen copies. */
  listAssets(artistId: string): Promise<Asset3D[]>;
}

const draftKey = (artistId: string, sceneType: SceneType) => `${artistId}::${sceneType}`;

export function createMemoryDraftStore(map: Map<string, SpatialDraft>, library: readonly Asset3D[]): SpatialDraftStore {
  return {
    async getDraft(artistId, sceneType) {
      const d = map.get(draftKey(artistId, sceneType));
      return d ? deepFreeze(structuredClone(d)) : null;
    },
    async saveDraft(input) {
      const key = draftKey(input.artistId, input.sceneType);
      const current = map.get(key) ?? null;
      if ((current?.revision ?? null) !== input.baseRevision) {
        return { ok: false, reason: "conflict", current: current ? { revision: current.revision, updatedAt: current.updatedAt } : null };
      }
      const draft: SpatialDraft = {
        artistId: input.artistId,
        sceneType: input.sceneType,
        scene: structuredClone(input.scene),
        assets: structuredClone(input.assets),
        revision: (current?.revision ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: input.updatedBy,
        basedOnVersion: current ? current.basedOnVersion : input.basedOnVersion,
      };
      map.set(key, draft);
      return { ok: true, draft: deepFreeze(structuredClone(draft)) };
    },
    async listAssets(artistId) {
      return deepFreeze(structuredClone(library.filter((a) => a.artistId === artistId)));
    },
  };
}

const globalForDrafts = globalThis as typeof globalThis & { __aiiSpatialDrafts?: Map<string, SpatialDraft> };
const draftMap = (globalForDrafts.__aiiSpatialDrafts ??= new Map<string, SpatialDraft>());

/** Dev/E2E reset (called by /api/dev/reset-mock): the current namespace's drafts, else the shared ones. */
export function resetSpatialDrafts(): void {
  namespacedSlot("spatialDrafts", () => new Map<string, SpatialDraft>(), draftMap).clear();
}

/** MOCK_ONLY → in-memory drafts. Other data modes → null: no persistent adapter exists yet. */
export function getSpatialDraftStore(): SpatialDraftStore | null {
  if ((process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY") !== "MOCK_ONLY") return null;
  // E2E namespaces (WS-16): each namespace has its own draft map; otherwise the shared one.
  const inNamespace = (): SpatialDraftStore =>
    createMemoryDraftStore(namespacedSlot("spatialDrafts", () => new Map<string, SpatialDraft>(), draftMap), SPATIAL_ASSET_FIXTURES);
  const store: SpatialDraftStore = {
    getDraft: (...a) => inNamespace().getDraft(...a),
    saveDraft: (...a) => inNamespace().saveDraft(...a),
    listAssets: (...a) => inNamespace().listAssets(...a),
  };
  return withRequestNamespace(store);
}

const fixtureRepository = createFixtureSpatialRepository(SPATIAL_PUBLISHED_SCENES, SPATIAL_ASSET_FIXTURES);
const emptyRepository: SpatialRepository = { getPublishedScene: async () => null };

/**
 * MOCK_ONLY → fixture scenes. Any other data mode → no scenes yet (the 3D sections hide and
 * the space page shows its empty state) until a persistent adapter exists.
 */
export function getSpatialRepository(): SpatialRepository {
  return (process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY") === "MOCK_ONLY" ? fixtureRepository : emptyRepository;
}

// Spatial (3D) read repository — a separate seam from the main RepositoryRegistry on purpose:
// WS-12 does not touch the WS-10 adapter interfaces. A Supabase adapter can implement
// `SpatialRepository` later (see docs/design/ws12-interactive-3d.md, "Supabase integration").
//
// Fans only read PUBLISHED scenes. Returned data is a deep-frozen copy, so no caller can
// mutate the stored snapshot (published versions are immutable).

import { SPATIAL_ASSET_FIXTURES, SPATIAL_SCENE_FIXTURES } from "./fixtures";
import type { Asset3D, Scene3D, SceneType } from "./types";

export interface PublishedSpatialScene {
  scene: Scene3D;
  /** The assets the scene references (and only those). */
  assets: Asset3D[];
}

export interface SpatialRepository {
  getPublishedScene(artistId: string, sceneType: SceneType): Promise<PublishedSpatialScene | null>;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

export function createFixtureSpatialRepository(scenes: readonly Scene3D[], assets: readonly Asset3D[]): SpatialRepository {
  return {
    async getPublishedScene(artistId, sceneType) {
      const scene = scenes.find((s) => s.artistId === artistId && s.sceneType === sceneType);
      if (!scene) return null;
      const used = new Set(scene.placements.map((p) => p.assetId));
      return deepFreeze(
        structuredClone({ scene, assets: assets.filter((a) => a.artistId === artistId && used.has(a.assetId)) })
      );
    },
  };
}

const fixtureRepository = createFixtureSpatialRepository(SPATIAL_SCENE_FIXTURES, SPATIAL_ASSET_FIXTURES);
const emptyRepository: SpatialRepository = { getPublishedScene: async () => null };

/**
 * MOCK_ONLY → fixture scenes. Any other data mode → no scenes yet (the 3D sections hide and
 * the space page shows its empty state) until a persistent adapter exists.
 */
export function getSpatialRepository(): SpatialRepository {
  return (process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY") === "MOCK_ONLY" ? fixtureRepository : emptyRepository;
}

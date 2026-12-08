// Server-side data for the Studio 3D builder (page + API). Never used by public pages.

import type { Artist, Campaign, Release } from "@/types";
import { isPublicCampaign, isPublicRelease } from "@/lib/public-visibility";
import { getSpatialDraftStore, getSpatialRepository, type SpatialDraft } from "../repository";
import { toSpatialContent, type SpatialContent } from "../resolve";
import type { Asset3D, Scene3D, SceneType } from "../types";

/** The scene type the WS-13 builder edits (the immersive space; the profile object is a follow-up). */
export const BUILDER_SCENE_TYPE: SceneType = "immersive";

export interface BuilderTargets {
  releases: { id: string; title: string; public: boolean }[];
  campaigns: { id: string; title: string; public: boolean }[];
}

export interface BuilderState {
  /** False outside MOCK_ONLY: there is no persistent draft storage yet. */
  storage: "memory" | "unavailable";
  draft: SpatialDraft | null;
  published: { scene: Scene3D; assets: Asset3D[] } | null;
  library: Asset3D[];
  /** Public content, exactly what the fan viewer resolves against (used by Preview). */
  content: SpatialContent;
  /** Every release/campaign of the artist, for interaction targets (non-public ones are hidden in Preview). */
  targets: BuilderTargets;
}

export async function loadBuilderState(artist: Artist, releases: Release[], campaigns: Campaign[]): Promise<BuilderState> {
  const store = getSpatialDraftStore();
  const [draft, published, library] = await Promise.all([
    store ? store.getDraft(artist.id, BUILDER_SCENE_TYPE) : Promise.resolve(null),
    getSpatialRepository().getPublishedScene(artist.id, BUILDER_SCENE_TYPE),
    store ? store.listAssets(artist.id) : Promise.resolve([] as Asset3D[]),
  ]);
  const own = <T extends { artistId: string }>(xs: T[]) => xs.filter((x) => x.artistId === artist.id);
  return {
    storage: store ? "memory" : "unavailable",
    draft,
    published: published ? { scene: published.scene, assets: published.assets } : null,
    library,
    content: toSpatialContent(artist, releases, campaigns),
    targets: {
      releases: own(releases).map((r) => ({ id: r.id, title: r.title, public: isPublicRelease(r) })),
      campaigns: own(campaigns).map((c) => ({ id: c.id, title: c.title, public: isPublicCampaign(c) })),
    },
  };
}

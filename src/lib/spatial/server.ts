// Server-side entry: published scene + public content → ResolvedScene for a page.
import type { Artist, Campaign, Release } from "@/types";
import { getSpatialRepository } from "./repository";
import { resolveScene, toSpatialContent, type ResolveResult } from "./resolve";
import type { SceneType } from "./types";

export async function loadResolvedScene(
  artist: Artist,
  releases: Release[],
  campaigns: Campaign[],
  sceneType: SceneType
): Promise<ResolveResult | null> {
  const published = await getSpatialRepository().getPublishedScene(artist.id, sceneType);
  if (!published) return null;
  const result = resolveScene(published.scene, published.assets, toSpatialContent(artist, releases, campaigns));
  if (!result.ok) console.warn(`[spatial] scene for ${artist.slug} (${sceneType}) rejected`, result.issues);
  return result;
}

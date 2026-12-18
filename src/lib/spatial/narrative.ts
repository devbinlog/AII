// WS-17: the Artist Space read as a story — identity, releases, campaigns, then other objects.

import type { ResolvedPlacement } from "./resolve";

const KIND_ORDER: Record<ResolvedPlacement["kind"], number> = { artist: 0, release: 1, campaign: 2, object: 3 };

/** Selectable placements in story order, stable within a kind (scene order). */
export function narrativeOrder<T extends Pick<ResolvedPlacement, "kind" | "selectable">>(placements: readonly T[]): T[] {
  return placements
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p.selectable)
    .sort((a, b) => KIND_ORDER[a.p.kind] - KIND_ORDER[b.p.kind] || a.i - b.i)
    .map(({ p }) => p);
}

// WS-09 moderation decisions (pure — no I/O).
//
// Moderators are platform admins, and artist admins for their own artist's
// campaigns (canModerateCampaign). Every decision closes the artwork's open
// reports; none of them changes ownership or visibility (public/unlisted/private).

import type { ArtworkReportStatus, FanArtwork } from "@/types";

export const MODERATION_ACTIONS = ["approve", "reject", "hide", "restore"] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export type ModerationDecision =
  | { ok: true; update: Partial<Pick<FanArtwork, "status" | "moderationStatus">>; reports: Exclude<ArtworkReportStatus, "open"> }
  | { ok: false; code: string; message: string };

export function isModerationAction(value: unknown): value is ModerationAction {
  return typeof value === "string" && (MODERATION_ACTIONS as readonly string[]).includes(value);
}

/**
 * approve — a published artwork may be shown publicly (reports dismissed)
 * reject  — a published artwork is not shown; the creator may republish it for review
 * hide    — take a published artwork down after reports (status "flagged", creator locked out of status changes)
 * restore — undo a hide (back to published + approved; reports dismissed)
 */
export function decideModeration(artwork: FanArtwork, action: ModerationAction): ModerationDecision {
  const conflict = (message: string): ModerationDecision => ({ ok: false, code: "CONFLICT", message });
  switch (action) {
    case "approve":
      if (artwork.status !== "published") return conflict("Only published artworks can be approved");
      return { ok: true, update: { moderationStatus: "approved" }, reports: "dismissed" };
    case "reject":
      if (artwork.status !== "published") return conflict("Only published artworks can be rejected");
      return { ok: true, update: { moderationStatus: "removed" }, reports: "actioned" };
    case "hide":
      if (artwork.status !== "published") return conflict("Only published artworks can be hidden");
      return { ok: true, update: { status: "flagged", moderationStatus: "flagged" }, reports: "actioned" };
    case "restore":
      if (artwork.status !== "flagged") return conflict("Only hidden artworks can be restored");
      return { ok: true, update: { status: "published", moderationStatus: "approved" }, reports: "dismissed" };
  }
}

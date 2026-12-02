import type { ArtworkPermission, ArtworkStatus, ModerationStatus } from "@/types/domain";

/**
 * What a creator should understand about their own artwork, in the same terms
 * the artwork page uses. Display only: who can see an artwork is decided on the
 * server (canViewArtwork / isListedArtwork); this mirrors those rules for the
 * owner's lists so a card never says "Published" for work nobody else can see.
 */
export interface OwnerArtworkState {
  /** Short badge text. */
  label: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  /** One line on who can see it, or null when the badge says enough. */
  note: string | null;
  /** The creator may reopen it in the creator (the server re-checks). */
  editable: boolean;
}

export function ownerArtworkState(a: { status: ArtworkStatus; moderationStatus: ModerationStatus; permission: ArtworkPermission }): OwnerArtworkState {
  switch (a.status) {
    case "draft":
      return { label: "Draft", tone: "neutral", note: "Only you can see it.", editable: true };
    case "saved":
      return { label: "Saved", tone: "info", note: "Only you can see it.", editable: true };
    case "flagged":
      return { label: "Hidden", tone: "warning", note: "A moderator hid it after reports. Only you can see it.", editable: false };
    case "removed":
      return { label: "Removed", tone: "danger", note: null, editable: false };
    case "published":
      if (a.permission === "private") return { label: "Published", tone: "success", note: "Private: only you can see it.", editable: true };
      if (a.moderationStatus === "pending") return { label: "In review", tone: "warning", note: "Only you can see it until a moderator approves it.", editable: true };
      if (a.moderationStatus === "removed" || a.moderationStatus === "flagged") return { label: "Not approved", tone: "danger", note: "Only you can see it.", editable: true };
      if (a.permission === "unlisted") return { label: "Published", tone: "success", note: "Unlisted: only people with the link.", editable: true };
      return { label: "Published", tone: "success", note: null, editable: true };
  }
}

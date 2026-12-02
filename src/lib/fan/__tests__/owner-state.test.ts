import { describe, expect, it } from "vitest";
import { ownerArtworkState } from "../owner-state";
import { canViewArtwork } from "@/lib/auth/artwork-access";
import type { ArtworkPermission, ArtworkStatus, FanArtwork, ModerationStatus } from "@/types/domain";

const base = { status: "published" as ArtworkStatus, moderationStatus: "approved" as ModerationStatus, permission: "public" as ArtworkPermission };

describe("ownerArtworkState", () => {
  it("published, public and approved: plain Published", () => {
    expect(ownerArtworkState(base)).toMatchObject({ label: "Published", note: null, editable: true });
  });

  it("never says Published without saying who can see it when others cannot", () => {
    expect(ownerArtworkState({ ...base, moderationStatus: "pending" })).toMatchObject({ label: "In review", editable: true });
    expect(ownerArtworkState({ ...base, moderationStatus: "removed" })).toMatchObject({ label: "Not approved" });
    expect(ownerArtworkState({ ...base, permission: "private" }).note).toMatch(/only you/i);
    expect(ownerArtworkState({ ...base, permission: "unlisted" }).note).toMatch(/link/i);
  });

  it("a hidden (flagged) artwork cannot be reopened in the creator", () => {
    expect(ownerArtworkState({ ...base, status: "flagged", moderationStatus: "flagged" })).toMatchObject({ label: "Hidden", editable: false });
  });

  it("drafts and saved work are private and editable", () => {
    expect(ownerArtworkState({ ...base, status: "draft" })).toMatchObject({ label: "Draft", editable: true });
    expect(ownerArtworkState({ ...base, status: "saved" })).toMatchObject({ label: "Saved", editable: true });
  });

  it("'only you can see it' agrees with the server's view rule for an anonymous visitor", () => {
    const statuses: ArtworkStatus[] = ["draft", "saved", "published", "flagged"];
    const moderation: ModerationStatus[] = ["pending", "approved", "flagged", "removed"];
    const permissions: ArtworkPermission[] = ["public", "private"];
    for (const status of statuses)
      for (const moderationStatus of moderation)
        for (const permission of permissions) {
          const artwork = { id: "a", creatorId: "u1", status, moderationStatus, permission } as unknown as FanArtwork;
          const onlyOwner = /only you/i.test(ownerArtworkState({ status, moderationStatus, permission }).note ?? "");
          expect(onlyOwner, `${status}/${moderationStatus}/${permission}`).toBe(!canViewArtwork(artwork, null));
        }
  });
});

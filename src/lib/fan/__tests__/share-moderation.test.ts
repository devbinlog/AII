import { describe, expect, it } from "vitest";
import {
  deriveShareToken,
  generateShareKey,
  isWellFormedShareToken,
  shareTokenFromRequest,
  shareTokenMatches,
  shareUrlFor,
} from "../share-token";
import { decideModeration, isModerationAction } from "../moderation";
import { applyPublicationRules, canModerateCampaign, campaignRequiresReview, toArtworkResponse } from "@/lib/auth/artwork-access";
import type { Campaign, FanArtwork, Session } from "@/types";

const owner = { userId: "usr_owner", role: "fan", artistId: null, expiresAt: "2999-01-01T00:00:00Z" } as Session;
const other = { userId: "usr_other", role: "fan", artistId: null, expiresAt: "2999-01-01T00:00:00Z" } as Session;
const admin = { userId: "usr_admin", role: "platform_admin", artistId: null, expiresAt: "2999-01-01T00:00:00Z" } as Session;
const artistAdmin = { userId: "usr_aa", role: "artist_admin", artistId: "art_a", expiresAt: "2999-01-01T00:00:00Z" } as Session;

const reviewed = { moderationEnabled: true, autoPublishArtworks: false } as Campaign["participationPolicy"];
const open = { moderationEnabled: false, autoPublishArtworks: false } as Campaign["participationPolicy"];

function art(patch: Partial<FanArtwork> = {}): FanArtwork {
  return {
    id: "art_fw_1",
    creatorId: "usr_owner",
    permission: "private",
    status: "draft",
    moderationStatus: "pending",
    shareKey: null,
    sessionToken: "anon-secret",
    likedBy: ["usr_x"],
    title: "t",
    imageUrl: null,
    customization: { parameterValues: {}, deterministicSeed: 1 },
    ...patch,
  } as FanArtwork;
}

describe("share tokens (WS-09)", () => {
  it("keys and tokens are random, URL-safe and of fixed size", () => {
    const keys = new Set(Array.from({ length: 200 }, generateShareKey));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const token = deriveShareToken("art_fw_1", [...keys][0]!);
    expect(isWellFormedShareToken(token)).toBe(true);
  });

  it("a token is derived, not stored: it differs from the key and is bound to the artwork id", () => {
    const key = generateShareKey();
    const token = deriveShareToken("art_fw_1", key);
    expect(token).not.toContain(key);
    expect(deriveShareToken("art_fw_1", key)).toBe(token);
    expect(deriveShareToken("art_fw_2", key)).not.toBe(token);
  });

  it("matches only the current key's token", () => {
    const key = generateShareKey();
    const token = deriveShareToken("art_fw_1", key);
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: key }, token)).toBe(true);
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: generateShareKey() }, token)).toBe(false); // rotated
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: null }, token)).toBe(false); // revoked
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: key }, null)).toBe(false);
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: key }, key)).toBe(false); // the key is not a credential
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: key }, `${token}x`)).toBe(false);
    expect(shareTokenMatches({ id: "art_fw_1", shareKey: key }, "a".repeat(43))).toBe(false);
  });

  it("reads the token from the header first, then ?share=", () => {
    const headers = new Headers({ "x-artwork-share": "h" });
    expect(shareTokenFromRequest({ headers, nextUrl: new URL("http://x/a?share=q") })).toBe("h");
    expect(shareTokenFromRequest({ headers: new Headers(), nextUrl: new URL("http://x/a?share=q") })).toBe("q");
    expect(shareTokenFromRequest({ headers: new Headers() })).toBeNull();
  });

  it("share URLs carry the derived token", () => {
    const key = generateShareKey();
    expect(shareUrlFor("art_fw_1", key)).toBe(`/artworks/art_fw_1?share=${deriveShareToken("art_fw_1", key)}`);
  });
});

describe("toArtworkResponse", () => {
  it("never exposes the share key, recovery token or likers; the link only to the creator", () => {
    const shared = art({ permission: "unlisted", status: "published", moderationStatus: "approved", shareKey: generateShareKey() });
    const mine = toArtworkResponse(shared, owner);
    expect(mine.shareKey).toBeNull();
    expect(mine.sessionToken).toBeNull();
    expect(mine.likedBy).toEqual([]);
    expect(mine.shareUrl).toBe(shareUrlFor(shared.id, shared.shareKey!));
    expect(toArtworkResponse(shared, other).shareUrl).toBeNull();
    expect(toArtworkResponse(shared, admin).shareUrl).toBeNull();
    expect(toArtworkResponse(shared, null).shareUrl).toBeNull();
  });
});

describe("applyPublicationRules", () => {
  it("issues a share key when an artwork becomes unlisted and clears it when it leaves", () => {
    expect(applyPublicationRules({ permission: "unlisted" }, art(), owner, open).shareKey).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const unlisted = art({ permission: "unlisted", shareKey: "k".repeat(22) });
    expect(applyPublicationRules({ permission: "private" }, unlisted, owner, open).shareKey).toBeNull();
    expect(applyPublicationRules({ permission: "public" }, unlisted, owner, open).shareKey).toBeNull();
    // Staying unlisted keeps the link; choosing unlisted again after a revoke issues a fresh key.
    expect(applyPublicationRules({ permission: "unlisted" }, unlisted, owner, open)).not.toHaveProperty("shareKey");
    expect(applyPublicationRules({ permission: "unlisted" }, art({ permission: "unlisted" }), owner, open).shareKey).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(applyPublicationRules({ title: "x" }, unlisted, owner, open)).not.toHaveProperty("shareKey");
  });

  it("moderation OFF: publishing approves immediately", () => {
    expect(applyPublicationRules({ status: "published" }, art(), owner, open).moderationStatus).toBe("approved");
  });

  it("moderation ON: publishing waits for review; editing published content re-enters review", () => {
    expect(applyPublicationRules({ status: "published" }, art(), owner, reviewed).moderationStatus).toBe("pending");
    const approved = art({ status: "published", moderationStatus: "approved" });
    expect(applyPublicationRules({ title: "new title" }, approved, owner, reviewed).moderationStatus).toBe("pending");
    expect(applyPublicationRules({ title: "t" }, approved, owner, reviewed)).not.toHaveProperty("moderationStatus");
    expect(applyPublicationRules({ permission: "public" }, approved, owner, reviewed)).not.toHaveProperty("moderationStatus");
    // Rejected → republishing asks for another review.
    const rejected = art({ status: "published", moderationStatus: "removed" });
    expect(applyPublicationRules({ status: "published" }, rejected, owner, reviewed).moderationStatus).toBe("pending");
  });

  it("autoPublishArtworks overrides review", () => {
    expect(campaignRequiresReview({ moderationEnabled: true, autoPublishArtworks: true } as Campaign["participationPolicy"])).toBe(false);
    expect(campaignRequiresReview(reviewed)).toBe(true);
    expect(campaignRequiresReview(open)).toBe(false);
  });
});

describe("moderation decisions", () => {
  it("only known actions", () => {
    expect(isModerationAction("approve")).toBe(true);
    expect(isModerationAction("delete")).toBe(false);
    expect(isModerationAction(undefined)).toBe(false);
  });

  it("approve / reject / hide / restore change moderation state, never ownership or visibility", () => {
    const published = art({ status: "published", permission: "public" });
    const cases = [
      ["approve", { moderationStatus: "approved" }, "dismissed"],
      ["reject", { moderationStatus: "removed" }, "actioned"],
      ["hide", { status: "flagged", moderationStatus: "flagged" }, "actioned"],
    ] as const;
    for (const [action, update, reports] of cases) {
      const d = decideModeration(published, action);
      expect(d).toEqual({ ok: true, update, reports });
      if (d.ok) {
        expect(d.update).not.toHaveProperty("permission");
        expect(d.update).not.toHaveProperty("creatorId");
      }
    }
    expect(decideModeration(art({ status: "flagged" }), "restore")).toEqual({
      ok: true,
      update: { status: "published", moderationStatus: "approved" },
      reports: "dismissed",
    });
  });

  it("refuses decisions that do not fit the artwork's state", () => {
    expect(decideModeration(art({ status: "draft" }), "approve").ok).toBe(false);
    expect(decideModeration(art({ status: "saved" }), "hide").ok).toBe(false);
    expect(decideModeration(art({ status: "published" }), "restore").ok).toBe(false);
  });

  it("moderators: platform admins everywhere, artist admins for their own artist only", () => {
    expect(canModerateCampaign(admin, { artistId: "art_b" })).toBe(true);
    expect(canModerateCampaign(artistAdmin, { artistId: "art_a" })).toBe(true);
    expect(canModerateCampaign(artistAdmin, { artistId: "art_b" })).toBe(false);
    expect(canModerateCampaign(owner, { artistId: "art_a" })).toBe(false);
    expect(canModerateCampaign(null, { artistId: "art_a" })).toBe(false);
  });
});

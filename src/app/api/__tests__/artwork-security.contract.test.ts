// @vitest-environment node
/**
 * WS-09 security hardening contract (MOCK_ONLY — not Supabase RLS):
 * - unlisted artworks need an unpredictable share token; the id alone is a 404
 * - share links can be rotated and revoked; leaving "unlisted" kills them
 * - reports are recorded, never hide anything by themselves, one per fan
 * - moderation decisions need a moderator and are audited
 * - campaign moderationEnabled: published artworks wait for approval
 * - other fans' data and published experience versions stay untouched
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/repository", async () => {
  const { mockRegistry } = await import("@/lib/mock/adapters");
  return { getRepository: () => mockRegistry, resetRepository: () => {} };
});

import { getRepository } from "@/lib/repository";
import { POST as createArtwork } from "@/app/api/artworks/route";
import { GET as getArtwork, PATCH as patchArtwork, DELETE as deleteArtwork } from "@/app/api/artworks/[id]/route";
import { POST as likeArtwork } from "@/app/api/artworks/[id]/like/route";
import { POST as flagArtwork } from "@/app/api/artworks/[id]/flag/route";
import { POST as shareArtwork } from "@/app/api/artworks/[id]/share/route";
import { GET as moderationQueue } from "@/app/api/moderation/artworks/route";
import { POST as moderate } from "@/app/api/moderation/artworks/[id]/route";
import { GET as myArtworks } from "@/app/api/me/artworks/route";
import type { Campaign, FanArtwork } from "@/types";

const BASE = "http://localhost:3000";
const CAMPAIGN = "cmp_001";
const VERSION = "expv_001";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const custom = (editableParameters: Record<string, unknown> = {}, versionId = VERSION) => ({
  versionId,
  editableParameters,
  sceneStates: {},
  captureFrameMs: 0,
  deterministicSeed: 42,
});

type Init = { method?: string; cookie?: string; body?: unknown; share?: string };
function req(path: string, init: Init = {}) {
  const headers = new Headers();
  if (init.cookie) headers.set("cookie", `aii_session=${init.cookie}`);
  if (init.share) headers.set("x-artwork-share", init.share);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) } : {}),
  });
}

type ArtworkBody = FanArtwork & { shareUrl: string | null };
const login = async (email: string) => (await getRepository().auth.signIn(email, "any")).sessionToken;
const json = async <T>(res: Response) => (await res.json()) as T;
const tokenOf = (shareUrl: string) => new URL(shareUrl, BASE).searchParams.get("share")!;

let fan1: string;
let fan2: string;
let editor: string;
let artistAdmin: string;
let admin: string;

async function create(cookie = fan1): Promise<FanArtwork> {
  const res = await createArtwork(
    req("/api/artworks", { method: "POST", cookie, body: { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "SEC", customization: custom() } })
  );
  expect(res.status).toBe(201);
  return (await json<{ artwork: FanArtwork }>(res)).artwork;
}
const patch = (id: string, cookie: string | undefined, body: unknown, share?: string) =>
  patchArtwork(req(`/api/artworks/${id}`, { method: "PATCH", ...(cookie ? { cookie } : {}), body, ...(share ? { share } : {}) }), ctx(id));
async function publish(id: string, permission: "public" | "unlisted" | "private" = "public", cookie = fan1): Promise<ArtworkBody> {
  const res = await patch(id, cookie, { status: "published", permission });
  expect(res.status).toBe(200);
  return (await json<{ artwork: ArtworkBody }>(res)).artwork;
}
const get = (id: string, cookie?: string, share?: string, viaQuery = false) =>
  getArtwork(req(`/api/artworks/${id}${viaQuery && share ? `?share=${share}` : ""}`, { ...(cookie ? { cookie } : {}), ...(share && !viaQuery ? { share } : {}) }), ctx(id));
const flag = (id: string, cookie: string | undefined, body: unknown = { reason: "spam" }, share?: string) =>
  flagArtwork(req(`/api/artworks/${id}/flag`, { method: "POST", ...(cookie ? { cookie } : {}), body, ...(share ? { share } : {}) }), ctx(id));
const share = (id: string, cookie: string | undefined, action: unknown, token?: string) =>
  shareArtwork(req(`/api/artworks/${id}/share`, { method: "POST", ...(cookie ? { cookie } : {}), body: { action }, ...(token ? { share: token } : {}) }), ctx(id));
const decide = (id: string, cookie: string | undefined, action: unknown) =>
  moderate(req(`/api/moderation/artworks/${id}`, { method: "POST", ...(cookie ? { cookie } : {}), body: { action } }), ctx(id));
const listed = async (id: string, sort?: "top") =>
  (await getRepository().artwork.listByCampaign(CAMPAIGN, { page: 1, pageSize: 1000, ...(sort ? { sort } : {}) })).artworks.some((a) => a.id === id);

async function withPolicy<T>(p: Partial<Campaign["participationPolicy"]>, fn: () => Promise<T>): Promise<T> {
  const repo = getRepository();
  const before = (await repo.campaign.findById(CAMPAIGN))!.participationPolicy;
  await repo.campaign.update(CAMPAIGN, { participationPolicy: { ...before, ...p } });
  try {
    return await fn();
  } finally {
    await repo.campaign.update(CAMPAIGN, { participationPolicy: before });
  }
}

beforeAll(async () => {
  fan1 = await login("fan1@example.com");
  fan2 = await login("fan2@example.com");
  editor = await login("editor@freefallers.com");
  artistAdmin = await login("studio@freefallers.com");
  admin = await login("admin@aii.music");
  const policy = (await getRepository().campaign.findById(CAMPAIGN))!.participationPolicy;
  // Default for this file: no review (each moderation test turns it on explicitly).
  await getRepository().campaign.update(CAMPAIGN, { participationPolicy: { ...policy, maxArtworksPerUser: 0, moderationEnabled: false } });
});

describe("1–5 · unlisted share links", () => {
  it("1 · the id alone (and neighbouring ids) answer 404, indistinguishable from a missing artwork", async () => {
    const art = await create();
    await publish(art.id, "unlisted");
    const missing = await get("art_fw_does_not_exist");
    const guessed = await get(art.id);
    expect(guessed.status).toBe(404);
    expect(await guessed.json()).toEqual(await missing.json());
    expect((await get(art.id, fan2)).status).toBe(404);
    // Sequential guessing around the id finds nothing that is not listed.
    const n = Number(art.id.replace(/\D/g, ""));
    for (let i = n - 5; i <= n + 5; i++) {
      const id = `art_fw_${String(i).padStart(art.id.length - 7, "0")}`;
      const res = await get(id);
      if (res.status === 200) expect(await listed(id)).toBe(true);
    }
    // Likes, reports and share management through the id alone are 404 too.
    expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2 }), ctx(art.id))).status).toBe(404);
    expect((await flag(art.id, fan2)).status).toBe(404);
    expect((await share(art.id, fan2, "rotate")).status).toBe(404);
    expect(await listed(art.id)).toBe(false);
    expect(await listed(art.id, "top")).toBe(false);
  });

  it("2 · a valid share link opens it (header or ?share=), without exposing owner-only data", async () => {
    const art = await create();
    const mine = await publish(art.id, "unlisted");
    expect(mine.shareUrl).toMatch(new RegExp(`^/artworks/${art.id}\\?share=[A-Za-z0-9_-]{43}$`));
    expect(mine.shareKey).toBeNull(); // never sent, even to the creator
    const token = tokenOf(mine.shareUrl!);

    for (const res of [await get(art.id, undefined, token), await get(art.id, fan2, token, true)]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const { artwork } = await json<{ artwork: ArtworkBody }>(res);
      expect(artwork).toMatchObject({ shareUrl: null, shareKey: null, sessionToken: null, likedBy: [] });
    }
    // The stored value is not the credential.
    const stored = (await getRepository().artwork.findById(art.id))!;
    expect(stored.shareKey).toBeTruthy();
    expect(stored.shareKey).not.toBe(token);
    expect((await get(art.id, undefined, stored.shareKey!)).status).toBe(404);
    // Visitors with the link can like and report it.
    expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2, share: token }), ctx(art.id))).status).toBe(200);
    expect((await flag(art.id, fan2, { reason: "spam" }, token)).status).toBe(201);
  });

  it("3 · wrong, malformed, truncated or another artwork's tokens are refused", async () => {
    const a = await create();
    const b = await create();
    const tokenA = tokenOf((await publish(a.id, "unlisted")).shareUrl!);
    const tokenB = tokenOf((await publish(b.id, "unlisted")).shareUrl!);
    for (const bad of ["x", tokenA.slice(1), `${tokenA}A`, "A".repeat(43), tokenB, "../../etc", ""]) {
      expect((await get(a.id, undefined, bad)).status).toBe(404);
    }
    expect((await get(a.id, undefined, tokenA)).status).toBe(200);
  });

  it("4 · rotate invalidates earlier links; revoke stops sharing; only the creator manages the link", async () => {
    const art = await create();
    const first = tokenOf((await publish(art.id, "unlisted")).shareUrl!);

    expect((await share(art.id, undefined, "rotate")).status).toBe(401);
    expect((await share(art.id, fan2, "rotate", first)).status).toBe(403); // can see it, cannot manage it
    expect((await share(art.id, fan1, "bogus")).status).toBe(400);

    const rotated = await share(art.id, fan1, "rotate");
    expect(rotated.status).toBe(200);
    const second = tokenOf((await json<{ shareUrl: string }>(rotated)).shareUrl);
    expect(second).not.toBe(first);
    expect((await get(art.id, undefined, first)).status).toBe(404);
    expect((await get(art.id, undefined, second)).status).toBe(200);

    expect((await share(art.id, fan1, "revoke")).status).toBe(200);
    expect((await get(art.id, undefined, second)).status).toBe(404);
    expect((await get(art.id, fan1)).status).toBe(200);
    const { artwork } = await json<{ artwork: ArtworkBody }>(await get(art.id, fan1));
    expect(artwork.shareUrl).toBeNull();

    // Choosing "unlisted" again issues a fresh link; the revoked ones stay dead.
    const again = await json<{ artwork: ArtworkBody }>(await patch(art.id, fan1, { permission: "unlisted" }));
    const third = tokenOf(again.artwork.shareUrl!);
    expect([first, second]).not.toContain(third);
    expect((await get(art.id, undefined, third)).status).toBe(200);

    const { entries } = await getRepository().audit.list({ page: 1, pageSize: 1000, actorId: "usr_fan_001" });
    const actions = entries.filter((e) => e.resourceId === art.id).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["artwork.share_rotated", "artwork.share_revoked"]));
    // Audit entries never carry the token.
    expect(JSON.stringify(entries)).not.toContain(second);

    // Public artworks have no share link to manage.
    const pub = await create();
    await publish(pub.id, "public");
    expect((await share(pub.id, fan1, "rotate")).status).toBe(409);
  });

  it("5 · switching to private (or public and back) kills the link for good", async () => {
    const art = await create();
    const token = tokenOf((await publish(art.id, "unlisted")).shareUrl!);
    expect((await patch(art.id, fan1, { permission: "private" })).status).toBe(200);
    expect((await get(art.id, undefined, token)).status).toBe(404);
    expect((await getRepository().artwork.findById(art.id))!.shareKey).toBeNull();

    const back = await json<{ artwork: ArtworkBody }>(await patch(art.id, fan1, { permission: "unlisted" }));
    expect((await get(art.id, undefined, token)).status).toBe(404);
    expect((await get(art.id, undefined, tokenOf(back.artwork.shareUrl!))).status).toBe(200);

    await patch(art.id, fan1, { permission: "public" });
    expect((await getRepository().artwork.findById(art.id))!.shareKey).toBeNull();
    expect((await get(art.id, undefined, tokenOf(back.artwork.shareUrl!))).status).toBe(200); // public now: anyone
    await patch(art.id, fan1, { permission: "unlisted" });
    expect((await get(art.id, undefined, tokenOf(back.artwork.shareUrl!))).status).toBe(404);
  });

  it("the creator's own list carries their share links; nobody else's responses do", async () => {
    const art = await create();
    const mine = await publish(art.id, "unlisted");
    const res = await myArtworks(req("/api/me/artworks?pageSize=200", { cookie: fan1 }));
    const { artworks } = await json<{ artworks: ArtworkBody[] }>(res);
    const row = artworks.find((a) => a.id === art.id)!;
    expect(row.shareUrl).toBe(mine.shareUrl);
    expect(row.shareKey).toBeNull();
    // A platform admin can see the artwork but never its link.
    const { artwork } = await json<{ artwork: ArtworkBody }>(await get(art.id, admin));
    expect(artwork.shareUrl).toBeNull();
  });
});

describe("6–7 · other fans and other artists", () => {
  it("6 · another fan cannot edit or delete — 404 without the link, 403 with it — and nothing changes", async () => {
    const art = await create();
    const token = tokenOf((await publish(art.id, "unlisted")).shareUrl!);
    expect((await patch(art.id, fan2, { title: "pwn" })).status).toBe(404);
    expect((await patch(art.id, fan2, { title: "pwn", permission: "public" }, token)).status).toBe(403);
    expect((await share(art.id, fan2, "revoke", token)).status).toBe(403);
    expect((await deleteArtwork(req(`/api/artworks/${art.id}`, { method: "DELETE", cookie: fan2, share: token }), ctx(art.id))).status).toBe(403);
    // Fans cannot set moderation fields or the share key through PATCH.
    await patch(art.id, fan1, { moderationStatus: "approved", shareKey: "k".repeat(22), status: "flagged" });
    const after = (await getRepository().artwork.findById(art.id))!;
    expect(after).toMatchObject({ title: "SEC", permission: "unlisted", status: "published", creatorId: "usr_fan_001" });
    expect(after.shareKey).not.toBe("k".repeat(22));
  });

  it("7 · an artwork never moves to another artist's ExperienceVersion", async () => {
    const repo = getRepository();
    const other = await repo.artist.create({ slug: "ws09-sec-other", name: "Other", bio: "", genre: [] }, "test");
    const scene = await repo.scene.create({ artistId: other.id, name: "S", canvasWidth: 1280, canvasHeight: 720 }, "test");
    const exp = await repo.experience.create({ artistId: other.id, title: "Foreign", description: "" });
    await repo.experience.update(exp.id, { scenes: [{ sceneId: scene.id, order: 0, transitionType: "cut", transitionDuration: 0 }] });
    const foreign = await repo.experience.publish(exp.id, "test");

    const created = await createArtwork(
      req("/api/artworks", { method: "POST", cookie: fan1, body: { campaignId: CAMPAIGN, experienceVersionId: foreign.id, title: "x", customization: custom({}, foreign.id) } })
    );
    expect(created.status).toBe(400);

    const art = await create();
    expect((await patch(art.id, fan1, { customization: custom({}, foreign.id) })).status).toBe(400);
    await patch(art.id, fan1, { experienceVersionId: foreign.id, campaignId: "cmp_other" });
    expect((await repo.artwork.findById(art.id))!).toMatchObject({ experienceVersionId: VERSION, campaignId: CAMPAIGN });
  });
});

describe("8–11 · reports and moderator actions", () => {
  it("8 · reports alone never hide an artwork — not one, not several", async () => {
    const art = await create();
    await publish(art.id);
    expect((await flag(art.id, fan2)).status).toBe(201);
    expect((await flag(art.id, editor, { reason: "offensive" })).status).toBe(201);
    expect((await flag(art.id, admin, { reason: "copyright" })).status).toBe(201);
    const stored = (await getRepository().artwork.findById(art.id))!;
    expect(stored).toMatchObject({ status: "published", moderationStatus: "approved", permission: "public" });
    expect(await listed(art.id)).toBe(true);
    expect((await get(art.id)).status).toBe(200);
    expect(await getRepository().artwork.listReports({ artworkId: art.id, status: "open" })).toHaveLength(3);
  });

  it("9–10 · one open report per fan; no reporting your own work; the reason is validated", async () => {
    const art = await create();
    await publish(art.id);
    expect((await flag(art.id, undefined)).status).toBe(401);
    expect((await flag(art.id, fan1)).status).toBe(400); // own artwork
    expect((await flag(art.id, fan2, {})).status).toBe(400);
    expect((await flag(art.id, fan2, { reason: "   " })).status).toBe(400);
    expect((await flag(art.id, fan2, { reason: 42 })).status).toBe(400);
    expect((await flag(art.id, fan2, { reason: "x".repeat(501) })).status).toBe(400);
    expect((await flag(art.id, fan2, "{oops")).status).toBe(400);

    expect((await flag(art.id, fan2, { reason: "  spam  " })).status).toBe(201);
    const dup = await flag(art.id, fan2, { reason: "spam again" });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ error: { code: "ALREADY_REPORTED" } });
    const reports = await getRepository().artwork.listReports({ artworkId: art.id });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ reporterId: "usr_fan_002", reason: "spam", status: "open" });
  });

  it("11 · fans, editors and anonymous visitors cannot moderate or read the queue; other artists' admins cannot reach the artwork", async () => {
    const art = await create();
    await publish(art.id);
    await flag(art.id, fan2);
    expect((await decide(art.id, undefined, "hide")).status).toBe(401);
    expect((await decide(art.id, fan2, "hide")).status).toBe(403);
    expect((await decide(art.id, fan1, "approve")).status).toBe(403); // not even the creator
    expect((await decide(art.id, editor, "hide")).status).toBe(403);
    expect((await moderationQueue(req("/api/moderation/artworks", { cookie: fan2 }))).status).toBe(403);
    expect((await moderationQueue(req("/api/moderation/artworks"))).status).toBe(401);
    expect((await getRepository().artwork.findById(art.id))!.status).toBe("published");

    // The Freefallers admin moderates Freefallers campaigns only.
    const repo = getRepository();
    const campaign = (await repo.campaign.findById(CAMPAIGN))!;
    await repo.campaign.update(CAMPAIGN, { artistId: "art_someone_else" } as never);
    try {
      expect((await decide(art.id, artistAdmin, "hide")).status).toBe(404);
      const { reported } = await json<{ reported: { artwork: FanArtwork }[] }>(await moderationQueue(req("/api/moderation/artworks", { cookie: artistAdmin })));
      expect(reported.some((r) => r.artwork.id === art.id)).toBe(false);
    } finally {
      await repo.campaign.update(CAMPAIGN, { artistId: campaign.artistId } as never);
    }
    expect((await decide(art.id, artistAdmin, "bogus")).status).toBe(400);
    expect((await decide(art.id, artistAdmin, "restore")).status).toBe(409); // not hidden
  });

  it("a moderator's hide applies to gallery, ranking and direct links alike, closes reports and is audited; restore undoes it", async () => {
    const art = await create();
    await publish(art.id);
    await flag(art.id, fan2);
    const { reported } = await json<{ reported: { artwork: FanArtwork; reports: { reason: string }[] }[] }>(
      await moderationQueue(req("/api/moderation/artworks", { cookie: artistAdmin }))
    );
    expect(reported.find((r) => r.artwork.id === art.id)?.reports).toEqual([expect.objectContaining({ reason: "spam" })]);

    const hide = await decide(art.id, artistAdmin, "hide");
    expect(hide.status).toBe(200);
    expect(await hide.json()).toMatchObject({ resolvedReports: 1, artwork: { status: "flagged" } });
    expect(await listed(art.id)).toBe(false);
    expect(await listed(art.id, "top")).toBe(false);
    expect((await get(art.id)).status).toBe(404);
    expect((await get(art.id, fan2)).status).toBe(404);
    expect((await get(art.id, fan1)).status).toBe(200);
    expect((await patch(art.id, fan1, { status: "published" })).status).toBe(403); // locked by moderation
    expect(await getRepository().artwork.listReports({ artworkId: art.id, status: "open" })).toHaveLength(0);
    // A new report after the decision is a new open report (not a duplicate of a closed one) — but it is 404 now.
    expect((await flag(art.id, fan2)).status).toBe(404);

    const { entries } = await getRepository().audit.list({ page: 1, pageSize: 1000, action: "artwork.moderated" });
    expect(entries.some((e) => e.resourceId === art.id && e.actorId === "usr_art_001" && e.metadata?.["action"] === "hide")).toBe(true);

    expect((await decide(art.id, admin, "restore")).status).toBe(200);
    expect(await listed(art.id)).toBe(true);
    expect((await get(art.id)).status).toBe(200);
  });

  it("moderators never see or act on private artworks", async () => {
    const art = await create();
    await publish(art.id);
    await flag(art.id, fan2);
    await patch(art.id, fan1, { permission: "private" });
    expect((await decide(art.id, admin, "hide")).status).toBe(404);
    const { reported, pending } = await json<{ reported: { artwork: FanArtwork }[]; pending: FanArtwork[] }>(
      await moderationQueue(req("/api/moderation/artworks", { cookie: admin }))
    );
    expect(reported.some((r) => r.artwork.id === art.id)).toBe(false);
    expect(pending.some((a) => a.id === art.id)).toBe(false);
  });
});

describe("12–14 · campaign moderation policy", () => {
  it("12 · moderation ON: a published artwork waits for approval — owner sees it, nobody else does", async () => {
    await withPolicy({ moderationEnabled: true, autoPublishArtworks: false }, async () => {
      const art = await create();
      const mine = await publish(art.id, "public");
      expect(mine).toMatchObject({ status: "published", moderationStatus: "pending" });
      expect(await listed(art.id)).toBe(false);
      expect(await listed(art.id, "top")).toBe(false);
      expect((await get(art.id)).status).toBe(404);
      expect((await get(art.id, fan2)).status).toBe(404);
      expect((await get(art.id, fan1)).status).toBe(200);
      expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2 }), ctx(art.id))).status).toBe(404);

      // Unlisted + pending: even a valid link does not open it before approval.
      const u = await create();
      const token = tokenOf((await publish(u.id, "unlisted")).shareUrl!);
      expect((await get(u.id, undefined, token)).status).toBe(404);

      const { pending } = await json<{ pending: FanArtwork[] }>(await moderationQueue(req("/api/moderation/artworks", { cookie: artistAdmin })));
      expect(pending.map((a) => a.id)).toEqual(expect.arrayContaining([art.id, u.id]));
      expect(pending.every((a) => a.shareKey === null && a.sessionToken === null)).toBe(true);

      expect((await decide(u.id, admin, "approve")).status).toBe(200);
      expect((await get(u.id, undefined, token)).status).toBe(200);
      expect((await get(u.id)).status).toBe(404); // still unlisted
      expect(await listed(u.id)).toBe(false);
    });
  });

  it("13 · moderation OFF (or autoPublishArtworks): publishing is immediate, as before", async () => {
    const art = await create();
    expect(await publish(art.id)).toMatchObject({ moderationStatus: "approved" });
    expect(await listed(art.id)).toBe(true);
    expect((await get(art.id)).status).toBe(200);
    await withPolicy({ moderationEnabled: true, autoPublishArtworks: true }, async () => {
      const auto = await create();
      expect(await publish(auto.id)).toMatchObject({ moderationStatus: "approved" });
      expect(await listed(auto.id)).toBe(true);
    });
  });

  it("14 · approve and reject keep the gallery and direct links in step; a rejected artwork can ask again", async () => {
    await withPolicy({ moderationEnabled: true, autoPublishArtworks: false }, async () => {
      const ok = await create();
      const no = await create();
      await publish(ok.id);
      await publish(no.id);

      expect((await decide(ok.id, artistAdmin, "approve")).status).toBe(200);
      expect(await listed(ok.id)).toBe(true);
      expect((await get(ok.id)).status).toBe(200);

      expect((await decide(no.id, artistAdmin, "reject")).status).toBe(200);
      expect(await listed(no.id)).toBe(false);
      expect((await get(no.id)).status).toBe(404);
      const own = await json<{ artwork: FanArtwork }>(await get(no.id, fan1));
      expect(own.artwork.moderationStatus).toBe("removed");

      // Ask again → back to pending (still hidden) → approve → visible.
      expect(await publish(no.id)).toMatchObject({ moderationStatus: "pending" });
      expect((await get(no.id)).status).toBe(404);
      await decide(no.id, admin, "approve");
      expect(await listed(no.id)).toBe(true);

      // Editing approved content in a reviewed campaign sends it back to review.
      expect((await patch(ok.id, fan1, { title: "changed" })).status).toBe(200);
      expect(await listed(ok.id)).toBe(false);
      expect((await get(ok.id)).status).toBe(404);

      // Drafts cannot be approved.
      const draft = await create();
      await patch(draft.id, fan1, { permission: "public" });
      expect((await decide(draft.id, admin, "approve")).status).toBe(409);
    });
  });
});

describe("15 · published ExperienceVersion integrity", () => {
  it("sharing, reporting and moderation never touch the published version snapshot", async () => {
    const repo = getRepository();
    const before = structuredClone((await repo.experience.findVersionById(VERSION))!);
    await withPolicy({ moderationEnabled: true, autoPublishArtworks: false }, async () => {
      const art = await create();
      await publish(art.id, "unlisted");
      await share(art.id, fan1, "rotate");
      await decide(art.id, admin, "approve");
      await patch(art.id, fan1, { permission: "public" });
      await flag(art.id, fan2);
      await decide(art.id, admin, "hide");
      await decide(art.id, admin, "restore");
      expect((await repo.artwork.findById(art.id))!.experienceVersionId).toBe(VERSION);
    });
    expect(await repo.experience.findVersionById(VERSION)).toEqual(before);
  });
});

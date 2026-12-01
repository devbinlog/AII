// @vitest-environment node
/**
 * WS-09 contract: fan artwork creation integrity, visibility/ownership,
 * gallery listing and ranking, likes, reports, deletion and the relation to
 * immutable published experience versions. Route handlers are called directly
 * against the mock repository (MOCK_ONLY — not Supabase RLS).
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
import { POST as likeArtwork, DELETE as unlikeArtwork } from "@/app/api/artworks/[id]/like/route";
import { POST as flagArtwork } from "@/app/api/artworks/[id]/flag/route";
import { POST as moderate } from "@/app/api/moderation/artworks/[id]/route";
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

function req(path: string, init: { method?: string; cookie?: string; body?: unknown } = {}) {
  const headers = new Headers();
  if (init.cookie) headers.set("cookie", `aii_session=${init.cookie}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) } : {}),
  });
}

const login = async (email: string) => (await getRepository().auth.signIn(email, "any")).sessionToken;
const body = async <T>(res: Response) => (await res.json()) as T;

async function post(cookie: string | undefined, payload: Record<string, unknown>) {
  return createArtwork(req("/api/artworks", { method: "POST", ...(cookie ? { cookie } : {}), body: payload }));
}

async function create(cookie: string, extra: Record<string, unknown> = {}): Promise<FanArtwork> {
  const res = await post(cookie, { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "WS09", customization: custom(), ...extra });
  expect(res.status).toBe(201);
  return (await body<{ artwork: FanArtwork }>(res)).artwork;
}

async function publish(cookie: string, id: string, permission: "public" | "unlisted" | "private" = "public") {
  const res = await patchArtwork(req(`/api/artworks/${id}`, { method: "PATCH", cookie, body: { status: "published", permission } }), ctx(id));
  expect(res.status).toBe(200);
}

const gallery = async (sort?: "top") => (await getRepository().artwork.listByCampaign(CAMPAIGN, { page: 1, pageSize: 500, ...(sort ? { sort } : {}) }));
const get = (id: string, cookie?: string) => getArtwork(req(`/api/artworks/${id}`, cookie ? { cookie } : {}), ctx(id));

let fan1: string;
let fan2: string;
let admin: string;
let originalPolicy: Campaign["participationPolicy"];

beforeAll(async () => {
  fan1 = await login("fan1@example.com");
  fan2 = await login("fan2@example.com");
  admin = await login("admin@aii.music");
  originalPolicy = (await getRepository().campaign.findById(CAMPAIGN))!.participationPolicy;
  // Immediate publishing (moderation OFF) is what this suite checks; review is
  // covered in artwork-security.contract.test.ts.
  await getRepository().campaign.update(CAMPAIGN, { participationPolicy: { ...originalPolicy, maxArtworksPerUser: 0, moderationEnabled: false } });
});

async function withPolicy<T>(patch: Partial<Campaign["participationPolicy"]>, fn: () => Promise<T>): Promise<T> {
  const repo = getRepository();
  const before = (await repo.campaign.findById(CAMPAIGN))!.participationPolicy;
  await repo.campaign.update(CAMPAIGN, { participationPolicy: { ...before, ...patch } });
  try {
    return await fn();
  } finally {
    await repo.campaign.update(CAMPAIGN, { participationPolicy: before });
  }
}

describe("POST /api/artworks — creation integrity", () => {
  it("400 (not 500) for malformed JSON; 400 for bad titles", async () => {
    const malformed = await createArtwork(req("/api/artworks", { method: "POST", cookie: fan1, body: "{oops" }));
    expect(malformed.status).toBe(400);
    expect((await post(fan1, { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: " ", customization: custom() })).status).toBe(400);
    expect((await post(fan1, { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "x".repeat(201), customization: custom() })).status).toBe(400);
  });

  it("always creates a private draft owned by the caller, ignoring client-sent state", async () => {
    const res = await post(fan1, {
      campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "  Mine  ", customization: custom({ ep_001: "#00ff00" }),
      status: "published", permission: "public", creatorId: "usr_fan_002", likeCount: 99,
    });
    expect(res.status).toBe(201);
    const { artwork } = await body<{ artwork: FanArtwork }>(res);
    expect(artwork).toMatchObject({ status: "draft", permission: "private", creatorId: "usr_fan_001", likeCount: 0, title: "Mine" });
    expect(artwork.customization.editableParameters).toEqual({ ep_001: "#00ff00" });
  });

  it("rejects versions that do not belong to the campaign's experience", async () => {
    const repo = getRepository();
    // A real published version of a different experience (another artist).
    const other = await repo.artist.create({ slug: "ws09-other", name: "Other", bio: "", genre: [] }, "test");
    const scene = await repo.scene.create({ artistId: other.id, name: "S", canvasWidth: 1280, canvasHeight: 720 }, "test");
    const exp = await repo.experience.create({ artistId: other.id, title: "Foreign", description: "" });
    await repo.experience.update(exp.id, { scenes: [{ sceneId: scene.id, order: 0, transitionType: "cut", transitionDuration: 0 }] });
    const foreign = await repo.experience.publish(exp.id, "test");

    const attempt = (versionId: string) => post(fan1, { campaignId: CAMPAIGN, experienceVersionId: versionId, title: "x", customization: custom({}, versionId) });
    expect((await attempt(foreign.id)).status).toBe(400);
    expect((await attempt("expv_does_not_exist")).status).toBe(400);
  });

  it("rejects customizations that do not fit the version's fan parameters", async () => {
    const attempt = (c: unknown) => post(fan1, { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "x", customization: c });
    expect((await attempt(custom({}, "expv_other"))).status).toBe(400);
    expect((await attempt(custom({ ep_404: "#fff" }))).status).toBe(400);
    expect((await attempt(custom({ ep_002: 5 }))).status).toBe(400); // Title Opacity is 0–1
    expect((await attempt(custom({ ep_001: "javascript:alert(1)" }))).status).toBe(400);
    expect((await attempt({ ...custom(), sceneStates: { scn_001: { pad: "x".repeat(20_000) } } })).status).toBe(400);
    expect((await attempt(null)).status).toBe(400);
  });

  it("enforces campaign state and participation policy", async () => {
    const repo = getRepository();
    const payload = { campaignId: CAMPAIGN, experienceVersionId: VERSION, title: "x", customization: custom() };
    expect((await post(fan1, { ...payload, campaignId: "cmp_missing" })).status).toBe(404);

    await withPolicy({ requireLogin: true }, async () => {
      expect((await post(undefined, payload)).status).toBe(401);
    });
    await withPolicy({ allowAnonymousCreate: false }, async () => {
      expect((await post(undefined, payload)).status).toBe(401);
    });
    await withPolicy({ maxArtworksPerUser: 1 }, async () => {
      const fresh = await login("fan2@example.com");
      const { artworks } = await repo.artwork.listByUser("usr_fan_002", { page: 1, pageSize: 1000 });
      const already = artworks.filter((a) => a.campaignId === CAMPAIGN).length;
      const res = await post(fresh, payload);
      expect(res.status).toBe(already >= 1 ? 409 : 201);
      expect((await post(fresh, payload)).status).toBe(409);
    });

    const campaign = (await repo.campaign.findById(CAMPAIGN))!;
    await repo.campaign.update(CAMPAIGN, { status: "ended" } as never);
    try {
      expect((await post(fan1, payload)).status).toBe(403);
    } finally {
      await repo.campaign.update(CAMPAIGN, { status: campaign.status } as never);
    }
    await repo.campaign.update(CAMPAIGN, { status: "draft" } as never);
    try {
      expect((await post(fan1, payload)).status).toBe(404); // drafts look missing
    } finally {
      await repo.campaign.update(CAMPAIGN, { status: campaign.status } as never);
    }
  });
});

describe("Visibility and ownership (server-enforced)", () => {
  it("private → unlisted → public → private transitions", async () => {
    const art = await create(fan1);
    // private draft: owner only, everyone else 404 (no existence leak)
    expect((await get(art.id)).status).toBe(404);
    expect((await get(art.id, fan2)).status).toBe(404);
    expect((await get(art.id, fan1)).status).toBe(200);
    expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2 }), ctx(art.id))).status).toBe(404);

    await publish(fan1, art.id, "unlisted");
    // WS-09: the id alone no longer opens an unlisted artwork; its share link does.
    expect((await get(art.id)).status).toBe(404);
    const { artwork: mine } = await body<{ artwork: { shareUrl: string } }>(await get(art.id, fan1));
    const viaLink = await getArtwork(req(`/api/artworks/${art.id}?${mine.shareUrl.split("?")[1]}`), ctx(art.id));
    expect(viaLink.status).toBe(200);
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(false);

    await publish(fan1, art.id, "public");
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(true);

    // Unpublishing to private removes it from the gallery and from direct access.
    const res = await patchArtwork(req(`/api/artworks/${art.id}`, { method: "PATCH", cookie: fan1, body: { permission: "private" } }), ctx(art.id));
    expect(res.status).toBe(200);
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(false);
    expect((await get(art.id)).status).toBe(404);
  });

  it("another fan cannot edit or delete a public artwork (403), and it stays unchanged", async () => {
    const art = await create(fan1);
    await publish(fan1, art.id);
    expect((await patchArtwork(req(`/api/artworks/${art.id}`, { method: "PATCH", cookie: fan2, body: { title: "pwn", permission: "private" } }), ctx(art.id))).status).toBe(403);
    expect((await deleteArtwork(req(`/api/artworks/${art.id}`, { method: "DELETE", cookie: fan2 }), ctx(art.id))).status).toBe(403);
    const after = (await getRepository().artwork.findById(art.id))!;
    expect(after).toMatchObject({ title: "WS09", permission: "public" });
  });

  it("customization edits are validated against the artwork's own version; imageUrl is restricted", async () => {
    const art = await create(fan1);
    const patch = (b: unknown) => patchArtwork(req(`/api/artworks/${art.id}`, { method: "PATCH", cookie: fan1, body: b }), ctx(art.id));
    expect((await patch({ customization: custom({ ep_001: "#123456" }) })).status).toBe(200);
    expect((await patch({ customization: custom({ ep_002: 9 }) })).status).toBe(400);
    expect((await patch({ customization: custom({}, "expv_other") })).status).toBe(400);
    expect((await patch({ imageUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await patch({ imageUrl: "data:image/png;base64,AAAA" })).status).toBe(400);
    expect((await patch({ imageUrl: "https://cdn.example/a.png" })).status).toBe(200);
    expect((await getRepository().artwork.findById(art.id))!.customization.editableParameters).toEqual({ ep_001: "#123456" });
  });

  it("deleted artworks are gone from direct links and the gallery", async () => {
    const art = await create(fan1);
    await publish(fan1, art.id);
    expect((await deleteArtwork(req(`/api/artworks/${art.id}`, { method: "DELETE", cookie: fan1 }), ctx(art.id))).status).toBe(200);
    expect((await get(art.id)).status).toBe(404);
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(false);
  });
});

describe("Gallery listing and ranking", () => {
  it("returns only published + public artworks, and totals count only those", async () => {
    const draft = await create(fan1);
    const unlisted = await create(fan1);
    await publish(fan1, unlisted.id, "unlisted");
    const privatePublished = await create(fan1);
    await publish(fan1, privatePublished.id, "private");
    const listed = await create(fan1);
    await publish(fan1, listed.id);

    const { artworks, total } = await gallery();
    const ids = artworks.map((a) => a.id);
    expect(ids).toContain(listed.id);
    for (const hidden of [draft.id, unlisted.id, privatePublished.id]) expect(ids).not.toContain(hidden);
    expect(artworks.every((a) => a.status === "published" && a.permission === "public")).toBe(true);
    expect(total).toBe(artworks.length);

    // Pagination never pads pages with hidden artworks.
    const page1 = await getRepository().artwork.listByCampaign(CAMPAIGN, { page: 1, pageSize: 1 });
    expect(page1.artworks).toHaveLength(1);
    expect(page1.total).toBe(total);
  });

  it("newest first by default; 'top' ranks by likes and only ever ranks listed artworks", async () => {
    const a = await create(fan1, { title: "rank-a" });
    const b = await create(fan1, { title: "rank-b" });
    await publish(fan1, a.id);
    await publish(fan1, b.id);
    expect((await gallery()).artworks[0]!.id).toBe(b.id);

    await likeArtwork(req(`/api/artworks/${a.id}/like`, { method: "POST", cookie: fan2 }), ctx(a.id));
    await likeArtwork(req(`/api/artworks/${a.id}/like`, { method: "POST", cookie: admin }), ctx(a.id));
    const top = (await gallery("top")).artworks;
    expect(top.findIndex((x) => x.id === a.id)).toBeLessThan(top.findIndex((x) => x.id === b.id));
    for (let i = 1; i < top.length; i++) expect(top[i - 1]!.likeCount).toBeGreaterThanOrEqual(top[i]!.likeCount);

    // A popular artwork that is made unlisted leaves the ranking.
    await publish(fan1, a.id, "unlisted");
    expect((await gallery("top")).artworks.some((x) => x.id === a.id)).toBe(false);
  });
});

describe("Likes and reports", () => {
  it("a fan's repeated likes count once; unlike reverts; anonymous cannot like", async () => {
    const art = await create(fan1);
    await publish(fan1, art.id);
    const like = () => likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2 }), ctx(art.id));
    expect((await like()).status).toBe(200);
    expect((await like()).status).toBe(200);
    expect((await getRepository().artwork.findById(art.id))!.likeCount).toBe(1);
    expect((await unlikeArtwork(req(`/api/artworks/${art.id}/like`, { method: "DELETE", cookie: fan2 }), ctx(art.id))).status).toBe(200);
    expect((await getRepository().artwork.findById(art.id))!.likeCount).toBe(0);
    expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST" }), ctx(art.id))).status).toBe(401);
  });

  it("a report alone hides nothing; once a moderator hides it, it is gone from the gallery and others' direct links; creator and admin still see it", async () => {
    const art = await create(fan1);
    await publish(fan1, art.id);
    // Creators cannot report their own work.
    expect((await flagArtwork(req(`/api/artworks/${art.id}/flag`, { method: "POST", cookie: fan1, body: { reason: "x" } }), ctx(art.id))).status).toBe(400);
    expect((await flagArtwork(req(`/api/artworks/${art.id}/flag`, { method: "POST", body: {} }), ctx(art.id))).status).toBe(401);

    // WS-09: the report is recorded (201) and the artwork stays listed and viewable.
    expect((await flagArtwork(req(`/api/artworks/${art.id}/flag`, { method: "POST", cookie: fan2, body: { reason: "spam" } }), ctx(art.id))).status).toBe(201);
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(true);
    expect((await get(art.id)).status).toBe(200);

    const hide = await moderate(req(`/api/moderation/artworks/${art.id}`, { method: "POST", cookie: admin, body: { action: "hide" } }), ctx(art.id));
    expect(hide.status).toBe(200);
    expect((await gallery()).artworks.some((a) => a.id === art.id)).toBe(false);
    expect((await get(art.id)).status).toBe(404);
    expect((await get(art.id, fan2)).status).toBe(404);
    expect((await get(art.id, fan1)).status).toBe(200);
    expect((await get(art.id, admin)).status).toBe(200);
    // Further likes/reports by others now see "not found".
    expect((await likeArtwork(req(`/api/artworks/${art.id}/like`, { method: "POST", cookie: fan2 }), ctx(art.id))).status).toBe(404);
  });
});

describe("Published experience integrity", () => {
  it("artworks keep their version after the experience is republished; the old snapshot is untouched", async () => {
    const repo = getRepository();
    const art = await create(fan1, { customization: custom({ ep_001: "#abcdef" }) });
    const before = structuredClone((await repo.experience.findVersionById(VERSION))!);

    const republished = await repo.experience.publish("exp_001", "usr_art_001");
    expect(republished.id).not.toBe(VERSION);

    const after = (await repo.artwork.findById(art.id))!;
    expect(after.experienceVersionId).toBe(VERSION);
    expect(await repo.experience.findVersionById(VERSION)).toEqual(before);

    // Editing still validates against the artwork's own (older) version.
    const res = await patchArtwork(req(`/api/artworks/${art.id}`, { method: "PATCH", cookie: fan1, body: { customization: custom({ ep_001: "#000000" }) } }), ctx(art.id));
    expect(res.status).toBe(200);
    expect((await repo.artwork.findById(art.id))!.experienceVersionId).toBe(VERSION);
    // New artworks may use the new live version too.
    const fresh = await post(fan1, { campaignId: CAMPAIGN, experienceVersionId: republished.id, title: "new", customization: custom({}, republished.id) });
    expect(fresh.status).toBe(201);
  });

  it("an artwork never writes into the artist's scenes", async () => {
    const repo = getRepository();
    const scenesBefore = JSON.stringify((await repo.scene.listByArtist("art_001", { page: 1, pageSize: 200 })).scenes.map((s) => s.schema));
    const art = await create(fan1, { customization: custom({ ep_001: "#010203", ep_002: 0.1 }) });
    await publish(fan1, art.id);
    const scenesAfter = JSON.stringify((await repo.scene.listByArtist("art_001", { page: 1, pageSize: 200 })).scenes.map((s) => s.schema));
    expect(scenesAfter).toBe(scenesBefore);
  });
});

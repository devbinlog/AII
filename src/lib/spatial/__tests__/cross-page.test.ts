// WS-14 contract tests: one asset across several pages' scenes, placement material
// overrides, release/campaign scenes, schema v1 compatibility, cross-artist isolation.
import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_SCENE_FIXTURES } from "../fixtures";
import { createFixtureSpatialRepository } from "../repository";
import { effectiveMaterial, resolveMaterial, resolveScene, toSpatialContent, type ResolvedScene } from "../resolve";
import { materialOverrideSchema, validateScene } from "../schema";
import { SPATIAL_SCHEMA_VERSION, type Asset3D, type Scene3D } from "../types";

const ARTIST = MOCK_IDS.ARTIST_FREEFALLERS;
const artist = MOCK_ARTISTS.find((a) => a.id === ARTIST)!;
const content = toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);
const palette = content.artist.palette;
const scene = (id: string) => SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === id)!;
const identity = SPATIAL_ASSET_FIXTURES.find((a) => a.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}
function resolved(s: Scene3D, assets: readonly Asset3D[] = SPATIAL_ASSET_FIXTURES, data = content): ResolvedScene {
  const r = resolveScene(s, assets, data);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.scene;
}
const placement = (r: ResolvedScene, id: string) => r.placements.find((p) => p.placementId === id)!;
const clone = <T>(v: T): T => structuredClone(v);

describe("same asset across pages", () => {
  it("every fixture scene validates, including the release and campaign scenes", () => {
    for (const s of SPATIAL_SCENE_FIXTURES) expect(validateScene(s, SPATIAL_ASSET_FIXTURES).ok, s.sceneId).toBe(true);
  });

  it("profile, space, release and campaign scenes all reference the one identity asset (not copies)", () => {
    const users = SPATIAL_SCENE_FIXTURES.filter((s) => s.placements.some((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)).map((s) => s.sceneType).sort();
    expect(users).toEqual(["campaign", "embedded", "immersive", "release"]);
    expect(SPATIAL_ASSET_FIXTURES.filter((a) => a.assetType === "sculpture")).toHaveLength(1);
  });

  it("each page keeps its own camera, lighting and environment", () => {
    const ids = [SPATIAL_IDS.SCENE_PROFILE, SPATIAL_IDS.SCENE_SPACE, SPATIAL_IDS.SCENE_RELEASE_MOONWAVE, SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE];
    const cams = new Set(ids.map((i) => JSON.stringify(scene(i).camera)));
    const lights = new Set(ids.map((i) => JSON.stringify(scene(i).lighting)));
    const env = new Set(ids.map((i) => JSON.stringify(scene(i).environment)));
    expect(cams.size).toBe(4);
    expect(lights.size).toBe(4);
    expect(env.size).toBe(4);
  });

  it("resolving every page leaves the stored asset untouched (frozen inputs)", () => {
    const assets = deepFreeze(clone(SPATIAL_ASSET_FIXTURES));
    const before = JSON.stringify(assets);
    for (const s of SPATIAL_SCENE_FIXTURES) resolved(deepFreeze(clone(s)), assets);
    expect(JSON.stringify(assets)).toBe(before);
  });
});

describe("placement material override", () => {
  it("only the overriding placement changes; the profile and the same-scene echo keep the asset default", () => {
    const def = resolveMaterial(identity.material, palette);
    const profile = placement(resolved(scene(SPATIAL_IDS.SCENE_PROFILE)), "plc_profile_identity");
    const release = placement(resolved(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE)), "plc_rel1_identity");
    const campaign = resolved(scene(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE));
    expect(profile.material).toEqual(def);
    expect(profile.materialOverride).toEqual([]);
    expect(release.material).toEqual({ ...def, color: "#7aa2ff", emissive: "#2b4cff", emissiveIntensity: 0.45, metalness: 0.85, roughness: 0.2 });
    expect(release.materialOverride.sort()).toEqual(["color", "emissive", "emissiveIntensity", "metalness", "roughness"]);
    expect(placement(campaign, "plc_cmp1_identity").material).toEqual({ ...def, color: "#38d9f2", emissive: "#38d9f2", emissiveIntensity: 0.7 });
    // same asset, same scene, no override → default
    expect(placement(campaign, "plc_cmp1_echo").material).toEqual(def);
    expect(placement(campaign, "plc_cmp1_echo").assetId).toBe(placement(campaign, "plc_cmp1_identity").assetId);
  });

  it("a partial override keeps every other field from the asset; brand colour refs resolve", () => {
    const m = effectiveMaterial(identity.material, { roughness: 0.9 });
    expect(m).toEqual({ ...identity.material, roughness: 0.9 });
    const s = clone(scene(SPATIAL_IDS.SCENE_PROFILE));
    s.placements[0]!.materialOverride = { color: "brand:accent" };
    expect(placement(resolved(s), "plc_profile_identity").material.color).toBe(palette.accent);
  });

  it("resolved placements never share a material object", () => {
    const c = resolved(scene(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE));
    expect(placement(c, "plc_cmp1_identity").material).not.toBe(placement(c, "plc_cmp1_echo").material);
    const a = placement(resolved(scene(SPATIAL_IDS.SCENE_PROFILE)), "plc_profile_identity").material;
    const b = placement(resolved(scene(SPATIAL_IDS.SCENE_PROFILE)), "plc_profile_identity").material;
    expect(a).not.toBe(b);
  });

  it("validation: only colour/glow/metal/rough; no opacity, scripts, URLs, empty or out-of-range values", () => {
    const ok = (o: unknown) => materialOverrideSchema.safeParse(o).success;
    expect(ok({ color: "#112233" })).toBe(true);
    expect(ok({ metalness: 0, roughness: 1, emissiveIntensity: 4, emissive: "brand:primary" })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ opacity: 0.5 })).toBe(false);
    expect(ok({ shader: "void main(){}" })).toBe(false);
    expect(ok({ map: "https://evil.example/t.png" })).toBe(false);
    expect(ok({ color: "red" })).toBe(false);
    expect(ok({ color: "url(https://x)" })).toBe(false);
    expect(ok({ metalness: 2 })).toBe(false);
    expect(ok({ roughness: Number.NaN })).toBe(false);
    expect(ok({ emissiveIntensity: Infinity })).toBe(false);
    const s = clone(scene(SPATIAL_IDS.SCENE_PROFILE)) as unknown as { placements: Record<string, unknown>[] };
    s.placements[0]!["materialOverride"] = { color: "#ffffff", code: "alert(1)" };
    const r = validateScene(s, SPATIAL_ASSET_FIXTURES);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]!.path).toContain("materialOverride");
  });

  it("serialisation round trip is stable", () => {
    const s = scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE);
    const back = JSON.parse(JSON.stringify(s)) as Scene3D;
    const r = validateScene(back, SPATIAL_ASSET_FIXTURES);
    expect(r.ok && r.value).toEqual(s);
    expect(resolved(back)).toEqual(resolved(s));
  });
});

describe("schema v1 compatibility", () => {
  it("stays schema version 1; WS-12 scenes without the new fields validate and resolve unchanged", () => {
    expect(SPATIAL_SCHEMA_VERSION).toBe(1);
    for (const id of [SPATIAL_IDS.SCENE_PROFILE, SPATIAL_IDS.SCENE_SPACE]) {
      const s = scene(id);
      expect(s.placements.every((p) => p.materialOverride === undefined)).toBe(true);
      expect(s.subject).toBeUndefined();
      const r = resolved(s);
      for (const p of r.placements) expect(p.material).toEqual(resolveMaterial(SPATIAL_ASSET_FIXTURES.find((a) => a.assetId === p.assetId)!.material, palette));
    }
  });

  it("subject rules: release/campaign scenes need a matching subject; embedded/immersive have none", () => {
    const rel = clone(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE));
    delete rel.subject;
    expect(validateScene(rel, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
    const mismatch = clone(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE));
    mismatch.subject = { kind: "campaign", campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN };
    expect(validateScene(mismatch, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
    const emb = clone(scene(SPATIAL_IDS.SCENE_PROFILE));
    emb.subject = { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE };
    expect(validateScene(emb, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
    const bad = clone(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE)) as unknown as { subject: unknown };
    bad.subject = { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE, href: "/x" };
    expect(validateScene(bad, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
  });

  it("interactions keep the WS-12 allow-list (script actions rejected in the new scenes too)", () => {
    const s = clone(scene(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE)) as unknown as { interactions: unknown[] };
    s.interactions.push({ interactionId: "int_x", trigger: "select", action: "RUN_SCRIPT", target: { code: "alert(1)" } });
    expect(validateScene(s, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
    const u = clone(scene(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE)) as unknown as { interactions: unknown[] };
    u.interactions.push({ interactionId: "int_y", trigger: "select", action: "OPEN_URL", target: { url: "https://evil.example" } });
    expect(validateScene(u, SPATIAL_ASSET_FIXTURES).ok).toBe(false);
  });
});

describe("release / campaign scene lookup and visibility", () => {
  const repo = createFixtureSpatialRepository(SPATIAL_SCENE_FIXTURES, SPATIAL_ASSET_FIXTURES);

  it("finds a scene by subject id; a release without a scene, a missing id or another artist give null", async () => {
    expect((await repo.getPublishedScene(ARTIST, "release", MOCK_IDS.RELEASE_MOONWAVE))?.scene.sceneId).toBe(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE);
    expect((await repo.getPublishedScene(ARTIST, "campaign", MOCK_IDS.CAMPAIGN_MOONWAVE_FAN))?.scene.sceneId).toBe(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE);
    expect(await repo.getPublishedScene(ARTIST, "release", MOCK_IDS.RELEASE_STATIC_DREAMS)).toBeNull();
    expect(await repo.getPublishedScene(ARTIST, "release")).toBeNull();
    expect(await repo.getPublishedScene("art_other", "release", MOCK_IDS.RELEASE_MOONWAVE)).toBeNull();
    // subject ids are ignored for the WS-12 types (unchanged lookups)
    expect((await repo.getPublishedScene(ARTIST, "embedded"))?.scene.sceneId).toBe(SPATIAL_IDS.SCENE_PROFILE);
  });

  it("returns frozen copies holding only the assets that scene uses", async () => {
    const r = (await repo.getPublishedScene(ARTIST, "campaign", MOCK_IDS.CAMPAIGN_MOONWAVE_FAN))!;
    expect(r.assets.map((a) => a.assetId).sort()).toEqual([SPATIAL_IDS.ASSET_IDENTITY, SPATIAL_IDS.ASSET_PORTAL].sort());
    expect(Object.isFrozen(r.scene.placements[0]!.materialOverride)).toBe(true);
    expect(() => {
      (r.scene.placements[0]!.materialOverride as { color?: string }).color = "#000000";
    }).toThrow();
    expect(SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE)!.placements[0]!.materialOverride!.color).toBe("#38d9f2");
  });

  it("a scene whose campaign or release is a draft does not resolve (never public)", () => {
    const draftCampaigns = MOCK_CAMPAIGNS.map((c) => (c.id === MOCK_IDS.CAMPAIGN_MOONWAVE_FAN ? { ...c, status: "draft" as const } : c));
    const r1 = resolveScene(scene(SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE), SPATIAL_ASSET_FIXTURES, toSpatialContent(artist, MOCK_RELEASES, draftCampaigns));
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.issues[0]!.message).toMatch(/not public/);
    const draftReleases = MOCK_RELEASES.map((r) => (r.id === MOCK_IDS.RELEASE_MOONWAVE ? { ...r, status: "draft" as const } : r));
    expect(resolveScene(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE), SPATIAL_ASSET_FIXTURES, toSpatialContent(artist, draftReleases, MOCK_CAMPAIGNS)).ok).toBe(false);
  });

  it("cross-artist: another artist's content or assets never resolve into these scenes", () => {
    const other = { ...artist, id: "art_other", slug: "other" };
    expect(resolveScene(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE), SPATIAL_ASSET_FIXTURES, toSpatialContent(other, MOCK_RELEASES, MOCK_CAMPAIGNS)).ok).toBe(false);
    const foreign = SPATIAL_ASSET_FIXTURES.map((a) => (a.assetId === SPATIAL_IDS.ASSET_IDENTITY ? { ...a, artistId: "art_other" } : a));
    const r = validateScene(scene(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE), foreign);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => /another artist/.test(i.message))).toBe(true);
  });
});

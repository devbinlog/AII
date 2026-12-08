import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import type { Release } from "@/types";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_SCENE_FIXTURES } from "../fixtures";
import { createFixtureSpatialRepository } from "../repository";
import { resolveScene, toSpatialContent, type ResolvedScene } from "../resolve";
import { validateAsset, validateScene } from "../schema";
import { lookupTrustedGltf, TRUSTED_GLTF_ASSETS } from "../assets-registry";
import type { Asset3D, Scene3D } from "../types";

const artist = MOCK_ARTISTS[0]!;
const content = () => toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);
const clone = <T,>(v: T): T => structuredClone(v);
const profile = () => clone(SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === SPATIAL_IDS.SCENE_PROFILE)!);
const space = () => clone(SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!);
const assets = () => clone(SPATIAL_ASSET_FIXTURES);

function resolved(scene: unknown = space(), a: Asset3D[] = assets(), c = content()): ResolvedScene {
  const r = resolveScene(scene, a, c);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.scene;
}

describe("asset schema", () => {
  it("accepts every fixture asset", () => {
    for (const a of SPATIAL_ASSET_FIXTURES) expect(validateAsset(a)).toMatchObject({ ok: true });
  });

  it("rejects unknown generators, URLs and extra keys", () => {
    const base = assets()[0]!;
    expect(validateAsset({ ...base, source: { kind: "procedural", generator: "eval" } }).ok).toBe(false);
    expect(validateAsset({ ...base, source: { kind: "url", href: "https://evil.example/x.glb" } }).ok).toBe(false);
    expect(validateAsset({ ...base, source: { kind: "gltf", assetKey: "aii-prism", fallback: "crystal", url: "https://x" } }).ok).toBe(false);
    expect(validateAsset({ ...base, shader: "void main(){}" }).ok).toBe(false);
    expect(validateAsset({ ...base, material: { ...base.material, color: "red; background:url(x)" } }).ok).toBe(false);
  });

  it("rejects invalid bounds and versions", () => {
    const base = assets()[0]!;
    expect(validateAsset({ ...base, bounds: { radius: 0 } }).ok).toBe(false);
    expect(validateAsset({ ...base, version: 0 }).ok).toBe(false);
    expect(validateAsset({ ...base, version: 1.5 }).ok).toBe(false);
  });
});

describe("scene validation", () => {
  it("accepts both fixture scenes", () => {
    expect(validateScene(profile(), assets()).ok).toBe(true);
    expect(validateScene(space(), assets()).ok).toBe(true);
  });

  it("rejects a future or missing schema version (scene version handling)", () => {
    expect(validateScene({ ...space(), schemaVersion: 2 }, assets()).ok).toBe(false);
    const { schemaVersion: _drop, ...noVersion } = space();
    expect(validateScene(noVersion, assets()).ok).toBe(false);
    expect(validateScene({ ...space(), version: 0 }, assets()).ok).toBe(false);
  });

  it("reports duplicate placement and interaction ids", () => {
    const s = space();
    s.placements.push(clone(s.placements[0]!));
    s.interactions.push(clone(s.interactions[0]!));
    const r = validateScene(s, assets());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.path.startsWith("placements.") && i.message.includes("duplicate"))).toBe(true);
      expect(r.issues.some((i) => i.path.startsWith("interactions.") && i.message.includes("duplicate"))).toBe(true);
    }
  });

  it("reports a missing asset, another artist's asset and dangling references", () => {
    const s = space();
    s.placements[0]!.assetId = "ast3d_missing";
    s.placements[1]!.interactionIds = ["int_nope"];
    s.interactions.push({ interactionId: "int_bad_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_nope" } });
    const foreign = assets();
    foreign.find((a) => a.assetId === SPATIAL_IDS.ASSET_PORTAL)!.artistId = "art_999";
    const r = validateScene(s, foreign);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const msgs = r.issues.map((i) => i.message).join("\n");
      expect(msgs).toContain('unknown asset "ast3d_missing"');
      expect(msgs).toContain("belongs to another artist");
      expect(msgs).toContain('unknown interaction "int_nope"');
      expect(msgs).toContain('unknown placement "plc_nope"');
    }
  });

  it("validates placements: transforms in range, positive scale, bounded interaction lists", () => {
    const bad = (mut: (s: Scene3D) => void) => {
      const s = space();
      mut(s);
      return validateScene(s, assets()).ok;
    };
    expect(bad((s) => (s.placements[0]!.position = [0, 1e6, 0]))).toBe(false);
    expect(bad((s) => (s.placements[0]!.scale = 0))).toBe(false);
    expect(bad((s) => (s.placements[0]!.rotation = [0, Number.NaN, 0]))).toBe(false);
    expect(bad((s) => (s.placements[0]!.interactionIds = Array.from({ length: 9 }, (_, i) => `int_${i}`)))).toBe(false);
    expect(bad((s) => ((s.placements[0] as unknown as Record<string, unknown>)["onClick"] = "alert(1)"))).toBe(false);
  });

  it("checks camera limits and fog consistency", () => {
    const s = space();
    s.camera.minDistance = 20;
    expect(validateScene(s, assets()).ok).toBe(false);
    const t = space();
    t.camera.position = [0, 0, 40];
    expect(validateScene(t, assets()).ok).toBe(false);
    const f = space();
    f.environment.fog = { near: 30, far: 10 };
    expect(validateScene(f, assets()).ok).toBe(false);
  });
});

describe("interaction allow-list", () => {
  const withInteraction = (x: unknown) => {
    const s = space();
    (s.interactions as unknown[]).push(x);
    return validateScene(s, assets()).ok;
  };

  it("accepts each allowed action", () => {
    expect(withInteraction({ interactionId: "x1", trigger: "select", action: "RESET_CAMERA" })).toBe(true);
    expect(withInteraction({ interactionId: "x2", trigger: "activate", action: "OPEN_RELEASE", target: { releaseId: "rel_001" } })).toBe(true);
    expect(withInteraction({ interactionId: "x3", trigger: "activate", action: "OPEN_CAMPAIGN", target: { campaignId: "cmp_001" } })).toBe(true);
  });

  it("rejects actions, triggers and payloads outside the allow-list", () => {
    expect(withInteraction({ interactionId: "x", trigger: "select", action: "RUN_SCRIPT", parameters: { code: "alert(1)" } })).toBe(false);
    expect(withInteraction({ interactionId: "x", trigger: "select", action: "OPEN_URL", target: { url: "https://evil.example" } })).toBe(false);
    expect(withInteraction({ interactionId: "x", trigger: "hover", action: "RESET_CAMERA" })).toBe(false);
    expect(withInteraction({ interactionId: "x", trigger: "select", action: "RESET_CAMERA", script: "x()" })).toBe(false);
    expect(withInteraction({ interactionId: "x", trigger: "activate", action: "OPEN_RELEASE", target: { releaseId: "rel_001", href: "javascript:alert(1)" } })).toBe(false);
    expect(
      withInteraction({ interactionId: "x", trigger: "select", action: "PLAY_ANIMATION", target: { placementId: "plc_space_prism" }, parameters: { animation: "explode", durationMs: 500 } })
    ).toBe(false);
  });
});

describe("scene resolution", () => {
  it("resolves the space: 6 placements, 5 selectable, links built from public data", () => {
    const s = resolved();
    expect(s.issues).toEqual([]);
    expect(s.placements).toHaveLength(6);
    expect(s.placements.filter((p) => p.selectable)).toHaveLength(5);
    const rel = s.placements.find((p) => p.placementId === "plc_space_release_1")!;
    expect(rel.label).toBe("Moonwave EP");
    expect(rel.link).toEqual({ href: "/releases/rel_001", label: "Open release Moonwave EP" });
    expect(rel.onActivate).toEqual([{ action: "OPEN_RELEASE", href: "/releases/rel_001", label: "Open release Moonwave EP" }]);
    expect(rel.onSelect.map((a) => a.action)).toEqual(["FOCUS_OBJECT", "SHOW_INFORMATION"]);
    const cmp = s.placements.find((p) => p.kind === "campaign")!;
    expect(cmp.link?.href).toBe("/campaigns/moonwave-fan-artwork");
    expect(s.placements.find((p) => p.placementId === "plc_space_identity_base")!.selectable).toBe(false);
  });

  it("resolves brand colour references from the artist palette", () => {
    const s = resolved();
    const identity = s.placements.find((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    expect(identity.material.color).toBe(artist.branding.primaryColor);
    expect(s.lighting.lights.find((l) => l.kind === "spot")!.color).toBe(artist.branding.primaryColor);
  });

  it("hides a placement whose release is no longer public and drops interactions that target it", () => {
    const releases: Release[] = MOCK_RELEASES.map((r) => (r.id === "rel_001" ? { ...r, status: "draft" as const } : r));
    const s = resolved(space(), assets(), toSpatialContent(artist, releases, MOCK_CAMPAIGNS));
    expect(s.placements.find((p) => p.placementId === "plc_space_release_1")).toBeUndefined();
    expect(s.issues.some((i) => i.message.includes("not public"))).toBe(true);
    expect(JSON.stringify(s)).not.toContain("/releases/rel_001");
  });

  it("drops an OPEN_RELEASE interaction whose release is missing, keeping the object", () => {
    const sc = space();
    const open = sc.interactions.find((x) => x.interactionId === "int_rel2_open")!;
    (open as { target: { releaseId: string } }).target.releaseId = "rel_404";
    const s = resolved(sc);
    const p = s.placements.find((x) => x.placementId === "plc_space_release_2")!;
    expect(p.onActivate).toEqual([]);
    expect(s.issues.some((i) => i.path === "interactions.int_rel2_open")).toBe(true);
  });

  it("falls back to the procedural generator for an untrusted glTF key", () => {
    const a = assets();
    const prism = a.find((x) => x.assetId === SPATIAL_IDS.ASSET_PRISM)!;
    prism.source = { kind: "gltf", assetKey: "not-registered", fallback: "crystal" };
    const s = resolved(space(), a);
    expect(s.placements.find((p) => p.placementId === "plc_space_prism")!.source).toEqual({ kind: "procedural", generator: "crystal", params: {} });
    expect(s.issues.some((i) => i.message.includes("trusted registry"))).toBe(true);
  });

  it("maps a trusted glTF key to its pinned static path", () => {
    const p = resolved().placements.find((x) => x.placementId === "plc_space_prism")!;
    expect(p.source).toMatchObject({ kind: "gltf", path: "/spatial/assets/aii-prism.glb", sha256: TRUSTED_GLTF_ASSETS["aii-prism"]!.sha256 });
  });

  it("refuses a scene that belongs to another artist and an invalid scene", () => {
    const other = { ...content(), artist: { ...content().artist, id: "art_999" } };
    expect(resolveScene(space(), assets(), other).ok).toBe(false);
    expect(resolveScene({ nope: true }, assets(), content()).ok).toBe(false);
  });

  it("omits invisible placements", () => {
    const sc = space();
    sc.placements.find((p) => p.placementId === "plc_space_prism")!.visible = false;
    sc.interactions = sc.interactions.filter((x) => !("target" in x && "placementId" in x.target && x.target.placementId === "plc_space_prism"));
    sc.placements.forEach((p) => (p.interactionIds = p.interactionIds.filter((id) => sc.interactions.some((x) => x.interactionId === id))));
    expect(resolved(sc).placements.some((p) => p.placementId === "plc_space_prism")).toBe(false);
  });
});

describe("multi-page asset reuse", () => {
  it("the same asset id renders in both scenes with scene-specific placement, camera and lighting", () => {
    const a = resolved(profile());
    const b = resolved(space());
    const pa = a.placements.find((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    const pb = b.placements.find((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    expect(pa.source).toEqual(pb.source);
    expect(pa.material).toEqual(pb.material);
    expect(pa.assetVersion).toBe(pb.assetVersion);
    expect(pa.position).not.toEqual(pb.position);
    expect(pa.scale).not.toBe(pb.scale);
    expect(a.camera).not.toEqual(b.camera);
    expect(a.lighting).not.toEqual(b.lighting);
    expect(a.sceneType).toBe("embedded");
    expect(b.sceneType).toBe("immersive");
  });

  it("resolved data shares no mutable objects with each other or with the stored asset", () => {
    const stored = assets();
    const a = resolved(profile(), stored);
    const b = resolved(space(), stored);
    const pa = a.placements.find((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    const pb = b.placements.find((p) => p.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    expect(pa.material).not.toBe(pb.material);
    expect(pa.source).not.toBe(pb.source);
    pa.material.color = "#00ff00";
    (pa.source as { params: Record<string, number> }).params["rings"] = 99;
    expect(pb.material.color).toBe(artist.branding.primaryColor);
    expect((pb.source as { params: Record<string, number> }).params["rings"]).toBe(3);
    const asset = stored.find((x) => x.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    expect(asset.material.color).toBe("brand:primary");
    expect((asset.source as { params: Record<string, number> }).params["rings"]).toBe(3);
  });
});

describe("spatial repository (published snapshots)", () => {
  const repo = createFixtureSpatialRepository(SPATIAL_SCENE_FIXTURES, SPATIAL_ASSET_FIXTURES);

  it("returns only the assets a scene references, as a deep-frozen copy", async () => {
    const p = (await repo.getPublishedScene(artist.id, "embedded"))!;
    expect(p.assets.map((a) => a.assetId)).toEqual([SPATIAL_IDS.ASSET_IDENTITY]);
    expect(Object.isFrozen(p.scene)).toBe(true);
    expect(Object.isFrozen(p.scene.placements[0]!.position)).toBe(true);
    expect(() => {
      (p.scene.placements[0] as { scale: number }).scale = 5;
    }).toThrow();
    const again = (await repo.getPublishedScene(artist.id, "embedded"))!;
    expect(again.scene.placements[0]!.scale).toBe(1);
    expect(again.scene).not.toBe(p.scene);
  });

  it("returns null for an artist without scenes", async () => {
    expect(await repo.getPublishedScene("art_none", "immersive")).toBeNull();
  });
});

describe("trusted glTF registry", () => {
  it("knows only registered keys and never exposes prototype keys", () => {
    expect(lookupTrustedGltf("aii-prism")?.path).toBe("/spatial/assets/aii-prism.glb");
    expect(lookupTrustedGltf("constructor")).toBeNull();
    expect(lookupTrustedGltf("__proto__")).toBeNull();
    expect(lookupTrustedGltf("../../etc/passwd")).toBeNull();
  });
});

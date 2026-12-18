// WS-18 cinematic stage: portrait framing math, the additive schema (stage floor, studio
// reflections, scoped audio lights), the new release/campaign generators, and the published
// v4 Artist Space as a new version that keeps every id, interaction and content binding of v3.
import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { fitToAspect, framePose, initialPose, itemsInFrame, toSpherical, type FrameItem } from "../camera";
import {
  SPATIAL_ASSET_FIXTURES,
  SPATIAL_IDS,
  SPATIAL_PUBLISHED_SCENES,
  SPATIAL_SCENE_CINEMATIC_VERSIONS,
  SPATIAL_SCENE_FIXTURES,
  SPATIAL_SCENE_SOUND_VERSIONS,
  SPATIAL_SCENE_STAGE_VERSIONS,
} from "../fixtures";
import { resolveScene, toSpatialContent, type ResolvedScene } from "../resolve";
import { validateAsset, validateScene } from "../schema";
import type { Scene3D } from "../types";

const artist = MOCK_ARTISTS.find((a) => a.id === MOCK_IDS.ARTIST_FREEFALLERS)!;
const content = toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);
const clone = <T>(v: T): T => structuredClone(v);
const v3 = SPATIAL_SCENE_CINEMATIC_VERSIONS.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
const v4 = SPATIAL_SCENE_STAGE_VERSIONS.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
const REF = 1.35;

function resolved(scene: Scene3D, c = content): ResolvedScene {
  const r = resolveScene(scene, SPATIAL_ASSET_FIXTURES, c);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.scene;
}
/** The same items the canvas frames (spatial-canvas home()). */
function items(scene: Scene3D): FrameItem[] {
  return resolved(scene)
    .placements.filter((p) => p.selectable)
    .map((p) => ({ center: [p.position[0], p.position[1] + (p.kind === "campaign" ? 1.15 * p.scale : 0), p.position[2]], radius: p.radius }));
}

describe("framePose (portrait framing)", () => {
  const pose = initialPose(v4.camera);
  const its = items(v4);

  it("wide frames keep the WS-12 fit exactly", () => {
    for (const a of [REF, 1.6, 2.4]) {
      expect(framePose(pose, a, REF, v4.camera, its)).toEqual(fitToAspect(pose, a, REF, v4.camera.maxDistance));
    }
    // no items: falls back to the old behaviour on any aspect
    expect(framePose(pose, 0.6, REF, v4.camera, [])).toEqual(fitToAspect(pose, 0.6, REF, v4.camera.maxDistance));
  });

  it("phone portrait comes much closer than the old back-off and keeps every object's centre in view", () => {
    for (const a of [0.46, 0.6, 0.75, 0.89]) {
      const old = toSpherical(fitToAspect(pose, a, REF, v4.camera.maxDistance)).radius;
      const p = framePose(pose, a, REF, v4.camera, its);
      const s = toSpherical(p);
      // Never further than before; closer wherever the old back-off was not already capped.
      expect(s.radius).toBeLessThanOrEqual(old + 1e-9);
      if (a >= 0.75) expect(s.radius).toBeLessThan(old * 0.95);
      expect(s.radius).toBeGreaterThanOrEqual(toSpherical(pose).radius * 0.85 - 1e-9);
      expect(s.radius).toBeLessThanOrEqual(v4.camera.maxDistance + 1e-9);
      expect(s.polar).toBeLessThanOrEqual(v4.camera.maxPolarAngle + 1e-9);
      expect(s.polar).toBeGreaterThanOrEqual(0.5 - 1e-9);
      // Centres (pad 0) inside the frame whenever the cap allows it. At 0.46 (taller than any
      // canvas the page makes: it is min(62vh, 112vw) high) both old and new stop at maxDistance.
      if (s.radius < v4.camera.maxDistance - 1e-9) expect(itemsInFrame(p, its, v4.camera.fov, a, 0.94, 0)).toBe(true);
      else expect(s.radius).toBeCloseTo(old, 9);
      expect(p.position.every(Number.isFinite) && p.target.every(Number.isFinite)).toBe(true);
    }
  });

  it("the phone canvas (390×437, min(62vh,112vw)) frames ≥ 20 % closer than WS-17's (390×523 at 62vh)", () => {
    const before = toSpherical(fitToAspect(pose, 390 / 523, REF, v4.camera.maxDistance)).radius;
    const after = toSpherical(framePose(pose, 390 / 437, REF, v4.camera, its)).radius;
    expect(after).toBeLessThan(before * 0.8);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const frozen = Object.freeze(clone(pose));
    const a = framePose(frozen, 0.62, REF, v4.camera, its);
    const b = framePose(frozen, 0.62, REF, v4.camera, its);
    expect(a).toEqual(b);
    expect(frozen).toEqual(pose);
  });

  it("itemsInFrame rejects an object behind the camera or off to the side", () => {
    const p = initialPose(v4.camera);
    expect(itemsInFrame(p, [{ center: [0, 2, 20], radius: 1 }], 42, 1)).toBe(false);
    expect(itemsInFrame(p, [{ center: [40, 2, 0], radius: 1 }], 42, 1)).toBe(false);
    expect(itemsInFrame(p, [{ center: v4.camera.target, radius: 0.5 }], 42, 1)).toBe(true);
  });
});

describe("schema (additive)", () => {
  it("every published version still validates; v1–v3 unchanged in shape", () => {
    for (const s of SPATIAL_PUBLISHED_SCENES) expect(validateScene(s, SPATIAL_ASSET_FIXTURES).ok).toBe(true);
    for (const s of [...SPATIAL_SCENE_FIXTURES, ...SPATIAL_SCENE_SOUND_VERSIONS, ...SPATIAL_SCENE_CINEMATIC_VERSIONS]) {
      expect(s.environment.reflections).toBeUndefined();
      expect(s.environment.floor).not.toBe("stage");
      expect(s.lighting.lights.some((l) => l.audioReactive !== undefined)).toBe(false);
    }
  });

  it("rejects bad floors, out-of-range reflections, unknown keys and non-boolean audioReactive", () => {
    const bad = (mut: (s: Scene3D & Record<string, unknown>) => void) => {
      const s = clone(v4) as Scene3D & Record<string, unknown>;
      mut(s);
      return validateScene(s, SPATIAL_ASSET_FIXTURES).ok;
    };
    expect(bad(() => {})).toBe(true);
    expect(bad((s) => ((s.environment as { floor: string }).floor = "lava"))).toBe(false);
    expect(bad((s) => (s.environment.reflections = { intensity: 2.5, tint: "#ffffff" }))).toBe(false);
    expect(bad((s) => (s.environment.reflections = { intensity: -0.1, tint: "#ffffff" }))).toBe(false);
    expect(bad((s) => (s.environment.reflections = { intensity: Number.NaN, tint: "#ffffff" }))).toBe(false);
    expect(bad((s) => (s.environment.reflections = { intensity: 1, tint: "url(x)" as never }))).toBe(false);
    expect(bad((s) => ((s.environment.reflections as unknown as Record<string, unknown>).hdri = "https://x/y.hdr"))).toBe(false);
    expect(bad((s) => ((s.lighting.lights[0] as unknown as Record<string, unknown>).audioReactive = "yes"))).toBe(false);
  });

  it("the new generators validate with bounded params and nothing external", () => {
    for (const id of [SPATIAL_IDS.ASSET_RELEASE_SLEEVE, SPATIAL_IDS.ASSET_CAMPAIGN_GATE]) {
      const a = SPATIAL_ASSET_FIXTURES.find((x) => x.assetId === id)!;
      expect(validateAsset(a).ok).toBe(true);
      expect(a.source.kind).toBe("procedural");
      const broken = clone(a) as unknown as { source: { generator: string } };
      broken.source.generator = "eval";
      expect(validateAsset(broken).ok).toBe(false);
    }
  });
});

describe("v4 Artist Space is a new version on top of v3", () => {
  it("bumps the version, leaves v3 as published, and keeps ids, interactions, audio and content", () => {
    expect(v4.version).toBe(v3.version + 1);
    expect(v4).not.toBe(v3);
    expect(v3.environment.floor).not.toBe("stage");
    const ids = (s: Scene3D) => s.placements.map((p) => p.placementId);
    expect(ids(v4)).toEqual(ids(v3));
    for (const p of v4.placements) {
      const q = v3.placements.find((x) => x.placementId === p.placementId)!;
      expect(p.interactionIds).toEqual(q.interactionIds);
      expect(p.visible).toBe(q.visible);
      expect(p.audio).toEqual(q.audio);
      expect(p.content).toEqual(q.content);
    }
    expect(v4.audio).toEqual(v3.audio);
  });

  it("resolves: stage floor, reflections tinted by the palette, and only the rim light follows sound", () => {
    const r = resolved(v4);
    expect(r.environment.floor).toBe("stage");
    expect(r.environment.reflections).toEqual({ intensity: 0.9, tint: artist.branding.primaryColor });
    expect(r.lighting.lights.filter((l) => l.audioReactive)).toHaveLength(1);

    // A scene that never marks a light keeps WS-15 behaviour: every light reacts.
    const r3 = resolved(v3);
    expect(r3.lighting.lights.every((l) => l.audioReactive)).toBe(true);
    expect(r3.environment.reflections).toBeNull();
  });

  it("is artist-generic: another palette recolours the stage without code changes", () => {
    const other = { ...artist, branding: { ...artist.branding, primaryColor: "#22c3a6" } };
    const r = resolved(v4, toSpatialContent(other, MOCK_RELEASES, MOCK_CAMPAIGNS));
    expect(r.environment.reflections?.tint).toBe("#22c3a6");
    expect(r.lighting.lights.find((l) => l.audioReactive)?.color).toBe("#22c3a6");
  });
});

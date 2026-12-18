// WS-15 audio mapping contract + reactor: strict schema, v1 compatibility, published-version
// immutability, resolution copies, per-page isolation, clamping, reduced motion, stop → rest.
import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { SILENT_FEATURES, type AudioFeatures } from "@/lib/audio/features";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_PUBLISHED_SCENES, SPATIAL_SCENE_FIXTURES, SPATIAL_SCENE_SOUND_VERSIONS, SPATIAL_SCENE_CINEMATIC_VERSIONS } from "../fixtures";
import { createFixtureSpatialRepository } from "../repository";
import { resolveScene, toSpatialContent, type ResolvedScene } from "../resolve";
import { audioMappingSchema, validateScene } from "../schema";
import { createAudioReactor, mappingTarget, REDUCED_MOTION_BRIGHTNESS, stepToward } from "../audio-runtime";
import { AUDIO_TARGET_LIMITS, type AudioMapping, type Scene3D } from "../types";

const ARTIST = MOCK_IDS.ARTIST_FREEFALLERS;
const artist = MOCK_ARTISTS.find((a) => a.id === ARTIST)!;
const content = toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);
const clone = <T>(v: T): T => structuredClone(v);
function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) deepFreeze(x);
  }
  return v;
}
const v1 = (id: string) => SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === id)!;
const v2 = (id: string) => SPATIAL_SCENE_SOUND_VERSIONS.find((s) => s.sceneId === id)!;
const resolve = (s: Scene3D): ResolvedScene => {
  const r = resolveScene(s, SPATIAL_ASSET_FIXTURES, content);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.scene;
};
const mapping = (over: Partial<AudioMapping> = {}): AudioMapping => ({
  enabled: true,
  sourceBand: "BASS",
  targetProperty: "OBJECT_SCALE",
  sensitivity: 1,
  smoothing: 0,
  minValue: 0,
  maxValue: 0.3,
  ...over,
});
const feat = (over: Partial<AudioFeatures> = {}): AudioFeatures => ({ bass: 0, mid: 0, treble: 0, rms: 0, peak: 0, isActive: true, ...over });
const opts = { reducedMotion: false, intensity: 1 };

describe("audio mapping schema (strict allow-list)", () => {
  it("accepts a well-formed mapping for every target within its limit", () => {
    for (const [target, { max }] of Object.entries(AUDIO_TARGET_LIMITS)) {
      expect(audioMappingSchema.safeParse(mapping({ targetProperty: target as AudioMapping["targetProperty"], maxValue: max })).success, target).toBe(true);
    }
  });

  it("rejects unknown targets/bands, extra keys, non-finite numbers, excess and inverted ranges", () => {
    const bad: unknown[] = [
      { ...mapping(), targetProperty: "OBJECT_COLOR" },
      { ...mapping(), sourceBand: "BPM" },
      { ...mapping(), expression: "bass * 2" },
      { ...mapping(), shader: "void main(){}" },
      { ...mapping(), url: "https://example.com/a.mp3" },
      mapping({ sensitivity: NaN }),
      mapping({ sensitivity: Infinity }),
      mapping({ maxValue: -Infinity }),
      mapping({ sensitivity: 5 }),
      mapping({ smoothing: 1 }),
      mapping({ maxValue: 0.51 }), // > 0.5 × scale
      mapping({ targetProperty: "LIGHT_INTENSITY", maxValue: 2 }),
      mapping({ targetProperty: "MATERIAL_EMISSIVE_INTENSITY", maxValue: 4 }),
      mapping({ minValue: 0.3, maxValue: 0.1 }),
      mapping({ minValue: -0.1 }),
      { ...mapping(), enabled: "yes" },
    ];
    for (const b of bad) expect(audioMappingSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it("placements accept only placement targets, once each; scene lighting only LIGHT_INTENSITY; signals only allow-listed keys", () => {
    const base = clone(v1(SPATIAL_IDS.SCENE_SPACE));
    const withPlacement = (audio: unknown) => {
      const s = clone(base) as unknown as { placements: Record<string, unknown>[] };
      s.placements[0]!["audio"] = audio;
      return validateScene(s, SPATIAL_ASSET_FIXTURES).ok;
    };
    expect(withPlacement([mapping()])).toBe(true);
    expect(withPlacement([mapping({ targetProperty: "LIGHT_INTENSITY", maxValue: 1 })])).toBe(false);
    expect(withPlacement([mapping(), mapping({ sourceBand: "MID" })])).toBe(false); // duplicate target
    expect(withPlacement([mapping(), mapping({ targetProperty: "OBJECT_ROTATION_OFFSET" }), mapping({ targetProperty: "MATERIAL_EMISSIVE_INTENSITY" }), mapping()])).toBe(false);
    const withScene = (audio: unknown) => validateScene({ ...clone(base), audio }, SPATIAL_ASSET_FIXTURES).ok;
    expect(withScene({ signal: "pulse" })).toBe(true);
    expect(withScene({ signal: "pulse", lighting: mapping({ targetProperty: "LIGHT_INTENSITY", sourceBand: "RMS" }) })).toBe(true);
    expect(withScene({ signal: "pulse", lighting: mapping() })).toBe(false); // lighting must target lights
    expect(withScene({ signal: "https://example.com/song.mp3" })).toBe(false);
    expect(withScene({ signal: "pulse", src: "/song.mp3" })).toBe(false);
    expect(withScene({})).toBe(false);
  });
});

describe("schema v1 compatibility and published versions", () => {
  it("every WS-12..14 fixture (v1) is unchanged in shape: valid and without audio fields", () => {
    for (const s of SPATIAL_SCENE_FIXTURES) {
      expect(validateScene(s, SPATIAL_ASSET_FIXTURES).ok, s.sceneId).toBe(true);
      expect(s.audio).toBeUndefined();
      for (const p of s.placements) expect(p.audio).toBeUndefined();
      expect(s.schemaVersion).toBe(1);
    }
  });

  it("v2 scenes are v1 plus sound only: same placements, overrides, interactions, camera; version + 1", () => {
    for (const id of [SPATIAL_IDS.SCENE_SPACE, SPATIAL_IDS.SCENE_RELEASE_MOONWAVE]) {
      const a = v1(id);
      const b = clone(v2(id));
      expect(b.version).toBe(a.version + 1);
      expect(b.schemaVersion).toBe(1);
      expect(validateScene(b, SPATIAL_ASSET_FIXTURES).ok).toBe(true);
      delete b.audio;
      for (const p of b.placements) delete p.audio;
      expect({ ...b, version: a.version }).toEqual(a);
    }
  });

  it("the repository serves the newest version; older versions stay as published", async () => {
    const before = JSON.stringify(SPATIAL_SCENE_FIXTURES);
    const beforeV2 = JSON.stringify(SPATIAL_SCENE_SOUND_VERSIONS);
    const repo = createFixtureSpatialRepository(SPATIAL_PUBLISHED_SCENES, SPATIAL_ASSET_FIXTURES);
    const space = await repo.getPublishedScene(ARTIST, "immersive");
    const release = await repo.getPublishedScene(ARTIST, "release", MOCK_IDS.RELEASE_MOONWAVE);
    const profile = await repo.getPublishedScene(ARTIST, "embedded");
    const campaign = await repo.getPublishedScene(ARTIST, "campaign", "cmp_001");
    // WS-17 published version 3 of the space (cinematic composition), WS-18 version 4 (stage);
    // both keep v2's sound.
    expect(space!.scene.version).toBe(4);
    expect(space!.scene.audio?.signal).toBe("spectrum");
    expect(release!.scene.audio?.signal).toBe("pulse");
    expect(profile!.scene.audio).toBeUndefined(); // scenes without sound are untouched
    expect(campaign!.scene.audio).toBeUndefined();
    expect(Object.isFrozen(space!.scene)).toBe(true);
    expect(JSON.stringify(SPATIAL_SCENE_FIXTURES)).toBe(before);
    expect(JSON.stringify(SPATIAL_SCENE_SOUND_VERSIONS)).toBe(beforeV2);
    // A repository listing only v1 … v3 still serves v3 exactly as before.
    const upToV3 = createFixtureSpatialRepository([...SPATIAL_SCENE_FIXTURES, ...SPATIAL_SCENE_SOUND_VERSIONS, ...SPATIAL_SCENE_CINEMATIC_VERSIONS], SPATIAL_ASSET_FIXTURES);
    expect((await upToV3.getPublishedScene(ARTIST, "immersive"))!.scene.version).toBe(3);
    // A repository listing only v1 + v2 still serves v2 exactly as before.
    const upToV2 = createFixtureSpatialRepository([...SPATIAL_SCENE_FIXTURES, ...SPATIAL_SCENE_SOUND_VERSIONS], SPATIAL_ASSET_FIXTURES);
    expect((await upToV2.getPublishedScene(ARTIST, "immersive"))!.scene.version).toBe(2);
    // An older repository listing only v1 still works exactly as before.
    const old = createFixtureSpatialRepository(SPATIAL_SCENE_FIXTURES, SPATIAL_ASSET_FIXTURES);
    expect((await old.getPublishedScene(ARTIST, "immersive"))!.scene.version).toBe(1);
  });
});

describe("resolution", () => {
  it("copies mappings into the resolved scene without touching (frozen) inputs", () => {
    const scene = deepFreeze(clone(v2(SPATIAL_IDS.SCENE_SPACE)));
    const r = resolveScene(scene, deepFreeze(clone(SPATIAL_ASSET_FIXTURES)), content);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const identity = r.scene.placements.find((p) => p.placementId === "plc_space_identity")!;
    expect(identity.audio.map((m) => m.targetProperty)).toEqual(["OBJECT_SCALE", "MATERIAL_EMISSIVE_INTENSITY"]);
    expect(identity.audio[0]).not.toBe(scene.placements.find((p) => p.placementId === "plc_space_identity")!.audio![0]);
    expect(r.scene.audio).toEqual({ signal: "spectrum", lighting: scene.audio!.lighting });
    expect(r.scene.placements.find((p) => p.placementId === "plc_space_identity_base")!.audio).toEqual([]);
  });

  it("scenes without sound resolve with audio null and empty mappings (WS-12..14 behaviour)", () => {
    const r = resolve(v1(SPATIAL_IDS.SCENE_PROFILE));
    expect(r.audio).toBeNull();
    expect(r.placements.every((p) => p.audio.length === 0)).toBe(true);
  });

  it("the release keeps its WS-14 material override; sound adds offsets only at runtime", () => {
    const a = resolve(v1(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE)).placements.find((p) => p.placementId === "plc_rel1_identity")!;
    const b = resolve(v2(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE)).placements.find((p) => p.placementId === "plc_rel1_identity")!;
    expect(b.material).toEqual(a.material);
    expect(b.materialOverride).toEqual(a.materialOverride);
  });

  it("the same asset reacts differently per page: mappings belong to placements, not the asset", () => {
    const space = resolve(v2(SPATIAL_IDS.SCENE_SPACE)).placements.find((p) => p.placementId === "plc_space_identity")!;
    const release = resolve(v2(SPATIAL_IDS.SCENE_RELEASE_MOONWAVE)).placements.find((p) => p.placementId === "plc_rel1_identity")!;
    expect(space.assetId).toBe(release.assetId);
    expect(space.audio).not.toEqual(release.audio);
    expect(SPATIAL_ASSET_FIXTURES.find((x) => x.assetId === space.assetId)).not.toHaveProperty("audio");
  });
});

describe("mapping maths", () => {
  it("silence or inactive sound → 0; level × sensitivity mapped into [min, max]", () => {
    expect(mappingTarget(mapping(), SILENT_FEATURES, opts)).toBe(0);
    expect(mappingTarget(mapping({ minValue: 0.1 }), feat(), opts)).toBe(0.1); // playing but quiet → rest value
    expect(mappingTarget(mapping({ minValue: 0.1 }), { ...feat({ bass: 1 }), isActive: false }, opts)).toBe(0);
    expect(mappingTarget(mapping(), feat({ bass: 0.5 }), opts)).toBeCloseTo(0.15, 6);
    expect(mappingTarget(mapping({ sensitivity: 2 }), feat({ bass: 0.5 }), opts)).toBeCloseTo(0.3, 6);
    expect(mappingTarget(mapping({ sensitivity: 4 }), feat({ bass: 1 }), opts)).toBeCloseTo(0.3, 6); // saturates at max
    expect(mappingTarget(mapping({ enabled: false }), feat({ bass: 1 }), opts)).toBe(0);
  });

  it("each band drives its own mappings", () => {
    const f = feat({ bass: 0.2, mid: 0.4, treble: 0.6, rms: 0.8 });
    expect(mappingTarget(mapping({ sourceBand: "MID", maxValue: 0.5 }), f, opts)).toBeCloseTo(0.2, 6);
    expect(mappingTarget(mapping({ sourceBand: "TREBLE", maxValue: 0.5 }), f, opts)).toBeCloseTo(0.3, 6);
    expect(mappingTarget(mapping({ sourceBand: "RMS", maxValue: 0.5 }), f, opts)).toBeCloseTo(0.4, 6);
  });

  it("clamps runaway values even if a mapping bypassed the schema", () => {
    const evil = mapping({ maxValue: 99, sensitivity: 1e9, minValue: -5 });
    expect(mappingTarget(evil, feat({ bass: 1 }), opts)).toBe(AUDIO_TARGET_LIMITS.OBJECT_SCALE.max);
    expect(mappingTarget(mapping({ sensitivity: NaN }), feat({ bass: 1 }), opts)).toBe(0);
    expect(mappingTarget(mapping(), feat({ bass: NaN }), opts)).toBe(0);
    expect(mappingTarget(mapping({ targetProperty: "LIGHT_INTENSITY", maxValue: Infinity }), feat({ bass: 1 }), opts)).toBe(0);
  });

  it("reduced motion removes size/turn and softens glow/light; effect strength scales everything", () => {
    const rm = { reducedMotion: true, intensity: 1 };
    const f = feat({ bass: 1 });
    expect(mappingTarget(mapping(), f, rm)).toBe(0);
    expect(mappingTarget(mapping({ targetProperty: "OBJECT_ROTATION_OFFSET" }), f, rm)).toBe(0);
    expect(mappingTarget(mapping({ targetProperty: "MATERIAL_EMISSIVE_INTENSITY", maxValue: 1 }), f, rm)).toBeCloseTo(REDUCED_MOTION_BRIGHTNESS, 6);
    expect(mappingTarget(mapping({ targetProperty: "LIGHT_INTENSITY", maxValue: 1 }), f, rm)).toBeCloseTo(REDUCED_MOTION_BRIGHTNESS, 6);
    expect(mappingTarget(mapping(), f, { reducedMotion: false, intensity: 0.5 })).toBeCloseTo(0.15, 6);
    expect(mappingTarget(mapping(), f, { reducedMotion: false, intensity: 0 })).toBe(0);
  });

  it("steps are slew-limited (no flashes) and snap to exactly 0 at rest", () => {
    const m = { smoothing: 0, targetProperty: "MATERIAL_EMISSIVE_INTENSITY" as const };
    const step = stepToward(0, 2, m, 1 / 60);
    expect(step).toBeCloseTo(AUDIO_TARGET_LIMITS.MATERIAL_EMISSIVE_INTENSITY.maxRatePerSec / 60, 6);
    let v = 2;
    for (let i = 0; i < 120; i++) v = stepToward(v, 0, m, 1 / 60);
    expect(v).toBe(0);
    expect(stepToward(0.5, 0.5, m, NaN)).toBe(0.5);
    expect(stepToward(NaN, 0, m, 1 / 60)).toBe(0);
  });
});

describe("reactor (one per mounted scene)", () => {
  const scene = () => resolve(v2(SPATIAL_IDS.SCENE_SPACE));
  const reactorFor = (s: ResolvedScene) => createAudioReactor({ placements: s.placements, lighting: s.audio?.lighting ?? null });
  const run = (r: ReturnType<typeof reactorFor>, f: AudioFeatures, frames: number, o = opts) => {
    let moving = false;
    for (let i = 0; i < frames; i++) moving = r.step(f, 1 / 60, o);
    return moving;
  };

  it("bass grows the identity, mid turns the disc, treble lights the prism, loudness lifts the lights", () => {
    const r = reactorFor(scene());
    run(r, feat({ bass: 1, mid: 1, treble: 1, rms: 1 }), 90);
    const s = r.snapshot();
    expect(s.effects["plc_space_identity"]!.scale).toBeCloseTo(0.22, 3);
    expect(s.effects["plc_space_identity"]!.emissive).toBeCloseTo(1.4, 3);
    expect(s.effects["plc_space_release_1"]!.rotation).toBeCloseTo(0.5, 3);
    expect(s.effects["plc_space_prism"]!.emissive).toBeCloseTo(1.6, 3);
    expect(s.light).toBeCloseTo(0.8, 3);
    expect(r.effectFor("plc_space_identity_base")).toBeNull(); // no mapping → never reacts
  });

  it("bass-only sound moves only bass mappings", () => {
    const r = reactorFor(scene());
    run(r, feat({ bass: 1 }), 90);
    const s = r.snapshot();
    expect(s.effects["plc_space_identity"]!.scale).toBeGreaterThan(0.2);
    expect(s.effects["plc_space_identity"]!.emissive).toBe(0);
    expect(s.effects["plc_space_release_1"]!.rotation).toBe(0);
  });

  it("when the sound stops every offset returns to exactly 0 and the reactor reports rest", () => {
    const r = reactorFor(scene());
    run(r, feat({ bass: 1, mid: 1, treble: 1, rms: 1 }), 60);
    expect(run(r, SILENT_FEATURES, 1)).toBe(true);
    expect(run(r, SILENT_FEATURES, 300)).toBe(false);
    const s = r.snapshot();
    expect(s.light).toBe(0);
    for (const e of Object.values(s.effects)) expect(e).toEqual({ scale: 0, rotation: 0, emissive: 0 });
  });

  it("never writes into the resolved scene, and two mounts of one scene are independent", () => {
    const sc = deepFreeze(scene());
    const before = JSON.stringify(sc);
    const a = reactorFor(sc);
    const b = reactorFor(sc);
    run(a, feat({ bass: 1, treble: 1, rms: 1 }), 30);
    expect(JSON.stringify(sc)).toBe(before);
    expect(a.snapshot().effects["plc_space_identity"]!.scale).toBeGreaterThan(0);
    expect(b.snapshot().effects["plc_space_identity"]!.scale).toBe(0);
    expect(a.effectFor("plc_space_identity")).not.toBe(b.effectFor("plc_space_identity"));
  });

  it("a scene without mappings is not reactive (the canvas keeps its WS-12 frame policy)", () => {
    const r = reactorFor(resolve(v1(SPATIAL_IDS.SCENE_PROFILE)));
    expect(r.reactive).toBe(false);
    expect(run(r, feat({ bass: 1 }), 10)).toBe(false);
  });
});

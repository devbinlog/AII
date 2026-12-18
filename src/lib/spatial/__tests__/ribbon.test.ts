import { describe, expect, it } from "vitest";
import { createRibbonBuffers, REST_DRIVE, ribbonShape, writeRibbon, type RibbonDrive } from "../ribbon";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_PUBLISHED_SCENES, SPATIAL_SCENE_CINEMATIC_VERSIONS, SPATIAL_SCENE_SOUND_VERSIONS } from "../fixtures";
import { validateAsset, validateScene } from "../schema";

const asset = SPATIAL_ASSET_FIXTURES.find((a) => a.assetId === SPATIAL_IDS.ASSET_RIBBON)!;
const params = asset.source.kind === "procedural" ? asset.source.params : undefined;

const drive = (d: Partial<RibbonDrive>): RibbonDrive => ({ ...REST_DRIVE, ...d });
const allFinite = (a: Float32Array) => a.every((v) => Number.isFinite(v));

describe("sound-ribbon geometry", () => {
  it("clamps stored params into a safe shape", () => {
    const s = ribbonShape({ knotP: 99, knotQ: -3, radius: NaN, height: 1e9, width: 0, twist: Infinity, form: 7 });
    expect(s).toMatchObject({ knotP: 5, knotQ: 2, radius: 1.6, height: 1.5, width: 0.04, twist: 3 });
    expect(s.response.form).toBe(1.5);
    expect(ribbonShape(undefined)).toMatchObject({ knotP: 2, knotQ: 3 });
  });

  it("allocates once with bounded size; low quality is lighter", () => {
    const hi = createRibbonBuffers(ribbonShape(params, "high"));
    const lo = createRibbonBuffers(ribbonShape(params, "low"));
    expect(hi.vertexCount).toBe(384 * 9);
    expect(lo.vertexCount).toBeLessThan(hi.vertexCount / 2);
    expect(hi.indices.length / 3).toBe(384 * 8 * 2); // triangles
    expect(hi.indices).toBeInstanceOf(Uint16Array);
    expect(allFinite(hi.positions)).toBe(true);
  });

  it("the rest drive reproduces the base shape exactly (a silent ribbon is static)", () => {
    const s = ribbonShape(params);
    const b = createRibbonBuffers(s);
    const base = b.positions.slice();
    writeRibbon(b, s, drive({ form: 1, rhythm: 1, detail: 1, phase: 3 }));
    expect(b.positions).not.toEqual(base);
    writeRibbon(b, s, REST_DRIVE);
    expect(b.positions).toEqual(base);
    // phase alone (no rhythm/detail) changes nothing
    writeRibbon(b, s, drive({ phase: 12.3 }));
    expect(b.positions).toEqual(base);
  });

  it("each band has its own, measurable effect", () => {
    const s = ribbonShape(params);
    const b = createRibbonBuffers(s);
    const rest = writeRibbon(b, s, REST_DRIVE);
    const bass = writeRibbon(b, s, drive({ form: 1 }));
    const mid = writeRibbon(b, s, drive({ rhythm: 1, phase: 1 }));
    const treble = writeRibbon(b, s, drive({ detail: 1, phase: 1 }));
    // form (bass): the loop swells; no travelling wave, no ripple
    expect(bass.span).toBeGreaterThan(rest.span * 1.15);
    expect(bass.wave).toBe(0);
    expect(bass.ripple).toBe(0);
    // rhythm (mid): a travelling wave; the loop size is unchanged
    expect(mid.wave).toBeGreaterThan(0.1);
    expect(mid.span).toBeCloseTo(rest.span, 6);
    expect(mid.ripple).toBe(0);
    // detail (treble): fine ripple, much smaller than the rhythm wave
    expect(treble.ripple).toBeGreaterThan(0.02);
    expect(treble.ripple).toBeLessThan(mid.wave / 2);
    expect(treble.wave).toBe(0);
  });

  it("the pointer pushes the band locally and leaves the far side untouched", () => {
    const s = ribbonShape(params);
    const b = createRibbonBuffers(s);
    const base = b.positions.slice();
    // pointer right at the first sample of the loop
    const px = base[0]!, py = base[1]!, pz = base[2]!;
    const m = writeRibbon(b, s, drive({ pointer: { x: px, y: py, z: pz, strength: 1 } }));
    expect(m.push).toBeGreaterThan(0.2);
    let near = 0, far = 0;
    for (let i = 0; i < b.vertexCount; i++) {
      const moved = Math.hypot(b.positions[i * 3]! - base[i * 3]!, b.positions[i * 3 + 1]! - base[i * 3 + 1]!, b.positions[i * 3 + 2]! - base[i * 3 + 2]!);
      const d = Math.hypot(base[i * 3]! - px, base[i * 3 + 1]! - py, base[i * 3 + 2]! - pz);
      if (d < 0.3) near = Math.max(near, moved);
      if (d > 2) far = Math.max(far, moved);
    }
    expect(near).toBeGreaterThan(0.1);
    expect(far).toBe(0);
  });

  it("invalid drive values read as rest and never produce NaN; output stays inside maxRadius", () => {
    const s = ribbonShape(params);
    const b = createRibbonBuffers(s);
    const base = b.positions.slice();
    writeRibbon(b, s, { form: NaN, rhythm: Infinity, detail: -5, phase: NaN, pointer: { x: NaN, y: 0, z: 0, strength: NaN } });
    expect(allFinite(b.positions)).toBe(true);
    expect(b.positions).toEqual(base);
    writeRibbon(b, s, drive({ form: 1, rhythm: 1, detail: 1, phase: 2, pointer: { x: 0, y: 0, z: 0, strength: 1 } }));
    for (let i = 0; i < b.vertexCount; i++) {
      expect(Math.hypot(b.positions[i * 3]!, b.positions[i * 3 + 1]!, b.positions[i * 3 + 2]!)).toBeLessThanOrEqual(b.maxRadius);
    }
  });
});

describe("WS-17 published data", () => {
  it("the ribbon asset and the cinematic space pass the strict schema", () => {
    expect(validateAsset(asset).ok).toBe(true);
    for (const s of SPATIAL_SCENE_CINEMATIC_VERSIONS) expect(validateScene(s, SPATIAL_ASSET_FIXTURES).ok).toBe(true);
  });

  it("v3 keeps every v2 placement id, interaction and audio mapping; adds one decorative ribbon", () => {
    const v2 = SPATIAL_SCENE_SOUND_VERSIONS.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
    const v3 = SPATIAL_SCENE_CINEMATIC_VERSIONS[0]!;
    expect(v3.version).toBe(v2.version + 1);
    expect(v3.interactions).toEqual(v2.interactions);
    expect(v3.audio).toEqual(v2.audio);
    expect(v3.placements.slice(0, v2.placements.length).map((p) => p.placementId)).toEqual(v2.placements.map((p) => p.placementId));
    for (const p of v2.placements) {
      const q = v3.placements.find((x) => x.placementId === p.placementId)!;
      expect(q.audio).toEqual(p.audio);
      expect(q.content).toEqual(p.content);
      expect(q.interactionIds).toEqual(p.interactionIds);
    }
    const ribbon = v3.placements.at(-1)!;
    expect(ribbon).toMatchObject({ placementId: "plc_space_ribbon", assetId: SPATIAL_IDS.ASSET_RIBBON, interactionIds: [] });
    expect(ribbon.content).toBeUndefined();
    expect(SPATIAL_PUBLISHED_SCENES.filter((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE).map((s) => s.version)).toEqual([1, 2, 3, 4]); // WS-18 published v4 on top; v3 above is unchanged
  });
});

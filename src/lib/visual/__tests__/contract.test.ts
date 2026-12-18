import { describe, expect, it } from "vitest";
import { WAVE_FIELD_PALETTES } from "@/types/domain";
import { WaveFieldConfigZod } from "@/lib/engine/schema";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS } from "@/lib/spatial/fixtures";
import { validateAsset } from "@/lib/spatial/schema";
import {
  DEFAULT_RESPONSE,
  RESPONSE_MAX,
  VISUAL_PALETTE_IDS,
  audioResponseSchema,
  bounded,
  follow,
  followLevels,
  isResting,
  paletteOf,
  responseProfile,
  roleDrive,
} from "../contract";

describe("shared visual contract", () => {
  it("2D wave palettes and the shared palette list are the same set", () => {
    expect([...WAVE_FIELD_PALETTES].sort()).toEqual([...VISUAL_PALETTE_IDS].sort());
    for (const id of VISUAL_PALETTE_IDS) {
      const p = paletteOf(id);
      expect(p.inks).toHaveLength(3);
      for (const c of [p.background, ...p.inks]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("unknown palette ids fall back to a curated palette (never undefined, never a prototype key)", () => {
    expect(paletteOf("nope")).toBe(paletteOf("ember"));
    expect(paletteOf("__proto__")).toBe(paletteOf("ember"));
    expect(paletteOf(42)).toBe(paletteOf("ember"));
  });

  it("bounded() never returns NaN or Infinity", () => {
    for (const v of [NaN, Infinity, -Infinity, "3", null, undefined, {}]) expect(bounded(v, 0, 1, 0.5)).toBe(0.5);
    expect(bounded(9, 0, 1, 0)).toBe(1);
    expect(bounded(-9, 0, 1, 0)).toBe(0);
  });

  it("response profiles are clamped to 0..RESPONSE_MAX and default per field", () => {
    expect(responseProfile(null)).toEqual(DEFAULT_RESPONSE);
    expect(responseProfile({ form: 99, rhythm: -1, detail: NaN })).toEqual({ form: RESPONSE_MAX, rhythm: 0, detail: 1 });
    expect(audioResponseSchema.safeParse({ form: 1, rhythm: 1, detail: 1 }).success).toBe(true);
    expect(audioResponseSchema.safeParse({ form: 2, rhythm: 1, detail: 1 }).success).toBe(false);
    expect(audioResponseSchema.safeParse({ form: 1, rhythm: 1, detail: 1, script: "x" }).success).toBe(false);
  });

  it("each band drives only its own role", () => {
    const p = responseProfile({});
    expect(roleDrive({ bass: 0.8, mid: 0, treble: 0 }, p)).toEqual({ form: 0.8, rhythm: 0, detail: 0 });
    expect(roleDrive({ bass: 0, mid: 0.6, treble: 0 }, p)).toEqual({ form: 0, rhythm: 0.6, detail: 0 });
    expect(roleDrive({ bass: 0, mid: 0, treble: 0.4 }, p)).toEqual({ form: 0, rhythm: 0, detail: 0.4 });
    expect(roleDrive({ bass: NaN, mid: Infinity, treble: -1 }, p)).toEqual({ form: 0, rhythm: 0, detail: 0 });
    expect(roleDrive({ bass: 1, mid: 1, treble: 1 }, responseProfile({ form: 0 })).form).toBe(0);
  });

  it("stored visual data is refused at both schema boundaries when out of range, unknown or not data", () => {
    const ok = { form: "ribbons", density: 22, distortion: 0.35, direction: -12, palette: "ember", speed: 0.4, reactivity: 0.7, composition: "thirds" };
    expect(WaveFieldConfigZod.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, palette: "neon" },
      { ...ok, palette: "__proto__" },
      { ...ok, density: 49 },
      { ...ok, density: 10.5 },
      { ...ok, distortion: -0.1 },
      { ...ok, direction: 91 },
      { ...ok, speed: Number.NaN },
      { ...ok, reactivity: "1" },
      { ...ok, form: "spiral" },
      { ...ok, url: "https://example.com/x.js" },
    ])
      expect(WaveFieldConfigZod.safeParse(bad).success, JSON.stringify(bad)).toBe(false);

    // 3D: the ribbon asset's params are a bounded number record with plain keys only.
    const ribbon = SPATIAL_ASSET_FIXTURES.find((a) => a.assetId === SPATIAL_IDS.ASSET_RIBBON)!;
    expect(validateAsset(ribbon).ok).toBe(true);
    const withParams = (params: Record<string, unknown>) => ({ ...ribbon, source: { kind: "procedural", generator: "sound-ribbon", params } });
    expect(validateAsset(withParams({ radius: 1e6 })).ok).toBe(false);
    expect(validateAsset(withParams({ radius: "2" })).ok).toBe(false);
    expect(validateAsset(withParams({ "on-load": 1 })).ok).toBe(false);
    expect(validateAsset({ ...ribbon, source: { kind: "procedural", generator: "eval", params: {} } }).ok).toBe(false);
  });

  it("the follower rises fast, falls slower and rests at exactly 0", () => {
    const up = follow(0, 1, 1 / 60);
    const down = 1 - follow(1, 0, 1 / 60);
    expect(up).toBeGreaterThan(down); // attack faster than release
    let v = 1;
    for (let i = 0; i < 600; i++) v = follow(v, 0, 1 / 60);
    expect(v).toBe(0);
    let l = { bass: 1, mid: 1, treble: 1 };
    for (let i = 0; i < 600; i++) l = followLevels(l, { bass: 0, mid: 0, treble: 0 }, 1 / 60);
    expect(isResting(l)).toBe(true);
    expect(Number.isFinite(follow(NaN, NaN, NaN))).toBe(true);
  });
});

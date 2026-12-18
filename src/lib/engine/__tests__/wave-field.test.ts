import { describe, expect, it } from "vitest";
import { validateSceneSchema } from "../schema";
import { WaveFieldConfigZod } from "../schema";
import { WAVE_FIELD_PARAM_KEYS, frameLevels, waveFieldConfig, wavePaths, withWaveFieldParam } from "../renderer/objects/wave-field";
import { MOCK_EXPERIENCES, MOCK_EXPERIENCE_VERSIONS, MOCK_IDS, MOCK_SCENES } from "@/lib/mock/fixtures";
import { validateCustomization } from "@/lib/fan/artwork-input";
import type { WaveFieldConfig } from "@/types/domain";

const scene3 = MOCK_SCENES.find((s) => s.id === MOCK_IDS.SCENE_WAVE_COMPOSITION)!;
const wave = scene3.schema.objects.find((o) => o.data.type === "wave_field")!;
const cfg = (wave.data as { type: "wave_field"; config: WaveFieldConfig }).config;
const silent = { bass: 0, mid: 0, treble: 0 };

/** Mean |offset| of each line from its straight resting line is hard to get; use point spread instead. */
function spread(paths: ReturnType<typeof wavePaths>): number {
  let sum = 0, n = 0;
  for (const p of paths) for (let i = 0; i < p.points.length; i += 2) {
    sum += Math.abs(p.points[i + 1]!);
    n++;
  }
  return sum / n;
}
const diff = (a: ReturnType<typeof wavePaths>, b: ReturnType<typeof wavePaths>) => {
  let d = 0;
  a.forEach((p, k) => p.points.forEach((v, i) => (d = Math.max(d, Math.abs(v - b[k]!.points[i]!)))));
  return d;
};

describe("wave field (WS-17 Fan Creator)", () => {
  it("the Wave Composition scene passes the strict engine schema", () => {
    expect(validateSceneSchema(scene3.schema).success).toBe(true);
    expect(WaveFieldConfigZod.safeParse({ ...cfg, density: 999 }).success).toBe(false);
    expect(WaveFieldConfigZod.safeParse({ ...cfg, palette: "https://evil.example" }).success).toBe(false);
    expect(WaveFieldConfigZod.safeParse({ ...cfg, extra: 1 }).success).toBe(false);
  });

  it("is deterministic for the same inputs (reproducible PNG export at a capture time)", () => {
    const a = wavePaths(cfg, 1920, 1080, { bass: 0.4, mid: 0.3, treble: 0.2 }, 4.5);
    const b = wavePaths(cfg, 1920, 1080, { bass: 0.4, mid: 0.3, treble: 0.2 }, 4.5);
    expect(diff(a, b)).toBe(0);
    for (const p of a) expect(p.points.every(Number.isFinite)).toBe(true);
  });

  it("every form and composition draws finite, bounded geometry", () => {
    for (const form of ["ribbons", "rings", "lattice"] as const)
      for (const composition of ["centered", "thirds", "diagonal"] as const) {
        const paths = wavePaths({ ...cfg, form, composition, density: 48, distortion: 1 }, 1920, 1080, { bass: 1, mid: 1, treble: 1 }, 99);
        expect(paths.length).toBeGreaterThan(0);
        expect(paths.length).toBeLessThanOrEqual(48);
        for (const p of paths) for (const v of p.points) expect(Math.abs(v)).toBeLessThan(5000);
      }
  });

  it("bands have distinct roles: bass widens the field, mid and treble add motion, silence is quiet", () => {
    const t = 2;
    const base = wavePaths(cfg, 1920, 1080, silent, t);
    const bass = wavePaths(cfg, 1920, 1080, { bass: 1, mid: 0, treble: 0 }, t);
    const mid = wavePaths(cfg, 1920, 1080, { bass: 0, mid: 1, treble: 0 }, t);
    const treble = wavePaths(cfg, 1920, 1080, { bass: 0, mid: 0, treble: 1 }, t);
    expect(spread(bass)).not.toBe(spread(base));
    expect(diff(bass, base)).toBeGreaterThan(20);
    expect(diff(mid, base)).toBeGreaterThan(20);
    expect(diff(treble, base)).toBeGreaterThan(2);
    expect(diff(treble, base)).toBeLessThan(diff(mid, base)); // detail is finer than rhythm
    // treble also thickens the strokes (edge light), bass does not
    expect(treble[0]!.width).toBeGreaterThan(base[0]!.width);
    expect(bass[0]!.width).toBe(base[0]!.width);
    // zero reactivity ignores sound completely
    const deaf = { ...cfg, reactivity: 0 };
    expect(diff(wavePaths(deaf, 1920, 1080, { bass: 1, mid: 1, treble: 1 }, t), wavePaths(deaf, 1920, 1080, silent, t))).toBe(0);
  });

  it("speed 0 freezes the field; no audio frame reads as silence", () => {
    const still = { ...cfg, speed: 0 };
    const a = wavePaths(still, 1920, 1080, silent, 1);
    const b = wavePaths(still, 1920, 1080, silent, 1.5);
    expect(diff(a, b)).toBeGreaterThan(0); // base drift (0.25 rad/s) keeps a very slow flow…
    expect(diff(a, b)).toBeLessThan(diff(wavePaths(cfg, 1920, 1080, silent, 1), wavePaths(cfg, 1920, 1080, silent, 1.5))); // …slower than at speed 0.4
    expect(frameLevels(null)).toEqual(silent);
  });

  it("fan parameters reach only allow-listed keys, clamped", () => {
    expect(withWaveFieldParam(cfg, "density", 999).density).toBe(48);
    expect(withWaveFieldParam(cfg, "density", NaN)).toBe(cfg);
    expect(withWaveFieldParam(cfg, "palette", "tide").palette).toBe("tide");
    expect(withWaveFieldParam(cfg, "palette", "javascript:alert(1)").palette).toBe("ember");
    expect(withWaveFieldParam(cfg, "form", 3)).toBe(cfg);
    expect(withWaveFieldParam(cfg, "__proto__", { polluted: true })).toBe(cfg);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    for (const key of WAVE_FIELD_PARAM_KEYS) expect(Object.keys(waveFieldConfig({}))).toContain(key);
  });
});

describe("experience versions (compatibility)", () => {
  const exp = MOCK_EXPERIENCES.find((e) => e.id === MOCK_IDS.EXPERIENCE_MOONWAVE_MAIN)!;
  const v1 = MOCK_EXPERIENCE_VERSIONS.find((v) => v.id === "expv_001")!;
  const v2 = MOCK_EXPERIENCE_VERSIONS.find((v) => v.id === "expv_002")!;

  it("1.0.0 keeps exactly its three original parameters and two scenes", () => {
    expect(v1.snapshot.editableParameters!.map((p) => p.id)).toEqual(["ep_001", "ep_002", "ep_003"]);
    expect(v1.snapshot.scenes.map((s) => s.sceneId)).toEqual([MOCK_IDS.SCENE_WAVEFORM_HERO, MOCK_IDS.SCENE_PARTICLE_BURST]);
  });

  it("2.0.0 is current and matches the experience draft exactly (no phantom unpublished changes)", () => {
    expect(exp.currentVersionId).toBe("expv_002");
    expect(v2.snapshot.scenes).toEqual(exp.scenes);
    expect(v2.snapshot.editableParameters).toEqual(exp.editableParameters);
  });

  it("an artwork saved on 1.0.0 still validates against 1.0.0; wave values are refused there", () => {
    const old = { versionId: "expv_001", editableParameters: { ep_001: "#3b82f6", ep_002: 0.8, ep_003: "#3b82f6" }, sceneStates: {}, captureFrameMs: 7200, deterministicSeed: 137 };
    expect(validateCustomization(old, v1, exp).ok).toBe(true);
    expect(validateCustomization({ ...old, editableParameters: { ...old.editableParameters, ep_007: 20 } }, v1, exp).ok).toBe(false);
  });

  it("wave values validate on 2.0.0 within their bounds and options", () => {
    const ok = { versionId: "expv_002", editableParameters: { ep_004: "rings", ep_005: "tide", ep_007: 30, ep_011: 1 }, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 };
    expect(validateCustomization(ok, v2, exp).ok).toBe(true);
    expect(validateCustomization({ ...ok, editableParameters: { ep_007: 400 } }, v2, exp).ok).toBe(false);
    expect(validateCustomization({ ...ok, editableParameters: { ep_005: "neon" } }, v2, exp).ok).toBe(false);
  });
});

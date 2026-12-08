// WS-15 audio-reactive runtime maths — pure, framework-free (no React, no three.js).
//
// A reactor turns audio features into TRANSIENT offsets for one mounted scene:
//   per placement: scale (fraction), rotation (radians, Y), emissive (added intensity)
//   per scene:     light (fraction added to every light's intensity)
// Offsets live only in the reactor's own objects. Scene, placement, asset and override data
// are never written; when the sound stops every offset glides back to exactly 0, which draws
// the static scene again. Each mounted canvas owns its reactor, so the same asset on another
// page (or another placement) is never affected.

import type { AudioFeatures } from "@/lib/audio/features";
import { AUDIO_TARGET_LIMITS, type AudioBand, type AudioMapping, type AudioTarget } from "./types";

export interface PlacementAudioEffect {
  scale: number;
  rotation: number;
  emissive: number;
}

export interface ReactorOptions {
  reducedMotion: boolean;
  /** User "effect strength", 0..1 (scales every output). */
  intensity: number;
}

/** Under reduced motion, motion targets are off and brightness follows at this fraction. */
export const REDUCED_MOTION_BRIGHTNESS = 0.35;
const MOTION_TARGETS: ReadonlySet<AudioTarget> = new Set(["OBJECT_SCALE", "OBJECT_ROTATION_OFFSET"]);
const EPSILON = 1e-4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finiteOr = (v: number, d: number) => (Number.isFinite(v) ? v : d);

export function bandValue(f: AudioFeatures, band: AudioBand): number {
  const v = band === "BASS" ? f.bass : band === "MID" ? f.mid : band === "TREBLE" ? f.treble : f.rms;
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

/** The output a mapping aims for right now (before smoothing), clamped to the target's limit. */
export function mappingTarget(m: AudioMapping, f: AudioFeatures, opts: ReactorOptions): number {
  if (!m.enabled || !f.isActive) return 0;
  const limit = AUDIO_TARGET_LIMITS[m.targetProperty].max;
  const lo = clamp(finiteOr(m.minValue, 0), 0, limit);
  const hi = clamp(finiteOr(m.maxValue, 0), lo, limit);
  const level = clamp(bandValue(f, m.sourceBand) * clamp(finiteOr(m.sensitivity, 0), 0, 4), 0, 1);
  let out = lo + (hi - lo) * level;
  out *= clamp(finiteOr(opts.intensity, 1), 0, 1);
  if (opts.reducedMotion) out = MOTION_TARGETS.has(m.targetProperty) ? 0 : out * REDUCED_MOTION_BRIGHTNESS;
  return clamp(finiteOr(out, 0), 0, limit);
}

/**
 * One smoothing step towards `target`: exponential (smoothing per 1/60 s, frame-rate
 * independent), then a slew limit per target so brightness/size never jump. Snaps to exactly
 * 0 when resting, so a stopped scene is bit-identical to the static one.
 */
export function stepToward(current: number, target: number, m: Pick<AudioMapping, "smoothing" | "targetProperty">, dtSec: number): number {
  const dt = clamp(finiteOr(dtSec, 0), 0, 0.1);
  const cur = finiteOr(current, 0);
  const keep = Math.pow(clamp(finiteOr(m.smoothing, 0), 0, 0.95), dt * 60);
  let next = target + (cur - target) * keep;
  const maxStep = AUDIO_TARGET_LIMITS[m.targetProperty].maxRatePerSec * dt;
  next = clamp(next, cur - maxStep, cur + maxStep);
  if (target === 0 && Math.abs(next) < EPSILON) next = 0;
  return next;
}

export interface ReactorInput {
  placements: readonly { placementId: string; audio: readonly AudioMapping[] }[];
  lighting: AudioMapping | null;
}

export interface AudioReactor {
  /** Stable mutable effect object for a placement with mappings (null = never reacts). */
  effectFor(placementId: string): PlacementAudioEffect | null;
  /** Current light gain (fraction). */
  readonly light: number;
  /** True when the scene has at least one enabled mapping. */
  readonly reactive: boolean;
  /** Advances every mapping; returns true while any offset is non-zero. */
  step(f: AudioFeatures, dtSec: number, opts: ReactorOptions): boolean;
  /** Plain snapshot for diagnostics. */
  snapshot(): { light: number; effects: Record<string, PlacementAudioEffect> };
}

export function createAudioReactor(input: ReactorInput): AudioReactor {
  const entries = input.placements
    .filter((p) => p.audio.length > 0)
    .map((p) => ({ id: p.placementId, mappings: p.audio.map((m) => ({ ...m })), effect: { scale: 0, rotation: 0, emissive: 0 } as PlacementAudioEffect }));
  const byId = new Map(entries.map((e) => [e.id, e.effect]));
  const lighting = input.lighting ? { ...input.lighting } : null;
  let light = 0;
  const reactive = entries.some((e) => e.mappings.some((m) => m.enabled)) || !!lighting?.enabled;

  const field = (t: AudioTarget): keyof PlacementAudioEffect | null =>
    t === "OBJECT_SCALE" ? "scale" : t === "OBJECT_ROTATION_OFFSET" ? "rotation" : t === "MATERIAL_EMISSIVE_INTENSITY" ? "emissive" : null;

  return {
    effectFor: (id) => byId.get(id) ?? null,
    get light() {
      return light;
    },
    reactive,
    step(f, dtSec, opts) {
      let moving = false;
      for (const e of entries) {
        const touched = new Set<keyof PlacementAudioEffect>();
        for (const m of e.mappings) {
          const k = field(m.targetProperty);
          if (!k || touched.has(k)) continue;
          touched.add(k);
          e.effect[k] = stepToward(e.effect[k], mappingTarget(m, f, opts), m, dtSec);
          if (e.effect[k] !== 0) moving = true;
        }
      }
      if (lighting) {
        light = stepToward(light, mappingTarget(lighting, f, opts), lighting, dtSec);
        if (light !== 0) moving = true;
      }
      return moving;
    },
    snapshot() {
      const round = (v: number) => Math.round(v * 1000) / 1000;
      return {
        light: round(light),
        effects: Object.fromEntries(entries.map((e) => [e.id, { scale: round(e.effect.scale), rotation: round(e.effect.rotation), emissive: round(e.effect.emissive) }])),
      };
    },
  };
}

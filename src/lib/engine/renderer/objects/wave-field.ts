/**
 * AII Creative Engine — Wave Field (WS-17 generative wave composition)
 *
 * A field of flowing lines (or rings) shaped by fan-chosen, bounded parameters and by the
 * audio frame. Each band has its own role (shared with the 3D sound ribbon through
 * src/lib/visual/contract.ts):
 *   bass   → form    the overall amplitude of the field swells
 *   mid    → rhythm  a second wave travels across the lines
 *   treble → detail  a fine ripple and brighter highlight strokes
 *
 * wavePaths() is pure and deterministic for (config, size, levels, time): a PNG export at a
 * given capture time is reproducible. drawWaveField() only strokes what wavePaths() returns.
 * Draw centred at (0,0); the caller has applied the object transform.
 */

import type { SceneObject, WaveFieldConfig } from "@/types/domain";
import type { AudioFrame } from "@/lib/engine/types";
import { bounded, paletteOf, roleDrive, SILENT_LEVELS, type BandLevels } from "@/lib/visual/contract";

export interface WavePath {
  /** Interleaved x,y in object space (centred). */
  points: Float32Array;
  closed: boolean;
  /** 0 = base ink … 2 = highlight ink. */
  ink: 0 | 1 | 2;
  /** Stroke width in scene units. */
  width: number;
  alpha: number;
}

const SAMPLES = 120;
const RING_SAMPLES = 144;

/** Normalises any stored config into safe ranges (defensive: the zod schema already checks). */
export function waveFieldConfig(c: Partial<WaveFieldConfig> | null | undefined): WaveFieldConfig {
  const i = c ?? {};
  const pick = <T extends string>(v: unknown, opts: readonly T[], d: T): T => (typeof v === "string" && (opts as readonly string[]).includes(v) ? (v as T) : d);
  return {
    form: pick(i.form, ["ribbons", "rings", "lattice"] as const, "ribbons"),
    density: Math.round(bounded(i.density, 4, 48, 18)),
    distortion: bounded(i.distortion, 0, 1, 0.35),
    direction: bounded(i.direction, -90, 90, 0),
    palette: pick(i.palette, ["ember", "tide", "aurora", "dusk", "mono"] as const, "ember"),
    speed: bounded(i.speed, 0, 1, 0.4),
    reactivity: bounded(i.reactivity, 0, 1, 0.7),
    composition: pick(i.composition, ["centered", "thirds", "diagonal"] as const, "centered"),
  };
}

/** Where the energy of the composition sits (object space, fractions of width/height). */
function focus(c: WaveFieldConfig["composition"]): { fx: number; fy: number; spread: number } {
  if (c === "thirds") return { fx: -1 / 6, fy: -1 / 6, spread: 0.32 };
  if (c === "diagonal") return { fx: 0, fy: 0, spread: 0.5 };
  return { fx: 0, fy: 0, spread: 0.38 };
}

/**
 * Line geometry for one frame. `timeSec` is playback time; `levels` are the band levels
 * (0..1). Allocates one Float32Array per path — at most 48 lines × 120 points.
 */
export function wavePaths(cfgIn: Partial<WaveFieldConfig>, width: number, height: number, levels: BandLevels, timeSec: number): WavePath[] {
  const cfg = waveFieldConfig(cfgIn);
  const W = bounded(width, 1, 10000, 1920);
  const H = bounded(height, 1, 10000, 1080);
  const t = bounded(timeSec, 0, 1e6, 0);
  // Reactivity scales the shared response profile (1 = the 3D ribbon's default 1.5× ceiling).
  const r = cfg.reactivity * 1.5;
  const drive = roleDrive(levels ?? SILENT_LEVELS, { form: r, rhythm: r, detail: r });
  const phase = t * (0.25 + cfg.speed * 2.2);
  const amp = H * (0.05 + 0.07 * cfg.distortion) * (1 + 0.9 * drive.form);
  const f = focus(cfg.composition);
  const dir = (cfg.direction * Math.PI) / 180;
  const n = cfg.density;
  const out: WavePath[] = [];

  const envelope = (x: number, y: number) => {
    // Gaussian weight around the focal point; "diagonal" weights distance to the diagonal.
    const dx = x / W - f.fx;
    const dy = y / H - f.fy;
    const d2 = cfg.composition === "diagonal" ? ((dx - dy) * (dx - dy)) / 2 : dx * dx + dy * dy;
    return 0.25 + 0.75 * Math.exp(-d2 / (2 * f.spread * f.spread));
  };

  if (cfg.form === "rings") {
    const cx = f.fx * W, cy = f.fy * H;
    const maxR = Math.hypot(W, H) * 0.55;
    for (let k = 0; k < n; k++) {
      const base = ((k + 1) / n) * maxR;
      const pts = new Float32Array(RING_SAMPLES * 2);
      for (let i = 0; i < RING_SAMPLES; i++) {
        const a = (i / RING_SAMPLES) * Math.PI * 2;
        const fold = Math.sin(a * (3 + Math.round(cfg.distortion * 5)) + phase + k * 0.45) * (0.4 + cfg.distortion);
        const rhythm = drive.rhythm * Math.sin(a * 2 - phase * 1.7 + k * 0.8) * 0.9;
        const detail = drive.detail * Math.sin(a * 23 + phase * 3.1 + k) * 0.18;
        const rad = base + amp * 0.6 * (fold + rhythm + detail) * envelope(Math.cos(a) * base, Math.sin(a) * base);
        pts[i * 2] = cx + Math.cos(a + dir * 0.2) * rad;
        pts[i * 2 + 1] = cy + Math.sin(a + dir * 0.2) * rad;
      }
      out.push(stroke(pts, true, k, n, drive.detail));
    }
    return out;
  }

  const sets = cfg.form === "lattice" ? [0, Math.PI / 2] : [0];
  const perSet = cfg.form === "lattice" ? Math.max(2, Math.round(n / 2)) : n;
  // Lines are laid out in a rotated frame big enough to cover the rectangle at any angle.
  const span = Math.hypot(W, H);
  for (const extra of sets) {
    const c = Math.cos(dir + extra), s = Math.sin(dir + extra);
    for (let k = 0; k < perSet; k++) {
      const v = perSet === 1 ? 0 : (k / (perSet - 1) - 0.5) * span * 0.9;
      const pts = new Float32Array(SAMPLES * 2);
      for (let i = 0; i < SAMPLES; i++) {
        const u = (i / (SAMPLES - 1) - 0.5) * span;
        const x0 = u * c - v * s;
        const y0 = u * s + v * c;
        const env = envelope(x0, y0);
        const kx = u / span;
        const fold = Math.sin(kx * Math.PI * (2 + cfg.distortion * 4) + phase + k * 0.35) + cfg.distortion * Math.sin(kx * Math.PI * 7.3 - phase * 1.3 + k * 1.1);
        const rhythm = drive.rhythm * Math.sin(kx * Math.PI * 5 - phase * 2.4 + k * 0.6) * 1.1;
        const detail = drive.detail * Math.sin(kx * Math.PI * 41 + phase * 4 + k) * 0.22;
        const off = amp * env * (fold + rhythm + detail);
        pts[i * 2] = x0 - s * off;
        pts[i * 2 + 1] = y0 + c * off;
      }
      out.push(stroke(pts, false, k, perSet, drive.detail));
    }
  }
  return out;

  function stroke(points: Float32Array, closed: boolean, k: number, count: number, detail: number): WavePath {
    // Middle lines are the highlights; outer lines recede.
    const mid = Math.abs(k / Math.max(1, count - 1) - 0.5) * 2; // 0 centre .. 1 edge
    const ink: 0 | 1 | 2 = mid < 0.2 ? 2 : mid < 0.6 ? 1 : 0;
    return { points, closed, ink, width: (ink === 2 ? 3.2 : ink === 1 ? 2.2 : 1.4) * (1 + detail * 0.6), alpha: 0.35 + 0.6 * (1 - mid) };
  }
}

/** Audio frame → band levels (no frame = silence). */
export function frameLevels(frame: AudioFrame | null): BandLevels {
  if (!frame) return SILENT_LEVELS;
  return { bass: bounded(frame.bass, 0, 1, 0), mid: bounded(frame.mid, 0, 1, 0), treble: bounded(frame.treble, 0, 1, 0) };
}

export function drawWaveField(ctx: CanvasRenderingContext2D, obj: SceneObject, audioFrame: AudioFrame | null, elapsedMs: number): void {
  if (obj.data.type !== "wave_field") return;
  const cfg = waveFieldConfig(obj.data.config);
  const { width, height } = obj.transform;
  const pal = paletteOf(cfg.palette);
  // The field paints its own backdrop inside its bounds; the scene background shows elsewhere.
  ctx.fillStyle = pal.background;
  ctx.fillRect(-width / 2, -height / 2, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-width / 2, -height / 2, width, height);
  ctx.clip();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const paths = wavePaths(cfg, width, height, frameLevels(audioFrame), elapsedMs / 1000);
  for (const p of paths) {
    ctx.strokeStyle = pal.inks[p.ink];
    const a = ctx.globalAlpha; // the object's own opacity, set by the caller
    ctx.globalAlpha = a * p.alpha;
    ctx.lineWidth = p.width;
    ctx.beginPath();
    ctx.moveTo(p.points[0]!, p.points[1]!);
    for (let i = 2; i < p.points.length; i += 2) ctx.lineTo(p.points[i]!, p.points[i + 1]!);
    if (p.closed) ctx.closePath();
    ctx.stroke();
    ctx.globalAlpha = a;
  }
  ctx.restore();
}

/** Config keys a fan parameter may target, as `data.config.<key>`. */
export const WAVE_FIELD_PARAM_KEYS = ["form", "density", "distortion", "direction", "palette", "speed", "reactivity", "composition"] as const;
export type WaveFieldParamKey = (typeof WAVE_FIELD_PARAM_KEYS)[number];

/**
 * Applies one fan value to a wave-field config. Unknown keys and wrongly typed values leave
 * the config unchanged; numbers are clamped and selects must be one of the allowed options
 * (the result always passes WaveFieldConfigZod).
 */
export function withWaveFieldParam(config: WaveFieldConfig, key: string, value: unknown): WaveFieldConfig {
  if (!(WAVE_FIELD_PARAM_KEYS as readonly string[]).includes(key)) return config;
  const k = key as WaveFieldParamKey;
  const numeric = k === "density" || k === "distortion" || k === "direction" || k === "speed" || k === "reactivity";
  if (numeric && (typeof value !== "number" || !Number.isFinite(value))) return config;
  if (!numeric && typeof value !== "string") return config;
  return waveFieldConfig({ ...config, [k]: value });
}

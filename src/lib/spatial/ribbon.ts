// WS-17 "sound-ribbon" procedural generator — pure geometry maths (no React, no three.js).
//
// A ribbon is a closed band swept along a (p, q) torus-knot curve with a twist. The
// renderer allocates the buffers ONCE per mount (createRibbonBuffers) and rewrites the
// position array in place (writeRibbon) only while something drives it; at rest the shape
// is exactly the deterministic base shape.
//
// Each band has its own, visually distinct role (see src/lib/visual/contract.ts):
//   form   (bass)    the whole loop swells and rises — the large, slow change
//   rhythm (mid)     a wave travels along the loop and the band breathes in width
//   detail (treble)  a fine ripple runs across the band's surface
// plus a local pointer response: the band is pushed away around the pointer.

import { bounded, responseProfile, type AudioResponseProfile } from "@/lib/visual/contract";

export interface RibbonShape {
  knotP: number;
  knotQ: number;
  /** Loop radius (m). */
  radius: number;
  /** Vertical amplitude of the knot (m). */
  height: number;
  /** Band width (m). */
  width: number;
  /** Half-turns of twist along the loop. */
  twist: number;
  /** Samples along the loop and across the band. */
  segments: number;
  across: number;
  response: AudioResponseProfile;
}

export type RibbonQuality = "high" | "low";

/** Clamps stored params (asset.source.params: a bounded number record) into a safe shape. */
export function ribbonShape(params: Record<string, number> | undefined, quality: RibbonQuality = "high"): RibbonShape {
  const p = params ?? {};
  return {
    knotP: Math.round(bounded(p["knotP"], 1, 5, 2)),
    knotQ: Math.round(bounded(p["knotQ"], 2, 7, 3)),
    radius: bounded(p["radius"], 0.4, 3, 1.6),
    height: bounded(p["height"], 0, 1.5, 0.5),
    width: bounded(p["width"], 0.04, 0.6, 0.2),
    twist: bounded(p["twist"], 0, 8, 3),
    segments: quality === "high" ? 384 : 224,
    across: quality === "high" ? 9 : 5,
    response: responseProfile({ form: p["form"], rhythm: p["rhythm"], detail: p["detail"] }),
  };
}

/** Everything that moves the ribbon this frame. All zero = the rest shape. */
export interface RibbonDrive {
  /** Role drives 0..1 (band level × response weight, already smoothed). */
  form: number;
  rhythm: number;
  detail: number;
  /** Travelling-wave phase (radians); only visible while rhythm/detail > 0. */
  phase: number;
  /** Pointer in the ribbon's local space and its strength 0..1 (0 = no pointer response). */
  pointer: { x: number; y: number; z: number; strength: number } | null;
}

export const REST_DRIVE: Readonly<RibbonDrive> = Object.freeze({ form: 0, rhythm: 0, detail: 0, phase: 0, pointer: null });

export interface RibbonBuffers {
  positions: Float32Array;
  /** Per-vertex shade 0.55..1 across the band (edges brighter): multiplies the material colour. */
  colors: Float32Array;
  indices: Uint16Array | Uint32Array;
  /** Rest-frame vectors along the loop (unit): tangent, width axis and surface normal. */
  frame: { t: Float32Array; w: Float32Array; n: Float32Array };
  vertexCount: number;
  /** Radius that contains the ribbon under any drive (for a fixed bounding sphere). */
  maxRadius: number;
}

// Effect amplitudes (metres at scale 1). Chosen so each role reads on its own.
const FORM_SWELL = 0.18; // +18 % loop radius
const FORM_RISE = 0.9; // +90 % knot height
const RHYTHM_AMP = 0.2;
const RHYTHM_WIDTH = 0.45;
const RHYTHM_WAVES = 7;
const DETAIL_AMP = 0.05;
const DETAIL_FREQ = 29;
const POINTER_RADIUS = 0.6;
const POINTER_PUSH = 0.38;

function curvePoint(s: RibbonShape, t: number, form: number, out: [number, number, number]) {
  // The loop stays between 56 % and 100 % of the radius, so a ribbon can encircle a sculpture.
  const r = s.radius * (0.78 + 0.22 * Math.cos(s.knotQ * t)) * (1 + FORM_SWELL * form);
  out[0] = r * Math.cos(s.knotP * t);
  out[1] = s.height * (1 + FORM_RISE * form) * Math.sin(s.knotQ * t);
  out[2] = r * Math.sin(s.knotP * t);
}

export function createRibbonBuffers(s: RibbonShape): RibbonBuffers {
  const S = s.segments;
  const V = s.across;
  const vertexCount = S * V;
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const t = new Float32Array(S * 3);
  const w = new Float32Array(S * 3);
  const n = new Float32Array(S * 3);
  const a: [number, number, number] = [0, 0, 0];
  const b: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < S; i++) {
    const u = (i / S) * Math.PI * 2;
    const du = (Math.PI * 2) / S;
    curvePoint(s, u + du, 0, a);
    curvePoint(s, u - du, 0, b);
    let tx = a[0] - b[0], ty = a[1] - b[1], tz = a[2] - b[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    // Reference "up" bent away from the tangent, then twisted around it.
    let nx = -ty * tx, ny = 1 - ty * ty, nz = -ty * tz;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    const bx = ty * nz - tz * ny, by = tz * nx - tx * nz, bz = tx * ny - ty * nx;
    const ang = (s.twist * Math.PI * i) / S;
    const c = Math.cos(ang), sn = Math.sin(ang);
    const wx = nx * c + bx * sn, wy = ny * c + by * sn, wz = nz * c + bz * sn;
    t.set([tx, ty, tz], i * 3);
    w.set([wx, wy, wz], i * 3);
    // Surface normal = tangent × width axis.
    n.set([ty * wz - tz * wy, tz * wx - tx * wz, tx * wy - ty * wx], i * 3);
    for (let j = 0; j < V; j++) {
      const v = V === 1 ? 0 : (j / (V - 1)) * 2 - 1;
      const shade = 0.55 + 0.45 * Math.pow(Math.abs(v), 1.5);
      colors.set([shade, shade, shade], (i * V + j) * 3);
    }
  }
  const quads = S * (V - 1);
  const indices = vertexCount > 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  let k = 0;
  for (let i = 0; i < S; i++) {
    const i2 = (i + 1) % S;
    for (let j = 0; j < V - 1; j++) {
      const p00 = i * V + j, p01 = i * V + j + 1, p10 = i2 * V + j, p11 = i2 * V + j + 1;
      indices[k++] = p00; indices[k++] = p10; indices[k++] = p01;
      indices[k++] = p01; indices[k++] = p10; indices[k++] = p11;
    }
  }
  const maxRadius = s.radius * (1 + FORM_SWELL) + s.height * (1 + FORM_RISE) + s.width * (1 + RHYTHM_WIDTH) + RHYTHM_AMP + DETAIL_AMP + POINTER_PUSH;
  const buffers: RibbonBuffers = { positions, colors, indices, frame: { t, w, n }, vertexCount, maxRadius };
  writeRibbon(buffers, s, REST_DRIVE);
  return buffers;
}

/** Measured effect sizes of the last write (mean metres), for diagnostics and tests. */
export interface RibbonMetrics {
  /** Mean distance of the centre line from the loop axis (grows with form). */
  span: number;
  /** Mean |travelling-wave offset| (rhythm). */
  wave: number;
  /** Mean |surface ripple| (detail). */
  ripple: number;
  /** Largest pointer push this frame. */
  push: number;
}

/**
 * Rewrites `buffers.positions` for this drive. Allocation-free. Non-finite drive values read
 * as 0, so the output is always finite. With REST_DRIVE the output is the base shape exactly.
 */
export function writeRibbon(buffers: RibbonBuffers, s: RibbonShape, drive: RibbonDrive): RibbonMetrics {
  const S = s.segments;
  const V = s.across;
  const pos = buffers.positions;
  const { w, n } = buffers.frame;
  const form = bounded(drive.form, 0, 1, 0);
  const rhythm = bounded(drive.rhythm, 0, 1, 0);
  const detail = bounded(drive.detail, 0, 1, 0);
  const phase = bounded(drive.phase, -1e6, 1e6, 0);
  const ptr = drive.pointer && bounded(drive.pointer.strength, 0, 1, 0) > 0 ? drive.pointer : null;
  const px = ptr ? bounded(ptr.x, -100, 100, 0) : 0;
  const py = ptr ? bounded(ptr.y, -100, 100, 0) : 0;
  const pz = ptr ? bounded(ptr.z, -100, 100, 0) : 0;
  const pStrength = ptr ? bounded(ptr.strength, 0, 1, 0) : 0;
  const c: [number, number, number] = [0, 0, 0];
  let span = 0, wave = 0, ripple = 0, push = 0;
  for (let i = 0; i < S; i++) {
    const u = (i / S) * Math.PI * 2;
    curvePoint(s, u, form, c);
    span += Math.hypot(c[0], c[2]);
    const travel = rhythm > 0 ? RHYTHM_AMP * rhythm * Math.sin(RHYTHM_WAVES * u - phase) : 0;
    wave += Math.abs(travel);
    const halfW = (s.width / 2) * (1 + (rhythm > 0 ? RHYTHM_WIDTH * rhythm * Math.sin(RHYTHM_WAVES * u - phase + 1.2) : 0));
    const wx = w[i * 3]!, wy = w[i * 3 + 1]!, wz = w[i * 3 + 2]!;
    const nx = n[i * 3]!, ny = n[i * 3 + 1]!, nz = n[i * 3 + 2]!;
    for (let j = 0; j < V; j++) {
      const v = V === 1 ? 0 : (j / (V - 1)) * 2 - 1;
      const rip = detail > 0 ? DETAIL_AMP * detail * Math.sin(DETAIL_FREQ * u + 3.1 * v - phase * 2.3) : 0;
      ripple += Math.abs(rip);
      const off = travel + rip;
      let x = c[0] + wx * halfW * v + nx * off;
      let y = c[1] + wy * halfW * v + ny * off;
      let z = c[2] + wz * halfW * v + nz * off;
      if (pStrength > 0) {
        const dx = x - px, dy = y - py, dz = z - pz;
        const d = Math.hypot(dx, dy, dz);
        if (d < POINTER_RADIUS * 2.5) {
          const f = pStrength * Math.exp(-((d / POINTER_RADIUS) ** 2)) * POINTER_PUSH;
          const inv = d > 1e-6 ? 1 / d : 0;
          x += dx * inv * f;
          y += dy * inv * f;
          z += dz * inv * f;
          if (f > push) push = f;
        }
      }
      const k = (i * V + j) * 3;
      pos[k] = x;
      pos[k + 1] = y;
      pos[k + 2] = z;
    }
  }
  return { span: span / S, wave: wave / S, ripple: ripple / (S * V), push };
}

export function driveIsRest(d: RibbonDrive): boolean {
  return d.form === 0 && d.rhythm === 0 && d.detail === 0 && (!d.pointer || d.pointer.strength === 0);
}

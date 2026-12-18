// WS-17 shared visual contract — framework-free (no React, no three.js, no canvas).
//
// The Artist Space (3D, src/lib/spatial) and the Fan Creator (2D Creative Engine,
// src/lib/engine) keep their own domain models and renderers. What they share is the
// vocabulary below: curated palettes, an audio response profile (which band shapes what),
// a motion profile and the band-response maths. Everything is data: bounded finite
// numbers and allow-listed keys. Nothing here can name code, a URL or an external asset.

import { z } from "zod";

// ── Palettes ───────────────────────────────────────────────────

/** Curated palettes: deep background, three ink colours from base to highlight. */
export const VISUAL_PALETTES = {
  ember: { background: "#07070a", inks: ["#5a0b14", "#e8192c", "#ffb38a"] },
  tide: { background: "#04080f", inks: ["#0b2a4a", "#2f7bff", "#9ff2ff"] },
  aurora: { background: "#050a08", inks: ["#0c3b2e", "#2fd39a", "#e6ff8a"] },
  dusk: { background: "#08060d", inks: ["#2a1250", "#9b4dff", "#ff8ad8"] },
  mono: { background: "#0a0a0a", inks: ["#2a2a2a", "#9a9a96", "#f5f5f0"] },
} as const;
export type VisualPaletteId = keyof typeof VISUAL_PALETTES;
export const VISUAL_PALETTE_IDS = Object.keys(VISUAL_PALETTES) as VisualPaletteId[];

export function paletteOf(id: unknown): (typeof VISUAL_PALETTES)[VisualPaletteId] {
  return typeof id === "string" && Object.prototype.hasOwnProperty.call(VISUAL_PALETTES, id) ? VISUAL_PALETTES[id as VisualPaletteId] : VISUAL_PALETTES.ember;
}

// ── Audio response profile ─────────────────────────────────────

/**
 * How strongly each frequency band drives its OWN visual role (0 = ignores the band):
 *   form    ← bass    large, slow change of the whole shape
 *   rhythm  ← mid     a travelling wave along the form
 *   detail  ← treble  fine surface ripple and edge light
 * The roles are fixed on purpose: the bands stay visually distinguishable.
 */
export interface AudioResponseProfile {
  form: number;
  rhythm: number;
  detail: number;
}

export const RESPONSE_MAX = 1.5;
export const DEFAULT_RESPONSE: Readonly<AudioResponseProfile> = Object.freeze({ form: 1, rhythm: 1, detail: 1 });

export interface MotionProfile {
  /** Time scale of travelling motion, 0 (frozen) .. 2. */
  speed: number;
}
export const MOTION_SPEED_MAX = 2;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Non-finite → fallback, otherwise clamped. Never returns NaN or ±Infinity. */
export function bounded(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
}

export function responseProfile(input: Partial<Record<keyof AudioResponseProfile, unknown>> | null | undefined): AudioResponseProfile {
  const i = input ?? {};
  return {
    form: bounded(i.form, 0, RESPONSE_MAX, DEFAULT_RESPONSE.form),
    rhythm: bounded(i.rhythm, 0, RESPONSE_MAX, DEFAULT_RESPONSE.rhythm),
    detail: bounded(i.detail, 0, RESPONSE_MAX, DEFAULT_RESPONSE.detail),
  };
}

export const audioResponseSchema = z.strictObject({
  form: z.number().min(0).max(RESPONSE_MAX),
  rhythm: z.number().min(0).max(RESPONSE_MAX),
  detail: z.number().min(0).max(RESPONSE_MAX),
});

// ── Band response maths ────────────────────────────────────────

/** The three band levels a visual reads (0..1 each, already viewer-scaled). */
export interface BandLevels {
  bass: number;
  mid: number;
  treble: number;
}
export const SILENT_LEVELS: Readonly<BandLevels> = Object.freeze({ bass: 0, mid: 0, treble: 0 });

/** Role drive = band × profile weight, each clamped to 0..1. Non-finite input reads as silence. */
export function roleDrive(levels: BandLevels, profile: AudioResponseProfile): { form: number; rhythm: number; detail: number } {
  const u = (v: number) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0);
  return {
    form: clamp(u(levels.bass) * profile.form, 0, 1),
    rhythm: clamp(u(levels.mid) * profile.rhythm, 0, 1),
    detail: clamp(u(levels.treble) * profile.detail, 0, 1),
  };
}

/**
 * Frame-rate independent attack/release follower for one level (fast rise, slower fall) that
 * snaps to exactly 0 when it is resting, so a silent visual is bit-identical to its rest shape.
 */
export function follow(current: number, target: number, dtSec: number, attackSec = 0.05, releaseSec = 0.35): number {
  const dt = bounded(dtSec, 0, 0.1, 0);
  const cur = bounded(current, 0, 1, 0);
  const to = bounded(target, 0, 1, 0);
  const tau = to > cur ? attackSec : releaseSec;
  const next = cur + (to - cur) * (1 - Math.exp(-dt / Math.max(1e-3, tau)));
  return to === 0 && next < 1e-4 ? 0 : next;
}

export function followLevels(current: BandLevels, target: BandLevels, dtSec: number): BandLevels {
  return { bass: follow(current.bass, target.bass, dtSec), mid: follow(current.mid, target.mid, dtSec), treble: follow(current.treble, target.treble, dtSec) };
}

export const isResting = (l: BandLevels) => l.bass === 0 && l.mid === 0 && l.treble === 0;

// WS-15 generated test programmes. Every sample is computed here from code — no recording,
// no downloaded or commercial music, no network. Deterministic (seeded noise), loop-exact
// (every tone completes whole cycles in LOOP_SECONDS), normalised to PEAK.

import { AUDIO_SIGNALS, type AudioSignalId } from "@/lib/spatial/types";

export { AUDIO_SIGNALS, type AudioSignalId };

export const LOOP_SECONDS = 4;
const PEAK = 0.8;

export const AUDIO_SIGNAL_INFO: Record<AudioSignalId, { title: string; description: string }> = {
  pulse: { title: "Pulse", description: "low kick drum every half second over a soft chord (mostly bass)" },
  shimmer: { title: "Shimmer", description: "fast hi-hats and high bells over a quiet chord (mostly treble)" },
  spectrum: { title: "Spectrum", description: "kick, chord and hi-hats together (bass, mid and treble)" },
};

export const isAudioSignal = (v: unknown): v is AudioSignalId => typeof v === "string" && (AUDIO_SIGNALS as readonly string[]).includes(v);

/** mulberry32: small seeded PRNG so the noise is identical on every render. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Voice {
  kick: number;
  kickEvery: number;
  pad: number;
  hat: number;
  hatEvery: number;
  bell: number;
}

const VOICES: Record<AudioSignalId, Voice> = {
  pulse: { kick: 1, kickEvery: 0.5, pad: 0.35, hat: 0, hatEvery: 0.25, bell: 0 },
  shimmer: { kick: 0, kickEvery: 0.5, pad: 0.2, hat: 1, hatEvery: 0.125, bell: 0.6 },
  spectrum: { kick: 0.9, kickEvery: 0.5, pad: 0.6, hat: 0.7, hatEvery: 0.25, bell: 0.25 },
};

/** Mono samples of one loop at the given sample rate. */
export function renderSignal(id: AudioSignalId, sampleRate: number): Float32Array {
  if (!isAudioSignal(id)) throw new Error("unknown signal");
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error("unsupported sample rate");
  const v = VOICES[id];
  const n = Math.round(LOOP_SECONDS * sampleRate);
  const out = new Float32Array(n);
  const noise = rng(0xa11);
  let hp = 0;
  let prevNoise = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let s = 0;
    if (v.kick) {
      const tk = t % v.kickEvery;
      // Pitch falls 110 → 50 Hz; the phase is the integral of that sweep.
      const phase = 2 * Math.PI * (50 * tk + (60 / 18) * (1 - Math.exp(-18 * tk)));
      s += v.kick * 0.9 * Math.sin(phase) * Math.exp(-9 * tk);
    }
    if (v.pad) {
      const trem = 0.8 + 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
      s += v.pad * 0.12 * trem * (Math.sin(2 * Math.PI * 330 * t) + Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 554 * t));
    }
    if (v.hat) {
      const th = t % v.hatEvery;
      const white = noise() * 2 - 1;
      // First difference = simple high-pass, pushing the noise energy into the treble band.
      hp = white - prevNoise;
      prevNoise = white;
      s += v.hat * 0.35 * hp * Math.exp(-45 * th);
    }
    if (v.bell) {
      const tb = t % 1;
      s += v.bell * 0.22 * Math.exp(-5 * tb) * (Math.sin(2 * Math.PI * 4000 * t) + 0.6 * Math.sin(2 * Math.PI * 6000 * t));
    }
    out[i] = s;
  }
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(out[i]!));
  const g = max > 0 ? PEAK / max : 0;
  for (let i = 0; i < n; i++) out[i] = out[i]! * g;
  return out;
}

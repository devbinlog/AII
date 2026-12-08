// WS-15 audio feature extraction — pure functions over the arrays an AnalyserNode fills.
// No Web Audio objects here, so every step is unit-testable with synthetic data.
//
// What the numbers are (and are not):
//   bass / mid / treble  mean level of the FFT bins inside each band, 0..1, where 0 is the
//                        analyser's minDecibels and 1 its maxDecibels (a dB-scaled energy proxy)
//   rms                  root-mean-square of the time-domain samples, divided by RMS_FULL_SCALE
//   peak                 largest absolute sample in the window (0..1)
// They are frequency-energy measurements. They are NOT tempo/BPM, beat detection,
// loudness in LUFS, or any judgement about the music.

/** Band edges in Hz: [lowHz, highHz). Bins are derived from the real sampleRate and fftSize. */
export const FREQUENCY_BANDS = {
  bass: { lowHz: 20, highHz: 250 },
  mid: { lowHz: 250, highHz: 2000 },
  treble: { lowHz: 2000, highHz: 8000 },
} as const;
export type FrequencyBand = keyof typeof FREQUENCY_BANDS;

/** RMS that maps to 1.0 (≈ −6 dBFS). A full-scale sine (RMS 0.707) also reads 1. */
export const RMS_FULL_SCALE = 0.5;

export interface AudioFeatures {
  bass: number;
  mid: number;
  treble: number;
  rms: number;
  peak: number;
  /** True only while sound is actually playing (or test features are injected). */
  isActive: boolean;
}

export const SILENT_FEATURES: Readonly<AudioFeatures> = Object.freeze({ bass: 0, mid: 0, treble: 0, rms: 0, peak: 0, isActive: false });

/** Inclusive FFT bin indices. */
export interface BinRange {
  start: number;
  end: number;
}
export type BandRanges = Record<FrequencyBand, BinRange>;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Non-finite → 0, otherwise clamped to 0..1. */
export function unit(v: number): number {
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

/**
 * Bins whose centre frequency (k · sampleRate / fftSize) lies in [lowHz, highHz), clamped
 * to the Nyquist limit and never including bin 0 (DC). A band narrower than one bin gets
 * the single bin nearest its centre. Null when the inputs are unusable.
 */
export function binRange(lowHz: number, highHz: number, sampleRate: number, fftSize: number): BinRange | null {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  if (!Number.isInteger(fftSize) || fftSize < 32 || (fftSize & (fftSize - 1)) !== 0) return null;
  const binHz = sampleRate / fftSize;
  const last = fftSize / 2 - 1;
  const hi = Math.min(highHz, sampleRate / 2);
  if (!Number.isFinite(lowHz) || !(hi > lowHz)) return null;
  const start = Math.max(1, Math.ceil(lowHz / binHz));
  const end = Math.min(last, Math.ceil(hi / binHz) - 1);
  if (end >= start) return { start, end };
  const centre = clamp(Math.round((lowHz + hi) / 2 / binHz), 1, last);
  return { start: centre, end: centre };
}

export function bandRanges(sampleRate: number, fftSize: number): BandRanges | null {
  const out: Partial<BandRanges> = {};
  for (const band of Object.keys(FREQUENCY_BANDS) as FrequencyBand[]) {
    const r = binRange(FREQUENCY_BANDS[band].lowHz, FREQUENCY_BANDS[band].highHz, sampleRate, fftSize);
    if (!r) return null;
    out[band] = r;
  }
  return out as BandRanges;
}

/** Mean of byte magnitudes (0..255) over the range, as 0..1. Missing/invalid bins count as 0. */
export function bandEnergy(freq: ArrayLike<number>, range: BinRange): number {
  const start = Math.max(0, range.start);
  const end = Math.min(range.end, freq.length - 1);
  if (end < start) return 0;
  let sum = 0;
  for (let i = start; i <= end; i++) {
    const v = freq[i]!;
    if (Number.isFinite(v)) sum += clamp(v, 0, 255);
  }
  return sum / ((end - start + 1) * 255);
}

/** RMS of time-domain samples (−1..1); non-finite samples count as 0. */
export function rmsOf(time: ArrayLike<number>): number {
  if (time.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < time.length; i++) {
    const v = time[i]!;
    if (Number.isFinite(v)) sum += v * v;
  }
  return Math.sqrt(sum / time.length);
}

export function peakOf(time: ArrayLike<number>): number {
  let peak = 0;
  for (let i = 0; i < time.length; i++) {
    const v = Math.abs(time[i]!);
    if (Number.isFinite(v) && v > peak) peak = v;
  }
  return unit(peak);
}

/** One analysis window → raw (unsmoothed) features. */
export function extractFeatures(freq: ArrayLike<number>, time: ArrayLike<number>, ranges: BandRanges): AudioFeatures {
  return {
    bass: unit(bandEnergy(freq, ranges.bass)),
    mid: unit(bandEnergy(freq, ranges.mid)),
    treble: unit(bandEnergy(freq, ranges.treble)),
    rms: unit(rmsOf(time) / RMS_FULL_SCALE),
    peak: peakOf(time),
    isActive: true,
  };
}

export interface SmoothingTimes {
  /** Time constant while a value rises (fast, so hits register). */
  attackMs: number;
  /** Time constant while it falls (slower, so it doesn't flicker). */
  releaseMs: number;
}
export const DEFAULT_SMOOTHING: SmoothingTimes = { attackMs: 25, releaseMs: 180 };

/** Frame-rate independent attack/release smoothing; invalid input never produces NaN. */
export function smoothFeatures(prev: AudioFeatures, next: AudioFeatures, dtMs: number, times: SmoothingTimes = DEFAULT_SMOOTHING): AudioFeatures {
  const dt = Number.isFinite(dtMs) ? clamp(dtMs, 0, 250) : 0;
  const step = (a: number, b: number) => {
    const from = unit(a);
    const to = unit(b);
    const tau = to > from ? times.attackMs : times.releaseMs;
    const k = tau <= 0 ? 1 : 1 - Math.exp(-dt / tau);
    return unit(from + (to - from) * k);
  };
  return {
    bass: step(prev.bass, next.bass),
    mid: step(prev.mid, next.mid),
    treble: step(prev.treble, next.treble),
    rms: step(prev.rms, next.rms),
    peak: step(prev.peak, next.peak),
    isActive: next.isActive,
  };
}

/** Validates externally supplied features (test injection); null when unusable. */
export function sanitizeFeatures(input: unknown): AudioFeatures | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const num = (k: string) => (typeof o[k] === "number" ? unit(o[k] as number) : 0);
  return { bass: num("bass"), mid: num("mid"), treble: num("treble"), rms: num("rms"), peak: num("peak"), isActive: true };
}

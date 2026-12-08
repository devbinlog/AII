// WS-15 feature extraction: bin mapping, band energy, RMS, peak, smoothing, silence, bad input.
import { describe, expect, it } from "vitest";
import {
  FREQUENCY_BANDS,
  RMS_FULL_SCALE,
  SILENT_FEATURES,
  bandEnergy,
  bandRanges,
  binRange,
  extractFeatures,
  peakOf,
  rmsOf,
  sanitizeFeatures,
  smoothFeatures,
  unit,
} from "../features";

describe("frequency bin mapping", () => {
  it("derives bins from the real sample rate and FFT size (44.1 kHz, 2048)", () => {
    const binHz = 44100 / 2048; // 21.53 Hz
    const r = bandRanges(44100, 2048)!;
    expect(r.bass).toEqual({ start: 1, end: Math.ceil(250 / binHz) - 1 }); // 1..11
    expect(r.mid).toEqual({ start: Math.ceil(250 / binHz), end: Math.ceil(2000 / binHz) - 1 }); // 12..92
    expect(r.treble).toEqual({ start: Math.ceil(2000 / binHz), end: Math.ceil(8000 / binHz) - 1 }); // 93..371
    // Every bin's centre frequency is inside its band.
    for (const band of ["bass", "mid", "treble"] as const) {
      const { lowHz, highHz } = FREQUENCY_BANDS[band];
      expect(r[band].start * binHz).toBeGreaterThanOrEqual(lowHz);
      expect(r[band].end * binHz).toBeLessThan(highHz);
    }
  });

  it("changes with a 48 kHz context and a different FFT size", () => {
    expect(bandRanges(48000, 2048)!.bass).toEqual({ start: 1, end: 10 });
    expect(bandRanges(48000, 1024)!.bass).toEqual({ start: 1, end: 5 });
    expect(bandRanges(48000, 4096)!.treble.end).toBe(Math.ceil(8000 / (48000 / 4096)) - 1);
  });

  it("bands do not overlap and never include the DC bin", () => {
    const r = bandRanges(44100, 2048)!;
    expect(r.bass.start).toBeGreaterThanOrEqual(1);
    expect(r.mid.start).toBe(r.bass.end + 1);
    expect(r.treble.start).toBe(r.mid.end + 1);
  });

  it("clamps to Nyquist and handles bands narrower than one bin", () => {
    // 16 kHz context: Nyquist 8 kHz, last bin 1023
    expect(binRange(2000, 20000, 16000, 2048)!.end).toBe(1023);
    // A 5 Hz wide band with 23 Hz bins → the single nearest bin
    const narrow = binRange(100, 105, 48000, 2048)!;
    expect(narrow.start).toBe(narrow.end);
    expect(narrow.start).toBe(Math.round(102.5 / (48000 / 2048)));
  });

  it("rejects unusable parameters", () => {
    expect(binRange(20, 250, 0, 2048)).toBeNull();
    expect(binRange(20, 250, NaN, 2048)).toBeNull();
    expect(binRange(20, 250, 44100, 1000)).toBeNull(); // not a power of two
    expect(binRange(300, 200, 44100, 2048)).toBeNull();
    expect(binRange(30000, 40000, 44100, 2048)).toBeNull(); // above Nyquist
    expect(bandRanges(-1, 2048)).toBeNull();
  });
});

describe("band energy, RMS and peak", () => {
  const ranges = bandRanges(44100, 2048)!;
  const spectrum = (fill: Partial<Record<"bass" | "mid" | "treble", number>>) => {
    const f = new Uint8Array(1024);
    for (const [band, v] of Object.entries(fill) as ["bass" | "mid" | "treble", number][]) for (let i = ranges[band].start; i <= ranges[band].end; i++) f[i] = v;
    return f;
  };

  it("energy in one band shows up in that band only", () => {
    const t = new Float32Array(2048);
    const bass = extractFeatures(spectrum({ bass: 255 }), t, ranges);
    expect(bass.bass).toBe(1);
    expect(bass.mid).toBe(0);
    expect(bass.treble).toBe(0);
    const treble = extractFeatures(spectrum({ treble: 128 }), t, ranges);
    expect(treble.treble).toBeCloseTo(128 / 255, 6);
    expect(treble.bass).toBe(0);
    expect(extractFeatures(spectrum({ mid: 51 }), t, ranges).mid).toBeCloseTo(0.2, 6);
  });

  it("is the mean over the band's bins", () => {
    const f = new Uint8Array(1024);
    f[ranges.bass.start] = 255; // one of 11 bass bins at full level
    expect(bandEnergy(f, ranges.bass)).toBeCloseTo(1 / (ranges.bass.end - ranges.bass.start + 1), 6);
  });

  it("RMS: full-scale sine is 1/√2, normalised against RMS_FULL_SCALE and clamped", () => {
    const sine = Float32Array.from({ length: 2048 }, (_, i) => Math.sin((2 * Math.PI * 64 * i) / 2048));
    expect(rmsOf(sine)).toBeCloseTo(Math.SQRT1_2, 4);
    const quiet = sine.map((v) => v * 0.1);
    expect(extractFeatures(new Uint8Array(1024), quiet, ranges).rms).toBeCloseTo((0.1 * Math.SQRT1_2) / RMS_FULL_SCALE, 4);
    expect(extractFeatures(new Uint8Array(1024), sine, ranges).rms).toBe(1);
    expect(peakOf(quiet)).toBeCloseTo(0.1, 4);
  });

  it("silence is exactly zero and still 'active' (sound is playing, it is just quiet)", () => {
    const f = extractFeatures(new Uint8Array(1024), new Float32Array(2048), ranges);
    expect(f).toEqual({ bass: 0, mid: 0, treble: 0, rms: 0, peak: 0, isActive: true });
    expect(SILENT_FEATURES.isActive).toBe(false);
    expect(Object.isFrozen(SILENT_FEATURES)).toBe(true);
  });

  it("invalid samples never produce NaN or values outside 0..1", () => {
    const bad = Float32Array.from([NaN, Infinity, -Infinity, 0.5, -0.5, 4]);
    expect(Number.isFinite(rmsOf(bad))).toBe(true);
    expect(peakOf(bad)).toBe(1);
    expect(bandEnergy([NaN, 999, -5, 300] as unknown as number[], { start: 0, end: 3 })).toBeCloseTo((0 + 255 + 0 + 255) / (4 * 255), 6);
    expect(bandEnergy(new Uint8Array(4), { start: 10, end: 20 })).toBe(0);
    expect(rmsOf([])).toBe(0);
    for (const v of [NaN, Infinity, -1, 2]) expect(unit(v)).toBeGreaterThanOrEqual(0);
    expect(unit(NaN)).toBe(0);
    expect(unit(2)).toBe(1);
  });
});

describe("smoothing", () => {
  const at = (v: number) => ({ bass: v, mid: v, treble: v, rms: v, peak: v, isActive: true });

  it("rises fast (attack) and falls slowly (release), frame-rate independent", () => {
    const up = smoothFeatures(at(0), at(1), 25);
    expect(up.bass).toBeCloseTo(1 - Math.exp(-1), 6); // one attack time constant
    const down = smoothFeatures(at(1), at(0), 25);
    expect(down.bass).toBeCloseTo(Math.exp(-25 / 180), 6);
    expect(down.bass).toBeGreaterThan(up.bass); // release is slower than attack
    // Two 16 ms steps ≈ one 32 ms step
    const twice = smoothFeatures(smoothFeatures(at(0), at(1), 16), at(1), 16);
    expect(twice.mid).toBeCloseTo(smoothFeatures(at(0), at(1), 32).mid, 6);
  });

  it("zero/negative/NaN time steps leave the value; huge steps are capped", () => {
    expect(smoothFeatures(at(0.3), at(1), 0).bass).toBe(0.3);
    expect(smoothFeatures(at(0.3), at(1), NaN).bass).toBe(0.3);
    expect(smoothFeatures(at(0.3), at(1), -10).bass).toBe(0.3);
    expect(smoothFeatures(at(0), at(1), 1e9).bass).toBeCloseTo(1, 3);
    expect(smoothFeatures(at(NaN), at(NaN), 16).bass).toBe(0);
  });
});

describe("injected features (development/E2E)", () => {
  it("are sanitised: unknown keys dropped, values clamped, never NaN", () => {
    expect(sanitizeFeatures({ bass: 2, mid: NaN, treble: "x", rms: -1, extra: 5 })).toEqual({ bass: 1, mid: 0, treble: 0, rms: 0, peak: 0, isActive: true });
    expect(sanitizeFeatures(null)).toBeNull();
    expect(sanitizeFeatures("bass")).toBeNull();
  });
});

// WS-15 generated test programmes: deterministic, loopable, bounded, and their spectra put
// energy where their descriptions say (checked with a plain DFT, independent of the engine).
import { describe, expect, it } from "vitest";
import { AUDIO_SIGNALS, LOOP_SECONDS, isAudioSignal, renderSignal } from "../signals";
import { bandRanges } from "../features";

const SR = 44100;
const N = 2048;

/** Mean linear magnitude per band over several windows (naive DFT on the band's bins). */
function bandPower(samples: Float32Array) {
  const r = bandRanges(SR, N)!;
  const out = { bass: 0, mid: 0, treble: 0 };
  const windows = 8;
  for (let w = 0; w < windows; w++) {
    const off = Math.floor((w * samples.length) / windows);
    for (const band of ["bass", "mid", "treble"] as const) {
      let sum = 0;
      for (let k = r[band].start; k <= r[band].end; k++) {
        let re = 0;
        let im = 0;
        for (let n = 0; n < N; n++) {
          const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1));
          const x = samples[off + n]! * hann;
          re += x * Math.cos((2 * Math.PI * k * n) / N);
          im -= x * Math.sin((2 * Math.PI * k * n) / N);
        }
        sum += Math.hypot(re, im);
      }
      out[band] += sum / (r[band].end - r[band].start + 1) / windows;
    }
  }
  return out;
}

describe("generated test signals", () => {
  it("only allow-listed ids render", () => {
    expect(isAudioSignal("pulse")).toBe(true);
    expect(isAudioSignal("https://example.com/song.mp3")).toBe(false);
    expect(() => renderSignal("song" as never, SR)).toThrow();
    expect(() => renderSignal("pulse", 100)).toThrow();
  });

  it("are deterministic, exactly one loop long and peak-normalised to 0.8", () => {
    for (const id of AUDIO_SIGNALS) {
      const a = renderSignal(id, SR);
      const b = renderSignal(id, SR);
      expect(a.length).toBe(LOOP_SECONDS * SR);
      expect(a).toEqual(b);
      let peak = 0;
      for (const v of a) {
        expect(Number.isFinite(v)).toBe(true);
        peak = Math.max(peak, Math.abs(v));
      }
      expect(peak).toBeCloseTo(0.8, 5);
    }
  });

  it("pulse is bass-heavy and shimmer treble-heavy; spectrum has all three", { timeout: 30000 }, () => {
    const pulse = bandPower(renderSignal("pulse", SR));
    const shimmer = bandPower(renderSignal("shimmer", SR));
    const spectrum = bandPower(renderSignal("spectrum", SR));
    expect(pulse.bass).toBeGreaterThan(pulse.treble * 5);
    expect(shimmer.treble).toBeGreaterThan(shimmer.bass * 2);
    expect(shimmer.treble).toBeGreaterThan(pulse.treble * 5);
    expect(pulse.bass).toBeGreaterThan(shimmer.bass * 5);
    for (const band of ["bass", "mid", "treble"] as const) expect(spectrum[band]).toBeGreaterThan(0.01);
  });
});

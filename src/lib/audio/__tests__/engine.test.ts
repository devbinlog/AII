// WS-15 engine lifecycle against a fake AudioContext: gesture-only creation, one context per
// tab, blocked/unavailable/error states, ownership, pause/stop, hidden tab, sampling throttle.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIO_MESSAGES, AudioEngine, SAMPLE_INTERVAL_MS } from "../engine";

type ResumeMode = "ok" | "stays-suspended" | "reject" | "hang";

class FakeContext {
  static created = 0;
  static resumeMode: ResumeMode = "ok";
  static level = 200;
  state: AudioContextState = "suspended";
  sampleRate = 44100;
  currentTime = 0;
  destination = {};
  sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];
  gainCalls: number[] = [];
  analyserReads = 0;
  constructor() {
    FakeContext.created += 1;
  }
  createAnalyser() {
    const countRead = () => {
      this.analyserReads += 1;
    };
    return {
      fftSize: 2048,
      smoothingTimeConstant: 0,
      minDecibels: 0,
      maxDecibels: 0,
      get frequencyBinCount() {
        return this.fftSize / 2;
      },
      connect() {},
      disconnect() {},
      getByteFrequencyData(a: Uint8Array) {
        countRead();
        a.fill(FakeContext.level);
      },
      getFloatTimeDomainData(a: Float32Array) {
        a.fill(0.25);
      },
    };
  }
  createGain() {
    return { gain: { setTargetAtTime: (v: number) => this.gainCalls.push(v) }, connect() {} };
  }
  createBuffer() {
    return { copyToChannel() {} };
  }
  createBufferSource() {
    const s = { buffer: null, loop: false, connect() {}, disconnect() {}, start: vi.fn(), stop: vi.fn() };
    this.sources.push(s);
    return s;
  }
  createOscillator() {
    return { frequency: { value: 0 }, connect() {}, disconnect() {}, start: vi.fn(), stop: vi.fn() };
  }
  resume() {
    switch (FakeContext.resumeMode) {
      case "ok":
        this.state = "running";
        return Promise.resolve();
      case "stays-suspended":
        return Promise.resolve();
      case "reject":
        return Promise.reject(new Error("NotAllowedError"));
      case "hang":
        return new Promise<void>(() => undefined);
    }
  }
  suspend() {
    this.state = "suspended";
    return Promise.resolve();
  }
}

const win = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
let engine: AudioEngine;
const ctx = () => (engine as unknown as { ctx: FakeContext | null }).ctx;

beforeEach(() => {
  FakeContext.created = 0;
  FakeContext.resumeMode = "ok";
  FakeContext.level = 200;
  win.AudioContext = FakeContext;
  engine = new AudioEngine();
});
afterEach(() => {
  delete win.AudioContext;
  vi.useRealTimers();
});

describe("audio engine lifecycle", () => {
  it("creates nothing until play() — reading features before that is silent", () => {
    expect(FakeContext.created).toBe(0);
    expect(engine.read(1000)).toMatchObject({ bass: 0, isActive: false });
    engine.setVolume(0.3);
    engine.setMuted(true);
    expect(FakeContext.created).toBe(0);
    expect(engine.contextState).toBe("none");
  });

  it("play() creates one context, starts one looped source and reports playing", async () => {
    await engine.play("pulse", "a");
    expect(FakeContext.created).toBe(1);
    expect(engine.getSnapshot()).toMatchObject({ state: "playing", signal: "pulse", owner: "a", message: null });
    expect(ctx()!.sources).toHaveLength(1);
    expect(ctx()!.sources[0]!.start).toHaveBeenCalledTimes(1);
  });

  it("reuses the same context for later plays, other signals and other owners (no duplicates)", async () => {
    await engine.play("pulse", "a");
    await engine.play("shimmer", "a");
    await engine.play("spectrum", "b");
    expect(FakeContext.created).toBe(1);
    expect(engine.stats.contextsCreated).toBe(1);
    // The previous source is stopped every time: only one programme sounds.
    const srcs = ctx()!.sources;
    expect(srcs).toHaveLength(3);
    expect(srcs[0]!.stop).toHaveBeenCalled();
    expect(srcs[1]!.stop).toHaveBeenCalled();
    expect(srcs[2]!.stop).not.toHaveBeenCalled();
    expect(engine.getSnapshot().owner).toBe("b");
  });

  it("pause keeps the source (resume continues), stop ends it", async () => {
    await engine.play("pulse", "a");
    engine.pause();
    expect(engine.getSnapshot().state).toBe("paused");
    expect(ctx()!.state).toBe("suspended");
    expect(engine.read(5000).isActive).toBe(false);
    await engine.play("pulse", "a");
    expect(engine.getSnapshot().state).toBe("playing");
    expect(ctx()!.sources).toHaveLength(1); // resumed, not restarted
    engine.stop();
    expect(engine.getSnapshot()).toMatchObject({ state: "idle", signal: null });
    expect(ctx()!.sources[0]!.stop).toHaveBeenCalled();
    expect(engine.read(9000).isActive).toBe(false);
  });

  it("release() stops only the owner's sound", async () => {
    await engine.play("pulse", "a");
    engine.release("someone-else");
    expect(engine.getSnapshot().state).toBe("playing");
    engine.release("a");
    expect(engine.getSnapshot()).toMatchObject({ state: "idle", owner: null });
  });

  it("autoplay block: a context that stays suspended reports 'blocked' with guidance", async () => {
    FakeContext.resumeMode = "stays-suspended";
    await engine.play("pulse", "a");
    expect(engine.getSnapshot()).toMatchObject({ state: "blocked", message: AUDIO_MESSAGES.blocked });
    expect(ctx()!.sources).toHaveLength(0);
    // Pressing Play again (a new gesture) recovers.
    FakeContext.resumeMode = "ok";
    await engine.play("pulse", "a");
    expect(engine.getSnapshot().state).toBe("playing");
  });

  it("a resume() that never settles times out as 'blocked'", async () => {
    vi.useFakeTimers();
    FakeContext.resumeMode = "hang";
    const p = engine.play("pulse", "a");
    await vi.advanceTimersByTimeAsync(3000);
    await p;
    expect(engine.getSnapshot().state).toBe("blocked");
  });

  it("a rejected resume() is an error state, not a silent failure", async () => {
    FakeContext.resumeMode = "reject";
    await engine.play("pulse", "a");
    expect(engine.getSnapshot()).toMatchObject({ state: "error", message: AUDIO_MESSAGES.error });
  });

  it("no Web Audio → 'unavailable' with an explanation, and nothing is created", async () => {
    delete win.AudioContext;
    await engine.play("pulse", "a");
    expect(engine.getSnapshot()).toMatchObject({ state: "unavailable", message: AUDIO_MESSAGES.unavailable });
    expect(FakeContext.created).toBe(0);
  });

  it("refuses ids that are not allow-listed signals", async () => {
    await engine.play("https://example.com/a.mp3" as never, "a");
    expect(engine.getSnapshot().state).toBe("error");
    expect(FakeContext.created).toBe(0);
  });

  it("stop() during a pending resume wins (no late start)", async () => {
    let release!: () => void;
    FakeContext.resumeMode = "ok";
    const original = FakeContext.prototype.resume;
    FakeContext.prototype.resume = function (this: FakeContext) {
      return new Promise<void>((r) => {
        release = () => {
          this.state = "running";
          r();
        };
      });
    };
    const p = engine.play("pulse", "a");
    engine.stop();
    release();
    await p;
    FakeContext.prototype.resume = original;
    expect(engine.getSnapshot().state).toBe("idle");
    expect(ctx()!.sources).toHaveLength(0);
  });

  it("a hidden tab pauses the sound; the user resumes it", async () => {
    await engine.play("pulse", "a");
    const vis = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vis.mockRestore();
    expect(engine.getSnapshot()).toMatchObject({ state: "paused", message: AUDIO_MESSAGES.hidden });
  });

  it("volume is clamped, NaN ignored, mute sends 0 but keeps the volume", async () => {
    await engine.play("pulse", "a");
    engine.setVolume(2);
    expect(engine.getSnapshot().volume).toBe(1);
    engine.setVolume(NaN);
    expect(engine.getSnapshot().volume).toBe(1);
    engine.setVolume(0.4);
    engine.setMuted(true);
    expect(ctx()!.gainCalls.at(-1)).toBe(0);
    expect(engine.getSnapshot().volume).toBe(0.4);
    engine.setMuted(false);
    expect(ctx()!.gainCalls.at(-1)).toBe(0.4);
  });

  it("samples the FFT at most every SAMPLE_INTERVAL_MS, and only while playing", async () => {
    await engine.play("pulse", "a");
    const c = ctx()!;
    engine.read(1000);
    engine.read(1000 + SAMPLE_INTERVAL_MS / 2);
    expect(c.analyserReads).toBe(1);
    engine.read(1000 + SAMPLE_INTERVAL_MS + 1);
    expect(c.analyserReads).toBe(2);
    const f = engine.read(1000 + SAMPLE_INTERVAL_MS + 2);
    expect(f.isActive).toBe(true);
    expect(f.bass).toBeGreaterThan(0.5); // level 200/255, smoothed
    engine.pause();
    engine.read(5000);
    expect(c.analyserReads).toBe(2);
  });

  it("injected features (development) are sanitised and reported in the snapshot", () => {
    engine.inject({ bass: 5, treble: NaN });
    expect(engine.read(0)).toMatchObject({ bass: 1, treble: 0, isActive: true });
    expect(engine.getSnapshot().injected).toBe(true);
    engine.inject(null);
    expect(engine.read(0).isActive).toBe(false);
    expect(FakeContext.created).toBe(0);
  });
});

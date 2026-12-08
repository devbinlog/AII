// WS-15 Web Audio engine — one per browser tab, shared by every page that shows sound.
//
// Graph:  source (generated AudioBuffer, looped) → AnalyserNode → GainNode (volume/mute) → output
//   The analyser sits before the volume, so muting or turning the volume down never changes
//   what the 3D view reacts to: hearing and seeing are controlled separately.
//
// Lifecycle rules:
//   - The AudioContext is created (once) and resumed only inside play(), which callers invoke
//     from a click/keyboard handler. Nothing here runs on import or on page load.
//   - Only one owner (one page section) plays at a time; a new play() takes over. The owner
//     calls release() when it unmounts (route change), which stops the sound.
//   - Tab hidden → pause (the user presses Play to continue). pagehide → stop.
//   - Pause suspends the context (keeps the position); stop ends the source and suspends.
//   - No HTMLMediaElement is used, so no MediaElementAudioSourceNode can be created twice.
//   - Features are sampled lazily: read() runs the FFT at most every SAMPLE_INTERVAL_MS and
//     only while playing; renderers interpolate between samples. Not playing → SILENT.

import { SILENT_FEATURES, bandRanges, extractFeatures, sanitizeFeatures, smoothFeatures, type AudioFeatures, type BandRanges } from "./features";
import { isAudioSignal, renderSignal, type AudioSignalId } from "./signals";

export type PlaybackState = "idle" | "starting" | "playing" | "paused" | "blocked" | "unavailable" | "error";

export interface AudioSnapshot {
  state: PlaybackState;
  signal: AudioSignalId | null;
  /** The section that started the sound (null when nothing owns it). */
  owner: string | null;
  volume: number;
  muted: boolean;
  /** Plain-language status for errors, blocks and automatic pauses. */
  message: string | null;
  /** Development/E2E only: deterministic features are injected (never true in production). */
  injected: boolean;
}

export interface AudioFeatureSource {
  read(now: number): AudioFeatures;
}

export const FFT_SIZE = 2048;
export const SAMPLE_INTERVAL_MS = 1000 / 30;
const RESUME_TIMEOUT_MS = 2500;

export const AUDIO_MESSAGES = {
  unavailable: "This browser can't play sound here (Web Audio is unavailable). Everything else on the page works without it.",
  blocked: "The browser blocked the sound. Press Play again to allow it.",
  error: "The sound couldn't start. Try Play again.",
  hidden: "Paused because the tab was hidden. Press Play to continue.",
} as const;

type Ctor = typeof AudioContext;

function contextCtor(): Ctor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve("timeout"), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    );
  });
}

export class AudioEngine implements AudioFeatureSource {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gain: GainNode | null = null;
  private source: AudioScheduledSourceNode | null = null;
  private buffers = new Map<AudioSignalId, AudioBuffer>();
  private freq: Uint8Array<ArrayBuffer> | null = null;
  private time: Float32Array<ArrayBuffer> | null = null;
  private ranges: BandRanges | null = null;
  private features: AudioFeatures = { ...SILENT_FEATURES };
  private lastSample = 0;
  private injectedFeatures: AudioFeatures | null = null;
  private listeners = new Set<() => void>();
  private pageListeners = false;
  /** Bumped by every play/stop so a slow resume() can't revive a stopped session. */
  private session = 0;
  private snap: AudioSnapshot = { state: "idle", signal: null, owner: null, volume: 0.6, muted: false, message: null, injected: false };

  /** Counters for diagnostics and performance checks. */
  readonly stats = { contextsCreated: 0, sourcesStarted: 0, samples: 0, sampleMs: 0 };

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): AudioSnapshot => this.snap;

  private set(patch: Partial<AudioSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  get contextState(): AudioContextState | "none" {
    return this.ctx ? this.ctx.state : "none";
  }

  /**
   * Starts (or resumes) a generated programme. Call it from a user gesture handler: the
   * context is created and resume() is requested before the first await.
   */
  async play(signal: AudioSignalId, owner: string): Promise<void> {
    if (!isAudioSignal(signal)) {
      this.set({ state: "error", message: AUDIO_MESSAGES.error });
      return;
    }
    const C = contextCtor();
    if (!C) {
      this.set({ state: "unavailable", message: AUDIO_MESSAGES.unavailable, owner });
      return;
    }
    const session = ++this.session;
    const resuming = this.snap.state === "paused" && this.snap.signal === signal && this.snap.owner === owner && this.source !== null;
    let resumed: Promise<void>;
    try {
      if (!this.ctx) this.createGraph(C);
      resumed = this.ctx!.resume();
    } catch {
      this.set({ state: "error", message: AUDIO_MESSAGES.error, owner });
      return;
    }
    this.installPageListeners();
    this.set({ state: "starting", signal, owner, message: null });
    try {
      const r = await withTimeout(resumed, RESUME_TIMEOUT_MS);
      if (session !== this.session) return;
      if (r === "timeout" || this.ctx!.state !== "running") {
        this.set({ state: "blocked", message: AUDIO_MESSAGES.blocked });
        return;
      }
      if (!resuming) {
        this.stopSource();
        this.startSource(signal);
      }
      this.lastSample = 0;
      this.set({ state: "playing", message: null });
    } catch {
      if (session !== this.session) return;
      this.stopSource();
      this.set({ state: "error", message: AUDIO_MESSAGES.error });
    }
  }

  pause(message: string | null = null): void {
    if (this.snap.state !== "playing" && this.snap.state !== "starting") return;
    this.session++;
    void this.ctx?.suspend().catch(() => undefined);
    this.features = { ...SILENT_FEATURES };
    this.set({ state: "paused", message });
  }

  stop(): void {
    this.session++;
    this.stopSource();
    void this.ctx?.suspend().catch(() => undefined);
    this.features = { ...SILENT_FEATURES };
    if (this.snap.state !== "idle" || this.snap.signal || this.snap.message) this.set({ state: "idle", signal: null, message: null });
  }

  /** Called by a section when it unmounts: stops the sound if that section owns it. */
  release(owner: string): void {
    if (this.snap.owner !== owner) return;
    this.stop();
    this.set({ owner: null });
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    const v = Math.min(1, Math.max(0, volume));
    this.set({ volume: v });
    this.applyGain();
  }

  setMuted(muted: boolean): void {
    this.set({ muted });
    this.applyGain();
  }

  /** Smoothed features; SILENT unless playing (or injected in development). */
  read(now: number): AudioFeatures {
    if (this.injectedFeatures) return this.injectedFeatures;
    if (this.snap.state !== "playing" || !this.analyser || !this.freq || !this.time || !this.ranges) return SILENT_FEATURES;
    if (this.lastSample === 0 || now - this.lastSample >= SAMPLE_INTERVAL_MS) {
      const t0 = performance.now();
      this.analyser.getByteFrequencyData(this.freq);
      this.analyser.getFloatTimeDomainData(this.time);
      const raw = extractFeatures(this.freq, this.time, this.ranges);
      this.features = smoothFeatures(this.features, raw, this.lastSample === 0 ? 1000 : now - this.lastSample);
      this.lastSample = now;
      this.stats.samples += 1;
      this.stats.sampleMs += performance.now() - t0;
    }
    return this.features;
  }

  /** Development/E2E only (wired by installAudioTestHooks): deterministic features. */
  inject(input: unknown): void {
    this.injectedFeatures = input === null ? null : sanitizeFeatures(input);
    this.set({ injected: this.injectedFeatures !== null });
  }

  /** Development/E2E only: replaces the programme with a pure sine (frequency-accuracy checks). */
  async playTone(hz: number, owner: string): Promise<void> {
    if (!Number.isFinite(hz) || hz < 20 || hz > 16000) return;
    const C = contextCtor();
    if (!C) return;
    if (!this.ctx) this.createGraph(C);
    const session = ++this.session;
    await this.ctx!.resume();
    if (session !== this.session) return;
    this.stopSource();
    const osc = this.ctx!.createOscillator();
    osc.frequency.value = hz;
    osc.connect(this.analyser!);
    osc.start();
    this.source = osc;
    this.stats.sourcesStarted += 1;
    this.lastSample = 0;
    this.set({ state: "playing", signal: null, owner, message: null });
  }

  private createGraph(C: Ctor) {
    const ctx = new C();
    this.stats.contextsCreated += 1;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    // No analyser smoothing: it is applied per read call, so its decay would depend on how
    // often something reads. smoothFeatures() smooths by elapsed time instead.
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -25;
    const gain = ctx.createGain();
    analyser.connect(gain);
    gain.connect(ctx.destination);
    this.ctx = ctx;
    this.analyser = analyser;
    this.gain = gain;
    this.freq = new Uint8Array(analyser.frequencyBinCount) as Uint8Array<ArrayBuffer>;
    this.time = new Float32Array(analyser.fftSize) as Float32Array<ArrayBuffer>;
    this.ranges = bandRanges(ctx.sampleRate, analyser.fftSize);
    this.applyGain();
  }

  private startSource(signal: AudioSignalId) {
    const ctx = this.ctx!;
    let buffer = this.buffers.get(signal);
    if (!buffer) {
      const data = renderSignal(signal, ctx.sampleRate);
      buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
      buffer.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
      this.buffers.set(signal, buffer);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.analyser!);
    src.start();
    this.source = src;
    this.stats.sourcesStarted += 1;
  }

  private stopSource() {
    const src = this.source;
    this.source = null;
    if (!src) return;
    try {
      src.stop();
    } catch {
      // already stopped
    }
    src.disconnect();
  }

  private applyGain() {
    if (!this.gain || !this.ctx) return;
    const target = this.snap.muted ? 0 : this.snap.volume;
    this.gain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  private installPageListeners() {
    if (this.pageListeners || typeof document === "undefined") return;
    this.pageListeners = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && (this.snap.state === "playing" || this.snap.state === "starting")) this.pause(AUDIO_MESSAGES.hidden);
    });
    window.addEventListener("pagehide", () => this.stop());
  }
}

let engine: AudioEngine | null = null;

/** The tab's engine (created on first use; creating it does not create an AudioContext). */
export function getAudioEngine(): AudioEngine {
  if (!engine) {
    engine = new AudioEngine();
    if (process.env.NODE_ENV !== "production" && typeof window !== "undefined") installAudioTestHooks(engine);
  }
  return engine;
}

/** Development/E2E hooks: deterministic feature injection and diagnostics. Not in production builds. */
function installAudioTestHooks(e: AudioEngine) {
  (window as Window & { __aiiAudio?: unknown }).__aiiAudio = {
    inject: (f: unknown) => e.inject(f),
    snapshot: () => ({ ...e.getSnapshot(), context: e.contextState, stats: { ...e.stats } }),
    features: () => ({ ...e.read(performance.now()) }),
    tone: (hz: number) => e.playTone(hz, "e2e-tone"),
  };
}

"use client";

// WS-15: sound controls for a 3D section (artist space, release page, builder preview).
// One hook + one HTML panel, shared by every page; the canvas gets only a feature source and
// an "active" flag. Nothing plays until the viewer presses Play (a user gesture), and the
// 3D view, its object list and links work the same with the sound off, blocked or missing.

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getAudioEngine, type AudioFeatureSource, type AudioSnapshot } from "@/lib/audio/engine";
import { AUDIO_SIGNAL_INFO } from "@/lib/audio/signals";
import type { ResolvedScene } from "@/lib/spatial/resolve";
import type { SpatialAudioInput } from "./spatial-canvas";

const SERVER_SNAPSHOT: AudioSnapshot = { state: "idle", signal: null, owner: null, volume: 0.6, muted: false, message: null, injected: false };
const subscribe = (fn: () => void) => getAudioEngine().subscribe(fn);
const getSnapshot = () => getAudioEngine().getSnapshot();
const getServerSnapshot = () => SERVER_SNAPSHOT;

export interface SceneAudioController {
  /** The scene's generated programme (null = this scene has no sound: render nothing). */
  signal: NonNullable<ResolvedScene["audio"]>["signal"] | null;
  /** Engine state as seen by THIS section ("idle" when another section owns the sound). */
  state: AudioSnapshot["state"];
  message: string | null;
  volume: number;
  muted: boolean;
  reactive: boolean;
  intensity: number;
  /** Passed to SpatialViewport → SpatialCanvas. */
  input: SpatialAudioInput | null;
  play: () => void;
  pause: () => void;
  stop: () => void;
  setVolume: (v: number) => void;
  setMuted: (m: boolean) => void;
  setReactive: (r: boolean) => void;
  setIntensity: (v: number) => void;
}

export function useSceneAudio(scene: ResolvedScene): SceneAudioController {
  const owner = useId();
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [reactive, setReactive] = useState(true);
  const [intensity, setIntensity] = useState(1);
  const signal = scene.audio?.signal ?? null;
  const mine = snap.owner === owner;
  const state = mine ? snap.state : "idle";
  const active = reactive && ((mine && snap.state === "playing") || snap.injected);
  const source = useMemo<AudioFeatureSource>(() => ({ read: (now) => getAudioEngine().read(now) }), []);

  // Leaving the page (or the preview) stops sound this section started.
  useEffect(() => () => getAudioEngine().release(owner), [owner]);

  const input = useMemo<SpatialAudioInput | null>(() => (signal ? { source, active, intensity } : null), [signal, source, active, intensity]);

  return {
    signal,
    state,
    message: mine ? snap.message : null,
    volume: snap.volume,
    muted: snap.muted,
    reactive,
    intensity,
    input,
    play: useCallback(() => {
      if (signal) void getAudioEngine().play(signal, owner);
    }, [signal, owner]),
    pause: useCallback(() => getAudioEngine().pause(), []),
    stop: useCallback(() => getAudioEngine().stop(), []),
    setVolume: useCallback((v: number) => getAudioEngine().setVolume(v), []),
    setMuted: useCallback((m: boolean) => getAudioEngine().setMuted(m), []),
    setReactive,
    setIntensity: useCallback((v: number) => setIntensity(Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1), []),
  };
}

const STATUS: Record<AudioSnapshot["state"], string> = {
  idle: "Sound is off. Nothing plays until you press Play.",
  starting: "Starting the sound…",
  playing: "",
  paused: "Paused.",
  blocked: "",
  unavailable: "",
  error: "",
};

/** Level meter written straight to the DOM (no React state per sample), ~15 times a second. */
function useMeter(enabled: boolean, reducedMotion: boolean) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const bars = Array.from(el.querySelectorAll<HTMLElement>("[data-band]"));
    const write = (f: Record<string, number>) => {
      for (const b of bars) {
        const v = f[b.dataset["band"]!] ?? 0;
        b.style.transform = `scaleX(${v.toFixed(3)})`;
        el.dataset[b.dataset["band"]!] = v.toFixed(3);
      }
    };
    if (!enabled) {
      write({ bass: 0, mid: 0, treble: 0, rms: 0 });
      return;
    }
    const every = reducedMotion ? 250 : 66;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < every || document.visibilityState !== "visible") return;
      last = now;
      const f = getAudioEngine().read(now);
      write({ bass: f.bass, mid: f.mid, treble: f.treble, rms: f.rms });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled, reducedMotion]);
  return box;
}

export function SceneAudioPanel({ audio, variant, reducedMotion }: { audio: SceneAudioController; variant: "space" | "context"; reducedMotion: boolean }) {
  const meter = useMeter(audio.state === "playing", reducedMotion);
  const ids = useId();
  if (!audio.signal) return null;
  const info = AUDIO_SIGNAL_INFO[audio.signal];
  const playing = audio.state === "playing" || audio.state === "starting";
  const problem = audio.state === "blocked" || audio.state === "unavailable" || audio.state === "error";
  const status = audio.state === "playing" ? `Playing “${info.title}”, a generated test signal.` : (audio.message ?? STATUS[audio.state]);

  const dark = variant === "context";
  const box = dark ? "border border-[rgba(245,245,240,0.16)] p-4 text-[#f5f5f0]" : "border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4";
  const muted = dark ? "text-[rgba(245,245,240,0.7)]" : "text-[var(--color-fg-muted)]";
  const btn = `inline-flex h-10 min-w-10 items-center justify-center border px-3 text-sm disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
    dark ? "border-[rgba(245,245,240,0.35)] hover:border-[#f5f5f0] focus-visible:outline-[#f5f5f0]" : "border-[var(--color-border-strong)] hover:border-[var(--color-fg)] focus-visible:outline-[var(--color-fg)]"
  }`;
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  return (
    <section className={box} aria-labelledby={`${ids}-title`} data-testid="audio-panel" data-state={audio.state} data-signal={audio.signal}>
      <h3 id={`${ids}-title`} className="text-sm font-semibold">
        Sound
      </h3>
      <p className={`mt-1 text-xs ${muted}`}>
        {info.title}: {info.description}. Generated in your browser — no recording, no streaming. The 3D objects react to it.
      </p>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Sound playback">
        <button type="button" className={btn} onClick={audio.play} disabled={playing || audio.state === "unavailable"}>
          {audio.state === "paused" ? "Resume sound" : "Play sound"}
        </button>
        <button type="button" className={btn} onClick={audio.pause} disabled={!playing}>
          Pause
        </button>
        <button type="button" className={btn} onClick={audio.stop} disabled={audio.state === "idle" || audio.state === "unavailable"}>
          Stop
        </button>
      </div>

      <p className={`mt-2 min-h-5 text-sm ${problem ? "font-medium" : muted}`} role={problem ? "alert" : "status"} data-testid="audio-status">
        {status}
      </p>

      <div ref={meter} className="mt-2 grid gap-1" aria-hidden="true" data-testid="audio-meter">
        {(["bass", "mid", "treble"] as const).map((b) => (
          <div key={b} className="flex items-center gap-2 text-[10px] uppercase tracking-widest">
            <span className={`w-12 ${muted}`}>{b}</span>
            <span className={`h-1.5 flex-1 ${dark ? "bg-[rgba(245,245,240,0.12)]" : "bg-[var(--color-border)]"}`}>
              <span data-band={b} className={`block h-full origin-left ${dark ? "bg-[#f5f5f0]" : "bg-[var(--color-fg)]"}`} style={{ transform: "scaleX(0)" }} />
            </span>
          </div>
        ))}
      </div>

      <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
        <label className="flex items-center gap-2">
          <span className="w-16 shrink-0">Volume</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.volume * 100)}
            aria-valuetext={pct(audio.volume)}
            onChange={(e) => audio.setVolume(Number(e.target.value) / 100)}
            className="min-w-0 flex-1"
            data-testid="audio-volume"
          />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4" checked={audio.muted} onChange={(e) => audio.setMuted(e.target.checked)} />
          Mute (the 3D view keeps reacting)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4" checked={audio.reactive} onChange={(e) => audio.setReactive(e.target.checked)} data-testid="audio-reactive" />
          3D reacts to the sound
        </label>
        <label className="flex items-center gap-2">
          <span className="w-16 shrink-0">Effect strength</span>
          <input
            type="range"
            min={0}
            max={100}
            step={10}
            value={Math.round(audio.intensity * 100)}
            aria-valuetext={pct(audio.intensity)}
            onChange={(e) => audio.setIntensity(Number(e.target.value) / 100)}
            className="min-w-0 flex-1"
            disabled={!audio.reactive}
            data-testid="audio-intensity"
          />
        </label>
      </div>
      {reducedMotion && (
        <p className={`mt-2 text-xs ${muted}`} data-testid="audio-reduced-motion">
          Reduced motion is on: objects don&apos;t move or grow with the sound; only a soft glow follows it.
        </p>
      )}
    </section>
  );
}

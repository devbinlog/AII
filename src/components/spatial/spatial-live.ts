"use client";

// Per-canvas live channels read inside useFrame (never through React state):
//   AudioEffectContext   WS-15 transient offsets of the placement being drawn
//   SpatialLiveContext   WS-17 band levels, motion preference, render quality, diagnostics

import { createContext } from "react";
import type { PlacementAudioEffect } from "@/lib/spatial/audio-runtime";
import type { BandLevels } from "@/lib/visual/contract";
import type { RibbonQuality } from "@/lib/spatial/ribbon";

/**
 * WS-15: the transient audio offsets of the placement being drawn (null = no sound mapping,
 * and always null in the Studio builder's editing canvas). Read inside useFrame only.
 */
export const AudioEffectContext = createContext<PlacementAudioEffect | null>(null);

export interface SpatialLive {
  /** Mutable: rewritten each frame by the canvas's audio driver (viewer strength applied). */
  levels: BandLevels;
  reducedMotion: boolean;
  quality: RibbonQuality;
  diagnostics: (key: string, value: string) => void;
}

/** Default (Studio builder, no audio): silent, full quality, no diagnostics. */
export const SpatialLiveContext = createContext<SpatialLive>({
  levels: { bass: 0, mid: 0, treble: 0 },
  reducedMotion: false,
  quality: "high",
  diagnostics: () => {},
});

/** Called by the canvas's audio driver once per frame; `strength` is the viewer's 0..1 intensity. */
export function publishLevels(live: SpatialLive, f: BandLevels, strength: number): void {
  live.levels.bass = f.bass * strength;
  live.levels.mid = f.mid * strength;
  live.levels.treble = f.treble * strength;
}

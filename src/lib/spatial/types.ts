// WS-12 Interactive 3D — domain contracts (framework-free: no React, no three.js).
//
// Four separate concepts:
//   Asset3D      what an object IS (geometry/material recipe), reusable across scenes
//   Scene3D      one rendering context (camera, lighting, environment) that places assets
//   Placement3D  where/how one asset appears in one scene
//   Interaction3D what a fan action does — an allow-listed action, never code
//
// These types are deliberately independent of the 2D Creative Engine's SceneSchema
// (src/types/domain.ts) and the Stage layout (src/lib/stage). The only shared contract
// is the Vec3 tuple, re-used from the stage core.

import type { Vec3 } from "@/lib/stage";

export type { Vec3 };

/** Bumped only for breaking changes to the stored shape; resolvers reject unknown versions. */
export const SPATIAL_SCHEMA_VERSION = 1 as const;

export type HexColor = string;

// ── Asset ──────────────────────────────────────────────────────

/** Built-in procedural generators. The renderer maps each to a component; nothing else is executable. */
export const PROCEDURAL_GENERATORS = [
  "identity-sculpture",
  "release-disc",
  "campaign-portal",
  "pedestal",
  "crystal",
  // WS-13 builder primitives (additive: existing data stays valid, the viewer renders them too).
  "sphere",
  "box",
  "torus",
  "cylinder",
  // WS-17 (additive, schema stays v1): audio-reactive ribbon sculpture. Its shape and band
  // response are bounded numeric params (src/lib/spatial/ribbon.ts); nothing is executable.
  "sound-ribbon",
  // WS-18 (additive): content objects with their own silhouettes. Older scenes keep using
  // release-disc / campaign-portal; nothing is required to switch.
  "release-sleeve",
  "campaign-gate",
] as const;
export type ProceduralGenerator = (typeof PROCEDURAL_GENERATORS)[number];

/** A colour is either literal or a reference to the owning artist's brand palette. */
export type ColorRef = HexColor | "brand:primary" | "brand:secondary" | "brand:accent" | "brand:background";

export interface Asset3DMaterial {
  color: ColorRef;
  emissive?: ColorRef;
  emissiveIntensity?: number; // 0..4
  metalness?: number; // 0..1
  roughness?: number; // 0..1
  opacity?: number; // 0..1
}

/**
 * WS-14: the material fields a placement may override for itself. Opacity is left out on
 * purpose (a per-placement transparent material changes sort order and highlight rings).
 * The override never changes the asset: other placements and other scenes keep the default.
 */
export const MATERIAL_OVERRIDE_KEYS = ["color", "emissive", "emissiveIntensity", "metalness", "roughness"] as const;
export type MaterialOverrideKey = (typeof MATERIAL_OVERRIDE_KEYS)[number];
export type PlacementMaterialOverride = Partial<Pick<Asset3DMaterial, MaterialOverrideKey>>;

export type Asset3DSource =
  | { kind: "procedural"; generator: ProceduralGenerator; params?: Record<string, number> }
  /**
   * A glTF binary from the trusted static registry (`TRUSTED_GLTF_ASSETS`). It names a key,
   * never a URL, so stored data cannot point the browser at arbitrary hosts.
   */
  | { kind: "gltf"; assetKey: string; fallback: ProceduralGenerator };

export interface Asset3D {
  assetId: string;
  artistId: string;
  /** Free label for tooling ("sculpture", "release-object" …); not used for dispatch. */
  assetType: string;
  name: string;
  source: Asset3DSource;
  material: Asset3DMaterial;
  /** Bounding-sphere radius in metres at scale 1 — used for framing, focus and hit targets. */
  bounds: { radius: number };
  metadata?: Record<string, string>;
  /** Monotonic per asset, 1, 2, 3 … */
  version: number;
}

// ── Interaction ────────────────────────────────────────────────

export const INTERACTION_ACTIONS = [
  "OPEN_RELEASE",
  "OPEN_CAMPAIGN",
  "FOCUS_OBJECT",
  "PLAY_ANIMATION",
  "RESET_CAMERA",
  "SHOW_INFORMATION",
] as const;
export type InteractionAction = (typeof INTERACTION_ACTIONS)[number];

/** select = first click/tap/Enter on an object; activate = a second one on the selected object. */
export const INTERACTION_TRIGGERS = ["select", "activate"] as const;
export type InteractionTrigger = (typeof INTERACTION_TRIGGERS)[number];

export const ANIMATIONS = ["spin", "float", "pulse"] as const;
export type AnimationKind = (typeof ANIMATIONS)[number];

export type Interaction3D =
  | { interactionId: string; trigger: InteractionTrigger; action: "OPEN_RELEASE"; target: { releaseId: string } }
  | { interactionId: string; trigger: InteractionTrigger; action: "OPEN_CAMPAIGN"; target: { campaignId: string } }
  | { interactionId: string; trigger: InteractionTrigger; action: "FOCUS_OBJECT"; target: { placementId: string } }
  | {
      interactionId: string;
      trigger: InteractionTrigger;
      action: "PLAY_ANIMATION";
      target: { placementId: string };
      parameters: { animation: AnimationKind; durationMs: number };
    }
  | { interactionId: string; trigger: InteractionTrigger; action: "RESET_CAMERA" }
  | { interactionId: string; trigger: InteractionTrigger; action: "SHOW_INFORMATION"; target: { placementId: string } };

// ── Audio mapping (WS-15) ──────────────────────────────────────

/**
 * Generated test programmes the runtime may play (rendered in the browser from code in
 * src/lib/audio/signals.ts). A scene names a key, never a URL: no external or uploaded audio.
 */
export const AUDIO_SIGNALS = ["pulse", "shimmer", "spectrum"] as const;
export type AudioSignalId = (typeof AUDIO_SIGNALS)[number];

/** Which measured feature drives a mapping (see FREQUENCY_BANDS in src/lib/audio/features.ts). */
export const AUDIO_BANDS = ["BASS", "MID", "TREBLE", "RMS"] as const;
export type AudioBand = (typeof AUDIO_BANDS)[number];

/** Allow-listed outputs. Placement targets act on one placement; LIGHT_INTENSITY on the scene's lights. */
export const PLACEMENT_AUDIO_TARGETS = ["OBJECT_SCALE", "MATERIAL_EMISSIVE_INTENSITY", "OBJECT_ROTATION_OFFSET"] as const;
export const AUDIO_TARGETS = [...PLACEMENT_AUDIO_TARGETS, "LIGHT_INTENSITY"] as const;
export type PlacementAudioTarget = (typeof PLACEMENT_AUDIO_TARGETS)[number];
export type AudioTarget = (typeof AUDIO_TARGETS)[number];

/**
 * Upper bound of each output (an offset added at runtime, never stored into the scene) and the
 * fastest it may change, which keeps brightness and size changes from flashing.
 *   OBJECT_SCALE               fraction added to the placement's scale (0.5 = up to 1.5×)
 *   MATERIAL_EMISSIVE_INTENSITY emissive intensity added to the effective material
 *   OBJECT_ROTATION_OFFSET     radians added around the vertical axis
 *   LIGHT_INTENSITY            fraction added to every scene light's intensity
 */
export const AUDIO_TARGET_LIMITS: Record<AudioTarget, { max: number; maxRatePerSec: number }> = {
  OBJECT_SCALE: { max: 0.5, maxRatePerSec: 1.5 },
  MATERIAL_EMISSIVE_INTENSITY: { max: 2, maxRatePerSec: 4 },
  OBJECT_ROTATION_OFFSET: { max: 0.6, maxRatePerSec: 2 },
  LIGHT_INTENSITY: { max: 1.5, maxRatePerSec: 3 },
};

export interface AudioMapping {
  enabled: boolean;
  sourceBand: AudioBand;
  targetProperty: AudioTarget;
  /** Gain applied to the 0..1 feature before mapping (0..4). */
  sensitivity: number;
  /** 0 = follows instantly … 0.95 = very slow (per 1/60 s). */
  smoothing: number;
  /** Output while sound is playing but silent … output at full feature level. */
  minValue: number;
  maxValue: number;
}

/** Scene-level sound: the generated programme to play and an optional lighting mapping. */
export interface SceneAudio {
  signal: AudioSignalId;
  lighting?: AudioMapping;
}

// ── Placement ──────────────────────────────────────────────────

/** Public content a placement stands for. Resolved against public data only. */
export type ContentRef = { kind: "artist" } | { kind: "release"; releaseId: string } | { kind: "campaign"; campaignId: string };

export interface Placement3D {
  placementId: string;
  assetId: string;
  position: Vec3;
  /** Euler XYZ, radians. */
  rotation: Vec3;
  scale: number;
  visible: boolean;
  /** Fallback label when the placement has no content binding. */
  label: string;
  content?: ContentRef;
  /** Idle motion while the scene is visible (suppressed under reduced motion). */
  idle?: { animation: AnimationKind; speed: number };
  interactionIds: string[];
  /** WS-14 (optional, additive): look of THIS placement only; absent = the asset's material. */
  materialOverride?: PlacementMaterialOverride;
  /** WS-15 (optional, additive): sound-reactive offsets, one per target; absent = static. */
  audio?: AudioMapping[];
}

// ── Scene ──────────────────────────────────────────────────────

/**
 * embedded = profile object, immersive = artist space (WS-12);
 * release / campaign = the 3D section of one release or campaign page (WS-14, additive).
 */
export const SCENE_TYPES = ["embedded", "immersive", "release", "campaign"] as const;
export type SceneType = (typeof SCENE_TYPES)[number];

export interface Scene3DCamera {
  position: Vec3;
  target: Vec3;
  fov: number;
  minDistance: number;
  maxDistance: number;
  /** Radians from straight up; < π/2 keeps the camera above the floor. */
  maxPolarAngle: number;
  enablePan: boolean;
  /** Pan target is clamped to this radius around the initial target (metres). */
  panRadius: number;
}

export interface Scene3DLight {
  kind: "directional" | "point" | "spot";
  position: Vec3;
  color: ColorRef;
  intensity: number;
  /**
   * WS-18 (optional): when ANY light of a scene sets this, only those lights follow the
   * scene's sound lighting mapping; when none does, every light follows it (WS-15 behaviour).
   */
  audioReactive?: boolean;
}

/** WS-18 floors: "stage" = dark satin floor with soft contact shadows, open to the fog (no wall). */
export const SCENE_FLOORS = ["none", "gallery", "stage"] as const;
export type SceneFloor = (typeof SCENE_FLOORS)[number];

/**
 * WS-18 (optional): studio reflections — an environment map rendered ONCE inside the canvas
 * from a few soft light panels (no file, no network). `tint` colours one rim panel.
 */
export interface SceneReflections {
  intensity: number; // 0..2
  tint: ColorRef;
}

/** The release or campaign a "release" / "campaign" scene belongs to (required for those types only). */
export type SceneSubject = { kind: "release"; releaseId: string } | { kind: "campaign"; campaignId: string };

export interface Scene3D {
  schemaVersion: typeof SPATIAL_SCHEMA_VERSION;
  sceneId: string;
  artistId: string;
  sceneType: SceneType;
  /** WS-14: present exactly when sceneType is "release" or "campaign". */
  subject?: SceneSubject;
  name: string;
  environment: {
    background: ColorRef;
    fog: { near: number; far: number } | null;
    floor: SceneFloor;
    /** WS-18 (optional, additive). */
    reflections?: SceneReflections;
  };
  camera: Scene3DCamera;
  lighting: { ambient: number; lights: Scene3DLight[] };
  placements: Placement3D[];
  interactions: Interaction3D[];
  /** WS-15 (optional, additive): sound for this scene; absent = no sound controls. */
  audio?: SceneAudio;
  /** Monotonic per scene; a published scene is immutable — edits produce a new version. */
  version: number;
}

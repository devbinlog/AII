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
    floor: "none" | "gallery";
  };
  camera: Scene3DCamera;
  lighting: { ambient: number; lights: Scene3DLight[] };
  placements: Placement3D[];
  interactions: Interaction3D[];
  /** Monotonic per scene; a published scene is immutable — edits produce a new version. */
  version: number;
}

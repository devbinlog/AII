// WS-12 fixture library for the mock data mode: one artist (Freefallers), five assets,
// scenes that place the SAME identity asset in different contexts:
//   scn3d_ff_profile        — embedded object on the artist profile (WS-12)
//   scn3d_ff_space          — immersive digital gallery at /artists/[slug]/space (WS-12)
//   scn3d_ff_rel_moonwave   — the Moonwave EP release page (WS-14)
//   scn3d_ff_cmp_moonwave   — the Moonwave fan-artwork campaign page (WS-14)
// The WS-14 scenes reuse the identity asset unchanged and give it a per-placement
// material override; the asset record itself is never copied or edited.
// Content bindings use the existing public ids (releases rel_001/rel_002, campaign cmp_001);
// titles, slugs and visibility come from the live repository at resolution time.
//
// WS-15 publishes version 2 of the space and of the Moonwave release scene: the same scene
// plus sound (a generated programme and audio mappings), listed in SPATIAL_SCENE_SOUND_VERSIONS.
// The version 1 objects above stay unchanged (published versions are immutable); the
// repository reads both lists and serves the newest version of each scene.

import { MOCK_IDS } from "@/lib/mock/fixtures";
import { SPATIAL_SCHEMA_VERSION, type Asset3D, type AudioMapping, type Scene3D, type SceneAudio } from "./types";

const ARTIST = MOCK_IDS.ARTIST_FREEFALLERS;

export const SPATIAL_IDS = {
  ASSET_IDENTITY: "ast3d_ff_identity",
  ASSET_RELEASE_DISC: "ast3d_ff_release_disc",
  ASSET_PORTAL: "ast3d_ff_portal",
  ASSET_PEDESTAL: "ast3d_ff_pedestal",
  ASSET_PRISM: "ast3d_ff_prism",
  ASSET_RIBBON: "ast3d_ff_ribbon",
  ASSET_RELEASE_SLEEVE: "ast3d_ff_release_sleeve",
  ASSET_CAMPAIGN_GATE: "ast3d_ff_campaign_gate",
  SCENE_PROFILE: "scn3d_ff_profile",
  SCENE_SPACE: "scn3d_ff_space",
  SCENE_RELEASE_MOONWAVE: "scn3d_ff_rel_moonwave",
  SCENE_CAMPAIGN_MOONWAVE: "scn3d_ff_cmp_moonwave",
} as const;

export const SPATIAL_ASSET_FIXTURES: Asset3D[] = [
  {
    assetId: SPATIAL_IDS.ASSET_IDENTITY,
    artistId: ARTIST,
    assetType: "sculpture",
    name: "Identity Sculpture",
    source: { kind: "procedural", generator: "identity-sculpture", params: { rings: 3, knotP: 2, knotQ: 3 } },
    material: { color: "brand:primary", emissive: "brand:primary", emissiveIntensity: 0.35, metalness: 0.55, roughness: 0.3 },
    bounds: { radius: 1.1 },
    metadata: { motif: "Make Your Sound Visible" },
    version: 1,
  },
  {
    assetId: SPATIAL_IDS.ASSET_RELEASE_DISC,
    artistId: ARTIST,
    assetType: "release-object",
    name: "Release Disc",
    source: { kind: "procedural", generator: "release-disc", params: { grooves: 6 } },
    material: { color: "#141414", emissive: "brand:primary", emissiveIntensity: 0.6, metalness: 0.4, roughness: 0.35 },
    bounds: { radius: 0.8 },
    version: 1,
  },
  {
    assetId: SPATIAL_IDS.ASSET_PORTAL,
    artistId: ARTIST,
    assetType: "campaign-portal",
    name: "Campaign Portal",
    source: { kind: "procedural", generator: "campaign-portal" },
    material: { color: "brand:accent", emissive: "brand:primary", emissiveIntensity: 1.2, metalness: 0.2, roughness: 0.4 },
    bounds: { radius: 1.2 },
    version: 1,
  },
  {
    assetId: SPATIAL_IDS.ASSET_PEDESTAL,
    artistId: ARTIST,
    assetType: "furniture",
    name: "Pedestal",
    source: { kind: "procedural", generator: "pedestal" },
    material: { color: "#1c1c1c", metalness: 0.1, roughness: 0.85 },
    bounds: { radius: 0.7 },
    version: 1,
  },
  {
    assetId: SPATIAL_IDS.ASSET_PRISM,
    artistId: ARTIST,
    assetType: "model",
    name: "Sound Prism",
    // Loaded through the trusted glTF pipeline; the crystal generator stands in if loading fails.
    source: { kind: "gltf", assetKey: "aii-prism", fallback: "crystal" },
    material: { color: "#d1dbf2", emissive: "brand:primary", emissiveIntensity: 0.15, metalness: 0.55, roughness: 0.22 },
    bounds: { radius: 0.8 },
    version: 1,
  },
  {
    // WS-17: generative, audio-reactive ribbon (bounded numeric params, no external asset).
    assetId: SPATIAL_IDS.ASSET_RIBBON,
    artistId: ARTIST,
    assetType: "generative",
    name: "Sound Ribbon",
    source: {
      kind: "procedural",
      generator: "sound-ribbon",
      params: { knotP: 2, knotQ: 3, radius: 2.05, height: 0.42, width: 0.26, twist: 3, form: 1, rhythm: 1, detail: 1, speed: 1 },
    },
    material: { color: "#efe9e1", emissive: "brand:primary", emissiveIntensity: 0.18, metalness: 0.35, roughness: 0.32 },
    bounds: { radius: 2.5 },
    metadata: { motif: "Make Your Sound Visible" },
    version: 1,
  },
  {
    // WS-18: album sleeve with its record drawn out (cover art drawn from the resolved colours).
    assetId: SPATIAL_IDS.ASSET_RELEASE_SLEEVE,
    artistId: ARTIST,
    assetType: "release-object",
    name: "Release Sleeve",
    source: { kind: "procedural", generator: "release-sleeve", params: { arcs: 6, slide: 0.45 } },
    material: { color: "#15151a", emissive: "brand:primary", emissiveIntensity: 0.5, metalness: 0.15, roughness: 0.5 },
    bounds: { radius: 1.05 },
    version: 1,
  },
  {
    // WS-18: campaign gate with a lit path toward the viewer.
    assetId: SPATIAL_IDS.ASSET_CAMPAIGN_GATE,
    artistId: ARTIST,
    assetType: "campaign-portal",
    name: "Campaign Gate",
    source: { kind: "procedural", generator: "campaign-gate", params: { steps: 5 } },
    material: { color: "#0d0e12", emissive: "brand:accent", emissiveIntensity: 0.4, metalness: 0.7, roughness: 0.35 },
    bounds: { radius: 1.25 },
    version: 1,
  },
];

export const SPATIAL_SCENE_FIXTURES: Scene3D[] = [
  {
    schemaVersion: SPATIAL_SCHEMA_VERSION,
    sceneId: SPATIAL_IDS.SCENE_PROFILE,
    artistId: ARTIST,
    sceneType: "embedded",
    name: "Profile identity object",
    environment: { background: "brand:background", fog: null, floor: "none" },
    camera: {
      position: [0, 0.6, 4.2],
      target: [0, 0, 0],
      fov: 40,
      minDistance: 2.4,
      maxDistance: 7,
      maxPolarAngle: Math.PI * 0.85,
      enablePan: false,
      panRadius: 0,
    },
    lighting: {
      ambient: 0.45,
      lights: [
        { kind: "directional", position: [3, 4, 5], color: "#ffffff", intensity: 1.4 },
        { kind: "point", position: [-3, -1, 2], color: "brand:primary", intensity: 12 },
      ],
    },
    placements: [
      {
        placementId: "plc_profile_identity",
        assetId: SPATIAL_IDS.ASSET_IDENTITY,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: 1,
        visible: true,
        label: "Identity Sculpture",
        content: { kind: "artist" },
        idle: { animation: "spin", speed: 0.35 },
        interactionIds: ["int_profile_info", "int_profile_pulse"],
      },
    ],
    interactions: [
      { interactionId: "int_profile_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_profile_identity" } },
      {
        interactionId: "int_profile_pulse",
        trigger: "select",
        action: "PLAY_ANIMATION",
        target: { placementId: "plc_profile_identity" },
        parameters: { animation: "pulse", durationMs: 900 },
      },
    ],
    version: 1,
  },
  {
    schemaVersion: SPATIAL_SCHEMA_VERSION,
    sceneId: SPATIAL_IDS.SCENE_SPACE,
    artistId: ARTIST,
    sceneType: "immersive",
    name: "Digital gallery",
    environment: { background: "#07090d", fog: { near: 14, far: 34 }, floor: "gallery" },
    camera: {
      position: [0, 3.2, 9.5],
      target: [0, 1.2, 0],
      fov: 50,
      minDistance: 3,
      maxDistance: 18,
      maxPolarAngle: Math.PI / 2 - 0.06,
      enablePan: true,
      panRadius: 5,
    },
    lighting: {
      ambient: 0.55,
      lights: [
        { kind: "directional", position: [4, 8, 6], color: "#ffffff", intensity: 1.5 },
        { kind: "spot", position: [0, 7, 1], color: "brand:primary", intensity: 40 },
        { kind: "point", position: [-5, 2.5, 3], color: "#6b8cff", intensity: 10 },
      ],
    },
    placements: [
      {
        placementId: "plc_space_identity",
        assetId: SPATIAL_IDS.ASSET_IDENTITY,
        position: [0, 2.1, -1.5],
        rotation: [0, 0, 0],
        scale: 1.15,
        visible: true,
        label: "Identity Sculpture",
        content: { kind: "artist" },
        idle: { animation: "spin", speed: 0.25 },
        interactionIds: ["int_identity_info", "int_identity_focus", "int_identity_reset"],
      },
      {
        placementId: "plc_space_identity_base",
        assetId: SPATIAL_IDS.ASSET_PEDESTAL,
        position: [0, 0, -1.5],
        rotation: [0, 0, 0],
        scale: 1,
        visible: true,
        label: "Pedestal",
        interactionIds: [],
      },
      {
        placementId: "plc_space_release_1",
        assetId: SPATIAL_IDS.ASSET_RELEASE_DISC,
        position: [-3.6, 1.5, -0.4],
        rotation: [0, 0.6, 0],
        scale: 1,
        visible: true,
        label: "Release",
        content: { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE },
        idle: { animation: "float", speed: 0.8 },
        interactionIds: ["int_rel1_focus", "int_rel1_info", "int_rel1_open"],
      },
      {
        placementId: "plc_space_release_2",
        assetId: SPATIAL_IDS.ASSET_RELEASE_DISC,
        position: [3.6, 1.5, -0.4],
        rotation: [0, -0.6, 0],
        scale: 0.85,
        visible: true,
        label: "Release",
        content: { kind: "release", releaseId: MOCK_IDS.RELEASE_STATIC_DREAMS },
        idle: { animation: "float", speed: 0.65 },
        interactionIds: ["int_rel2_focus", "int_rel2_info", "int_rel2_open"],
      },
      {
        placementId: "plc_space_campaign",
        assetId: SPATIAL_IDS.ASSET_PORTAL,
        position: [3.9, 0, 3.4],
        rotation: [0, -0.7, 0],
        scale: 1,
        visible: true,
        label: "Campaign",
        content: { kind: "campaign", campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN },
        idle: { animation: "pulse", speed: 0.6 },
        interactionIds: ["int_cmp_focus", "int_cmp_info", "int_cmp_open"],
      },
      {
        placementId: "plc_space_prism",
        assetId: SPATIAL_IDS.ASSET_PRISM,
        position: [-3.9, 1.2, 3.4],
        rotation: [0, 0, 0],
        scale: 1,
        visible: true,
        label: "Sound Prism",
        interactionIds: ["int_prism_info", "int_prism_spin"],
      },
    ],
    interactions: [
      { interactionId: "int_identity_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_space_identity" } },
      { interactionId: "int_identity_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_space_identity" } },
      { interactionId: "int_identity_reset", trigger: "activate", action: "RESET_CAMERA" },
      { interactionId: "int_rel1_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_space_release_1" } },
      { interactionId: "int_rel1_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_space_release_1" } },
      { interactionId: "int_rel1_open", trigger: "activate", action: "OPEN_RELEASE", target: { releaseId: MOCK_IDS.RELEASE_MOONWAVE } },
      { interactionId: "int_rel2_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_space_release_2" } },
      { interactionId: "int_rel2_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_space_release_2" } },
      { interactionId: "int_rel2_open", trigger: "activate", action: "OPEN_RELEASE", target: { releaseId: MOCK_IDS.RELEASE_STATIC_DREAMS } },
      { interactionId: "int_cmp_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_space_campaign" } },
      { interactionId: "int_cmp_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_space_campaign" } },
      { interactionId: "int_cmp_open", trigger: "activate", action: "OPEN_CAMPAIGN", target: { campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN } },
      { interactionId: "int_prism_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_space_prism" } },
      {
        interactionId: "int_prism_spin",
        trigger: "select",
        action: "PLAY_ANIMATION",
        target: { placementId: "plc_space_prism" },
        parameters: { animation: "spin", durationMs: 1600 },
      },
    ],
    version: 1,
  },
  {
    schemaVersion: SPATIAL_SCHEMA_VERSION,
    sceneId: SPATIAL_IDS.SCENE_RELEASE_MOONWAVE,
    artistId: ARTIST,
    sceneType: "release",
    subject: { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE },
    name: "Moonwave EP object",
    environment: { background: "#06080f", fog: null, floor: "none" },
    camera: {
      position: [0, 0.7, 5.2],
      target: [0, 0.1, 0],
      fov: 40,
      minDistance: 2.8,
      maxDistance: 8,
      maxPolarAngle: Math.PI * 0.85,
      enablePan: false,
      panRadius: 0,
    },
    lighting: {
      ambient: 0.4,
      lights: [
        { kind: "directional", position: [3, 4, 5], color: "#dfe6ff", intensity: 1.5 },
        { kind: "point", position: [-3, -1, 2], color: "#4d6bff", intensity: 14 },
      ],
    },
    placements: [
      {
        placementId: "plc_rel1_identity",
        assetId: SPATIAL_IDS.ASSET_IDENTITY,
        position: [-0.75, 0.15, 0],
        rotation: [0, 0, 0],
        scale: 0.9,
        visible: true,
        label: "Identity Sculpture",
        content: { kind: "artist" },
        idle: { animation: "spin", speed: 0.35 },
        interactionIds: ["int_rel1p_info", "int_rel1p_spin"],
        // Moonwave look: cool blue chrome instead of the brand red — this page only.
        materialOverride: { color: "#7aa2ff", emissive: "#2b4cff", emissiveIntensity: 0.45, metalness: 0.85, roughness: 0.2 },
      },
      {
        placementId: "plc_rel1_disc",
        assetId: SPATIAL_IDS.ASSET_RELEASE_DISC,
        position: [1.15, 0.1, 0.2],
        rotation: [0, -0.5, 0],
        scale: 1,
        visible: true,
        label: "Release",
        content: { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE },
        idle: { animation: "float", speed: 0.8 },
        interactionIds: ["int_rel1p_disc_info", "int_rel1p_disc_focus"],
      },
    ],
    interactions: [
      { interactionId: "int_rel1p_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_rel1_identity" } },
      {
        interactionId: "int_rel1p_spin",
        trigger: "select",
        action: "PLAY_ANIMATION",
        target: { placementId: "plc_rel1_identity" },
        parameters: { animation: "spin", durationMs: 1200 },
      },
      { interactionId: "int_rel1p_disc_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_rel1_disc" } },
      { interactionId: "int_rel1p_disc_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_rel1_disc" } },
    ],
    version: 1,
  },
  {
    schemaVersion: SPATIAL_SCHEMA_VERSION,
    sceneId: SPATIAL_IDS.SCENE_CAMPAIGN_MOONWAVE,
    artistId: ARTIST,
    sceneType: "campaign",
    subject: { kind: "campaign", campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN },
    name: "Moonwave fan campaign portal",
    environment: { background: "#050c10", fog: null, floor: "none" },
    camera: {
      position: [0, 1.2, 6.4],
      target: [0, 0.9, 0],
      fov: 42,
      minDistance: 3.2,
      maxDistance: 10,
      maxPolarAngle: Math.PI * 0.8,
      enablePan: false,
      panRadius: 0,
    },
    lighting: {
      ambient: 0.45,
      lights: [
        { kind: "directional", position: [3, 5, 5], color: "#ffffff", intensity: 1.3 },
        { kind: "point", position: [2.5, 2, 2], color: "#38d9f2", intensity: 16 },
      ],
    },
    placements: [
      {
        placementId: "plc_cmp1_identity",
        assetId: SPATIAL_IDS.ASSET_IDENTITY,
        position: [-1.3, 1.0, 0],
        rotation: [0, 0, 0],
        scale: 0.85,
        visible: true,
        label: "Identity Sculpture",
        content: { kind: "artist" },
        idle: { animation: "spin", speed: 0.35 },
        interactionIds: ["int_cmp1p_info", "int_cmp1p_pulse"],
        // Campaign style: cyan glow — this placement only.
        materialOverride: { color: "#38d9f2", emissive: "#38d9f2", emissiveIntensity: 0.7 },
      },
      {
        // Same asset again in the same scene with NO override: keeps the brand-red default.
        placementId: "plc_cmp1_echo",
        assetId: SPATIAL_IDS.ASSET_IDENTITY,
        position: [-2.6, 0.2, -1.2],
        rotation: [0, 0, 0],
        scale: 0.35,
        visible: true,
        label: "Identity echo",
        interactionIds: [],
      },
      {
        placementId: "plc_cmp1_portal",
        assetId: SPATIAL_IDS.ASSET_PORTAL,
        position: [1.4, 0, 0],
        rotation: [0, -0.4, 0],
        scale: 0.9,
        visible: true,
        label: "Campaign",
        content: { kind: "campaign", campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN },
        idle: { animation: "pulse", speed: 0.6 },
        interactionIds: ["int_cmp1p_portal_info", "int_cmp1p_portal_focus", "int_cmp1p_portal_pulse"],
      },
    ],
    interactions: [
      { interactionId: "int_cmp1p_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_cmp1_identity" } },
      {
        interactionId: "int_cmp1p_pulse",
        trigger: "select",
        action: "PLAY_ANIMATION",
        target: { placementId: "plc_cmp1_identity" },
        parameters: { animation: "pulse", durationMs: 900 },
      },
      { interactionId: "int_cmp1p_portal_info", trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_cmp1_portal" } },
      { interactionId: "int_cmp1p_portal_focus", trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_cmp1_portal" } },
      {
        interactionId: "int_cmp1p_portal_pulse",
        trigger: "activate",
        action: "PLAY_ANIMATION",
        target: { placementId: "plc_cmp1_portal" },
        parameters: { animation: "float", durationMs: 1400 },
      },
    ],
    version: 1,
  },
];

// ── WS-15: version 2 with sound ────────────────────────────────

const map = (sourceBand: AudioMapping["sourceBand"], targetProperty: AudioMapping["targetProperty"], sensitivity: number, smoothing: number, maxValue: number): AudioMapping => ({
  enabled: true,
  sourceBand,
  targetProperty,
  sensitivity,
  smoothing,
  minValue: 0,
  maxValue,
});

/** A new published version: a copy of `base` with sound added. `base` itself is not touched. */
function withSound(sceneId: string, audio: SceneAudio, placements: Record<string, AudioMapping[]>): Scene3D {
  const base = SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === sceneId)!;
  const next = structuredClone(base);
  next.version = base.version + 1;
  next.audio = audio;
  for (const p of next.placements) {
    const audio = placements[p.placementId];
    if (audio) p.audio = audio;
  }
  return next;
}

export const SPATIAL_SCENE_SOUND_VERSIONS: Scene3D[] = [
  withSound(
    SPATIAL_IDS.SCENE_SPACE,
    { signal: "spectrum", lighting: map("RMS", "LIGHT_INTENSITY", 1.6, 0.6, 0.8) },
    {
      plc_space_identity: [map("BASS", "OBJECT_SCALE", 1.6, 0.45, 0.22), map("TREBLE", "MATERIAL_EMISSIVE_INTENSITY", 3, 0.4, 1.4)],
      plc_space_release_1: [map("MID", "OBJECT_ROTATION_OFFSET", 3.5, 0.6, 0.5)],
      plc_space_prism: [map("TREBLE", "MATERIAL_EMISSIVE_INTENSITY", 3.5, 0.4, 1.6)],
    }
  ),
  withSound(
    SPATIAL_IDS.SCENE_RELEASE_MOONWAVE,
    { signal: "pulse", lighting: map("RMS", "LIGHT_INTENSITY", 1.4, 0.6, 0.6) },
    {
      plc_rel1_identity: [map("BASS", "OBJECT_SCALE", 1.5, 0.4, 0.18), map("RMS", "MATERIAL_EMISSIVE_INTENSITY", 1.5, 0.5, 1.2)],
      plc_rel1_disc: [map("MID", "OBJECT_ROTATION_OFFSET", 3.5, 0.55, 0.6)],
    }
  ),
];

// ── WS-17: version 3 of the space — cinematic composition ──────
//
// Same content, ids, interactions and sound mappings as version 2; what changes is the
// direction: a hero (identity sculpture inside a sound ribbon) with releases set back into
// depth on either side, the campaign and prism in the foreground, a lower and closer
// opening shot, and key / rim / fill / top lighting instead of an evenly lit room.
// Versions 1 and 2 above are not modified.

function cinematicSpace(): Scene3D {
  const base = SPATIAL_SCENE_SOUND_VERSIONS.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
  const next = structuredClone(base);
  next.version = base.version + 1;
  next.environment = { background: "#05070b", fog: { near: 11, far: 30 }, floor: "gallery" };
  next.camera = { ...next.camera, position: [0, 2.6, 8.2], target: [0, 1.45, -0.6], fov: 46, minDistance: 3, maxDistance: 18 };
  next.lighting = {
    ambient: 0.2,
    lights: [
      // Rim: behind the hero in the brand colour (separates it from the dark room).
      { kind: "spot", position: [0, 5, -5.5], color: "brand:primary", intensity: 48 },
      // Key: warm, high and to the right.
      { kind: "directional", position: [5, 9, 7], color: "#fff4e8", intensity: 1.7 },
      // Fill: cool and low from the left, so shadows keep detail.
      { kind: "point", position: [-6, 3, 5], color: "#5a78ff", intensity: 9 },
      // Top light on the hero.
      { kind: "spot", position: [0, 8, 1], color: "#ffffff", intensity: 34 },
    ],
  };
  const at: Record<string, { position: [number, number, number]; rotation?: [number, number, number]; scale?: number }> = {
    plc_space_identity: { position: [0, 2.2, -1.2], scale: 1.05 },
    plc_space_identity_base: { position: [0, 0, -1.2] },
    plc_space_release_1: { position: [-3.8, 1.6, -2.6], rotation: [0, 0.75, 0] },
    plc_space_release_2: { position: [3.8, 1.45, -2.2], rotation: [0, -0.75, 0] },
    plc_space_campaign: { position: [3.4, 0, 2.5], rotation: [0, -0.65, 0] },
    plc_space_prism: { position: [-3.4, 1.15, 2.6] },
  };
  for (const p of next.placements) {
    const a = at[p.placementId];
    if (!a) continue;
    p.position = a.position;
    if (a.rotation) p.rotation = a.rotation;
    if (a.scale !== undefined) p.scale = a.scale;
  }
  // Decorative (no content, no interactions): rendered, never selectable, not in the object list.
  // Appended last so existing placement order (and anything indexed by it) is unchanged.
  next.placements.push({
    placementId: "plc_space_ribbon",
    assetId: SPATIAL_IDS.ASSET_RIBBON,
    position: [0, 2.2, -1.2],
    rotation: [0.18, 0, -0.08],
    scale: 1,
    visible: true,
    label: "Sound Ribbon",
    idle: { animation: "spin", speed: 0.12 },
    interactionIds: [],
  });
  return next;
}

export const SPATIAL_SCENE_CINEMATIC_VERSIONS: Scene3D[] = [cinematicSpace()];

/** Every published scene version the mock repository serves (the newest per scene wins). */
// ── WS-18: version 4 of the space — dark cinematic stage ───────
//
// Same placement ids, content, interactions and sound mappings as version 3. What changes:
// releases become sleeves with their record drawn out, the campaign becomes a gate with a
// lit path, the hero group is larger and lit by key / rim / top lights with studio
// reflections, the floor is a satin stage with contact shadows and the walls give way to fog.
// Only the rim light follows the sound lighting mapping. Versions 1–3 are not modified.

function stageSpace(): Scene3D {
  const base = SPATIAL_SCENE_CINEMATIC_VERSIONS.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
  const next = structuredClone(base);
  next.version = base.version + 1;
  next.environment = { background: "#05060a", fog: { near: 10, far: 26 }, floor: "stage", reflections: { intensity: 0.9, tint: "brand:primary" } };
  next.camera = { ...next.camera, position: [0, 2.5, 8.4], target: [0, 1.55, -0.7], fov: 42, minDistance: 2.6, maxDistance: 18 };
  next.lighting = {
    ambient: 0.12,
    lights: [
      // Key: warm, high front-right — models the hero's form.
      { kind: "spot", position: [4, 8, 6], color: "#fff1e2", intensity: 46 },
      // Rim: the brand colour just behind the hero (a point light: spot lights in this runtime
      // aim at the origin, so a rim spot washed the floor). The only light that follows the sound.
      { kind: "point", position: [0, 3.4, -3.9], color: "brand:primary", intensity: 16, audioReactive: true },
      // Top: a narrow pool on the hero group.
      { kind: "spot", position: [0, 9, -1.2], color: "#ffffff", intensity: 34 },
      // Fill: cool, low and weak from the left so shadows keep detail.
      { kind: "point", position: [-6, 2.6, 4], color: "#6d86ff", intensity: 6 },
      // Side washes so the releases read against the dark (no colour of their own).
      { kind: "spot", position: [-5.5, 6, 3], color: "#d9dfff", intensity: 18 },
      { kind: "spot", position: [5.5, 6, 3], color: "#ffe8d6", intensity: 18 },
    ],
  };
  const at: Record<string, { position: [number, number, number]; rotation?: [number, number, number]; scale?: number; assetId?: string }> = {
    plc_space_identity: { position: [0, 2.45, -1.6], scale: 1.2 },
    plc_space_identity_base: { position: [0, 0, -1.6], scale: 1.12 },
    // Grouped by kind: releases as a staggered pair on the left, the campaign gate on the
    // right with its path toward the viewer, the prism set back on the right.
    plc_space_release_1: { position: [-3.8, 2.55, -1.8], rotation: [0, 0.5, 0], scale: 1.2, assetId: SPATIAL_IDS.ASSET_RELEASE_SLEEVE },
    plc_space_release_2: { position: [-2.7, 1.2, 1.3], rotation: [0, 0.6, 0], scale: 0.95, assetId: SPATIAL_IDS.ASSET_RELEASE_SLEEVE },
    plc_space_campaign: { position: [2.8, 0, 1.4], rotation: [0, -0.55, 0], scale: 0.9, assetId: SPATIAL_IDS.ASSET_CAMPAIGN_GATE },
    plc_space_prism: { position: [4.2, 3.3, -3.2], scale: 0.7 },
    plc_space_ribbon: { position: [0, 2.45, -1.6], scale: 1.3 },
  };
  for (const p of next.placements) {
    const a = at[p.placementId];
    if (!a) continue;
    p.position = a.position;
    if (a.rotation) p.rotation = a.rotation;
    if (a.scale !== undefined) p.scale = a.scale;
    if (a.assetId) p.assetId = a.assetId;
  }
  return next;
}

export const SPATIAL_SCENE_STAGE_VERSIONS: Scene3D[] = [stageSpace()];

/** Every published scene version the mock repository serves (the newest per scene wins). */
export const SPATIAL_PUBLISHED_SCENES: readonly Scene3D[] = [
  ...SPATIAL_SCENE_FIXTURES,
  ...SPATIAL_SCENE_SOUND_VERSIONS,
  ...SPATIAL_SCENE_CINEMATIC_VERSIONS,
  ...SPATIAL_SCENE_STAGE_VERSIONS,
];

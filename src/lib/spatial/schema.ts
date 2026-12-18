// Runtime validation for the WS-12 spatial contracts.
// Objects are strict: an unknown key (e.g. `script`, `code`, `url`) is a validation error,
// so stored data can never smuggle behaviour or remote references past the schema.

import { z } from "zod";
import {
  ANIMATIONS,
  AUDIO_BANDS,
  AUDIO_SIGNALS,
  AUDIO_TARGETS,
  AUDIO_TARGET_LIMITS,
  PLACEMENT_AUDIO_TARGETS,
  INTERACTION_TRIGGERS,
  PROCEDURAL_GENERATORS,
  SCENE_FLOORS,
  SCENE_TYPES,
  SPATIAL_SCHEMA_VERSION,
  type Asset3D,
  type Scene3D,
} from "./types";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, "invalid id");
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "expected #rrggbb");
const colorRef = z.union([hex, z.enum(["brand:primary", "brand:secondary", "brand:accent", "brand:background"])]);
const coord = z.number().min(-100).max(100);
const vec3 = z.tuple([coord, coord, coord]);
const angle = z.number().min(-Math.PI * 2).max(Math.PI * 2);
const version = z.number().int().min(1);

const material = z.strictObject({
  color: colorRef,
  emissive: colorRef.optional(),
  emissiveIntensity: z.number().min(0).max(4).optional(),
  metalness: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0).max(1).optional(),
});

/** WS-14 placement override: a strict subset of the material (no opacity), at least one field. */
export const materialOverrideSchema = z
  .strictObject({
    color: colorRef.optional(),
    emissive: colorRef.optional(),
    emissiveIntensity: z.number().min(0).max(4).optional(),
    metalness: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
  })
  .refine((o) => Object.values(o).some((v) => v !== undefined), "an override needs at least one field");

/**
 * WS-15 audio mapping: allow-listed band and target, finite bounded numbers (zod rejects NaN
 * and ±Infinity), minValue ≤ maxValue ≤ the target's limit. No expression, script or URL.
 */
export const audioMappingSchema = z
  .strictObject({
    enabled: z.boolean(),
    sourceBand: z.enum(AUDIO_BANDS),
    targetProperty: z.enum(AUDIO_TARGETS),
    sensitivity: z.number().min(0).max(4),
    smoothing: z.number().min(0).max(0.95),
    minValue: z.number().min(0),
    maxValue: z.number().min(0),
  })
  .superRefine((m, ctx) => {
    const limit = AUDIO_TARGET_LIMITS[m.targetProperty].max;
    if (m.maxValue > limit) ctx.addIssue({ code: "custom", path: ["maxValue"], message: `at most ${limit} for ${m.targetProperty}` });
    if (m.minValue > m.maxValue) ctx.addIssue({ code: "custom", path: ["minValue"], message: "minValue must not exceed maxValue" });
  });

const placementTargets = new Set<string>(PLACEMENT_AUDIO_TARGETS);
const placementAudio = z
  .array(audioMappingSchema)
  .max(PLACEMENT_AUDIO_TARGETS.length)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((m, i) => {
      if (!placementTargets.has(m.targetProperty)) ctx.addIssue({ code: "custom", path: [i, "targetProperty"], message: `${m.targetProperty} is not a placement target` });
      if (seen.has(m.targetProperty)) ctx.addIssue({ code: "custom", path: [i, "targetProperty"], message: `duplicate target ${m.targetProperty}` });
      seen.add(m.targetProperty);
    });
  });

const sceneAudio = z.strictObject({ signal: z.enum(AUDIO_SIGNALS), lighting: audioMappingSchema.optional() }).superRefine((a, ctx) => {
  if (a.lighting && a.lighting.targetProperty !== "LIGHT_INTENSITY")
    ctx.addIssue({ code: "custom", path: ["lighting", "targetProperty"], message: "scene lighting maps to LIGHT_INTENSITY only" });
});

const generator = z.enum(PROCEDURAL_GENERATORS);

export const asset3DSchema = z.strictObject({
  assetId: id,
  artistId: id,
  assetType: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  source: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("procedural"),
      generator,
      params: z.record(z.string().regex(/^[a-zA-Z]{1,24}$/), z.number().min(-1000).max(1000)).optional(),
    }),
    z.strictObject({ kind: z.literal("gltf"), assetKey: id, fallback: generator }),
  ]),
  material,
  bounds: z.strictObject({ radius: z.number().gt(0).max(20) }),
  metadata: z.record(z.string().max(40), z.string().max(200)).optional(),
  version,
});

const trigger = z.enum(INTERACTION_TRIGGERS);
const placementTarget = z.strictObject({ placementId: id });

export const interaction3DSchema = z.discriminatedUnion("action", [
  z.strictObject({ interactionId: id, trigger, action: z.literal("OPEN_RELEASE"), target: z.strictObject({ releaseId: id }) }),
  z.strictObject({ interactionId: id, trigger, action: z.literal("OPEN_CAMPAIGN"), target: z.strictObject({ campaignId: id }) }),
  z.strictObject({ interactionId: id, trigger, action: z.literal("FOCUS_OBJECT"), target: placementTarget }),
  z.strictObject({
    interactionId: id,
    trigger,
    action: z.literal("PLAY_ANIMATION"),
    target: placementTarget,
    parameters: z.strictObject({ animation: z.enum(ANIMATIONS), durationMs: z.number().int().min(100).max(10000) }),
  }),
  z.strictObject({ interactionId: id, trigger, action: z.literal("RESET_CAMERA") }),
  z.strictObject({ interactionId: id, trigger, action: z.literal("SHOW_INFORMATION"), target: placementTarget }),
]);

const contentRef = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("artist") }),
  z.strictObject({ kind: z.literal("release"), releaseId: id }),
  z.strictObject({ kind: z.literal("campaign"), campaignId: id }),
]);

export const placement3DSchema = z.strictObject({
  placementId: id,
  assetId: id,
  position: vec3,
  rotation: z.tuple([angle, angle, angle]),
  scale: z.number().gt(0).max(10),
  visible: z.boolean(),
  label: z.string().min(1).max(80),
  content: contentRef.optional(),
  idle: z.strictObject({ animation: z.enum(ANIMATIONS), speed: z.number().min(0).max(4) }).optional(),
  interactionIds: z.array(id).max(8),
  materialOverride: materialOverrideSchema.optional(),
  audio: placementAudio.optional(),
});

const light = z.strictObject({
  kind: z.enum(["directional", "point", "spot"]),
  position: vec3,
  color: colorRef,
  intensity: z.number().min(0).max(50),
  audioReactive: z.boolean().optional(),
});

export const MAX_PLACEMENTS = 32;
export const MAX_LIGHTS = 6;

export const scene3DSchema = z.strictObject({
  schemaVersion: z.literal(SPATIAL_SCHEMA_VERSION),
  sceneId: id,
  artistId: id,
  sceneType: z.enum(SCENE_TYPES),
  subject: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("release"), releaseId: id }),
      z.strictObject({ kind: z.literal("campaign"), campaignId: id }),
    ])
    .optional(),
  name: z.string().min(1).max(80),
  environment: z.strictObject({
    background: colorRef,
    fog: z.strictObject({ near: z.number().min(0), far: z.number().gt(0) }).nullable(),
    floor: z.enum(SCENE_FLOORS),
    reflections: z.strictObject({ intensity: z.number().min(0).max(2), tint: colorRef }).optional(),
  }),
  camera: z.strictObject({
    position: vec3,
    target: vec3,
    fov: z.number().min(20).max(90),
    minDistance: z.number().gt(0),
    maxDistance: z.number().gt(0).max(100),
    maxPolarAngle: z.number().gt(0).max(Math.PI),
    enablePan: z.boolean(),
    panRadius: z.number().min(0).max(50),
  }),
  lighting: z.strictObject({ ambient: z.number().min(0).max(5), lights: z.array(light).max(MAX_LIGHTS) }),
  placements: z.array(placement3DSchema).max(MAX_PLACEMENTS),
  interactions: z.array(interaction3DSchema).max(MAX_PLACEMENTS * 4),
  audio: sceneAudio.optional(),
  version,
});

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

function fromZod<T>(r: { success: true; data: T } | { success: false; error: z.ZodError }): ValidationResult<T> {
  return r.success
    ? { ok: true, value: r.data }
    : { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) };
}

export function validateAsset(input: unknown): ValidationResult<Asset3D> {
  return fromZod(asset3DSchema.safeParse(input)) as ValidationResult<Asset3D>;
}

/**
 * Validates the scene's shape and its internal references:
 * unique ids, placements → known assets of the same artist, interactionIds → known
 * interactions, placement targets → known placements, camera limits consistent.
 * External content references (release/campaign ids) are checked at resolution time,
 * because whether they are public changes after the scene is published.
 */
export function validateScene(input: unknown, assets: readonly Asset3D[]): ValidationResult<Scene3D> {
  const parsed = fromZod(scene3DSchema.safeParse(input)) as ValidationResult<Scene3D>;
  if (!parsed.ok) return parsed;
  const scene = parsed.value;
  const issues: ValidationIssue[] = [];

  const dup = (ids: string[], path: string) => {
    const seen = new Set<string>();
    ids.forEach((x, i) => {
      if (seen.has(x)) issues.push({ path: `${path}.${i}`, message: `duplicate id "${x}"` });
      seen.add(x);
    });
  };
  dup(scene.placements.map((p) => p.placementId), "placements");
  dup(scene.interactions.map((x) => x.interactionId), "interactions");

  const assetById = new Map(assets.map((a) => [a.assetId, a]));
  const placementIds = new Set(scene.placements.map((p) => p.placementId));
  const interactionIds = new Set(scene.interactions.map((x) => x.interactionId));

  scene.placements.forEach((p, i) => {
    const asset = assetById.get(p.assetId);
    if (!asset) issues.push({ path: `placements.${i}.assetId`, message: `unknown asset "${p.assetId}"` });
    else if (asset.artistId !== scene.artistId)
      issues.push({ path: `placements.${i}.assetId`, message: `asset "${p.assetId}" belongs to another artist` });
    p.interactionIds.forEach((x, j) => {
      if (!interactionIds.has(x)) issues.push({ path: `placements.${i}.interactionIds.${j}`, message: `unknown interaction "${x}"` });
    });
  });
  scene.interactions.forEach((x, i) => {
    if ("target" in x && "placementId" in x.target && !placementIds.has(x.target.placementId))
      issues.push({ path: `interactions.${i}.target.placementId`, message: `unknown placement "${x.target.placementId}"` });
  });

  // A release/campaign scene names exactly one subject of its own kind; other scenes name none.
  const needs = scene.sceneType === "release" || scene.sceneType === "campaign" ? scene.sceneType : null;
  if (needs && scene.subject?.kind !== needs) issues.push({ path: "subject", message: `a ${needs} scene needs a ${needs} subject` });
  if (!needs && scene.subject) issues.push({ path: "subject", message: `a ${scene.sceneType} scene has no subject` });

  const c = scene.camera;
  if (c.minDistance >= c.maxDistance) issues.push({ path: "camera.minDistance", message: "minDistance must be below maxDistance" });
  const d = Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1], c.position[2] - c.target[2]);
  if (d < c.minDistance || d > c.maxDistance) issues.push({ path: "camera.position", message: "initial distance outside min/max" });
  if (scene.environment.fog && scene.environment.fog.near >= scene.environment.fog.far)
    issues.push({ path: "environment.fog", message: "fog near must be below far" });

  return issues.length ? { ok: false, issues } : parsed;
}

// WS-13 3D Experience Builder — the editable document and its pure operations.
//
// The persisted document is exactly the WS-12 contract: one Scene3D plus the Asset3D
// records it uses. Nothing editor-only (selection, gizmo mode, viewport camera, panel
// state) lives here, and every operation returns a NEW document (inputs are never
// mutated) — or the SAME reference when the edit is rejected or changes nothing, which
// the history reducer treats as "no step".

import { interaction3DSchema, MAX_LIGHTS, MAX_PLACEMENTS, validateAsset, validateScene, type ValidationIssue } from "../schema";
import { lookupTrustedGltf } from "../assets-registry";
import { effectiveMaterial } from "../resolve";
import type { CameraPose } from "../camera";
import {
  AUDIO_BANDS,
  AUDIO_SIGNALS,
  AUDIO_TARGET_LIMITS,
  PLACEMENT_AUDIO_TARGETS,
  SPATIAL_SCHEMA_VERSION,
  type Asset3D,
  type AudioMapping,
  type AudioSignalId,
  type PlacementAudioTarget,
  type Asset3DMaterial,
  type ColorRef,
  type ContentRef,
  type Interaction3D,
  type MaterialOverrideKey,
  type Placement3D,
  type PlacementMaterialOverride,
  type ProceduralGenerator,
  type Scene3D,
  type Scene3DCamera,
  type Scene3DLight,
  type SceneType,
  type Vec3,
} from "../types";

export interface SpatialDocument {
  scene: Scene3D;
  /** Assets available to the document (library picks included); serialisation keeps only used ones. */
  assets: Asset3D[];
}

export interface Edit {
  doc: SpatialDocument;
  /** Human-readable reason when the edit was refused (doc is then the input reference). */
  error: string | null;
  /** Id created by the edit (placement / interaction), if any. */
  id?: string;
}

const ok = (doc: SpatialDocument, id?: string): Edit => (id === undefined ? { doc, error: null } : { doc, error: null, id });
const refuse = (doc: SpatialDocument, error: string): Edit => ({ doc, error });

// ── Editor policy (stricter than the stored schema, which stays the source of truth) ──

export const EDITOR_LIMITS = {
  /** Gallery floor is a 14 m disc; keep objects on it and reachable by the fan camera. */
  position: { min: [-12, -1, -12] as Vec3, max: [12, 8, 12] as Vec3 },
  /** Zero and negative scale are refused (the schema requires > 0); this is the editable range. */
  scale: { min: 0.1, max: 5 },
  maxPlacements: MAX_PLACEMENTS,
  maxInteractionsPerPlacement: 8,
  maxLights: MAX_LIGHTS,
  labelMax: 80,
} as const;

export const PRIMITIVES = ["sphere", "box", "torus", "cylinder"] as const satisfies readonly ProceduralGenerator[];
export type Primitive = (typeof PRIMITIVES)[number];

export type LibraryItem = { kind: "primitive"; generator: Primitive } | { kind: "asset"; asset: Asset3D };

export const PRIMITIVE_NAMES: Record<Primitive, string> = { sphere: "Sphere", box: "Box", torus: "Torus", cylinder: "Cylinder" };

// ── Ids ──

export type RandomSource = () => number;

/** `${prefix}_xxxxxxxx` (base36), unique within `taken`; matches the schema id pattern. */
export function newId(prefix: string, taken: ReadonlySet<string>, random: RandomSource = Math.random): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    let tail = "";
    for (let i = 0; i < 8; i++) tail += Math.floor(random() * 36).toString(36);
    const id = `${prefix}_${tail}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("could not allocate a unique id");
}

function takenIds(doc: SpatialDocument): Set<string> {
  return new Set([
    doc.scene.sceneId,
    ...doc.assets.map((a) => a.assetId),
    ...doc.scene.placements.map((p) => p.placementId),
    ...doc.scene.interactions.map((x) => x.interactionId),
  ]);
}

// ── Numbers ──

const round = (n: number, step: number) => Math.round(n / step) * step;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const tidy = (n: number, step: number) => {
  const r = round(n, step);
  return Object.is(r, -0) ? 0 : Number(r.toFixed(6));
};

/** Radians normalised to (-π, π]; the stored unit is radians (the UI shows degrees). */
export function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a <= -Math.PI) a += Math.PI * 2;
  if (a > Math.PI) a -= Math.PI * 2;
  return tidy(a, 1e-4);
}

export const toDegrees = (rad: number) => tidy((rad * 180) / Math.PI, 0.1);
export const toRadians = (deg: number) => (deg * Math.PI) / 180;

// ── Construction ──

export const DEFAULT_IMMERSIVE_CAMERA: Scene3DCamera = {
  position: [0, 3.2, 9.5],
  target: [0, 1.2, 0],
  fov: 50,
  minDistance: 3,
  maxDistance: 18,
  maxPolarAngle: Math.PI / 2 - 0.06,
  enablePan: true,
  panRadius: 5,
};

export interface EnvironmentPreset {
  id: string;
  label: string;
  environment: Scene3D["environment"];
  lighting: Scene3D["lighting"];
}

/** Presets only fill normal fields — there is no stored "preset" key the viewer would need to know. */
export const ENVIRONMENT_PRESETS: readonly EnvironmentPreset[] = [
  {
    id: "gallery-night",
    label: "Gallery night",
    environment: { background: "#07090d", fog: { near: 14, far: 34 }, floor: "gallery" },
    lighting: {
      ambient: 0.55,
      lights: [
        { kind: "directional", position: [4, 8, 6], color: "#ffffff", intensity: 1.5 },
        { kind: "spot", position: [0, 7, 1], color: "brand:primary", intensity: 40 },
      ],
    },
  },
  {
    id: "daylight-studio",
    label: "Daylight studio",
    // No gallery room: its walls are dark by design and would hide the bright backdrop.
    environment: { background: "#d9d6cf", fog: null, floor: "none" },
    lighting: {
      ambient: 1.1,
      lights: [
        { kind: "directional", position: [5, 9, 4], color: "#fff6e8", intensity: 2.2 },
        { kind: "directional", position: [-6, 4, -3], color: "#cfe0ff", intensity: 0.8 },
      ],
    },
  },
  {
    id: "neon-void",
    label: "Neon void",
    environment: { background: "#020205", fog: { near: 8, far: 26 }, floor: "none" },
    lighting: {
      ambient: 0.25,
      lights: [
        { kind: "point", position: [-4, 3, 2], color: "brand:primary", intensity: 25 },
        { kind: "point", position: [4, 3, 2], color: "#38d9f2", intensity: 25 },
      ],
    },
  },
];

export function createBlankDocument(artistId: string, sceneType: SceneType, random: RandomSource = Math.random): SpatialDocument {
  const preset = ENVIRONMENT_PRESETS[0]!;
  return {
    scene: {
      schemaVersion: SPATIAL_SCHEMA_VERSION,
      sceneId: newId("scn3d", new Set(), random),
      artistId,
      sceneType,
      name: "My 3D space",
      environment: structuredClone(preset.environment),
      camera: structuredClone(DEFAULT_IMMERSIVE_CAMERA),
      lighting: structuredClone(preset.lighting),
      placements: [],
      interactions: [],
      version: 1,
    },
    assets: [],
  };
}

/** A draft that starts as a copy of the published scene; its version is the next one. */
export function documentFromPublished(published: { scene: Scene3D; assets: Asset3D[] }): SpatialDocument {
  const doc = structuredClone({ scene: published.scene, assets: published.assets }) as SpatialDocument;
  return { ...doc, scene: { ...doc.scene, version: published.scene.version + 1 } };
}

// ── Placements ──

function replacePlacement(doc: SpatialDocument, id: string, fn: (p: Placement3D) => Placement3D): SpatialDocument {
  let changed = false;
  const placements = doc.scene.placements.map((p) => {
    if (p.placementId !== id) return p;
    const next = fn(p);
    if (next !== p) changed = true;
    return next;
  });
  return changed ? { ...doc, scene: { ...doc.scene, placements } } : doc;
}

function uniqueLabel(doc: SpatialDocument, base: string): string {
  const labels = new Set(doc.scene.placements.map((p) => p.label));
  if (!labels.has(base)) return base;
  for (let i = 2; ; i++) if (!labels.has(`${base} ${i}`)) return `${base} ${i}`.slice(0, EDITOR_LIMITS.labelMax);
}

export function clampPosition(v: Vec3): Vec3 {
  const { min, max } = EDITOR_LIMITS.position;
  return [tidy(clamp(v[0], min[0], max[0]), 1e-3), tidy(clamp(v[1], min[1], max[1]), 1e-3), tidy(clamp(v[2], min[2], max[2]), 1e-3)];
}

export function clampScale(s: number): number {
  return tidy(clamp(s, EDITOR_LIMITS.scale.min, EDITOR_LIMITS.scale.max), 1e-3);
}

export function addPlacement(doc: SpatialDocument, item: LibraryItem, opts: { position?: Vec3; random?: RandomSource } = {}): Edit {
  if (doc.scene.placements.length >= EDITOR_LIMITS.maxPlacements) return refuse(doc, `A scene holds at most ${EDITOR_LIMITS.maxPlacements} objects`);
  const taken = takenIds(doc);
  let assets = doc.assets;
  let asset: Asset3D;
  if (item.kind === "primitive") {
    asset = {
      assetId: newId("ast3d", taken, opts.random),
      artistId: doc.scene.artistId,
      assetType: "primitive",
      name: PRIMITIVE_NAMES[item.generator],
      source: { kind: "procedural", generator: item.generator },
      material: { color: "brand:primary", metalness: 0.2, roughness: 0.5 },
      bounds: { radius: 0.5 },
      version: 1,
    };
    taken.add(asset.assetId);
    assets = [...assets, asset];
  } else {
    if (item.asset.artistId !== doc.scene.artistId) return refuse(doc, "That asset belongs to another artist");
    const existing = assets.find((a) => a.assetId === item.asset.assetId);
    asset = existing ?? structuredClone(item.asset);
    if (!existing) assets = [...assets, asset];
  }
  const placementId = newId("plc", taken, opts.random);
  const placement: Placement3D = {
    placementId,
    assetId: asset.assetId,
    position: clampPosition(opts.position ?? [0, asset.bounds.radius, 2]),
    rotation: [0, 0, 0],
    scale: 1,
    visible: true,
    label: uniqueLabel(doc, asset.name).slice(0, EDITOR_LIMITS.labelMax),
    interactionIds: [],
  };
  return ok({ scene: { ...doc.scene, placements: [...doc.scene.placements, placement] }, assets }, placementId);
}

/** Same asset (reuse), offset copy, own interactions copied with fresh ids; self-targets follow the copy. */
export function duplicatePlacement(doc: SpatialDocument, id: string, opts: { random?: RandomSource } = {}): Edit {
  const src = doc.scene.placements.find((p) => p.placementId === id);
  if (!src) return refuse(doc, "Nothing selected to duplicate");
  if (doc.scene.placements.length >= EDITOR_LIMITS.maxPlacements) return refuse(doc, `A scene holds at most ${EDITOR_LIMITS.maxPlacements} objects`);
  const taken = takenIds(doc);
  const placementId = newId("plc", taken, opts.random);
  taken.add(placementId);
  const copies: Interaction3D[] = [];
  for (const xid of src.interactionIds) {
    const x = doc.scene.interactions.find((i) => i.interactionId === xid);
    if (!x) continue;
    const copy = structuredClone(x) as Interaction3D;
    copy.interactionId = newId("int", taken, opts.random);
    taken.add(copy.interactionId);
    if ("target" in copy && "placementId" in copy.target && copy.target.placementId === src.placementId) copy.target.placementId = placementId;
    copies.push(copy);
  }
  const copy: Placement3D = {
    ...structuredClone(src),
    placementId,
    position: clampPosition([src.position[0] + 0.8, src.position[1], src.position[2] + 0.8]),
    label: uniqueLabel(doc, `${src.label} copy`.slice(0, EDITOR_LIMITS.labelMax)),
    interactionIds: copies.map((c) => c.interactionId),
  };
  return ok({ ...doc, scene: { ...doc.scene, placements: [...doc.scene.placements, copy], interactions: [...doc.scene.interactions, ...copies] } }, placementId);
}

/**
 * Removes the placement, every interaction that targets it (FOCUS/INFO/ANIMATION on it —
 * they would dangle) and interactions no other placement still uses. Assets stay in the
 * document until serialisation prunes unused ones (so Undo restores everything).
 */
export function removePlacement(doc: SpatialDocument, id: string): Edit {
  if (!doc.scene.placements.some((p) => p.placementId === id)) return refuse(doc, "Nothing selected to remove");
  const targetsGone = new Set(
    doc.scene.interactions.filter((x) => "target" in x && "placementId" in x.target && x.target.placementId === id).map((x) => x.interactionId)
  );
  const placements = doc.scene.placements
    .filter((p) => p.placementId !== id)
    .map((p) => (p.interactionIds.some((x) => targetsGone.has(x)) ? { ...p, interactionIds: p.interactionIds.filter((x) => !targetsGone.has(x)) } : p));
  const used = new Set(placements.flatMap((p) => p.interactionIds));
  const interactions = doc.scene.interactions.filter((x) => used.has(x.interactionId));
  return ok({ ...doc, scene: { ...doc.scene, placements, interactions } });
}

export function renamePlacement(doc: SpatialDocument, id: string, label: string): Edit {
  const name = label.trim();
  if (name.length === 0) return refuse(doc, "Name can't be empty");
  if (name.length > EDITOR_LIMITS.labelMax) return refuse(doc, `Name is limited to ${EDITOR_LIMITS.labelMax} characters`);
  return ok(replacePlacement(doc, id, (p) => (p.label === name ? p : { ...p, label: name })));
}

export function setVisibility(doc: SpatialDocument, id: string, visible: boolean): Edit {
  return ok(replacePlacement(doc, id, (p) => (p.visible === visible ? p : { ...p, visible })));
}

export interface TransformPatch {
  position?: readonly number[];
  rotation?: readonly number[];
  scale?: number;
}

const sameVec = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** NaN / ±Infinity are refused; values are clamped to the editor limits and rounded. */
export function setTransform(doc: SpatialDocument, id: string, patch: TransformPatch): Edit {
  const values = [...(patch.position ?? []), ...(patch.rotation ?? []), ...(patch.scale !== undefined ? [patch.scale] : [])];
  if (!values.every(finite)) return refuse(doc, "Transform values must be finite numbers");
  if ((patch.position && patch.position.length !== 3) || (patch.rotation && patch.rotation.length !== 3)) return refuse(doc, "Expected x, y and z");
  if (patch.scale !== undefined && patch.scale <= 0) return refuse(doc, "Scale must be greater than zero");
  return ok(
    replacePlacement(doc, id, (p) => {
      const position = patch.position ? clampPosition(patch.position as Vec3) : p.position;
      const rotation: Vec3 = patch.rotation ? [normalizeAngle(patch.rotation[0]!), normalizeAngle(patch.rotation[1]!), normalizeAngle(patch.rotation[2]!)] : p.rotation;
      const scale = patch.scale !== undefined ? clampScale(patch.scale) : p.scale;
      if (sameVec(position, p.position) && sameVec(rotation, p.rotation) && scale === p.scale) return p;
      return { ...p, position, rotation, scale };
    })
  );
}

/** Rotation back to zero and scale back to 1; the position is kept so the object doesn't jump. */
export function resetTransform(doc: SpatialDocument, id: string): Edit {
  return setTransform(doc, id, { rotation: [0, 0, 0], scale: 1 });
}

export function setContent(doc: SpatialDocument, id: string, content: ContentRef | null): Edit {
  return ok(
    replacePlacement(doc, id, (p) => {
      if (JSON.stringify(p.content ?? null) === JSON.stringify(content)) return p;
      const { content: _drop, ...rest } = p;
      void _drop;
      return content ? { ...rest, content: { ...content } } : rest;
    })
  );
}

// ── Assets ──

const HEX = /^#[0-9a-fA-F]{6}$/;
const BRAND = new Set(["brand:primary", "brand:secondary", "brand:accent", "brand:background"]);
export const isColorRef = (v: string): v is ColorRef => HEX.test(v) || BRAND.has(v);

/** Material belongs to the ASSET: every placement of that asset changes with it. */
export function setAssetMaterial(doc: SpatialDocument, assetId: string, patch: Partial<Asset3DMaterial>): Edit {
  const asset = doc.assets.find((a) => a.assetId === assetId);
  if (!asset) return refuse(doc, "Unknown asset");
  for (const k of ["color", "emissive"] as const) if (patch[k] !== undefined && !isColorRef(patch[k])) return refuse(doc, "Colours are #rrggbb or a brand colour");
  const ranges = { emissiveIntensity: [0, 4], metalness: [0, 1], roughness: [0, 1], opacity: [0, 1] } as const;
  const material: Asset3DMaterial = { ...asset.material };
  for (const [k, [lo, hi]] of Object.entries(ranges) as [keyof typeof ranges, readonly [number, number]][]) {
    const v = patch[k];
    if (v === undefined) continue;
    if (!finite(v)) return refuse(doc, "Material values must be numbers");
    material[k] = tidy(clamp(v, lo, hi), 1e-3);
  }
  if (patch.color !== undefined) material.color = patch.color;
  if (patch.emissive !== undefined) material.emissive = patch.emissive;
  if (JSON.stringify(material) === JSON.stringify(asset.material)) return ok(doc);
  return ok({ ...doc, assets: doc.assets.map((a) => (a.assetId === assetId ? { ...a, material } : a)) });
}

// ── Placement material override (WS-14) ──
// The override belongs to ONE placement: the asset and every other placement keep their look.

const OVERRIDE_RANGES = { emissiveIntensity: [0, 4], metalness: [0, 1], roughness: [0, 1] } as const;

/** Merges a patch into the placement's override (creating it). Same-reference result when nothing changes. */
export function setMaterialOverride(doc: SpatialDocument, id: string, patch: PlacementMaterialOverride): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  if (!p) return refuse(doc, "Nothing selected");
  const unknown = Object.keys(patch).filter((k) => !(["color", "emissive", "emissiveIntensity", "metalness", "roughness"] as string[]).includes(k));
  if (unknown.length) return refuse(doc, `Only colour, glow, metal and roughness can be overridden`);
  for (const k of ["color", "emissive"] as const) if (patch[k] !== undefined && !isColorRef(patch[k])) return refuse(doc, "Colours are #rrggbb or a brand colour");
  const next: PlacementMaterialOverride = { ...(p.materialOverride ?? {}) };
  for (const [k, [lo, hi]] of Object.entries(OVERRIDE_RANGES) as [keyof typeof OVERRIDE_RANGES, readonly [number, number]][]) {
    const v = patch[k];
    if (v === undefined) continue;
    if (!finite(v)) return refuse(doc, "Material values must be numbers");
    next[k] = tidy(clamp(v, lo, hi), 1e-3);
  }
  if (patch.color !== undefined) next.color = patch.color;
  if (patch.emissive !== undefined) next.emissive = patch.emissive;
  if (Object.keys(next).length === 0) return ok(doc);
  if (p.materialOverride && canonicalJson(next) === canonicalJson(p.materialOverride)) return ok(doc);
  return ok(replacePlacement(doc, id, (x) => ({ ...x, materialOverride: next })));
}

/** Starts an override from the asset's current colour so the object looks the same until edited. */
export function enableMaterialOverride(doc: SpatialDocument, id: string): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  if (!p) return refuse(doc, "Nothing selected");
  if (p.materialOverride) return ok(doc);
  const asset = doc.assets.find((a) => a.assetId === p.assetId);
  if (!asset) return refuse(doc, "Unknown asset");
  return setMaterialOverride(doc, id, { color: asset.material.color });
}

/** "Reset to asset default": removes the override field entirely (v1 shape again). */
export function clearMaterialOverride(doc: SpatialDocument, id: string): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  if (!p) return refuse(doc, "Nothing selected");
  if (!p.materialOverride) return ok(doc);
  return ok(
    replacePlacement(doc, id, (x) => {
      const { materialOverride: _drop, ...rest } = x;
      void _drop;
      return rest;
    })
  );
}

/** The material a placement is drawn with in the document (asset default + override). */
export function placementMaterial(doc: SpatialDocument, id: string): (Asset3DMaterial & { overridden: MaterialOverrideKey[] }) | null {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  const asset = p && doc.assets.find((a) => a.assetId === p.assetId);
  if (!p || !asset) return null;
  return { ...effectiveMaterial(asset.material, p.materialOverride), overridden: Object.keys(p.materialOverride ?? {}) as MaterialOverrideKey[] };
}

export function placementsUsingAsset(doc: SpatialDocument, assetId: string): number {
  return doc.scene.placements.filter((p) => p.assetId === assetId).length;
}

// ── Environment / lighting ──

// ── WS-15 audio mappings ──
//
// Only the mapping SETTINGS are document data. Live audio levels and the offsets they
// produce exist in the viewer at runtime and never reach the document or its history.

/** Starting values when a mapping is switched on (also the "Reset" values). */
export const DEFAULT_AUDIO_MAPPINGS: Record<PlacementAudioTarget | "LIGHT_INTENSITY", AudioMapping> = {
  OBJECT_SCALE: { enabled: true, sourceBand: "BASS", targetProperty: "OBJECT_SCALE", sensitivity: 1.5, smoothing: 0.45, minValue: 0, maxValue: 0.2 },
  MATERIAL_EMISSIVE_INTENSITY: { enabled: true, sourceBand: "TREBLE", targetProperty: "MATERIAL_EMISSIVE_INTENSITY", sensitivity: 3, smoothing: 0.4, minValue: 0, maxValue: 1.2 },
  OBJECT_ROTATION_OFFSET: { enabled: true, sourceBand: "MID", targetProperty: "OBJECT_ROTATION_OFFSET", sensitivity: 3, smoothing: 0.6, minValue: 0, maxValue: 0.4 },
  LIGHT_INTENSITY: { enabled: true, sourceBand: "RMS", targetProperty: "LIGHT_INTENSITY", sensitivity: 1.5, smoothing: 0.6, minValue: 0, maxValue: 0.8 },
};

export type AudioMappingPatch = Partial<Pick<AudioMapping, "enabled" | "sourceBand" | "sensitivity" | "smoothing" | "minValue" | "maxValue">>;

const AUDIO_PATCH_KEYS = new Set(["enabled", "sourceBand", "sensitivity", "smoothing", "minValue", "maxValue"]);

/** Applies a patch to a mapping with the schema's rules; a string is the refusal reason. */
function patchMapping(m: AudioMapping, patch: AudioMappingPatch): AudioMapping | string {
  if (Object.keys(patch).some((k) => !AUDIO_PATCH_KEYS.has(k))) return "Only band, sensitivity, smoothing and range can be changed";
  const next: AudioMapping = { ...m };
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") return "Invalid setting";
    next.enabled = patch.enabled;
  }
  if (patch.sourceBand !== undefined) {
    if (!(AUDIO_BANDS as readonly string[]).includes(patch.sourceBand)) return "Unknown sound band";
    next.sourceBand = patch.sourceBand;
  }
  const limit = AUDIO_TARGET_LIMITS[m.targetProperty].max;
  const nums: [keyof AudioMappingPatch & ("sensitivity" | "smoothing" | "minValue" | "maxValue"), number, number][] = [
    ["sensitivity", 0, 4],
    ["smoothing", 0, 0.95],
    ["minValue", 0, limit],
    ["maxValue", 0, limit],
  ];
  for (const [k, lo, hi] of nums) {
    const v = patch[k];
    if (v === undefined) continue;
    if (!finite(v)) return "Sound settings must be numbers";
    next[k] = tidy(clamp(v, lo, hi), 1e-3);
  }
  // Keep the range ordered: moving one end past the other carries it along.
  if (next.minValue > next.maxValue) {
    if (patch.minValue !== undefined) next.maxValue = next.minValue;
    else next.minValue = next.maxValue;
  }
  return next;
}

/**
 * Turns a placement's mapping for one target on (defaults), changes it (patch) or removes it
 * (null). The field disappears when the last mapping goes, so the placement is v1 again.
 */
export function setPlacementAudio(doc: SpatialDocument, id: string, target: PlacementAudioTarget, patch: AudioMappingPatch | null): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  if (!p) return refuse(doc, "Nothing selected");
  if (!(PLACEMENT_AUDIO_TARGETS as readonly string[]).includes(target)) return refuse(doc, "Objects can react with size, glow or turn only");
  const list = p.audio ?? [];
  const current = list.find((m) => m.targetProperty === target) ?? null;
  if (patch === null) {
    if (!current) return ok(doc);
    const rest = list.filter((m) => m !== current);
    return ok(
      replacePlacement(doc, id, (x) => {
        const { audio: _drop, ...base } = x;
        void _drop;
        return rest.length ? { ...base, audio: rest } : base;
      })
    );
  }
  const next = patchMapping(current ?? { ...DEFAULT_AUDIO_MAPPINGS[target] }, patch);
  if (typeof next === "string") return refuse(doc, next);
  if (current && canonicalJson(next) === canonicalJson(current)) return ok(doc);
  const order = (m: AudioMapping) => PLACEMENT_AUDIO_TARGETS.indexOf(m.targetProperty as PlacementAudioTarget);
  const updated = [...list.filter((m) => m !== current), next].sort((a, b) => order(a) - order(b));
  return ok(replacePlacement(doc, id, (x) => ({ ...x, audio: updated })));
}

/** Removes every sound reaction of a placement ("Reset sound reaction"). */
export function clearPlacementAudio(doc: SpatialDocument, id: string): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === id);
  if (!p) return refuse(doc, "Nothing selected");
  if (!p.audio) return ok(doc);
  return ok(
    replacePlacement(doc, id, (x) => {
      const { audio: _drop, ...base } = x;
      void _drop;
      return base;
    })
  );
}

/**
 * Scene sound: the generated programme (null removes sound from the scene entirely) and the
 * lighting mapping (null removes it, a patch switches it on or changes it).
 */
export function setSceneAudio(doc: SpatialDocument, patch: { signal?: AudioSignalId | null; lighting?: AudioMappingPatch | null }): Edit {
  if (patch.signal === null) {
    if (!doc.scene.audio) return ok(doc);
    const { audio: _drop, ...scene } = doc.scene;
    void _drop;
    return ok({ ...doc, scene });
  }
  if (patch.signal !== undefined && !(AUDIO_SIGNALS as readonly string[]).includes(patch.signal)) return refuse(doc, "Unknown test signal");
  const signal = patch.signal ?? doc.scene.audio?.signal;
  if (!signal) return refuse(doc, "Choose a test signal first");
  const audio: NonNullable<Scene3D["audio"]> = { signal, ...(doc.scene.audio?.lighting ? { lighting: doc.scene.audio.lighting } : {}) };
  if (patch.lighting === null) delete audio.lighting;
  else if (patch.lighting !== undefined) {
    const next = patchMapping(audio.lighting ?? { ...DEFAULT_AUDIO_MAPPINGS.LIGHT_INTENSITY }, patch.lighting);
    if (typeof next === "string") return refuse(doc, next);
    audio.lighting = next;
  }
  if (doc.scene.audio && canonicalJson(audio) === canonicalJson(doc.scene.audio)) return ok(doc);
  return ok({ ...doc, scene: { ...doc.scene, audio } });
}

export function setEnvironment(doc: SpatialDocument, patch: Partial<Scene3D["environment"]>): Edit {
  if (patch.background !== undefined && !isColorRef(patch.background)) return refuse(doc, "Background is #rrggbb or a brand colour");
  if (patch.fog) {
    if (!finite(patch.fog.near) || !finite(patch.fog.far) || patch.fog.near < 0 || patch.fog.far <= patch.fog.near)
      return refuse(doc, "Fog: near must be ≥ 0 and below far");
  }
  const environment = { ...doc.scene.environment, ...patch };
  if (JSON.stringify(environment) === JSON.stringify(doc.scene.environment)) return ok(doc);
  return ok({ ...doc, scene: { ...doc.scene, environment } });
}

export function setAmbient(doc: SpatialDocument, ambient: number): Edit {
  if (!finite(ambient)) return refuse(doc, "Ambient must be a number");
  const v = tidy(clamp(ambient, 0, 5), 1e-3);
  return v === doc.scene.lighting.ambient ? ok(doc) : ok({ ...doc, scene: { ...doc.scene, lighting: { ...doc.scene.lighting, ambient: v } } });
}

export function setLight(doc: SpatialDocument, index: number, patch: Partial<Scene3DLight>): Edit {
  const light = doc.scene.lighting.lights[index];
  if (!light) return refuse(doc, "Unknown light");
  if (patch.color !== undefined && !isColorRef(patch.color)) return refuse(doc, "Light colour is #rrggbb or a brand colour");
  if (patch.intensity !== undefined && !finite(patch.intensity)) return refuse(doc, "Intensity must be a number");
  if (patch.position !== undefined && !patch.position.every(finite)) return refuse(doc, "Light position must be numbers");
  const next: Scene3DLight = {
    ...light,
    ...patch,
    ...(patch.intensity !== undefined ? { intensity: tidy(clamp(patch.intensity, 0, 50), 1e-3) } : {}),
    ...(patch.position !== undefined ? { position: patch.position.map((n) => tidy(clamp(n, -50, 50), 1e-3)) as Vec3 } : {}),
  };
  if (JSON.stringify(next) === JSON.stringify(light)) return ok(doc);
  const lights = doc.scene.lighting.lights.map((l, i) => (i === index ? next : l));
  return ok({ ...doc, scene: { ...doc.scene, lighting: { ...doc.scene.lighting, lights } } });
}

export function addLight(doc: SpatialDocument, kind: Scene3DLight["kind"]): Edit {
  if (doc.scene.lighting.lights.length >= EDITOR_LIMITS.maxLights) return refuse(doc, `At most ${EDITOR_LIMITS.maxLights} lights`);
  const light: Scene3DLight = { kind, position: [3, 6, 3], color: "#ffffff", intensity: kind === "directional" ? 1.2 : 15 };
  return ok({ ...doc, scene: { ...doc.scene, lighting: { ...doc.scene.lighting, lights: [...doc.scene.lighting.lights, light] } } });
}

export function removeLight(doc: SpatialDocument, index: number): Edit {
  if (!doc.scene.lighting.lights[index]) return refuse(doc, "Unknown light");
  return ok({ ...doc, scene: { ...doc.scene, lighting: { ...doc.scene.lighting, lights: doc.scene.lighting.lights.filter((_, i) => i !== index) } } });
}

export function applyEnvironmentPreset(doc: SpatialDocument, presetId: string): Edit {
  const preset = ENVIRONMENT_PRESETS.find((p) => p.id === presetId);
  if (!preset) return refuse(doc, "Unknown preset");
  return ok({ ...doc, scene: { ...doc.scene, environment: structuredClone(preset.environment), lighting: structuredClone(preset.lighting) } });
}

// ── Scene (fan) camera — changed only by explicit edits, never by moving the editor view ──

export function setCameraSettings(doc: SpatialDocument, patch: Partial<Omit<Scene3DCamera, "position" | "target">>): Edit {
  const nums = (["fov", "minDistance", "maxDistance", "maxPolarAngle", "panRadius"] as const).filter((k) => patch[k] !== undefined);
  if (!nums.every((k) => finite(patch[k]))) return refuse(doc, "Camera values must be numbers");
  const c = { ...doc.scene.camera, ...patch };
  c.fov = tidy(clamp(c.fov, 20, 90), 0.1);
  c.minDistance = tidy(clamp(c.minDistance, 0.5, 99), 0.01);
  c.maxDistance = tidy(clamp(c.maxDistance, 1, 100), 0.01);
  c.maxPolarAngle = tidy(clamp(c.maxPolarAngle, 0.1, Math.PI), 1e-4);
  c.panRadius = tidy(clamp(c.panRadius, 0, 50), 0.01);
  if (c.minDistance >= c.maxDistance) return refuse(doc, "Minimum distance must be below maximum distance");
  const d = Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1], c.position[2] - c.target[2]);
  if (d < c.minDistance || d > c.maxDistance) return refuse(doc, "The starting camera would sit outside the distance limits");
  if (JSON.stringify(c) === JSON.stringify(doc.scene.camera)) return ok(doc);
  return ok({ ...doc, scene: { ...doc.scene, camera: c } });
}

/** "Save as starting camera": copies the editor view; widens the distance limits to include it. */
export function setStartingCamera(doc: SpatialDocument, pose: CameraPose): Edit {
  const all = [...pose.position, ...pose.target];
  if (!all.every(finite)) return refuse(doc, "Camera pose must be finite");
  const position = pose.position.map((n) => tidy(clamp(n, -100, 100), 1e-3)) as Vec3;
  const target = pose.target.map((n) => tidy(clamp(n, -100, 100), 1e-3)) as Vec3;
  const d = Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]);
  if (d < 0.5) return refuse(doc, "Camera is too close to its target");
  const c = doc.scene.camera;
  const camera: Scene3DCamera = {
    ...c,
    position,
    target,
    minDistance: Math.min(c.minDistance, tidy(d * 0.9, 0.01)),
    maxDistance: Math.min(100, Math.max(c.maxDistance, tidy(d * 1.1, 0.01))),
  };
  if (JSON.stringify(camera) === JSON.stringify(c)) return ok(doc);
  return ok({ ...doc, scene: { ...doc.scene, camera } });
}

// ── Interactions (WS-12 allow-list, unchanged) ──

export type InteractionDraft = Interaction3D extends infer X ? (X extends Interaction3D ? Omit<X, "interactionId"> : never) : never;

function checkInteraction(doc: SpatialDocument, x: Interaction3D): string | null {
  const parsed = interaction3DSchema.safeParse(x);
  if (!parsed.success) return `Invalid interaction: ${parsed.error.issues[0]?.message ?? "rejected"}`;
  const target = "target" in x && "placementId" in x.target ? x.target.placementId : null;
  if (target !== null && !doc.scene.placements.some((p) => p.placementId === target)) return "The target object doesn't exist";
  return null;
}

export function addInteraction(doc: SpatialDocument, placementId: string, draft: InteractionDraft, opts: { random?: RandomSource } = {}): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === placementId);
  if (!p) return refuse(doc, "Select an object first");
  if (p.interactionIds.length >= EDITOR_LIMITS.maxInteractionsPerPlacement)
    return refuse(doc, `An object has at most ${EDITOR_LIMITS.maxInteractionsPerPlacement} interactions`);
  const interactionId = newId("int", takenIds(doc), opts.random);
  const x = { ...structuredClone(draft), interactionId } as Interaction3D;
  const error = checkInteraction(doc, x);
  if (error) return refuse(doc, error);
  const placements = doc.scene.placements.map((q) => (q.placementId === placementId ? { ...q, interactionIds: [...q.interactionIds, interactionId] } : q));
  return ok({ ...doc, scene: { ...doc.scene, placements, interactions: [...doc.scene.interactions, x] } }, interactionId);
}

export function updateInteraction(doc: SpatialDocument, interactionId: string, draft: InteractionDraft): Edit {
  const i = doc.scene.interactions.findIndex((x) => x.interactionId === interactionId);
  if (i < 0) return refuse(doc, "Unknown interaction");
  const x = { ...structuredClone(draft), interactionId } as Interaction3D;
  const error = checkInteraction(doc, x);
  if (error) return refuse(doc, error);
  if (JSON.stringify(x) === JSON.stringify(doc.scene.interactions[i])) return ok(doc);
  return ok({ ...doc, scene: { ...doc.scene, interactions: doc.scene.interactions.map((y, j) => (j === i ? x : y)) } });
}

/** Detaches from the placement; the interaction itself goes once no placement uses it. */
export function removeInteraction(doc: SpatialDocument, placementId: string, interactionId: string): Edit {
  const p = doc.scene.placements.find((x) => x.placementId === placementId);
  if (!p || !p.interactionIds.includes(interactionId)) return refuse(doc, "Unknown interaction");
  const placements = doc.scene.placements.map((q) => (q.placementId === placementId ? { ...q, interactionIds: q.interactionIds.filter((x) => x !== interactionId) } : q));
  const used = new Set(placements.flatMap((q) => q.interactionIds));
  return ok({ ...doc, scene: { ...doc.scene, placements, interactions: doc.scene.interactions.filter((x) => used.has(x.interactionId)) } });
}

// ── Serialisation / validation ──

/** The persisted shape: the scene and ONLY the assets it uses, in first-use order. */
export function serializeDocument(doc: SpatialDocument): SpatialDocument {
  const order: string[] = [];
  for (const p of doc.scene.placements) if (!order.includes(p.assetId)) order.push(p.assetId);
  const byId = new Map(doc.assets.map((a) => [a.assetId, a]));
  return structuredClone({ scene: doc.scene, assets: order.map((id) => byId.get(id)).filter((a): a is Asset3D => !!a) });
}

/** JSON with sorted keys: equal documents give equal strings (dirty tracking, revisions). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v
  );
}

/**
 * Full check of a document as it would be stored: every asset (strict schema), the scene
 * (strict schema + references), ownership, trusted glTF keys. The server runs this on
 * every save; the client runs it to explain problems before sending.
 */
export function validateDocument(input: unknown, artistId: string): { ok: true; doc: SpatialDocument } | { ok: false; issues: ValidationIssue[] } {
  if (!input || typeof input !== "object") return { ok: false, issues: [{ path: "", message: "expected { scene, assets }" }] };
  const keys = Object.keys(input);
  const extra = keys.filter((k) => k !== "scene" && k !== "assets");
  if (extra.length) return { ok: false, issues: extra.map((k) => ({ path: k, message: "unknown field" })) };
  const raw = input as { scene?: unknown; assets?: unknown };
  if (!Array.isArray(raw.assets)) return { ok: false, issues: [{ path: "assets", message: "expected an array" }] };
  if (raw.assets.length > MAX_PLACEMENTS) return { ok: false, issues: [{ path: "assets", message: `at most ${MAX_PLACEMENTS} assets` }] };

  const issues: ValidationIssue[] = [];
  const assets: Asset3D[] = [];
  const seen = new Set<string>();
  raw.assets.forEach((a, i) => {
    const r = validateAsset(a);
    if (!r.ok) {
      for (const x of r.issues) issues.push({ path: `assets.${i}.${x.path}`, message: x.message });
      return;
    }
    if (seen.has(r.value.assetId)) issues.push({ path: `assets.${i}.assetId`, message: `duplicate id "${r.value.assetId}"` });
    seen.add(r.value.assetId);
    if (r.value.artistId !== artistId) issues.push({ path: `assets.${i}.artistId`, message: "asset belongs to another artist" });
    if (r.value.source.kind === "gltf" && !lookupTrustedGltf(r.value.source.assetKey))
      issues.push({ path: `assets.${i}.source.assetKey`, message: `"${r.value.source.assetKey}" is not a trusted model` });
    assets.push(r.value);
  });
  if (issues.length) return { ok: false, issues };

  const scene = validateScene(raw.scene, assets);
  if (!scene.ok) return { ok: false, issues: scene.issues.map((x) => ({ path: `scene.${x.path}`, message: x.message })) };
  if (scene.value.artistId !== artistId) return { ok: false, issues: [{ path: "scene.artistId", message: "scene belongs to another artist" }] };
  const used = new Set(scene.value.placements.map((p) => p.assetId));
  const unused = assets.filter((a) => !used.has(a.assetId)).map((a) => a.assetId);
  if (unused.length) return { ok: false, issues: unused.map((id) => ({ path: "assets", message: `asset "${id}" is not used by the scene` })) };
  return { ok: true, doc: { scene: scene.value, assets } };
}

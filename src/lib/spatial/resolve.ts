// Scene resolution: Scene3D + Asset3D[] + public content → a self-contained, serialisable
// ResolvedScene the client renderer consumes. Pure and deterministic.
//
// - Every resolved placement gets its OWN copies of asset data (no shared mutable state
//   between scenes, views or the stored asset).
// - Content bindings and OPEN_* targets are resolved against PUBLIC content only; links
//   are built here from ids/slugs — stored data never carries an href.
// - Problems that can appear after publish (a release unpublished, a GLB key retired)
//   degrade the scene and are reported in `issues`; they never throw.

import type { Artist, Campaign, Release } from "@/types";
import { isPublicCampaign, isPublicRelease } from "@/lib/public-visibility";
import { lookupTrustedGltf } from "./assets-registry";
import type { GlbLimits } from "./glb";
import { validateScene, type ValidationIssue } from "./schema";
import type {
  AnimationKind,
  Asset3D,
  AudioMapping,
  AudioSignalId,
  ColorRef,
  ContentRef,
  HexColor,
  MaterialOverrideKey,
  Placement3D,
  PlacementMaterialOverride,
  ProceduralGenerator,
  Scene3D,
  Scene3DCamera,
  SceneFloor,
  SceneType,
  Vec3,
} from "./types";

// ── Public content contract (the subset of existing domain types the 3D layer reads) ──

export interface SpatialContent {
  artist: { id: string; slug: string; name: string; bio: string; genre: string[]; palette: Record<"primary" | "secondary" | "accent" | "background", HexColor> };
  releases: { id: string; title: string; type: string; releaseDate: string }[];
  campaigns: { id: string; slug: string; title: string; status: string; tagline: string | null }[];
}

/** Builds the content view from existing domain objects, keeping only what fans may see. */
export function toSpatialContent(artist: Artist, releases: Release[], campaigns: Campaign[]): SpatialContent {
  return {
    artist: {
      id: artist.id,
      slug: artist.slug,
      name: artist.name,
      bio: artist.bio,
      genre: [...artist.genre],
      palette: {
        primary: artist.branding.primaryColor,
        secondary: artist.branding.secondaryColor,
        accent: artist.branding.accentColor,
        background: artist.branding.backgroundColor,
      },
    },
    releases: releases
      .filter((r) => r.artistId === artist.id && isPublicRelease(r))
      .map((r) => ({ id: r.id, title: r.title, type: r.type, releaseDate: r.releaseDate })),
    campaigns: campaigns
      .filter((c) => c.artistId === artist.id && isPublicCampaign(c))
      .map((c) => ({ id: c.id, slug: c.slug, title: c.title, status: c.status, tagline: c.branding.tagline })),
  };
}

// ── Resolved shapes ──

export type ResolvedSource =
  | { kind: "procedural"; generator: ProceduralGenerator; params: Record<string, number> }
  | { kind: "gltf"; assetKey: string; path: string; sha256: string; limits: GlbLimits; fallback: ProceduralGenerator };

export interface ResolvedMaterial {
  color: HexColor;
  emissive: HexColor;
  emissiveIntensity: number;
  metalness: number;
  roughness: number;
  opacity: number;
}

export type ResolvedAction =
  | { action: "OPEN_RELEASE"; href: string; label: string }
  | { action: "OPEN_CAMPAIGN"; href: string; label: string }
  | { action: "FOCUS_OBJECT"; placementId: string }
  | { action: "PLAY_ANIMATION"; placementId: string; animation: AnimationKind; durationMs: number }
  | { action: "RESET_CAMERA" }
  | { action: "SHOW_INFORMATION"; placementId: string };

export interface ResolvedPlacement {
  placementId: string;
  assetId: string;
  assetVersion: number;
  assetName: string;
  source: ResolvedSource;
  /** Effective material: the asset's default with this placement's override applied. */
  material: ResolvedMaterial;
  /** Which fields this placement overrides (empty = asset default). */
  materialOverride: MaterialOverrideKey[];
  radius: number;
  position: Vec3;
  rotation: Vec3;
  scale: number;
  kind: "artist" | "release" | "campaign" | "object";
  label: string;
  info: { eyebrow: string; title: string; body: string };
  /** Plain DOM link for the content this object stands for (null for decorative objects). */
  link: { href: string; label: string } | null;
  /** Decorative placements (no content, no interactions) are rendered but never selectable. */
  selectable: boolean;
  idle: { animation: AnimationKind; speed: number } | null;
  onSelect: ResolvedAction[];
  onActivate: ResolvedAction[];
  /** WS-15: this placement's sound mappings (copies; empty = static). */
  audio: AudioMapping[];
}

export interface ResolvedScene {
  sceneId: string;
  sceneType: SceneType;
  version: number;
  artistId: string;
  environment: {
    background: HexColor;
    fog: { near: number; far: number } | null;
    floor: SceneFloor;
    /** WS-18: studio reflections with the tint resolved (null = none, as before). */
    reflections: { intensity: number; tint: HexColor } | null;
  };
  camera: Scene3DCamera;
  lighting: {
    ambient: number;
    lights: { kind: "directional" | "point" | "spot"; position: Vec3; color: HexColor; intensity: number; audioReactive: boolean }[];
  };
  placements: ResolvedPlacement[];
  /** WS-15: the generated programme and lighting mapping (null = no sound for this scene). */
  audio: { signal: AudioSignalId; lighting: AudioMapping | null } | null;
  issues: ValidationIssue[];
}

export type ResolveResult = { ok: true; scene: ResolvedScene } | { ok: false; issues: ValidationIssue[] };

const vec = (v: Vec3): Vec3 => [v[0], v[1], v[2]];

export type BrandPalette = SpatialContent["artist"]["palette"];

/** Brand colour reference → hex (exported for the Studio builder, which renders unresolved drafts). */
export function resolveColor(ref: ColorRef, palette: BrandPalette): HexColor {
  return color(ref, palette);
}

/** Asset material with defaults and brand colours applied — identical for viewer and builder. */
export function resolveMaterial(m: Asset3D["material"], palette: BrandPalette): ResolvedMaterial {
  return {
    color: color(m.color, palette),
    emissive: color(m.emissive ?? "#000000", palette),
    emissiveIntensity: m.emissiveIntensity ?? 0,
    metalness: m.metalness ?? 0.2,
    roughness: m.roughness ?? 0.6,
    opacity: m.opacity ?? 1,
  };
}

/**
 * Asset default + placement override → the material this placement is drawn with.
 * Pure: neither input is changed, so the asset (and every other placement) keeps its look.
 */
export function effectiveMaterial(asset: Asset3D["material"], override: PlacementMaterialOverride | undefined): Asset3D["material"] {
  if (!override) return { ...asset };
  const out: Asset3D["material"] = { ...asset };
  for (const [k, v] of Object.entries(override) as [MaterialOverrideKey, never][]) if (v !== undefined) out[k] = v;
  return out;
}

/** Asset source → renderable source; untrusted glTF keys map to the procedural fallback (null issue = fine). */
export function resolveSource(asset: Asset3D): { source: ResolvedSource; issue: string | null } {
  if (asset.source.kind === "gltf") {
    const trusted = lookupTrustedGltf(asset.source.assetKey);
    if (trusted) {
      return {
        source: { kind: "gltf", assetKey: asset.source.assetKey, path: trusted.path, sha256: trusted.sha256, limits: { ...trusted.limits }, fallback: asset.source.fallback },
        issue: null,
      };
    }
    return {
      source: { kind: "procedural", generator: asset.source.fallback, params: {} },
      issue: `glTF key "${asset.source.assetKey}" is not in the trusted registry; using fallback`,
    };
  }
  return { source: { kind: "procedural", generator: asset.source.generator, params: { ...(asset.source.params ?? {}) } }, issue: null };
}

function color(ref: ColorRef, palette: BrandPalette): HexColor {
  switch (ref) {
    case "brand:primary":
      return palette.primary;
    case "brand:secondary":
      return palette.secondary;
    case "brand:accent":
      return palette.accent;
    case "brand:background":
      return palette.background;
    default:
      return ref;
  }
}

function describe(content: ContentRef | undefined, data: SpatialContent, fallbackLabel: string, assetName: string) {
  if (!content) {
    return { kind: "object" as const, label: fallbackLabel, info: { eyebrow: assetName, title: fallbackLabel, body: "" }, link: null };
  }
  if (content.kind === "artist") {
    const a = data.artist;
    return {
      kind: "artist" as const,
      label: fallbackLabel,
      info: { eyebrow: "Artist identity", title: a.name, body: a.genre.join(" · ") },
      link: { href: `/artists/${encodeURIComponent(a.slug)}`, label: `About ${a.name}` },
    };
  }
  if (content.kind === "release") {
    const r = data.releases.find((x) => x.id === content.releaseId);
    if (!r) return null;
    return {
      kind: "release" as const,
      label: r.title,
      info: { eyebrow: `Release · ${r.type.toUpperCase()}`, title: r.title, body: `Released ${r.releaseDate}` },
      link: { href: `/releases/${encodeURIComponent(r.id)}`, label: `Open release ${r.title}` },
    };
  }
  const c = data.campaigns.find((x) => x.id === content.campaignId);
  if (!c) return null;
  return {
    kind: "campaign" as const,
    label: c.title,
    info: { eyebrow: `Campaign · ${c.status}`, title: c.title, body: c.tagline ?? "" },
    link: { href: `/campaigns/${encodeURIComponent(c.slug)}`, label: `Open campaign ${c.title}` },
  };
}

export function resolveScene(input: unknown, assets: readonly Asset3D[], data: SpatialContent): ResolveResult {
  const checked = validateScene(input, assets);
  if (!checked.ok) return checked;
  const scene: Scene3D = checked.value;
  if (scene.artistId !== data.artist.id) return { ok: false, issues: [{ path: "artistId", message: "scene belongs to another artist" }] };
  // A release/campaign scene is only shown while its subject is public content of this artist.
  const subject = scene.subject;
  if (subject?.kind === "release" && !data.releases.some((r) => r.id === subject.releaseId))
    return { ok: false, issues: [{ path: "subject", message: "the release is not public" }] };
  if (subject?.kind === "campaign" && !data.campaigns.some((c) => c.id === subject.campaignId))
    return { ok: false, issues: [{ path: "subject", message: "the campaign is not public" }] };

  const issues: ValidationIssue[] = [];
  const palette = data.artist.palette;
  const assetById = new Map(assets.map((a) => [a.assetId, a]));
  const interactionById = new Map(scene.interactions.map((x) => [x.interactionId, x]));

  const placements: ResolvedPlacement[] = [];
  const visibleIds = new Set<string>();
  const described = new Map<string, NonNullable<ReturnType<typeof describe>>>();
  scene.placements.forEach((p: Placement3D, i) => {
    if (!p.visible) return;
    const d = describe(p.content, data, p.label, assetById.get(p.assetId)!.name);
    if (!d) {
      issues.push({ path: `placements.${i}.content`, message: `content for "${p.placementId}" is not public; placement hidden` });
      return;
    }
    described.set(p.placementId, d);
    visibleIds.add(p.placementId);
  });

  for (const p of scene.placements) {
    const d = described.get(p.placementId);
    if (!d) continue;
    const asset = assetById.get(p.assetId)!;

    const { source, issue } = resolveSource(asset);
    if (issue) issues.push({ path: `assets.${asset.assetId}.source`, message: issue });

    const onSelect: ResolvedAction[] = [];
    const onActivate: ResolvedAction[] = [];
    for (const xid of p.interactionIds) {
      const x = interactionById.get(xid)!;
      let action: ResolvedAction | null = null;
      switch (x.action) {
        case "OPEN_RELEASE": {
          const r = data.releases.find((rr) => rr.id === x.target.releaseId);
          if (r) action = { action: "OPEN_RELEASE", href: `/releases/${encodeURIComponent(r.id)}`, label: `Open release ${r.title}` };
          break;
        }
        case "OPEN_CAMPAIGN": {
          const c = data.campaigns.find((cc) => cc.id === x.target.campaignId);
          if (c) action = { action: "OPEN_CAMPAIGN", href: `/campaigns/${encodeURIComponent(c.slug)}`, label: `Open campaign ${c.title}` };
          break;
        }
        case "FOCUS_OBJECT":
        case "SHOW_INFORMATION":
          if (visibleIds.has(x.target.placementId)) action = { action: x.action, placementId: x.target.placementId };
          break;
        case "PLAY_ANIMATION":
          if (visibleIds.has(x.target.placementId))
            action = { action: "PLAY_ANIMATION", placementId: x.target.placementId, animation: x.parameters.animation, durationMs: x.parameters.durationMs };
          break;
        case "RESET_CAMERA":
          action = { action: "RESET_CAMERA" };
          break;
      }
      if (!action) {
        issues.push({ path: `interactions.${xid}`, message: `interaction "${xid}" target is unavailable; dropped` });
        continue;
      }
      (x.trigger === "select" ? onSelect : onActivate).push(action);
    }

    placements.push({
      placementId: p.placementId,
      assetId: asset.assetId,
      assetVersion: asset.version,
      assetName: asset.name,
      source,
      material: resolveMaterial(effectiveMaterial(asset.material, p.materialOverride), palette),
      materialOverride: p.materialOverride ? (Object.keys(p.materialOverride) as MaterialOverrideKey[]).filter((k) => p.materialOverride![k] !== undefined) : [],
      radius: asset.bounds.radius * p.scale,
      position: vec(p.position),
      rotation: vec(p.rotation),
      scale: p.scale,
      kind: d.kind,
      label: d.label,
      info: { ...d.info },
      link: d.link ? { ...d.link } : null,
      selectable: d.kind !== "object" || onSelect.length + onActivate.length > 0,
      idle: p.idle ? { ...p.idle } : null,
      onSelect,
      onActivate,
      audio: (p.audio ?? []).map((m) => ({ ...m })),
    });
  }

  return {
    ok: true,
    scene: {
      sceneId: scene.sceneId,
      sceneType: scene.sceneType,
      version: scene.version,
      artistId: scene.artistId,
      environment: {
        background: color(scene.environment.background, palette),
        fog: scene.environment.fog ? { ...scene.environment.fog } : null,
        floor: scene.environment.floor,
        reflections: scene.environment.reflections
          ? { intensity: scene.environment.reflections.intensity, tint: color(scene.environment.reflections.tint, palette) }
          : null,
      },
      camera: { ...scene.camera, position: vec(scene.camera.position), target: vec(scene.camera.target) },
      lighting: {
        ambient: scene.lighting.ambient,
        // WS-18: no light opts in → all lights follow the sound mapping (WS-15 behaviour).
        lights: (() => {
          const scoped = scene.lighting.lights.some((l) => l.audioReactive === true);
          return scene.lighting.lights.map((l) => ({
            kind: l.kind,
            position: vec(l.position),
            color: color(l.color, palette),
            intensity: l.intensity,
            audioReactive: scoped ? l.audioReactive === true : true,
          }));
        })(),
      },
      placements,
      audio: scene.audio ? { signal: scene.audio.signal, lighting: scene.audio.lighting ? { ...scene.audio.lighting } : null } : null,
      issues,
    },
  };
}

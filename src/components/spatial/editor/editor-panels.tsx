"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { ModalDialog } from "@/components/ui/modal-dialog";
import {
  ENVIRONMENT_PRESETS,
  PRIMITIVE_NAMES,
  PRIMITIVES,
  placementsUsingAsset,
  toDegrees,
  toRadians,
  type AudioMappingPatch,
  type InteractionDraft,
  type LibraryItem,
  type SpatialDocument,
} from "@/lib/spatial/editor/document";
import type { BuilderTargets } from "@/lib/spatial/editor/server";
import type { BrandPalette } from "@/lib/spatial/resolve";
import { effectiveMaterial } from "@/lib/spatial/resolve";
import { AUDIO_SIGNAL_INFO } from "@/lib/audio/signals";
import { ANIMATIONS, AUDIO_BANDS, AUDIO_SIGNALS, AUDIO_TARGET_LIMITS, INTERACTION_ACTIONS, type AudioBand, type AudioMapping, type AudioSignalId, type PlacementAudioTarget, type Asset3D, type Asset3DMaterial, type PlacementMaterialOverride, type ContentRef, type Interaction3D, type InteractionAction, type Placement3D, type Scene3D, type Scene3DLight } from "@/lib/spatial/types";
import { btnCls, ColorField, fieldCls, labelCls, NumberField, Vec3Fields } from "./editor-fields";

// ── Hierarchy ───────────────────────────────────────────────────

/**
 * Flat list (the scene contract has no parent/child transforms). A listbox: Tab in, arrows /
 * Home / End move the selection, the 3D gizmo follows. Hidden objects are marked.
 */
export function ObjectHierarchy({
  placements,
  selectedId,
  onSelect,
  disabled,
  subtitle,
}: {
  placements: Placement3D[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  disabled: boolean;
  /** What the object stands for (e.g. the bound release title), shown under its name. */
  subtitle: (p: Placement3D) => string | null;
}) {
  const listId = useId();
  const index = placements.findIndex((p) => p.placementId === selectedId);
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!placements.length) return;
    const go = (i: number) => {
      e.preventDefault();
      onSelect(placements[Math.max(0, Math.min(placements.length - 1, i))]!.placementId);
    };
    if (e.key === "ArrowDown") go(index < 0 ? 0 : index + 1);
    else if (e.key === "ArrowUp") go(index < 0 ? 0 : index - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(placements.length - 1);
  };
  return (
    <section aria-labelledby={`${listId}-h`} className="border border-[var(--color-border)] bg-[var(--color-bg-secondary)]">
      <h2 id={`${listId}-h`} className="border-b border-[var(--color-border)] px-3 py-2 text-xs font-mono font-semibold uppercase tracking-widest text-[var(--color-fg-muted)]">
        Objects <span className="font-normal">({placements.length})</span>
      </h2>
      {placements.length === 0 ? (
        <p className="px-3 py-4 text-sm text-[var(--color-fg-muted)]" data-testid="hierarchy-empty">
          No objects yet. Use <strong>Add object</strong> to place one.
        </p>
      ) : (
        <ul
          role="listbox"
          aria-label="Objects in the scene"
          tabIndex={disabled ? -1 : 0}
          aria-activedescendant={selectedId ? `${listId}-${selectedId}` : undefined}
          onKeyDown={onKey}
          data-testid="hierarchy"
          className="max-h-[50vh] overflow-y-auto py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-fg)]"
        >
          {placements.map((p) => {
            const selected = p.placementId === selectedId;
            return (
              <li
                key={p.placementId}
                id={`${listId}-${p.placementId}`}
                role="option"
                aria-selected={selected}
                onClick={() => !disabled && onSelect(p.placementId)}
                className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm ${selected ? "bg-[var(--color-fg)] text-[var(--color-bg)]" : "hover:bg-[var(--color-bg)]"}`}
              >
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${p.visible ? "bg-current" : "border border-current"}`} />
                <span className={`min-w-0 flex-1 ${p.visible ? "" : "opacity-60"}`}>
                  <span className="block truncate">{p.label}</span>
                  {subtitle(p) && <span className="block truncate text-xs opacity-70">{subtitle(p)}</span>}
                </span>
                {!p.visible && <span className="text-[10px] font-mono uppercase">hidden</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ── WS-15 sound response fields ─────────────────────────────────

const BAND_LABEL: Record<AudioBand, string> = { BASS: "Bass (20–250 Hz)", MID: "Mid (250–2,000 Hz)", TREBLE: "Treble (2–8 kHz)", RMS: "Loudness (RMS)" };

const RESPONSES: { target: PlacementAudioTarget; name: string; toggle: string; unit: string }[] = [
  { target: "OBJECT_SCALE", name: "Size", toggle: "Size follows the sound", unit: "× scale" },
  { target: "MATERIAL_EMISSIVE_INTENSITY", name: "Glow", toggle: "Glow follows the sound", unit: "glow" },
  { target: "OBJECT_ROTATION_OFFSET", name: "Turn", toggle: "Turn follows the sound", unit: "rad" },
];

/** Band, sensitivity, smoothing and output range of one mapping (labels are prefixed by `name`). */
function MappingFields({ name, mapping, disabled, onChange }: { name: string; mapping: AudioMapping; disabled: boolean; onChange: (p: AudioMappingPatch) => void }) {
  const bandId = useId();
  const limit = AUDIO_TARGET_LIMITS[mapping.targetProperty].max;
  return (
    <div className="flex flex-col gap-1.5 border-l-2 border-[var(--color-border)] pl-2" data-testid={`audio-fields-${mapping.targetProperty}`}>
      <label htmlFor={bandId} className={labelCls}>
        {name} sound band
      </label>
      <select id={bandId} className={fieldCls} value={mapping.sourceBand} disabled={disabled} onChange={(e) => onChange({ sourceBand: e.target.value as AudioBand })}>
        {AUDIO_BANDS.map((b) => (
          <option key={b} value={b}>
            {BAND_LABEL[b]}
          </option>
        ))}
      </select>
      <div className="grid grid-cols-2 gap-1.5">
        <NumberField label={`${name} sensitivity`} value={mapping.sensitivity} step={0.1} min={0} max={4} disabled={disabled} onCommit={(n) => onChange({ sensitivity: n })} />
        <NumberField label={`${name} smoothing`} value={mapping.smoothing} step={0.05} min={0} max={0.95} disabled={disabled} onCommit={(n) => onChange({ smoothing: n })} />
        <NumberField label={`${name} at rest`} value={mapping.minValue} step={0.05} min={0} max={limit} disabled={disabled} onCommit={(n) => onChange({ minValue: n })} />
        <NumberField label={`${name} at peak`} value={mapping.maxValue} step={0.05} min={0} max={limit} disabled={disabled} onCommit={(n) => onChange({ maxValue: n })} />
      </div>
    </div>
  );
}

/** Per-placement sound response: settings only — live levels never enter the document. */
function SoundResponseSection({
  placement,
  sceneHasSound,
  disabled,
  onChange,
  onClear,
}: {
  placement: Placement3D;
  sceneHasSound: boolean;
  disabled: boolean;
  onChange: (target: PlacementAudioTarget, patch: AudioMappingPatch | null) => void;
  onClear: () => void;
}) {
  return (
    <section aria-label="Responds to sound" className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-3" data-testid="audio-section">
      <p className="text-xs text-[var(--color-fg-muted)]">
        Sound moves only this object, and only while a fan plays the scene&apos;s sound.
        {!sceneHasSound && " This scene has no sound yet: choose a test signal under Scene → Sound to hear it in Preview."}
      </p>
      {RESPONSES.map((r) => {
        const m = placement.audio?.find((x) => x.targetProperty === r.target) ?? null;
        return (
          <div key={r.target} className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!m} disabled={disabled} onChange={(e) => onChange(r.target, e.target.checked ? {} : null)} data-testid={`audio-toggle-${r.target}`} />
              {r.toggle}
            </label>
            {m && <MappingFields name={r.name} mapping={m} disabled={disabled} onChange={(p) => onChange(r.target, p)} />}
          </div>
        );
      })}
      {placement.audio && (
        <button type="button" className={btnCls} disabled={disabled} onClick={onClear}>
          Reset sound response
        </button>
      )}
    </section>
  );
}

// ── Object inspector ────────────────────────────────────────────

export function ObjectInspector({
  doc,
  placement,
  palette,
  targets,
  disabled,
  on,
}: {
  doc: SpatialDocument;
  placement: Placement3D;
  palette: BrandPalette;
  targets: BuilderTargets;
  disabled: boolean;
  on: {
    rename: (label: string) => void;
    transform: (t: { position?: number[]; rotation?: number[]; scale?: number }) => void;
    resetTransform: () => void;
    visibility: (v: boolean) => void;
    content: (c: ContentRef | null) => void;
    material: (assetId: string, m: Partial<Asset3DMaterial>) => void;
    /** WS-14: per-placement look (null = reset to the asset default, {} = start an override). */
    override: (m: PlacementMaterialOverride | null) => void;
    /** WS-15: sound response per target ({} = switch on with defaults, null = off). */
    audio: (target: PlacementAudioTarget, patch: AudioMappingPatch | null) => void;
    clearAudio: () => void;
    duplicate: () => void;
    remove: () => void;
    focus: () => void;
  };
}) {
  const nameId = useId();
  const contentId = useId();
  const asset = doc.assets.find((a) => a.assetId === placement.assetId);
  const shared = asset ? placementsUsingAsset(doc, asset.assetId) : 0;
  const [name, setName] = useState(placement.label);
  const [prevLabel, setPrevLabel] = useState(placement.label);
  if (prevLabel !== placement.label) {
    setPrevLabel(placement.label);
    setName(placement.label);
  }
  const contentValue = !placement.content
    ? ""
    : placement.content.kind === "artist"
      ? "artist"
      : placement.content.kind === "release"
        ? `release:${placement.content.releaseId}`
        : `campaign:${placement.content.campaignId}`;

  return (
    <div className="flex flex-col gap-4" data-testid="object-inspector">
      <div>
        <label htmlFor={nameId} className={labelCls}>
          Name
        </label>
        <input
          id={nameId}
          className={fieldCls}
          value={name}
          maxLength={80}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== placement.label && on.rename(name)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (name !== placement.label) on.rename(name);
            }
          }}
        />
        <p className="mt-1 text-xs text-[var(--color-fg-muted)]">
          {asset ? `${asset.name} · ${asset.source.kind === "gltf" ? "trusted model" : asset.source.generator}` : "Missing asset"}
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={btnCls} disabled={disabled} onClick={on.duplicate}>
          Duplicate
        </button>
        <button type="button" className={btnCls} disabled={disabled} onClick={on.remove}>
          Delete
        </button>
        <button type="button" className={btnCls} onClick={on.focus}>
          Focus
        </button>
        <label className={`${btnCls} cursor-pointer`}>
          <input type="checkbox" className="h-4 w-4" checked={placement.visible} disabled={disabled} onChange={(e) => on.visibility(e.target.checked)} />
          Visible
        </label>
      </div>

      <section aria-label="Transform" className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-3">
        <Vec3Fields legend="Position" suffix="m" value={placement.position} disabled={disabled} testId="pos" onCommit={(v) => on.transform({ position: v })} />
        <Vec3Fields
          legend="Rotation"
          suffix="degrees"
          step={5}
          value={[toDegrees(placement.rotation[0]), toDegrees(placement.rotation[1]), toDegrees(placement.rotation[2])]}
          disabled={disabled}
          testId="rot"
          onCommit={(v) => on.transform({ rotation: v.map(toRadians) })}
        />
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <NumberField label="Scale" value={placement.scale} step={0.1} min={0.1} max={5} disabled={disabled} testId="scale" onCommit={(n) => on.transform({ scale: n })} />
          <button type="button" className={btnCls} disabled={disabled} onClick={on.resetTransform}>
            Reset transform
          </button>
        </div>
        <p className="text-xs text-[var(--color-fg-muted)]">Scale is uniform, 0.1 – 5. Positions stay within 12 m of the centre, height −1 to 8 m.</p>
      </section>

      <section aria-label="Links to content" className="border-t border-[var(--color-border)] pt-3">
        <label htmlFor={contentId} className={labelCls}>
          Stands for
        </label>
        <select
          id={contentId}
          className={fieldCls}
          disabled={disabled}
          value={contentValue}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) on.content(null);
            else if (v === "artist") on.content({ kind: "artist" });
            else if (v.startsWith("release:")) on.content({ kind: "release", releaseId: v.slice(8) });
            else on.content({ kind: "campaign", campaignId: v.slice(9) });
          }}
        >
          <option value="">Nothing (decorative or custom label)</option>
          <option value="artist">The artist</option>
          {targets.releases.map((r) => (
            <option key={r.id} value={`release:${r.id}`}>
              Release · {r.title}
              {r.public ? "" : " (not public)"}
            </option>
          ))}
          {targets.campaigns.map((c) => (
            <option key={c.id} value={`campaign:${c.id}`}>
              Campaign · {c.title}
              {c.public ? "" : " (not public)"}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-[var(--color-fg-muted)]">Objects linked to content that isn&apos;t public are hidden from fans.</p>
      </section>

      {asset && (
        <section aria-label="Look of this object" className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-3" data-testid="override-section">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!placement.materialOverride}
              disabled={disabled}
              onChange={(e) => on.override(e.target.checked ? {} : null)}
              data-testid="override-toggle"
            />
            Give this object its own look
          </label>
          <p className="text-xs text-[var(--color-fg-muted)]">
            {placement.materialOverride
              ? "Only this object changes. The asset and its other placements keep the default."
              : `Uses the default look of ${asset.name}.`}
          </p>
          {placement.materialOverride &&
            (() => {
              const eff = effectiveMaterial(asset.material, placement.materialOverride);
              return (
                <>
                  <ColorField label="Own colour" value={eff.color} palette={palette} disabled={disabled} onCommit={(c) => on.override({ color: c })} />
                  <ColorField label="Own glow colour" value={eff.emissive ?? "#000000"} palette={palette} disabled={disabled} onCommit={(c) => on.override({ emissive: c })} />
                  <div className="grid grid-cols-3 gap-1.5">
                    <NumberField label="Own glow" testId="override-glow" value={eff.emissiveIntensity ?? 0} step={0.1} min={0} max={4} disabled={disabled} onCommit={(n) => on.override({ emissiveIntensity: n })} />
                    <NumberField label="Own metal" testId="override-metal" value={eff.metalness ?? 0.2} step={0.05} min={0} max={1} disabled={disabled} onCommit={(n) => on.override({ metalness: n })} />
                    <NumberField label="Own rough" testId="override-rough" value={eff.roughness ?? 0.6} step={0.05} min={0} max={1} disabled={disabled} onCommit={(n) => on.override({ roughness: n })} />
                  </div>
                  <button type="button" className={btnCls} disabled={disabled} onClick={() => on.override(null)}>
                    Reset to asset default
                  </button>
                </>
              );
            })()}
        </section>
      )}

      <SoundResponseSection placement={placement} sceneHasSound={!!doc.scene.audio} disabled={disabled} onChange={on.audio} onClear={on.clearAudio} />

      {asset && (
        <section aria-label="Material" className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-3">
          <p className="text-xs text-[var(--color-fg-muted)]">
            Material of <strong>{asset.name}</strong>
            {shared > 1 ? ` — shared by ${shared} objects in this scene` : ""}.
          </p>
          <ColorField label="Colour" value={asset.material.color} palette={palette} disabled={disabled} onCommit={(c) => on.material(asset.assetId, { color: c })} />
          <ColorField label="Glow colour" value={asset.material.emissive ?? "#000000"} palette={palette} disabled={disabled} onCommit={(c) => on.material(asset.assetId, { emissive: c })} />
          <div className="grid grid-cols-3 gap-1.5">
            <NumberField label="Glow" value={asset.material.emissiveIntensity ?? 0} step={0.1} min={0} max={4} disabled={disabled} onCommit={(n) => on.material(asset.assetId, { emissiveIntensity: n })} />
            <NumberField label="Metal" value={asset.material.metalness ?? 0.2} step={0.05} min={0} max={1} disabled={disabled} onCommit={(n) => on.material(asset.assetId, { metalness: n })} />
            <NumberField label="Rough" value={asset.material.roughness ?? 0.6} step={0.05} min={0} max={1} disabled={disabled} onCommit={(n) => on.material(asset.assetId, { roughness: n })} />
          </div>
        </section>
      )}
    </div>
  );
}

// ── Scene: environment, lights, camera ──────────────────────────

export function ScenePanel({
  scene,
  palette,
  disabled,
  on,
}: {
  scene: Scene3D;
  palette: BrandPalette;
  disabled: boolean;
  on: {
    preset: (id: string) => void;
    environment: (p: Partial<Scene3D["environment"]>) => void;
    ambient: (n: number) => void;
    light: (i: number, p: Partial<Scene3DLight>) => void;
    addLight: (k: Scene3DLight["kind"]) => void;
    removeLight: (i: number) => void;
    cameraSettings: (p: Partial<Scene3D["camera"]>) => void;
    view: (v: "perspective" | "front" | "top" | "side") => void;
    viewScene: () => void;
    saveStartingCamera: () => void;
    /** WS-15: scene sound (signal null = no sound; lighting null = lights stay still). */
    sound: (p: { signal?: AudioSignalId | null; lighting?: AudioMappingPatch | null }) => void;
  };
}) {
  const presetId = useId();
  const signalId = useId();
  const floorId = useId();
  const [preset, setPreset] = useState(ENVIRONMENT_PRESETS[0]!.id);
  const env = scene.environment;
  const cam = scene.camera;
  return (
    <div className="flex flex-col gap-5" data-testid="scene-panel">
      <section aria-labelledby={`${signalId}-h`} className="flex flex-col gap-3" data-testid="scene-sound">
        <h3 id={`${signalId}-h`} className="text-sm font-semibold">
          Sound
        </h3>
        <div>
          <label htmlFor={signalId} className={labelCls}>
            Test signal
          </label>
          <select
            id={signalId}
            className={fieldCls}
            value={scene.audio?.signal ?? ""}
            disabled={disabled}
            onChange={(e) => on.sound({ signal: e.target.value ? (e.target.value as AudioSignalId) : null })}
          >
            <option value="">No sound</option>
            {AUDIO_SIGNALS.map((id) => (
              <option key={id} value={id}>
                {AUDIO_SIGNAL_INFO[id].title} — {AUDIO_SIGNAL_INFO[id].description}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-[var(--color-fg-muted)]">Generated in the fan&apos;s browser. Fans start it themselves; it never plays on its own.</p>
        </div>
        {scene.audio && (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!scene.audio.lighting} disabled={disabled} onChange={(e) => on.sound({ lighting: e.target.checked ? {} : null })} data-testid="audio-toggle-LIGHT_INTENSITY" />
              Lights follow loudness
            </label>
            {scene.audio.lighting && <MappingFields name="Light" mapping={scene.audio.lighting} disabled={disabled} onChange={(p) => on.sound({ lighting: p })} />}
          </>
        )}
      </section>

      <section aria-labelledby={`${presetId}-env`} className="flex flex-col gap-3">
        <h3 id={`${presetId}-env`} className="text-sm font-semibold">
          Environment
        </h3>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <div>
            <label htmlFor={presetId} className={labelCls}>
              Preset
            </label>
            <select id={presetId} className={fieldCls} value={preset} disabled={disabled} onChange={(e) => setPreset(e.target.value)}>
              {ENVIRONMENT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <button type="button" className={btnCls} disabled={disabled} onClick={() => on.preset(preset)}>
            Apply preset
          </button>
        </div>
        <ColorField label="Background" value={env.background} palette={palette} disabled={disabled} onCommit={(c) => on.environment({ background: c })} />
        <div>
          <label htmlFor={floorId} className={labelCls}>
            Floor
          </label>
          <select id={floorId} className={fieldCls} value={env.floor} disabled={disabled} onChange={(e) => on.environment({ floor: e.target.value as "none" | "gallery" })}>
            <option value="gallery">Gallery floor</option>
            <option value="none">None</option>
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={env.fog !== null} disabled={disabled} onChange={(e) => on.environment({ fog: e.target.checked ? { near: 14, far: 34 } : null })} />
          Fog
        </label>
        {env.fog && (
          <div className="grid grid-cols-2 gap-1.5">
            <NumberField label="Fog starts" suffix="m" value={env.fog.near} step={1} min={0} disabled={disabled} onCommit={(n) => on.environment({ fog: { near: n, far: env.fog!.far } })} />
            <NumberField label="Fog full" suffix="m" value={env.fog.far} step={1} min={1} disabled={disabled} onCommit={(n) => on.environment({ fog: { near: env.fog!.near, far: n } })} />
          </div>
        )}
      </section>

      <section aria-labelledby={`${presetId}-light`} className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-4">
        <h3 id={`${presetId}-light`} className="text-sm font-semibold">
          Lighting
        </h3>
        <NumberField label="Ambient light" value={scene.lighting.ambient} step={0.05} min={0} max={5} disabled={disabled} testId="ambient" onCommit={on.ambient} />
        {scene.lighting.lights.map((l, i) => (
          <fieldset key={i} className="flex flex-col gap-2 border border-[var(--color-border)] p-2" data-testid={`light-${i}`}>
            <legend className="px-1 text-xs font-semibold capitalize">
              {l.kind} light {i + 1}
            </legend>
            <ColorField label={`Light ${i + 1} colour`} value={l.color} palette={palette} disabled={disabled} onCommit={(c) => on.light(i, { color: c })} />
            <NumberField label={`Light ${i + 1} intensity`} value={l.intensity} step={l.kind === "directional" ? 0.1 : 1} min={0} max={50} disabled={disabled} onCommit={(n) => on.light(i, { intensity: n })} />
            <Vec3Fields legend={`Light ${i + 1} position`} suffix="m" value={l.position} disabled={disabled} onCommit={(v) => on.light(i, { position: v })} />
            <button type="button" className={`${btnCls} self-start`} disabled={disabled} onClick={() => on.removeLight(i)}>
              Remove light {i + 1}
            </button>
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-1.5">
          {(["directional", "point", "spot"] as const).map((k) => (
            <button key={k} type="button" className={btnCls} disabled={disabled || scene.lighting.lights.length >= 6} onClick={() => on.addLight(k)}>
              + {k} light
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby={`${presetId}-cam`} className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-4">
        <h3 id={`${presetId}-cam`} className="text-sm font-semibold">
          Camera
        </h3>
        <div role="group" aria-label="Editor view" className="flex flex-wrap gap-1.5">
          {(["perspective", "front", "top", "side"] as const).map((v) => (
            <button key={v} type="button" className={`${btnCls} capitalize`} onClick={() => on.view(v)}>
              {v}
            </button>
          ))}
          <button type="button" className={btnCls} onClick={on.viewScene}>
            Fan&apos;s view
          </button>
        </div>
        <p className="text-xs text-[var(--color-fg-muted)]">
          Moving the editor view never changes what fans see. Fans start at{" "}
          <span data-testid="starting-camera">
            ({cam.position.join(", ")}) looking at ({cam.target.join(", ")})
          </span>
          .
        </p>
        <button type="button" className={`${btnCls} self-start`} disabled={disabled} onClick={on.saveStartingCamera}>
          Use current view as fans&apos; starting camera
        </button>
        <div className="grid grid-cols-2 gap-1.5">
          <NumberField label="Field of view" suffix="°" value={cam.fov} step={1} min={20} max={90} disabled={disabled} onCommit={(n) => on.cameraSettings({ fov: n })} />
          <NumberField label="Max tilt" suffix="°" value={toDegrees(cam.maxPolarAngle)} step={1} min={6} max={180} disabled={disabled} onCommit={(n) => on.cameraSettings({ maxPolarAngle: toRadians(n) })} />
          <NumberField label="Closest zoom" suffix="m" value={cam.minDistance} step={0.5} disabled={disabled} onCommit={(n) => on.cameraSettings({ minDistance: n })} />
          <NumberField label="Farthest zoom" suffix="m" value={cam.maxDistance} step={0.5} disabled={disabled} onCommit={(n) => on.cameraSettings({ maxDistance: n })} />
          <NumberField label="Pan range" suffix="m" value={cam.panRadius} step={0.5} min={0} disabled={disabled} onCommit={(n) => on.cameraSettings({ panRadius: n })} />
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" className="h-4 w-4" checked={cam.enablePan} disabled={disabled} onChange={(e) => on.cameraSettings({ enablePan: e.target.checked })} />
            Fans can pan
          </label>
        </div>
      </section>
    </div>
  );
}

// ── Interactions ────────────────────────────────────────────────

const ACTION_LABEL: Record<InteractionAction, string> = {
  OPEN_RELEASE: "Open a release",
  OPEN_CAMPAIGN: "Open a campaign",
  FOCUS_OBJECT: "Move the camera to an object",
  PLAY_ANIMATION: "Play an animation",
  RESET_CAMERA: "Reset the camera",
  SHOW_INFORMATION: "Show an object's information",
};
const TRIGGER_LABEL = { select: "First tap / click", activate: "Second tap / click" } as const;

export function contentSubtitle(p: Placement3D, targets: BuilderTargets): string | null {
  if (!p.content) return null;
  if (p.content.kind === "artist") return "The artist";
  if (p.content.kind === "release") {
    const id = p.content.releaseId;
    return `Release · ${targets.releases.find((r) => r.id === id)?.title ?? "unknown"}`;
  }
  const id = p.content.campaignId;
  return `Campaign · ${targets.campaigns.find((c) => c.id === id)?.title ?? "unknown"}`;
}

export function describeInteraction(x: Interaction3D, doc: SpatialDocument, targets: BuilderTargets): string {
  const placement = (id: string) => doc.scene.placements.find((p) => p.placementId === id)?.label ?? "missing object";
  const what = (() => {
    switch (x.action) {
      case "OPEN_RELEASE":
        return `open release “${targets.releases.find((r) => r.id === x.target.releaseId)?.title ?? x.target.releaseId}”`;
      case "OPEN_CAMPAIGN":
        return `open campaign “${targets.campaigns.find((c) => c.id === x.target.campaignId)?.title ?? x.target.campaignId}”`;
      case "FOCUS_OBJECT":
        return `focus “${placement(x.target.placementId)}”`;
      case "PLAY_ANIMATION":
        return `${x.parameters.animation} “${placement(x.target.placementId)}” for ${x.parameters.durationMs} ms`;
      case "RESET_CAMERA":
        return "reset the camera";
      case "SHOW_INFORMATION":
        return `show info of “${placement(x.target.placementId)}”`;
    }
  })();
  return `${TRIGGER_LABEL[x.trigger]}: ${what}`;
}

export function InteractionsPanel({
  doc,
  placement,
  targets,
  disabled,
  onAdd,
  onRemove,
  error,
}: {
  doc: SpatialDocument;
  placement: Placement3D;
  targets: BuilderTargets;
  disabled: boolean;
  onAdd: (d: InteractionDraft) => void;
  onRemove: (interactionId: string) => void;
  error: string | null;
}) {
  const ids = { trigger: useId(), action: useId(), target: useId(), anim: useId() };
  const [trigger, setTrigger] = useState<"select" | "activate">("select");
  const [action, setAction] = useState<InteractionAction>("SHOW_INFORMATION");
  const [target, setTarget] = useState("");
  const [animation, setAnimation] = useState<(typeof ANIMATIONS)[number]>("spin");
  const [duration, setDuration] = useState(900);
  const mine = placement.interactionIds.map((id) => doc.scene.interactions.find((x) => x.interactionId === id)).filter((x): x is Interaction3D => !!x);
  const needs = action === "OPEN_RELEASE" ? "release" : action === "OPEN_CAMPAIGN" ? "campaign" : action === "RESET_CAMERA" ? null : "placement";
  const options =
    needs === "release"
      ? targets.releases.map((r) => ({ id: r.id, label: `${r.title}${r.public ? "" : " (not public)"}` }))
      : needs === "campaign"
        ? targets.campaigns.map((c) => ({ id: c.id, label: `${c.title}${c.public ? "" : " (not public)"}` }))
        : doc.scene.placements.map((p) => ({ id: p.placementId, label: p.placementId === placement.placementId ? `${p.label} (this object)` : p.label }));
  const chosen = options.some((o) => o.id === target) ? target : needs === "placement" ? placement.placementId : options[0]?.id ?? "";

  const build = (): InteractionDraft | null => {
    switch (action) {
      case "OPEN_RELEASE":
        return chosen ? { trigger, action, target: { releaseId: chosen } } : null;
      case "OPEN_CAMPAIGN":
        return chosen ? { trigger, action, target: { campaignId: chosen } } : null;
      case "RESET_CAMERA":
        return { trigger, action };
      case "PLAY_ANIMATION":
        return { trigger, action, target: { placementId: chosen }, parameters: { animation, durationMs: Math.round(duration) } };
      default:
        return { trigger, action, target: { placementId: chosen } };
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="interactions-panel">
      <div>
        <h3 className="text-sm font-semibold">When a fan taps “{placement.label}”</h3>
        {mine.length === 0 ? (
          <p className="mt-1 text-sm text-[var(--color-fg-muted)]">Nothing happens yet{placement.content ? "" : " — it is decorative"}.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5" data-testid="interaction-list">
            {mine.map((x) => (
              <li key={x.interactionId} className="flex items-start gap-2 border border-[var(--color-border)] px-2 py-1.5 text-sm">
                <span className="min-w-0 flex-1">{describeInteraction(x, doc, targets)}</span>
                <button type="button" className={`${btnCls} h-7`} disabled={disabled} onClick={() => onRemove(x.interactionId)} aria-label={`Remove: ${describeInteraction(x, doc, targets)}`}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <fieldset className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-3" disabled={disabled}>
        <legend className="text-sm font-semibold">Add an interaction</legend>
        <div>
          <label htmlFor={ids.trigger} className={labelCls}>
            Trigger
          </label>
          <select id={ids.trigger} className={fieldCls} value={trigger} onChange={(e) => setTrigger(e.target.value as "select" | "activate")}>
            <option value="select">{TRIGGER_LABEL.select}</option>
            <option value="activate">{TRIGGER_LABEL.activate}</option>
          </select>
        </div>
        <div>
          <label htmlFor={ids.action} className={labelCls}>
            Action
          </label>
          <select id={ids.action} className={fieldCls} value={action} onChange={(e) => setAction(e.target.value as InteractionAction)}>
            {INTERACTION_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABEL[a]}
              </option>
            ))}
          </select>
        </div>
        {needs && (
          <div>
            <label htmlFor={ids.target} className={labelCls}>
              Target
            </label>
            <select id={ids.target} className={fieldCls} value={chosen} onChange={(e) => setTarget(e.target.value)}>
              {options.length === 0 && <option value="">No {needs}s available</option>}
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {action === "PLAY_ANIMATION" && (
          <div className="grid grid-cols-2 gap-1.5">
            <div>
              <label htmlFor={ids.anim} className={labelCls}>
                Animation
              </label>
              <select id={ids.anim} className={fieldCls} value={animation} onChange={(e) => setAnimation(e.target.value as (typeof ANIMATIONS)[number])}>
                {ANIMATIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <NumberField label="Duration" suffix="ms" value={duration} step={100} min={100} max={10000} onCommit={(n) => setDuration(Math.min(10000, Math.max(100, n)))} />
          </div>
        )}
        <button
          type="button"
          className={`${btnCls} self-start`}
          onClick={() => {
            const d = build();
            if (d) onAdd(d);
          }}
        >
          Add interaction
        </button>
        {error && (
          <p className="text-sm text-[var(--color-error,#c0392b)]" data-testid="interaction-error">
            {error}
          </p>
        )}
        <p className="text-xs text-[var(--color-fg-muted)]">Only these six actions exist. No scripts or web addresses can be attached.</p>
      </fieldset>
    </div>
  );
}

// ── Library dialog ──────────────────────────────────────────────

export function LibraryDialog({ library, onPick, onClose }: { library: Asset3D[]; onPick: (item: LibraryItem) => void; onClose: () => void }) {
  const titleId = useId();
  const descId = useId();
  const tile = "flex min-h-16 flex-col items-start justify-center border border-[var(--color-border-strong)] px-3 py-2 text-left text-sm hover:border-[var(--color-fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-fg)]";
  return (
    <ModalDialog onClose={onClose} labelledBy={titleId} describedBy={descId} className="w-[min(92vw,560px)] border border-[var(--color-border-strong)] bg-[var(--color-bg)] p-5 text-[var(--color-fg)]">
      <h2 id={titleId} className="text-lg font-semibold">
        Add an object
      </h2>
      <p id={descId} className="mt-1 text-sm text-[var(--color-fg-muted)]">
        Shapes get your brand colour. Your existing 3D assets can be placed as many times as you like.
      </p>
      <h3 className="mt-4 text-xs font-mono uppercase tracking-widest text-[var(--color-fg-muted)]">Shapes</h3>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {PRIMITIVES.map((g) => (
          <button key={g} type="button" className={tile} onClick={() => onPick({ kind: "primitive", generator: g })}>
            {PRIMITIVE_NAMES[g]}
          </button>
        ))}
      </div>
      <h3 className="mt-4 text-xs font-mono uppercase tracking-widest text-[var(--color-fg-muted)]">Your assets</h3>
      {library.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--color-fg-muted)]">No assets yet.</p>
      ) : (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {library.map((a) => (
            <button key={a.assetId} type="button" className={tile} onClick={() => onPick({ kind: "asset", asset: a })}>
              <span className="font-medium">{a.name}</span>
              <span className="text-xs text-[var(--color-fg-muted)]">{a.source.kind === "gltf" ? "Trusted model" : a.assetType}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mt-5 flex justify-end">
        <button type="button" className={btnCls} onClick={onClose}>
          Cancel
        </button>
      </div>
    </ModalDialog>
  );
}

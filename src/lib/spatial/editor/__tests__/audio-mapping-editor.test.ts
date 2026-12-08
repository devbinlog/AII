// WS-15 builder: audio mapping settings in the WS-13 document — pure ops, clamping, refusals,
// undo/redo, save/restore, preview resolution; live audio levels never enter the document.
import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { historyReducer, initHistory, type HistoryState } from "@/lib/stage/history";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_SCENE_FIXTURES, SPATIAL_SCENE_SOUND_VERSIONS } from "../../fixtures";
import { createMemoryDraftStore, type SpatialDraft } from "../../repository";
import { resolveScene, toSpatialContent } from "../../resolve";
import { createAudioReactor } from "../../audio-runtime";
import {
  canonicalJson,
  clearPlacementAudio,
  DEFAULT_AUDIO_MAPPINGS,
  documentFromPublished,
  duplicatePlacement,
  serializeDocument,
  setMaterialOverride,
  setPlacementAudio,
  setSceneAudio,
  validateDocument,
  type SpatialDocument,
} from "../document";

const ARTIST = MOCK_IDS.ARTIST_FREEFALLERS;
const artist = MOCK_ARTISTS.find((a) => a.id === ARTIST)!;
const content = toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);

function freeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as Record<string, unknown>)) freeze(x);
  }
  return v;
}
function docFrom(sceneId: string, list = SPATIAL_SCENE_FIXTURES): SpatialDocument {
  const scene = list.find((s) => s.sceneId === sceneId)!;
  const used = new Set(scene.placements.map((p) => p.assetId));
  return freeze(documentFromPublished({ scene: structuredClone(scene), assets: structuredClone(SPATIAL_ASSET_FIXTURES.filter((a) => used.has(a.assetId))) }));
}
const space = () => docFrom(SPATIAL_IDS.SCENE_SPACE);
const R1 = "plc_space_release_1";
const R2 = "plc_space_release_2";
const p = (d: SpatialDocument, id: string) => d.scene.placements.find((x) => x.placementId === id)!;

describe("placement audio mapping operations", () => {
  it("switching a target on adds the default mapping to that placement only", () => {
    const doc = space();
    const e = setPlacementAudio(doc, R1, "OBJECT_SCALE", {});
    expect(e.error).toBeNull();
    expect(p(e.doc, R1).audio).toEqual([DEFAULT_AUDIO_MAPPINGS.OBJECT_SCALE]);
    expect(p(e.doc, R2)).toBe(p(doc, R2)); // same asset, untouched
    expect(e.doc.assets).toBe(doc.assets);
    expect(p(doc, R1).audio).toBeUndefined(); // input not mutated (frozen)
  });

  it("patches clamp into range and keep min ≤ max; mappings stay ordered by target", () => {
    let d = setPlacementAudio(space(), R1, "OBJECT_ROTATION_OFFSET", {}).doc;
    d = setPlacementAudio(d, R1, "OBJECT_SCALE", { sourceBand: "MID", sensitivity: 9, smoothing: 2, maxValue: 3 }).doc;
    const [scale, rot] = p(d, R1).audio!;
    expect(scale!.targetProperty).toBe("OBJECT_SCALE");
    expect(rot!.targetProperty).toBe("OBJECT_ROTATION_OFFSET");
    expect(scale).toMatchObject({ sourceBand: "MID", sensitivity: 4, smoothing: 0.95, maxValue: 0.5 });
    d = setPlacementAudio(d, R1, "OBJECT_SCALE", { minValue: 0.45 }).doc;
    d = setPlacementAudio(d, R1, "OBJECT_SCALE", { maxValue: 0.1 }).doc;
    expect(p(d, R1).audio![0]).toMatchObject({ minValue: 0.1, maxValue: 0.1 });
  });

  it("refuses unknown keys, bands, targets and non-finite numbers — returning the same document", () => {
    const doc = setPlacementAudio(space(), R1, "OBJECT_SCALE", {}).doc;
    const cases = [
      setPlacementAudio(doc, R1, "OBJECT_SCALE", { expression: "bass*2" } as never),
      setPlacementAudio(doc, R1, "OBJECT_SCALE", { targetProperty: "LIGHT_INTENSITY" } as never),
      setPlacementAudio(doc, R1, "OBJECT_SCALE", { sourceBand: "BPM" as never }),
      setPlacementAudio(doc, R1, "OBJECT_SCALE", { sensitivity: NaN }),
      setPlacementAudio(doc, R1, "OBJECT_SCALE", { maxValue: Infinity }),
      setPlacementAudio(doc, R1, "LIGHT_INTENSITY" as never, {}),
      setPlacementAudio(doc, "plc_missing", "OBJECT_SCALE", {}),
    ];
    for (const e of cases) {
      expect(e.error).not.toBeNull();
      expect(e.doc).toBe(doc);
    }
  });

  it("no-op edits return the same reference (no history step)", () => {
    const doc = setPlacementAudio(space(), R1, "OBJECT_SCALE", {}).doc;
    expect(setPlacementAudio(doc, R1, "OBJECT_SCALE", { sensitivity: DEFAULT_AUDIO_MAPPINGS.OBJECT_SCALE.sensitivity }).doc).toBe(doc);
    expect(setPlacementAudio(doc, R1, "OBJECT_ROTATION_OFFSET", null).doc).toBe(doc);
    expect(clearPlacementAudio(space(), R1).error).toBeNull();
  });

  it("turning the last mapping off (or Reset) removes the field: the placement is v1 again", () => {
    const doc = space();
    let d = setPlacementAudio(doc, R1, "OBJECT_SCALE", {}).doc;
    d = setPlacementAudio(d, R1, "OBJECT_SCALE", null).doc;
    expect("audio" in p(d, R1)).toBe(false);
    expect(canonicalJson(serializeDocument(d))).toBe(canonicalJson(serializeDocument(doc)));
    d = setPlacementAudio(setPlacementAudio(doc, R1, "OBJECT_SCALE", {}).doc, R1, "MATERIAL_EMISSIVE_INTENSITY", {}).doc;
    expect("audio" in p(clearPlacementAudio(d, R1).doc, R1)).toBe(false);
  });

  it("works alongside a WS-14 material override without changing it", () => {
    let d = setMaterialOverride(space(), R1, { color: "#00ff88", emissiveIntensity: 1 }).doc;
    const override = p(d, R1).materialOverride;
    d = setPlacementAudio(d, R1, "MATERIAL_EMISSIVE_INTENSITY", { maxValue: 1.5 }).doc;
    expect(p(d, R1).materialOverride).toBe(override);
    d = clearPlacementAudio(d, R1).doc;
    expect(p(d, R1).materialOverride).toEqual({ color: "#00ff88", emissiveIntensity: 1 });
  });

  it("duplicate copies the mapping, and the copies are then independent", () => {
    const d = setPlacementAudio(space(), R1, "OBJECT_SCALE", {}).doc;
    const dup = duplicatePlacement(d, R1);
    const copyId = dup.id!;
    expect(p(dup.doc, copyId).audio).toEqual(p(d, R1).audio);
    expect(p(dup.doc, copyId).audio).not.toBe(p(d, R1).audio);
    const changed = setPlacementAudio(dup.doc, copyId, "OBJECT_SCALE", { sensitivity: 3 }).doc;
    expect(p(changed, R1).audio![0]!.sensitivity).toBe(DEFAULT_AUDIO_MAPPINGS.OBJECT_SCALE.sensitivity);
  });
});

describe("scene sound operations", () => {
  it("sets a signal, adds/changes/removes lighting, removes sound entirely", () => {
    const doc = space();
    expect(setSceneAudio(doc, { lighting: {} }).error).not.toBeNull(); // needs a signal first
    let d = setSceneAudio(doc, { signal: "shimmer" }).doc;
    expect(d.scene.audio).toEqual({ signal: "shimmer" });
    d = setSceneAudio(d, { lighting: {} }).doc;
    expect(d.scene.audio!.lighting).toEqual(DEFAULT_AUDIO_MAPPINGS.LIGHT_INTENSITY);
    d = setSceneAudio(d, { lighting: { maxValue: 9 } }).doc;
    expect(d.scene.audio!.lighting!.maxValue).toBe(1.5);
    expect(setSceneAudio(d, { signal: "https://example.com/x.mp3" as never }).doc).toBe(d);
    expect(setSceneAudio(d, { signal: "shimmer" }).doc).toBe(d);
    d = setSceneAudio(d, { lighting: null }).doc;
    expect(d.scene.audio).toEqual({ signal: "shimmer" });
    d = setSceneAudio(d, { signal: null }).doc;
    expect("audio" in d.scene).toBe(false);
  });
});

describe("history, save/restore and preview", () => {
  it("each setting change is one undo step; undo/redo restore exact documents", () => {
    const doc = space();
    let h: HistoryState<SpatialDocument> = initHistory(doc);
    const saved = canonicalJson(serializeDocument(doc));
    h = historyReducer(h, { type: "set", value: setPlacementAudio(h.present, R1, "OBJECT_SCALE", {}).doc });
    h = historyReducer(h, { type: "set", value: setPlacementAudio(h.present, R1, "OBJECT_SCALE", { sensitivity: 3 }).doc });
    h = historyReducer(h, { type: "set", value: setSceneAudio(h.present, { signal: "pulse" }).doc });
    const latest = canonicalJson(serializeDocument(h.present));
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "undo" });
    expect(p(h.present, R1).audio![0]!.sensitivity).toBe(DEFAULT_AUDIO_MAPPINGS.OBJECT_SCALE.sensitivity);
    h = historyReducer(h, { type: "undo" });
    expect(canonicalJson(serializeDocument(h.present))).toBe(saved);
    for (let i = 0; i < 3; i++) h = historyReducer(h, { type: "redo" });
    expect(canonicalJson(serializeDocument(h.present))).toBe(latest);
  });

  it("running the audio reactor on a preview never changes the document (no runtime values saved)", () => {
    let d = setSceneAudio(space(), { signal: "pulse", lighting: {} }).doc;
    d = setPlacementAudio(d, R1, "OBJECT_ROTATION_OFFSET", {}).doc;
    const before = canonicalJson(serializeDocument(d));
    const r = resolveScene(serializeDocument(d).scene, serializeDocument(d).assets, content);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const reactor = createAudioReactor({ placements: r.scene.placements, lighting: r.scene.audio!.lighting });
    for (let i = 0; i < 60; i++) reactor.step({ bass: 1, mid: 1, treble: 1, rms: 1, peak: 1, isActive: true }, 1 / 60, { reducedMotion: false, intensity: 1 });
    expect(reactor.snapshot().effects[R1]!.rotation).toBeGreaterThan(0);
    expect(canonicalJson(serializeDocument(d))).toBe(before);
    expect(before).not.toMatch(/"(bass|treble|rms|peak|isActive)"/);
  });

  it("saves through the validator and restores the same mappings (draft store round trip)", async () => {
    let d = setSceneAudio(space(), { signal: "spectrum", lighting: { sensitivity: 2 } }).doc;
    d = setPlacementAudio(d, R1, "MATERIAL_EMISSIVE_INTENSITY", { sourceBand: "RMS", maxValue: 1.1 }).doc;
    const body = serializeDocument(d);
    const checked = validateDocument(JSON.parse(JSON.stringify(body)), ARTIST);
    expect(checked.ok).toBe(true);
    const store = createMemoryDraftStore(new Map<string, SpatialDraft>(), SPATIAL_ASSET_FIXTURES);
    const saved = await store.saveDraft({ artistId: ARTIST, sceneType: "immersive", scene: body.scene, assets: body.assets, baseRevision: null, updatedBy: "test", basedOnVersion: 2 });
    expect(saved.ok).toBe(true);
    const back = await store.getDraft(ARTIST, "immersive");
    expect(canonicalJson(back!.scene)).toBe(canonicalJson(body.scene));
    expect(back!.scene.audio!.lighting!.sensitivity).toBe(2);
  });

  it("the validator rejects tampered mapping data in a saved draft", () => {
    const body = serializeDocument(setPlacementAudio(space(), R1, "OBJECT_SCALE", {}).doc);
    const tampered = JSON.parse(JSON.stringify(body));
    tampered.scene.placements.find((x: { placementId: string }) => x.placementId === R1).audio[0].maxValue = 50;
    expect(validateDocument(tampered, ARTIST).ok).toBe(false);
    const script = JSON.parse(JSON.stringify(body));
    script.scene.placements.find((x: { placementId: string }) => x.placementId === R1).audio[0].onBeat = "alert(1)";
    expect(validateDocument(script, ARTIST).ok).toBe(false);
  });

  it("the builder opens the published v2 space with its sound settings intact", () => {
    const d = docFrom(SPATIAL_IDS.SCENE_SPACE, SPATIAL_SCENE_SOUND_VERSIONS);
    expect(d.scene.version).toBe(3);
    expect(d.scene.audio!.signal).toBe("spectrum");
    expect(validateDocument(serializeDocument(d), ARTIST).ok).toBe(true);
  });
});

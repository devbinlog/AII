import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { historyReducer, initHistory, HISTORY_LIMIT, type HistoryState } from "@/lib/stage/history";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_SCENE_FIXTURES } from "../../fixtures";
import { createMemoryDraftStore, type SpatialDraft } from "../../repository";
import { resolveScene, toSpatialContent } from "../../resolve";
import {
  addInteraction,
  addLight,
  addPlacement,
  applyEnvironmentPreset,
  canonicalJson,
  createBlankDocument,
  documentFromPublished,
  duplicatePlacement,
  EDITOR_LIMITS,
  newId,
  normalizeAngle,
  removeInteraction,
  removeLight,
  removePlacement,
  renamePlacement,
  resetTransform,
  serializeDocument,
  setAmbient,
  setAssetMaterial,
  setCameraSettings,
  setContent,
  setEnvironment,
  setLight,
  setStartingCamera,
  setTransform,
  setVisibility,
  updateInteraction,
  validateDocument,
  type SpatialDocument,
} from "../document";

const ARTIST = MOCK_IDS.ARTIST_FREEFALLERS;
const artist = MOCK_ARTISTS.find((a) => a.id === ARTIST)!;
const content = () => toSpatialContent(artist, MOCK_RELEASES, MOCK_CAMPAIGNS);

/** Deterministic ids: a counter-driven "random" source. */
function seq(seed = 1) {
  let n = seed;
  return () => {
    n = (n * 9301 + 49297) % 233280;
    return n / 233280;
  };
}

const published = () => {
  const scene = SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
  const used = new Set(scene.placements.map((p) => p.assetId));
  return structuredClone({ scene, assets: SPATIAL_ASSET_FIXTURES.filter((a) => used.has(a.assetId)) });
};
const fromPublished = () => documentFromPublished(published());
const blank = () => createBlankDocument(ARTIST, "immersive", seq());
const deepFreeze = <T,>(v: T): T => {
  if (v && typeof v === "object") {
    Object.freeze(v);
    Object.values(v).forEach(deepFreeze);
  }
  return v;
};
const valid = (doc: SpatialDocument) => validateDocument(serializeDocument(doc), ARTIST);

describe("scene creation", () => {
  it("a blank document is a valid, empty WS-12 scene", () => {
    const doc = blank();
    expect(doc.scene.placements).toEqual([]);
    expect(doc.scene.sceneType).toBe("immersive");
    expect(valid(doc).ok).toBe(true);
  });
  it("a draft from the published scene copies it and takes the next version", () => {
    const pub = published();
    const doc = documentFromPublished(pub);
    expect(doc.scene.version).toBe(pub.scene.version + 1);
    expect(doc.scene.placements).toEqual(pub.scene.placements);
    expect(doc.scene).not.toBe(pub.scene);
    expect(valid(doc).ok).toBe(true);
  });
  it("ids match the schema pattern and avoid collisions", () => {
    const taken = new Set<string>();
    const r = () => 0; // always the same candidate first
    const a = newId("plc", taken, r);
    taken.add(a);
    expect(a).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    let calls = 0;
    const b = newId("plc", taken, () => (calls++ < 8 ? 0 : 0.5));
    expect(b).not.toBe(a);
  });
});

describe("asset placement", () => {
  it("adding a primitive creates an artist-owned procedural asset and a placement", () => {
    const e = addPlacement(blank(), { kind: "primitive", generator: "sphere" }, { random: seq(2) });
    expect(e.error).toBeNull();
    const p = e.doc.scene.placements[0]!;
    expect(p.placementId).toBe(e.id);
    const asset = e.doc.assets.find((a) => a.assetId === p.assetId)!;
    expect(asset.source).toEqual({ kind: "procedural", generator: "sphere" });
    expect(asset.artistId).toBe(ARTIST);
    expect(valid(e.doc).ok).toBe(true);
  });
  it("an existing library asset is reused by several placements (one asset record)", () => {
    const lib = SPATIAL_ASSET_FIXTURES.find((a) => a.assetId === SPATIAL_IDS.ASSET_IDENTITY)!;
    let doc = blank();
    doc = addPlacement(doc, { kind: "asset", asset: lib }, { random: seq(3) }).doc;
    doc = addPlacement(doc, { kind: "asset", asset: lib }, { random: seq(4) }).doc;
    expect(doc.scene.placements).toHaveLength(2);
    expect(doc.assets.filter((a) => a.assetId === lib.assetId)).toHaveLength(1);
    expect(doc.scene.placements[1]!.label).toBe(`${lib.name} 2`);
    expect(valid(doc).ok).toBe(true);
  });
  it("refuses another artist's asset and more than the placement limit", () => {
    const foreign = { ...SPATIAL_ASSET_FIXTURES[0]!, artistId: "art_other" };
    const doc = blank();
    expect(addPlacement(doc, { kind: "asset", asset: foreign }).error).toMatch(/another artist/);
    let full = doc;
    for (let i = 0; i < EDITOR_LIMITS.maxPlacements; i++) full = addPlacement(full, { kind: "primitive", generator: "box" }, { random: seq(10 + i) }).doc;
    expect(full.scene.placements).toHaveLength(EDITOR_LIMITS.maxPlacements);
    const over = addPlacement(full, { kind: "primitive", generator: "box" });
    expect(over.error).toMatch(/at most/);
    expect(over.doc).toBe(full);
  });
});

describe("transforms", () => {
  const withBox = () => addPlacement(blank(), { kind: "primitive", generator: "box" }, { random: seq(5) });
  it("updates position, rotation and scale; stores radians normalised to (-π, π]", () => {
    const { doc, id } = withBox();
    const e = setTransform(doc, id!, { position: [1, 2, 3], rotation: [Math.PI * 1.5, 0, -Math.PI * 3], scale: 2 });
    const p = e.doc.scene.placements[0]!;
    expect(p.position).toEqual([1, 2, 3]);
    expect(p.rotation[0]).toBeCloseTo(-Math.PI / 2, 3);
    expect(p.rotation[2]).toBeCloseTo(Math.PI, 3);
    expect(p.scale).toBe(2);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI, 3);
  });
  it("rejects NaN, Infinity, zero and negative scale; clamps out-of-range values", () => {
    const { doc, id } = withBox();
    expect(setTransform(doc, id!, { position: [NaN, 0, 0] }).doc).toBe(doc);
    expect(setTransform(doc, id!, { rotation: [0, Infinity, 0] }).error).toMatch(/finite/);
    expect(setTransform(doc, id!, { scale: 0 }).error).toMatch(/greater than zero/);
    expect(setTransform(doc, id!, { scale: -1 }).doc).toBe(doc);
    const p = setTransform(doc, id!, { position: [99, -50, 0], scale: 40 }).doc.scene.placements[0]!;
    expect(p.position).toEqual([EDITOR_LIMITS.position.max[0], EDITOR_LIMITS.position.min[1], 0]);
    expect(p.scale).toBe(EDITOR_LIMITS.scale.max);
    expect(setTransform(doc, id!, { scale: 0.001 }).doc.scene.placements[0]!.scale).toBe(EDITOR_LIMITS.scale.min);
  });
  it("an unchanged transform returns the same document (no history step)", () => {
    const { doc, id } = withBox();
    const p = doc.scene.placements[0]!;
    expect(setTransform(doc, id!, { position: [...p.position] }).doc).toBe(doc);
  });
  it("reset transform zeroes rotation and scale but keeps the position", () => {
    const { doc, id } = withBox();
    const moved = setTransform(doc, id!, { position: [2, 1, 2], rotation: [0.5, 0.5, 0.5], scale: 3 }).doc;
    const p = resetTransform(moved, id!).doc.scene.placements[0]!;
    expect(p).toMatchObject({ position: [2, 1, 2], rotation: [0, 0, 0], scale: 1 });
  });
});

describe("duplicate / remove / rename / visibility", () => {
  it("duplicate reuses the asset, offsets the copy and clones its own interactions with self-targets retargeted", () => {
    const doc = fromPublished();
    const src = doc.scene.placements.find((p) => p.placementId === "plc_space_release_1")!;
    const e = duplicatePlacement(doc, src.placementId, { random: seq(6) });
    const copy = e.doc.scene.placements.find((p) => p.placementId === e.id)!;
    expect(copy.assetId).toBe(src.assetId);
    expect(copy.position[0]).toBeCloseTo(src.position[0] + 0.8);
    expect(copy.interactionIds).toHaveLength(src.interactionIds.length);
    expect(copy.interactionIds.some((x) => src.interactionIds.includes(x))).toBe(false);
    const focus = e.doc.scene.interactions.find((x) => copy.interactionIds.includes(x.interactionId) && x.action === "FOCUS_OBJECT")!;
    expect("target" in focus && "placementId" in focus.target && focus.target.placementId).toBe(copy.placementId);
    expect(valid(e.doc).ok).toBe(true);
  });
  it("remove drops the placement, interactions that target it and unused interactions; references stay valid", () => {
    const doc = fromPublished();
    const e = removePlacement(doc, "plc_space_release_1");
    expect(e.doc.scene.placements.some((p) => p.placementId === "plc_space_release_1")).toBe(false);
    expect(e.doc.scene.interactions.some((x) => "target" in x && "placementId" in x.target && x.target.placementId === "plc_space_release_1")).toBe(false);
    expect(e.doc.scene.interactions.some((x) => x.interactionId === "int_rel1_open")).toBe(false);
    expect(valid(e.doc).ok).toBe(true);
    // The disc asset is still used by release 2; serialisation keeps it, and prunes nothing else wrongly.
    expect(serializeDocument(e.doc).assets.some((a) => a.assetId === SPATIAL_IDS.ASSET_RELEASE_DISC)).toBe(true);
  });
  it("remove of the last user of an asset prunes it from the saved payload", () => {
    const doc = fromPublished();
    const e = removePlacement(doc, "plc_space_prism");
    expect(e.doc.assets.some((a) => a.assetId === SPATIAL_IDS.ASSET_PRISM)).toBe(true); // undo can restore it
    expect(serializeDocument(e.doc).assets.some((a) => a.assetId === SPATIAL_IDS.ASSET_PRISM)).toBe(false);
  });
  it("rename trims, refuses empty and over-long names; visibility toggles", () => {
    const doc = fromPublished();
    expect(renamePlacement(doc, "plc_space_prism", "  Big prism ").doc.scene.placements.find((p) => p.placementId === "plc_space_prism")!.label).toBe("Big prism");
    expect(renamePlacement(doc, "plc_space_prism", "   ").error).toMatch(/empty/);
    expect(renamePlacement(doc, "plc_space_prism", "x".repeat(81)).doc).toBe(doc);
    const hidden = setVisibility(doc, "plc_space_prism", false).doc;
    expect(hidden.scene.placements.find((p) => p.placementId === "plc_space_prism")!.visible).toBe(false);
    expect(setVisibility(hidden, "plc_space_prism", false).doc).toBe(hidden);
  });
  it("content binding can be set and cleared", () => {
    const doc = fromPublished();
    const bound = setContent(doc, "plc_space_prism", { kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE }).doc;
    expect(bound.scene.placements.find((p) => p.placementId === "plc_space_prism")!.content).toEqual({ kind: "release", releaseId: MOCK_IDS.RELEASE_MOONWAVE });
    const cleared = setContent(bound, "plc_space_prism", null).doc;
    expect("content" in cleared.scene.placements.find((p) => p.placementId === "plc_space_prism")!).toBe(false);
  });
});

describe("no mutable state leakage", () => {
  it("operations never mutate a frozen input document", () => {
    const doc = deepFreeze(fromPublished());
    const id = doc.scene.placements[0]!.placementId;
    expect(() => {
      setTransform(doc, id, { position: [1, 1, 1], rotation: [1, 1, 1], scale: 2 });
      duplicatePlacement(doc, id, { random: seq(7) });
      removePlacement(doc, id);
      renamePlacement(doc, id, "x");
      setAssetMaterial(doc, doc.assets[0]!.assetId, { color: "#123456" });
      setEnvironment(doc, { background: "#000000" });
      setLight(doc, 0, { intensity: 3 });
      setCameraSettings(doc, { fov: 60 });
      addInteraction(doc, id, { trigger: "select", action: "RESET_CAMERA" }, { random: seq(8) });
      serializeDocument(doc);
    }).not.toThrow();
  });
  it("a placement unaffected by an edit keeps its identity (structural sharing)", () => {
    const doc = fromPublished();
    const [a, b] = doc.scene.placements;
    const next = setTransform(doc, a!.placementId, { position: [1, 1, 1] }).doc;
    expect(next.scene.placements[1]).toBe(b);
    expect(next.scene.placements[0]).not.toBe(a);
  });
});

describe("environment, lighting and scene camera", () => {
  it("material edits belong to the asset (all its placements change); invalid colours are refused", () => {
    const doc = fromPublished();
    const e = setAssetMaterial(doc, SPATIAL_IDS.ASSET_RELEASE_DISC, { color: "#00ff00", metalness: 7 });
    const asset = e.doc.assets.find((a) => a.assetId === SPATIAL_IDS.ASSET_RELEASE_DISC)!;
    expect(asset.material.color).toBe("#00ff00");
    expect(asset.material.metalness).toBe(1);
    expect(setAssetMaterial(doc, SPATIAL_IDS.ASSET_RELEASE_DISC, { color: "red" as never }).error).toMatch(/Colours/);
  });
  it("environment, ambient, lights and presets edit normal fields only", () => {
    let doc = blank();
    doc = setEnvironment(doc, { background: "#101010", floor: "none", fog: null }).doc;
    expect(doc.scene.environment).toEqual({ background: "#101010", fog: null, floor: "none" });
    expect(setEnvironment(doc, { fog: { near: 10, far: 5 } }).error).toMatch(/Fog/);
    doc = setAmbient(doc, 9).doc;
    expect(doc.scene.lighting.ambient).toBe(5);
    doc = setLight(doc, 0, { color: "brand:accent", intensity: 99 }).doc;
    expect(doc.scene.lighting.lights[0]).toMatchObject({ color: "brand:accent", intensity: 50 });
    const n = doc.scene.lighting.lights.length;
    doc = addLight(doc, "point").doc;
    expect(doc.scene.lighting.lights).toHaveLength(n + 1);
    doc = removeLight(doc, n).doc;
    expect(doc.scene.lighting.lights).toHaveLength(n);
    doc = applyEnvironmentPreset(doc, "daylight-studio").doc;
    expect(doc.scene.environment.background).toBe("#d9d6cf");
    expect(Object.keys(doc.scene.environment).sort()).toEqual(["background", "floor", "fog"]);
    expect(valid(doc).ok).toBe(true);
  });
  it("starting camera is set only explicitly and widens distance limits to fit", () => {
    const doc = blank();
    const far = setStartingCamera(doc, { position: [0, 2, 25], target: [0, 1, 0] }).doc;
    expect(far.scene.camera.position).toEqual([0, 2, 25]);
    expect(far.scene.camera.maxDistance).toBeGreaterThanOrEqual(25);
    expect(valid(far).ok).toBe(true);
    expect(setStartingCamera(doc, { position: [0, 0, 0], target: [0, 0, 0.1] }).error).toMatch(/too close/);
    expect(setCameraSettings(doc, { minDistance: 30 }).error).toMatch(/below maximum|outside/);
  });
});

describe("interactions", () => {
  it("adds each allowed action, validates targets and removes cleanly", () => {
    let doc = fromPublished();
    const id = "plc_space_prism";
    const drafts = [
      { trigger: "activate", action: "OPEN_RELEASE", target: { releaseId: MOCK_IDS.RELEASE_MOONWAVE } },
      { trigger: "activate", action: "OPEN_CAMPAIGN", target: { campaignId: MOCK_IDS.CAMPAIGN_MOONWAVE_FAN } },
      { trigger: "select", action: "FOCUS_OBJECT", target: { placementId: id } },
      { trigger: "select", action: "RESET_CAMERA" },
    ] as const;
    // The prism already has 2 interactions; the limit is 8.
    for (const d of drafts) {
      const e = addInteraction(doc, id, d, { random: seq(doc.scene.interactions.length + 20) });
      expect(e.error).toBeNull();
      doc = e.doc;
    }
    expect(valid(doc).ok).toBe(true);
    const p = doc.scene.placements.find((x) => x.placementId === id)!;
    expect(p.interactionIds).toHaveLength(6);
    const last = p.interactionIds.at(-1)!;
    doc = removeInteraction(doc, id, last).doc;
    expect(doc.scene.interactions.some((x) => x.interactionId === last)).toBe(false);
  });
  it("refuses unknown actions, script payloads, bad parameters and missing targets", () => {
    const doc = fromPublished();
    const id = "plc_space_prism";
    expect(addInteraction(doc, id, { trigger: "select", action: "RUN_SCRIPT" } as never).error).toMatch(/Invalid/);
    expect(addInteraction(doc, id, { trigger: "select", action: "RESET_CAMERA", script: "alert(1)" } as never).error).toMatch(/Invalid/);
    expect(addInteraction(doc, id, { trigger: "hover", action: "RESET_CAMERA" } as never).error).toMatch(/Invalid/);
    expect(
      addInteraction(doc, id, { trigger: "select", action: "PLAY_ANIMATION", target: { placementId: id }, parameters: { animation: "explode", durationMs: 500 } } as never).error
    ).toMatch(/Invalid/);
    expect(addInteraction(doc, id, { trigger: "select", action: "FOCUS_OBJECT", target: { placementId: "plc_nope" } }).error).toMatch(/doesn't exist/);
    expect(addInteraction(doc, "plc_nope", { trigger: "select", action: "RESET_CAMERA" }).error).toMatch(/Select/);
  });
  it("update keeps the id and re-validates", () => {
    const doc = fromPublished();
    const e = updateInteraction(doc, "int_prism_info", { trigger: "activate", action: "SHOW_INFORMATION", target: { placementId: "plc_space_prism" } });
    expect(e.doc.scene.interactions.find((x) => x.interactionId === "int_prism_info")!.trigger).toBe("activate");
    expect(updateInteraction(doc, "int_prism_info", { trigger: "select", action: "SHOW_INFORMATION", target: { placementId: "plc_gone" } }).doc).toBe(doc);
  });
});

describe("undo / redo with savepoints (history reducer reused from the Stage editor)", () => {
  type H = HistoryState<SpatialDocument>;
  const dirty = (h: H, saved: string) => canonicalJson(serializeDocument(h.present)) !== saved;
  const step = (h: H, doc: SpatialDocument): H => historyReducer(h, { type: "set", value: doc });
  const undo = (h: H) => historyReducer(h, { type: "undo" });
  const redo = (h: H) => historyReducer(h, { type: "redo" });

  it("Edit → Save → Edit → Undo returns to the saved state and is clean again", () => {
    let h = initHistory(fromPublished());
    h = step(h, setTransform(h.present, "plc_space_prism", { position: [0, 1, 0] }).doc);
    const saved = canonicalJson(serializeDocument(h.present)); // save
    expect(dirty(h, saved)).toBe(false);
    h = step(h, renamePlacement(h.present, "plc_space_prism", "Edited").doc);
    expect(dirty(h, saved)).toBe(true);
    h = undo(h);
    expect(dirty(h, saved)).toBe(false);
    h = undo(h); // before the save point: dirty again
    expect(dirty(h, saved)).toBe(true);
  });
  it("Add → Transform → Undo → Redo restores the exact transform with stable ids", () => {
    let h = initHistory(blank());
    const add = addPlacement(h.present, { kind: "primitive", generator: "torus" }, { random: seq(9) });
    h = step(h, add.doc);
    h = step(h, setTransform(h.present, add.id!, { position: [3, 2, 1] }).doc);
    const after = h.present;
    h = undo(h);
    expect(h.present.scene.placements[0]!.position).not.toEqual([3, 2, 1]);
    h = redo(h);
    expect(h.present).toBe(after);
    expect(h.present.scene.placements[0]!.placementId).toBe(add.id);
  });
  it("Delete → Undo and Duplicate → Undo restore the previous document", () => {
    const start = fromPublished();
    let h = initHistory(start);
    h = step(h, removePlacement(h.present, "plc_space_campaign").doc);
    h = undo(h);
    expect(h.present).toBe(start);
    h = step(h, duplicatePlacement(h.present, "plc_space_campaign", { random: seq(11) }).doc);
    expect(h.present.scene.placements).toHaveLength(start.scene.placements.length + 1);
    h = undo(h);
    expect(h.present).toBe(start);
  });
  it("a new edit after undo invalidates the redo branch; history is capped", () => {
    let h = initHistory(blank());
    h = step(h, setAmbient(h.present, 1).doc);
    h = step(h, setAmbient(h.present, 2).doc);
    h = undo(h);
    expect(h.future).toHaveLength(1);
    h = step(h, setAmbient(h.present, 3).doc);
    expect(h.future).toHaveLength(0);
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) h = step(h, setAmbient(h.present, (i % 40) / 10 + 0.05).doc);
    expect(h.past.length).toBeLessThanOrEqual(HISTORY_LIMIT);
  });
  it("a rejected edit adds no history step", () => {
    let h = initHistory(blank());
    h = step(h, setTransform(h.present, "missing", { position: [1, 1, 1] }).doc);
    h = step(h, setAmbient(h.present, NaN).doc);
    expect(h.past).toHaveLength(0);
  });
});

describe("serialisation and validation (the saved payload)", () => {
  it("contains only Scene3D + used Asset3D records, nothing editor-only", () => {
    const doc = addPlacement(fromPublished(), { kind: "primitive", generator: "cylinder" }, { random: seq(12) }).doc;
    const out = serializeDocument(doc);
    expect(Object.keys(out).sort()).toEqual(["assets", "scene"]);
    expect(validateDocument(out, ARTIST).ok).toBe(true);
    expect(validateDocument({ ...out, selection: "plc_x" }, ARTIST).ok).toBe(false);
    expect(validateDocument({ ...out, scene: { ...out.scene, gizmo: "translate" } }, ARTIST).ok).toBe(false);
  });
  it("rejects invalid asset references, unused or foreign assets and untrusted models", () => {
    const out = serializeDocument(fromPublished());
    const missing = structuredClone(out);
    missing.scene.placements[0]!.assetId = "ast3d_missing";
    expect(validateDocument(missing, ARTIST).ok).toBe(false);
    const unused = structuredClone(out);
    unused.assets.push({ ...unused.assets[0]!, assetId: "ast3d_unused" });
    const r = validateDocument(unused, ARTIST);
    expect(r.ok === false && r.issues[0]!.message).toMatch(/not used/);
    expect(validateDocument(out, "art_someone_else").ok).toBe(false);
    const untrusted = structuredClone(out);
    const prism = untrusted.assets.find((a) => a.source.kind === "gltf")!;
    prism.source = { kind: "gltf", assetKey: "evil-model", fallback: "crystal" };
    expect(JSON.stringify(validateDocument(untrusted, ARTIST))).toMatch(/not a trusted model/);
    const dup = structuredClone(out);
    dup.scene.placements.push({ ...dup.scene.placements[0]! });
    expect(JSON.stringify(validateDocument(dup, ARTIST))).toMatch(/duplicate id/);
  });
  it("preview parity: an unedited draft resolves exactly like the published scene", () => {
    const pub = published();
    const draft = serializeDocument(fromPublished());
    const a = resolveScene(pub.scene, pub.assets, content());
    const b = resolveScene(draft.scene, draft.assets, content());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect({ ...b.scene, version: a.scene.version }).toEqual(a.scene);
  });
  it("a builder primitive resolves and is renderable by the viewer contract", () => {
    const e = addPlacement(fromPublished(), { kind: "primitive", generator: "sphere" }, { random: seq(13) });
    const d = serializeDocument(e.doc);
    const withInfo = addInteraction(e.doc, e.id!, { trigger: "select", action: "SHOW_INFORMATION", target: { placementId: e.id! } }, { random: seq(14) }).doc;
    const r = resolveScene(serializeDocument(withInfo).scene, serializeDocument(withInfo).assets, content());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.scene.placements.find((x) => x.placementId === e.id)!;
    expect(p.source).toEqual({ kind: "procedural", generator: "sphere", params: {} });
    expect(p.selectable).toBe(true);
    expect(d.assets.some((a) => a.assetType === "primitive")).toBe(true);
  });
});

describe("draft store (mock, in-memory) with revision conflicts", () => {
  const input = (baseRevision: number | null) => {
    const d = serializeDocument(fromPublished());
    return { artistId: ARTIST, sceneType: "immersive" as const, scene: d.scene, assets: d.assets, baseRevision, updatedBy: "usr", basedOnVersion: 1 };
  };
  it("create → load → update bumps the revision; returned drafts are frozen copies", async () => {
    const store = createMemoryDraftStore(new Map<string, SpatialDraft>(), SPATIAL_ASSET_FIXTURES);
    expect(await store.getDraft(ARTIST, "immersive")).toBeNull();
    const first = await store.saveDraft(input(null));
    expect(first.ok && first.draft.revision).toBe(1);
    const loaded = (await store.getDraft(ARTIST, "immersive"))!;
    expect(loaded.revision).toBe(1);
    expect(Object.isFrozen(loaded.scene)).toBe(true);
    expect(() => {
      (loaded.scene as { name: string }).name = "x";
    }).toThrow();
    const second = await store.saveDraft(input(1));
    expect(second.ok && second.draft.revision).toBe(2);
  });
  it("Save → Restore round-trips the document exactly", async () => {
    const store = createMemoryDraftStore(new Map<string, SpatialDraft>(), SPATIAL_ASSET_FIXTURES);
    const doc = serializeDocument(addPlacement(fromPublished(), { kind: "primitive", generator: "box" }, { random: seq(15) }).doc);
    await store.saveDraft({ ...input(null), scene: doc.scene, assets: doc.assets });
    const back = (await store.getDraft(ARTIST, "immersive"))!;
    expect(canonicalJson({ scene: back.scene, assets: back.assets })).toBe(canonicalJson(doc));
  });
  it("a stale base revision is a conflict and writes nothing", async () => {
    const store = createMemoryDraftStore(new Map<string, SpatialDraft>(), SPATIAL_ASSET_FIXTURES);
    await store.saveDraft(input(null));
    await store.saveDraft(input(1));
    const stale = await store.saveDraft(input(1));
    expect(stale).toMatchObject({ ok: false, reason: "conflict", current: { revision: 2 } });
    const createAgain = await store.saveDraft(input(null));
    expect(createAgain.ok).toBe(false);
    expect((await store.getDraft(ARTIST, "immersive"))!.revision).toBe(2);
  });
  it("the library lists only the artist's own assets", async () => {
    const store = createMemoryDraftStore(new Map(), SPATIAL_ASSET_FIXTURES);
    expect((await store.listAssets(ARTIST)).every((a) => a.artistId === ARTIST)).toBe(true);
    expect(await store.listAssets("art_nobody")).toEqual([]);
  });
});

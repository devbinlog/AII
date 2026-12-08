// WS-14 builder compatibility: per-placement material overrides in the WS-13 document.
import { describe, expect, it } from "vitest";
import { MOCK_ARTISTS, MOCK_CAMPAIGNS, MOCK_IDS, MOCK_RELEASES } from "@/lib/mock/fixtures";
import { historyReducer, initHistory, type HistoryState } from "@/lib/stage/history";
import { SPATIAL_ASSET_FIXTURES, SPATIAL_IDS, SPATIAL_SCENE_FIXTURES } from "../../fixtures";
import { createMemoryDraftStore, type SpatialDraft } from "../../repository";
import { resolveScene, toSpatialContent } from "../../resolve";
import {
  canonicalJson,
  clearMaterialOverride,
  documentFromPublished,
  duplicatePlacement,
  enableMaterialOverride,
  placementMaterial,
  serializeDocument,
  setAssetMaterial,
  setMaterialOverride,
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
/** The immersive space with a second release disc (same asset) for isolation checks. */
function spaceDoc(): SpatialDocument {
  const space = SPATIAL_SCENE_FIXTURES.find((s) => s.sceneId === SPATIAL_IDS.SCENE_SPACE)!;
  const used = new Set(space.placements.map((p) => p.assetId));
  return freeze(documentFromPublished({ scene: structuredClone(space), assets: structuredClone(SPATIAL_ASSET_FIXTURES.filter((a) => used.has(a.assetId))) }));
}
const R1 = "plc_space_release_1";
const R2 = "plc_space_release_2"; // same release-disc asset as R1
const p = (d: SpatialDocument, id: string) => d.scene.placements.find((x) => x.placementId === id)!;

describe("builder material override", () => {
  it("overriding one placement leaves the other placement of the same asset and the asset itself alone", () => {
    const doc = spaceDoc();
    const e = setMaterialOverride(doc, R1, { color: "#00ff88", metalness: 0.9 });
    expect(e.error).toBeNull();
    expect(p(e.doc, R1).materialOverride).toEqual({ color: "#00ff88", metalness: 0.9 });
    expect(p(e.doc, R2)).toBe(p(doc, R2)); // untouched, same reference
    expect(e.doc.assets).toBe(doc.assets);
    expect(placementMaterial(e.doc, R1)!.color).toBe("#00ff88");
    expect(placementMaterial(e.doc, R2)!.color).toBe("#141414");
  });

  it("both placements of one asset can hold different overrides", () => {
    let d = setMaterialOverride(spaceDoc(), R1, { color: "#ff0000" }).doc;
    d = setMaterialOverride(d, R2, { color: "#0000ff", roughness: 0.1 }).doc;
    expect(placementMaterial(d, R1)!.color).toBe("#ff0000");
    expect(placementMaterial(d, R2)!.color).toBe("#0000ff");
    expect(placementMaterial(d, R1)!.roughness).toBe(0.35); // asset default kept
  });

  it("asset-level edits still reach placements that do not override that field", () => {
    let d = setMaterialOverride(spaceDoc(), R1, { color: "#ff0000" }).doc;
    d = setAssetMaterial(d, SPATIAL_IDS.ASSET_RELEASE_DISC, { color: "#222222", roughness: 0.9 }).doc;
    expect(placementMaterial(d, R1)).toMatchObject({ color: "#ff0000", roughness: 0.9 });
    expect(placementMaterial(d, R2)).toMatchObject({ color: "#222222", roughness: 0.9 });
  });

  it("enable starts from the asset colour; reset removes the field (v1 shape again); no-ops keep the reference", () => {
    const doc = spaceDoc();
    const on = enableMaterialOverride(doc, R1).doc;
    expect(p(on, R1).materialOverride).toEqual({ color: "#141414" });
    expect(enableMaterialOverride(on, R1).doc).toBe(on);
    expect(setMaterialOverride(on, R1, { color: "#141414" }).doc).toBe(on);
    const off = clearMaterialOverride(on, R1).doc;
    expect("materialOverride" in p(off, R1)).toBe(false);
    expect(clearMaterialOverride(off, R1).doc).toBe(off);
    expect(canonicalJson(serializeDocument(off))).toBe(canonicalJson(serializeDocument(doc)));
  });

  it("refuses opacity, unknown keys, bad colours and non-finite numbers; clamps ranges", () => {
    const doc = spaceDoc();
    expect(setMaterialOverride(doc, R1, { opacity: 0.2 } as never).error).toMatch(/Only colour/);
    expect(setMaterialOverride(doc, R1, { shader: "x" } as never).error).toMatch(/Only colour/);
    expect(setMaterialOverride(doc, R1, { color: "red" }).error).toMatch(/Colours/);
    expect(setMaterialOverride(doc, R1, { metalness: Number.NaN }).error).toMatch(/numbers/);
    expect(setMaterialOverride(doc, R1, { metalness: 7 }).doc.scene.placements.find((x) => x.placementId === R1)!.materialOverride!.metalness).toBe(1);
    for (const bad of [{ opacity: 0.2 }, { color: "red" }]) expect(setMaterialOverride(doc, R1, bad as never).doc).toBe(doc);
  });

  it("duplicate copies the override as an independent value", () => {
    const d = setMaterialOverride(spaceDoc(), R1, { color: "#ff00ff" }).doc;
    const dup = duplicatePlacement(d, R1, { random: (() => { let n = 0; return () => ((n++ * 0.137) % 1); })() });
    const copyId = dup.id!;
    expect(p(dup.doc, copyId).materialOverride).toEqual({ color: "#ff00ff" });
    expect(p(dup.doc, copyId).materialOverride).not.toBe(p(dup.doc, R1).materialOverride);
    const changed = setMaterialOverride(dup.doc, copyId, { color: "#00ffff" }).doc;
    expect(placementMaterial(changed, R1)!.color).toBe("#ff00ff");
  });

  it("undo / redo restore the previous look; dirty follows the savepoint", () => {
    const doc = spaceDoc();
    const saved = canonicalJson(serializeDocument(doc));
    let h: HistoryState<SpatialDocument> = initHistory(doc);
    h = historyReducer(h, { type: "set", value: setMaterialOverride(h.present, R1, { color: "#ff0000" }).doc });
    h = historyReducer(h, { type: "set", value: setMaterialOverride(h.present, R1, { emissiveIntensity: 2 }).doc });
    expect(p(h.present, R1).materialOverride).toEqual({ color: "#ff0000", emissiveIntensity: 2 });
    h = historyReducer(h, { type: "undo" });
    expect(p(h.present, R1).materialOverride).toEqual({ color: "#ff0000" });
    h = historyReducer(h, { type: "undo" });
    expect(p(h.present, R1).materialOverride).toBeUndefined();
    expect(canonicalJson(serializeDocument(h.present))).toBe(saved);
    h = historyReducer(h, { type: "redo" });
    expect(p(h.present, R1).materialOverride).toEqual({ color: "#ff0000" });
    h = historyReducer(h, { type: "set", value: clearMaterialOverride(h.present, R1).doc });
    h = historyReducer(h, { type: "undo" });
    expect(p(h.present, R1).materialOverride).toEqual({ color: "#ff0000" });
  });

  it("save → restore keeps the override; the server validator accepts it and rejects smuggled fields", async () => {
    const d = setMaterialOverride(spaceDoc(), R2, { color: "#123456", roughness: 0.05 }).doc;
    const body = serializeDocument(d);
    expect(validateDocument(JSON.parse(JSON.stringify(body)), ARTIST).ok).toBe(true);
    const store = createMemoryDraftStore(new Map<string, SpatialDraft>(), SPATIAL_ASSET_FIXTURES);
    const saved = await store.saveDraft({ artistId: ARTIST, sceneType: "immersive", scene: body.scene, assets: body.assets, baseRevision: null, updatedBy: "u", basedOnVersion: 1 });
    expect(saved.ok).toBe(true);
    const back = (await store.getDraft(ARTIST, "immersive"))!;
    expect(back.scene.placements.find((x) => x.placementId === R2)!.materialOverride).toEqual({ color: "#123456", roughness: 0.05 });
    expect(canonicalJson({ scene: back.scene, assets: back.assets })).toBe(canonicalJson(body));

    const smuggled = structuredClone(body) as unknown as { scene: { placements: Record<string, unknown>[] } };
    smuggled.scene.placements[0]!["materialOverride"] = { color: "#ffffff", script: "alert(1)" };
    expect(validateDocument(smuggled, ARTIST).ok).toBe(false);
    const opacity = structuredClone(body) as unknown as { scene: { placements: Record<string, unknown>[] } };
    opacity.scene.placements[0]!["materialOverride"] = { opacity: 0 };
    expect(validateDocument(opacity, ARTIST).ok).toBe(false);
  });

  it("preview (WS-12 resolver) shows the override on that placement only", () => {
    const d = setMaterialOverride(spaceDoc(), R1, { color: "#00ff88" }).doc;
    const r = resolveScene(serializeDocument(d).scene, serializeDocument(d).assets, content);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.scene.placements.find((x) => x.placementId === R1)!.material.color).toBe("#00ff88");
    expect(r.scene.placements.find((x) => x.placementId === R2)!.material.color).toBe("#141414");
  });
});

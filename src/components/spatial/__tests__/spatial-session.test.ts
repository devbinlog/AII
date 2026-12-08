// WS-14 continuity keys: per-artist namespacing and defensive parsing of stored state.
import { describe, expect, it } from "vitest";
import { parseSession, spatialKeys } from "../spatial-session";

describe("spatial session keys", () => {
  it("namespaces spin and scene keys by artist", () => {
    expect(spatialKeys.spin("art_001", "ast3d_ff_identity")).toBe("art_001/ast3d_ff_identity");
    expect(spatialKeys.spin("art_001", "ast_x")).not.toBe(spatialKeys.spin("art_002", "ast_x"));
    const a = spatialKeys.scene({ artistId: "art_001", sceneId: "scn", version: 1 });
    const b = spatialKeys.scene({ artistId: "art_002", sceneId: "scn", version: 1 });
    const c = spatialKeys.scene({ artistId: "art_001", sceneId: "scn", version: 2 });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("drops malformed stored values instead of trusting them", () => {
    const s = parseSession({
      spin: { "art_001/a": 1.2, "art_001/b": "x", "art_001/c": Number.NaN },
      camera: { ok: { position: [0, 1, 2], target: [0, 0, 0] }, bad: { position: [0, 1], target: [0, 0, 0] } },
      selection: { ok: "plc_rel1_disc", bad: "<img onerror=x>", worse: 42 },
      extra: { anything: true },
    });
    expect(s.spin).toEqual({ "art_001/a": 1.2 });
    expect(Object.keys(s.camera)).toEqual(["ok"]);
    expect(s.selection).toEqual({ ok: "plc_rel1_disc" });
    expect(parseSession(null)).toEqual({ spin: {}, camera: {}, selection: {} });
    expect(parseSession("garbage")).toEqual({ spin: {}, camera: {}, selection: {} });
  });
});

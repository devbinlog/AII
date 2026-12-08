import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TRUSTED_GLTF_ASSETS } from "../assets-registry";
import { clampPanTarget, dolly, fitToAspect, focusPose, orbit, toSpherical } from "../camera";
import { DEFAULT_GLB_LIMITS, inspectGlb } from "../glb";

const prismPath = resolve(__dirname, "../../../../public/spatial/assets/aii-prism.glb");
const prism = () => {
  const b = readFileSync(prismPath);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** Builds a GLB from a JSON object (+ optional BIN) — for crafting hostile inputs. */
function glb(json: object, bin = new Uint8Array(0)): ArrayBuffer {
  let j = new TextEncoder().encode(JSON.stringify(json));
  if (j.length % 4) j = Uint8Array.from([...j, ...new Array(4 - (j.length % 4)).fill(0x20)]);
  const binLen = bin.length ? 8 + bin.length : 0;
  const total = 12 + 8 + j.length + binLen;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, j.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  if (bin.length) {
    v.setUint32(20 + j.length, bin.length, true);
    v.setUint32(24 + j.length, 0x004e4942, true);
    out.set(bin, 28 + j.length);
  }
  return out.buffer;
}

describe("GLB inspection", () => {
  it("accepts the project prism and matches the pinned digest", () => {
    const r = inspectGlb(prism(), TRUSTED_GLTF_ASSETS["aii-prism"]!.limits);
    expect(r).toEqual({ ok: true, stats: { bytes: 1904, meshes: 1, materials: 1, textures: 0, triangles: 12 } });
    expect(createHash("sha256").update(readFileSync(prismPath)).digest("hex")).toBe(TRUSTED_GLTF_ASSETS["aii-prism"]!.sha256);
  });

  it("rejects non-GLB bytes, bad versions and length mismatches", () => {
    expect(inspectGlb(new TextEncoder().encode("<html>not a model</html>").buffer as ArrayBuffer)).toMatchObject({ ok: false, reason: expect.stringMatching(/GLB/) });
    const v1 = prism();
    new DataView(v1).setUint32(4, 1, true);
    expect(inspectGlb(v1)).toMatchObject({ ok: false, reason: "unsupported glTF version" });
    const short = prism().slice(0, 1000);
    expect(inspectGlb(short).ok).toBe(false);
  });

  it("rejects external and data: URIs for buffers and images", () => {
    expect(inspectGlb(glb({ asset: { version: "2.0" }, buffers: [{ uri: "https://evil.example/b.bin", byteLength: 4 }] }))).toMatchObject({ reason: "external buffer reference" });
    expect(inspectGlb(glb({ asset: { version: "2.0" }, buffers: [{ uri: "data:application/octet-stream;base64,AAAA", byteLength: 3 }] }))).toMatchObject({ reason: "external buffer reference" });
    expect(inspectGlb(glb({ asset: { version: "2.0" }, images: [{ uri: "http://tracker.example/pixel.png" }] }))).toMatchObject({ reason: "external image reference" });
  });

  it("rejects required extensions and complexity above the limits", () => {
    expect(inspectGlb(glb({ asset: { version: "2.0" }, extensionsRequired: ["KHR_draco_mesh_compression"] })).ok).toBe(false);
    const many = { asset: { version: "2.0" }, meshes: Array.from({ length: 40 }, () => ({ primitives: [] })) };
    expect(inspectGlb(glb(many))).toMatchObject({ reason: "too many meshes (40)" });
    const heavy = { asset: { version: "2.0" }, accessors: [{ count: 300_000 }], meshes: [{ primitives: [{ indices: 0 }] }] };
    expect(inspectGlb(glb(heavy))).toMatchObject({ ok: false, reason: "too many triangles (100000)" });
    expect(inspectGlb(prism(), { ...DEFAULT_GLB_LIMITS, maxBytes: 1000 })).toMatchObject({ ok: false });
  });

  it("rejects unknown chunk types and broken JSON", () => {
    const g = new Uint8Array(glb({ asset: { version: "2.0" } }, new Uint8Array([1, 2, 3, 4])));
    new DataView(g.buffer).setUint32(g.length - 8, 0x12345678, true);
    expect(inspectGlb(g.buffer as ArrayBuffer)).toMatchObject({ reason: "unknown chunk type" });
    const broken = new Uint8Array(glb({ asset: { version: "2.0" } }));
    broken[20] = 0x7b;
    broken[21] = 0x7b;
    expect(inspectGlb(broken.buffer as ArrayBuffer)).toMatchObject({ reason: "invalid JSON chunk" });
  });
});

describe("camera math", () => {
  const limits = { minDistance: 3, maxDistance: 18, maxPolarAngle: Math.PI / 2 - 0.06, fov: 50, target: [0, 1.2, 0] as [number, number, number], panRadius: 5 };
  const pose = { position: [0, 3.2, 9.5] as [number, number, number], target: [0, 1.2, 0] as [number, number, number] };

  it("orbit keeps the radius and rotates the azimuth; polar is clamped above the floor", () => {
    const r0 = toSpherical(pose);
    const p = orbit(pose, limits, Math.PI / 2);
    const r1 = toSpherical(p);
    expect(r1.radius).toBeCloseTo(r0.radius, 6);
    expect(r1.azimuth - r0.azimuth).toBeCloseTo(Math.PI / 2, 6);
    expect(toSpherical(orbit(pose, limits, 0, 10)).polar).toBeCloseTo(limits.maxPolarAngle, 6);
  });

  it("dolly zooms along the view ray within min/max", () => {
    expect(toSpherical(dolly(pose, limits, 0.5)).radius).toBeCloseTo(toSpherical(pose).radius * 0.5, 6);
    expect(toSpherical(dolly(pose, limits, 0.01)).radius).toBeCloseTo(3, 6);
    expect(toSpherical(dolly(pose, limits, 100)).radius).toBeCloseTo(18, 6);
  });

  it("clamps the pan target to the radius and floor", () => {
    const t = clampPanTarget([20, -3, 0], limits);
    expect(Math.hypot(t[0], t[2])).toBeCloseTo(5, 6);
    expect(t[1]).toBe(0);
  });

  it("focus frames the object within limits; aspect fit backs off only for narrow views", () => {
    const f = focusPose(pose, [-3.6, 1.5, -0.4], 0.8, limits);
    expect(f.target).toEqual([-3.6, 1.5, -0.4]);
    const d = toSpherical(f).radius;
    expect(d).toBeGreaterThanOrEqual(3);
    expect(d).toBeLessThanOrEqual(18);
    expect(fitToAspect(pose, 1.8, 1.35, 18)).toEqual(pose);
    expect(toSpherical(fitToAspect(pose, 0.5, 1.35, 30)).radius).toBeCloseTo(toSpherical(pose).radius * 2.7, 6);
    expect(toSpherical(fitToAspect(pose, 0.5, 1.35, 18)).radius).toBeCloseTo(18, 6);
  });
});

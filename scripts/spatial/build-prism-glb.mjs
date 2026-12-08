// Generates public/spatial/assets/aii-prism.glb — a small project-made glTF 2.0 binary
// (hexagonal bipyramid "sound prism", flat-shaded, one PBR material, no textures).
// Usage: node scripts/spatial/build-prism-glb.mjs
// Prints the SHA-256 that src/lib/spatial/assets-registry.ts pins.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(root, "public/spatial/assets/aii-prism.glb");

const SIDES = 6;
const R = 0.5;
const H = 0.75;
const ring = Array.from({ length: SIDES }, (_, i) => {
  const a = (i / SIDES) * Math.PI * 2;
  return [Math.cos(a) * R, 0, Math.sin(a) * R];
});
const top = [0, H, 0];
const bottom = [0, -H, 0];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
};

const positions = [];
const normals = [];
const tri = (a, b, c) => {
  const n = norm(cross(sub(b, a), sub(c, a)));
  for (const p of [a, b, c]) {
    positions.push(...p);
    normals.push(...n);
  }
};
for (let i = 0; i < SIDES; i++) {
  const a = ring[i];
  const b = ring[(i + 1) % SIDES];
  tri(top, b, a);
  tri(bottom, a, b);
}
const count = positions.length / 3;
const indices = Array.from({ length: count }, (_, i) => i);

const posBuf = Buffer.from(new Float32Array(positions).buffer);
const nrmBuf = Buffer.from(new Float32Array(normals).buffer);
const idxBuf = Buffer.from(new Uint16Array(indices).buffer);
const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
const bin = Buffer.concat([pad4(posBuf), pad4(nrmBuf), pad4(idxBuf)]);

const min = [0, 1, 2].map((k) => Math.min(...positions.filter((_, i) => i % 3 === k)));
const max = [0, 1, 2].map((k) => Math.max(...positions.filter((_, i) => i % 3 === k)));
const gltf = {
  asset: { version: "2.0", generator: "AII build-prism-glb" },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0, name: "SoundPrism" }],
  meshes: [{ name: "SoundPrism", primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
  materials: [
    {
      name: "PrismGlass",
      pbrMetallicRoughness: { baseColorFactor: [0.82, 0.86, 0.95, 1], metallicFactor: 0.55, roughnessFactor: 0.22 },
      emissiveFactor: [0.05, 0.08, 0.16],
    },
  ],
  buffers: [{ byteLength: bin.length }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
    { buffer: 0, byteOffset: pad4(posBuf).length, byteLength: nrmBuf.length, target: 34962 },
    { buffer: 0, byteOffset: pad4(posBuf).length + pad4(nrmBuf).length, byteLength: idxBuf.length, target: 34963 },
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count, type: "VEC3", min, max },
    { bufferView: 1, componentType: 5126, count, type: "VEC3" },
    { bufferView: 2, componentType: 5123, count, type: "SCALAR" },
  ],
};

let json = Buffer.from(JSON.stringify(gltf), "utf8");
if (json.length % 4) json = Buffer.concat([json, Buffer.alloc(4 - (json.length % 4), 0x20)]);
const header = Buffer.alloc(12);
const total = 12 + 8 + json.length + 8 + bin.length;
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(total, 8);
const chunk = (type, data) => {
  const h = Buffer.alloc(8);
  h.writeUInt32LE(data.length, 0);
  h.writeUInt32LE(type, 4);
  return Buffer.concat([h, data]);
};
const glb = Buffer.concat([header, chunk(0x4e4f534a, json), chunk(0x004e4942, bin)]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, glb);
console.log(`${out} ${glb.length} bytes, ${count / 3} triangles`);
console.log(`sha256 ${createHash("sha256").update(glb).digest("hex")}`);

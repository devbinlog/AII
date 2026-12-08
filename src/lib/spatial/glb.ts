// Structural validation of a glTF 2.0 binary (GLB) BEFORE it reaches three.js' loader.
// Pure function over bytes: unit-testable, no DOM, no network.
//
// Rejects: wrong magic/version/length, oversize files, any external reference
// (buffer or image `uri`, including data: URIs), required extensions outside the
// allow-list, and meshes/materials/textures/triangles above the configured limits.

export interface GlbLimits {
  maxBytes: number;
  maxTriangles: number;
  maxMeshes: number;
  maxMaterials: number;
  maxTextures: number;
}

export const DEFAULT_GLB_LIMITS: GlbLimits = {
  maxBytes: 2 * 1024 * 1024,
  maxTriangles: 60_000,
  maxMeshes: 32,
  maxMaterials: 16,
  maxTextures: 4,
};

/** No extension may be *required*: everything we render must work with core glTF. */
const ALLOWED_REQUIRED_EXTENSIONS: readonly string[] = [];

export interface GlbStats {
  bytes: number;
  meshes: number;
  materials: number;
  textures: number;
  triangles: number;
}

export type GlbCheck = { ok: true; stats: GlbStats } | { ok: false; reason: string };

const MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

interface GltfJson {
  asset?: { version?: string };
  buffers?: { uri?: unknown; byteLength?: number }[];
  images?: { uri?: unknown; bufferView?: number }[];
  meshes?: { primitives?: { indices?: number; mode?: number; attributes?: Record<string, number> }[] }[];
  materials?: unknown[];
  textures?: unknown[];
  accessors?: { count?: number }[];
  extensionsRequired?: unknown[];
}

export function inspectGlb(buffer: ArrayBuffer, limits: GlbLimits = DEFAULT_GLB_LIMITS): GlbCheck {
  const bytes = buffer.byteLength;
  if (bytes > limits.maxBytes) return { ok: false, reason: `file too large (${bytes} > ${limits.maxBytes} bytes)` };
  if (bytes < 20) return { ok: false, reason: "not a GLB file (too short)" };
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) return { ok: false, reason: "not a GLB file (bad magic)" };
  if (view.getUint32(4, true) !== 2) return { ok: false, reason: "unsupported glTF version" };
  if (view.getUint32(8, true) !== bytes) return { ok: false, reason: "declared length does not match file size" };

  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON || 20 + jsonLength > bytes) return { ok: false, reason: "missing JSON chunk" };
  let json: GltfJson;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buffer, 20, jsonLength))) as GltfJson;
  } catch {
    return { ok: false, reason: "invalid JSON chunk" };
  }
  if (typeof json !== "object" || json === null || json.asset?.version !== "2.0") return { ok: false, reason: "invalid glTF asset header" };

  // Only chunks we understand may follow the JSON chunk.
  let offset = 20 + jsonLength;
  while (offset + 8 <= bytes) {
    const len = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    if (type !== CHUNK_BIN) return { ok: false, reason: "unknown chunk type" };
    offset += 8 + len;
  }
  if (offset !== bytes) return { ok: false, reason: "truncated chunk" };

  if ((json.buffers ?? []).some((b) => b.uri !== undefined)) return { ok: false, reason: "external buffer reference" };
  if ((json.images ?? []).some((img) => img.uri !== undefined)) return { ok: false, reason: "external image reference" };
  const required = (json.extensionsRequired ?? []).filter((e) => !ALLOWED_REQUIRED_EXTENSIONS.includes(String(e)));
  if (required.length) return { ok: false, reason: `required extension not allowed: ${required.join(", ")}` };

  const meshes = json.meshes?.length ?? 0;
  const materials = json.materials?.length ?? 0;
  const textures = json.textures?.length ?? 0;
  if (meshes > limits.maxMeshes) return { ok: false, reason: `too many meshes (${meshes})` };
  if (materials > limits.maxMaterials) return { ok: false, reason: `too many materials (${materials})` };
  if (textures > limits.maxTextures) return { ok: false, reason: `too many textures (${textures})` };

  let triangles = 0;
  const accessors = json.accessors ?? [];
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const mode = prim.mode ?? 4;
      const src = prim.indices ?? prim.attributes?.["POSITION"];
      const count = src === undefined ? 0 : accessors[src]?.count ?? 0;
      triangles += mode === 4 ? Math.floor(count / 3) : mode === 5 || mode === 6 ? Math.max(0, count - 2) : 0;
    }
  }
  if (triangles > limits.maxTriangles) return { ok: false, reason: `too many triangles (${triangles})` };

  return { ok: true, stats: { bytes, meshes, materials, textures, triangles } };
}

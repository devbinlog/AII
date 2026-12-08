// Browser side of the trusted glTF pipeline. A file reaches three.js' GLTFLoader only after:
//  1. the path came from the trusted registry (resolver) and is same-origin /spatial/assets/*.glb
//  2. HTTP 200, an allowed content type, declared size within the limit
//  3. SHA-256 matches the pinned digest (when SubtleCrypto is available — secure contexts)
//  4. structural checks pass (inspectGlb: magic, version, no external refs, complexity limits)
// Parsed results are cached per asset key; callers clone what they need.

import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { GLB_CONTENT_TYPES } from "@/lib/spatial/assets-registry";
import { inspectGlb, type GlbStats } from "@/lib/spatial/glb";
import type { ResolvedSource } from "@/lib/spatial/resolve";

type GltfSource = Extract<ResolvedSource, { kind: "gltf" }>;

export interface LoadedGlb {
  gltf: GLTF;
  stats: GlbStats;
}

const cache = new Map<string, Promise<LoadedGlb>>();
const SAFE_PATH = /^\/spatial\/assets\/[a-z0-9-]+\.glb$/;

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function load(source: GltfSource): Promise<LoadedGlb> {
  if (!SAFE_PATH.test(source.path)) throw new Error("asset path is not a trusted static asset");
  const res = await fetch(source.path, { credentials: "same-origin", redirect: "error" });
  if (!res.ok) throw new Error(`asset request failed (${res.status})`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!GLB_CONTENT_TYPES.includes(type)) throw new Error(`unexpected content type "${type}"`);
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > source.limits.maxBytes) throw new Error("asset too large");
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength > source.limits.maxBytes) throw new Error("asset too large");

  if (globalThis.crypto?.subtle) {
    const digest = hex(await globalThis.crypto.subtle.digest("SHA-256", buffer));
    if (digest !== source.sha256) throw new Error("asset integrity check failed");
  }
  const check = inspectGlb(buffer, source.limits);
  if (!check.ok) throw new Error(check.reason);

  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const loader = new GLTFLoader();
  // Never resolve relative resources: GLBs are self-contained (checked above).
  loader.setResourcePath("/spatial/assets/__none__/");
  const gltf = await loader.parseAsync(buffer, "");
  return { gltf, stats: check.stats };
}

export function loadTrustedGlb(source: GltfSource): Promise<LoadedGlb> {
  let p = cache.get(source.assetKey);
  if (!p) {
    p = load(source);
    cache.set(source.assetKey, p);
    // A failure is not cached: a later mount (Retry) may succeed.
    p.catch(() => cache.delete(source.assetKey));
  }
  return p;
}

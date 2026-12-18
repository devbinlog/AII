"use client";

// Procedural 3D objects for the spatial runtime + the trusted glTF model wrapper.
// Every generator builds its own geometry/materials per mount (R3F disposes them on
// unmount), so two views of the same asset never share a mutable material.

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { CanvasTexture, DoubleSide, Mesh, MeshStandardMaterial, SRGBColorSpace, type Group, type MeshBasicMaterial, type Object3D } from "three";
import type { ProceduralGenerator } from "@/lib/spatial/types";
import type { ResolvedMaterial, ResolvedSource } from "@/lib/spatial/resolve";
import { loadTrustedGlb } from "./gltf-loader";
import { AudioEffectContext } from "./spatial-live";
import { SoundRibbon } from "./spatial-ribbon";

export { AudioEffectContext };

export interface GenProps {
  material: ResolvedMaterial;
  /** Extra emissive intensity for hover/selection feedback. */
  boost: number;
  params: Record<string, number>;
}

/**
 * Adds the audio emissive offset on top of the declared intensity, per frame, on THIS
 * mesh's own material. The declared prop stays the static value, so with no offset the
 * material is exactly what React rendered (nothing is shared with other placements).
 */
function useAudioEmissive(base: number, scale: number) {
  const fx = useContext(AudioEffectContext);
  const ref = useRef<MeshStandardMaterial>(null);
  useFrame(() => {
    const m = ref.current;
    if (!fx || !m) return;
    const want = base + fx.emissive * scale;
    if (m.emissiveIntensity !== want) m.emissiveIntensity = want;
  });
  return ref;
}

function BrandMaterial({ m, boost, emissiveScale = 1, flat = false }: { m: ResolvedMaterial; boost: number; emissiveScale?: number; flat?: boolean }) {
  const ref = useAudioEmissive((m.emissiveIntensity + boost) * emissiveScale, emissiveScale);
  return (
    <meshStandardMaterial
      ref={ref}
      color={m.color}
      emissive={m.emissive}
      emissiveIntensity={(m.emissiveIntensity + boost) * emissiveScale}
      metalness={m.metalness}
      roughness={m.roughness}
      transparent={m.opacity < 1}
      opacity={m.opacity}
      flatShading={flat}
    />
  );
}

function IdentitySculpture({ material, boost, params }: GenProps) {
  const rings = Math.max(0, Math.min(5, Math.round(params["rings"] ?? 3)));
  const p = Math.max(1, Math.min(7, Math.round(params["knotP"] ?? 2)));
  const q = Math.max(1, Math.min(9, Math.round(params["knotQ"] ?? 3)));
  return (
    <group>
      <mesh>
        <torusKnotGeometry args={[0.55, 0.17, 160, 20, p, q]} />
        <BrandMaterial m={material} boost={boost} />
      </mesh>
      {Array.from({ length: rings }, (_, i) => (
        <mesh key={i} rotation={[Math.PI / 2 + i * 0.55, i * 0.9, 0]}>
          <torusGeometry args={[0.92 + i * 0.07, 0.012, 8, 72]} />
          <meshStandardMaterial color={material.emissive} emissive={material.emissive} emissiveIntensity={0.8 + boost} metalness={0.3} roughness={0.5} />
        </mesh>
      ))}
    </group>
  );
}

function ReleaseDisc({ material, boost, params }: GenProps) {
  const grooves = Math.max(0, Math.min(10, Math.round(params["grooves"] ?? 6)));
  return (
    <group>
      <mesh rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.72, 0.72, 0.05, 64]} />
        <BrandMaterial m={material} boost={boost * 0.3} emissiveScale={0.15} />
      </mesh>
      {Array.from({ length: grooves }, (_, i) => (
        <mesh key={i} position={[0, 0, 0.027]}>
          <ringGeometry args={[0.3 + i * 0.065, 0.305 + i * 0.065, 64]} />
          <meshBasicMaterial color={material.emissive} transparent opacity={0.35 + boost * 0.3} />
        </mesh>
      ))}
      {[0.027, -0.027].map((z) => (
        <mesh key={z} position={[0, 0, z]} rotation={[0, z < 0 ? Math.PI : 0, 0]}>
          <circleGeometry args={[0.22, 40]} />
          <meshStandardMaterial color={material.emissive} emissive={material.emissive} emissiveIntensity={material.emissiveIntensity + boost} />
        </mesh>
      ))}
    </group>
  );
}

function CampaignPortal({ material, boost }: GenProps) {
  return (
    <group>
      <mesh position={[0, 1.15, 0]}>
        <torusGeometry args={[0.95, 0.07, 16, 96]} />
        <BrandMaterial m={material} boost={boost} />
      </mesh>
      <mesh position={[0, 1.15, 0]}>
        <circleGeometry args={[0.9, 64]} />
        <meshBasicMaterial color={material.emissive} transparent opacity={0.28 + boost * 0.25} side={DoubleSide} depthWrite={false} />
      </mesh>
      <mesh position={[0, 0.06, 0]}>
        <cylinderGeometry args={[0.6, 0.7, 0.12, 48]} />
        <meshStandardMaterial color="#141414" roughness={0.8} />
      </mesh>
    </group>
  );
}

function Pedestal({ material, boost }: GenProps) {
  return (
    <group>
      <mesh position={[0, 0.5, 0]}>
        <cylinderGeometry args={[0.5, 0.58, 1, 48]} />
        <BrandMaterial m={material} boost={boost} />
      </mesh>
      <mesh position={[0, 1.02, 0]}>
        <cylinderGeometry args={[0.62, 0.62, 0.04, 48]} />
        <meshStandardMaterial color="#2a2a2a" metalness={0.4} roughness={0.5} />
      </mesh>
    </group>
  );
}

function Crystal({ material, boost }: GenProps) {
  return (
    <mesh scale={[0.6, 0.85, 0.6]}>
      <octahedronGeometry args={[0.8, 0]} />
      <BrandMaterial m={material} boost={boost} flat />
    </mesh>
  );
}

// ── WS-18 content objects ───────────────────────────────────────

/**
 * Cover art for a release sleeve, drawn once per mount into a small canvas from the
 * placement's resolved colours (so material overrides and other artists' palettes apply).
 * Concentric arcs from a lower corner read as sound spreading out.
 */
function useCoverArt(base: string, ink: string, arcs: number) {
  const tex = useMemo(() => {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 256, 256);
    const g = ctx.createLinearGradient(0, 0, 256, 256);
    g.addColorStop(0, "rgba(255,255,255,0.10)");
    g.addColorStop(1, "rgba(0,0,0,0.35)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = ink;
    for (let i = 0; i < arcs; i++) {
      ctx.globalAlpha = 0.95 - i * (0.75 / Math.max(1, arcs));
      ctx.lineWidth = i === 0 ? 10 : 3;
      ctx.beginPath();
      ctx.arc(40, 216, 34 + i * 26, -Math.PI / 2, 0);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = ink;
    ctx.fillRect(28, 28, 44, 6);
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, [base, ink, arcs]);
  useEffect(() => () => tex?.dispose(), [tex]);
  return tex;
}

/**
 * WS-18 release: an album sleeve with its record half drawn out — a square and a circle,
 * readable at a glance and distinct from the hero and the campaign. Hover / selection
 * draws the record further out and lets it turn (feedback that this object opens a release).
 * Params: arcs (cover art rings, 2..9), slide (record out at rest, 0..1).
 */
function ReleaseSleeve({ material, boost, params }: GenProps) {
  const arcs = Math.max(2, Math.min(9, Math.round(params["arcs"] ?? 6)));
  const rest = Math.max(0, Math.min(1, params["slide"] ?? 0.45));
  const cover = useCoverArt(material.color, material.emissive, arcs);
  const disc = useRef<Group>(null);
  const invalidate = useThree((s) => s.invalidate);
  const want = rest + (boost > 0 ? 0.35 : 0);
  useFrame((_, delta) => {
    const d = disc.current;
    if (!d) return;
    const dt = Math.min(delta, 0.1);
    const x = 0.62 * want;
    const nx = d.position.x + (x - d.position.x) * (1 - Math.exp(-dt / 0.18));
    const settled = Math.abs(nx - x) < 1e-3;
    d.position.x = settled ? x : nx;
    if (boost > 0) d.rotation.z -= dt * 0.9;
    if (!settled || boost > 0) invalidate();
  });
  return (
    <group>
      {/* Record behind the sleeve (drawn first so the sleeve occludes its inner half). */}
      <group ref={disc} position={[0.62 * rest, 0, -0.045]}>
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.6, 0.6, 0.018, 96]} />
          <meshStandardMaterial color="#0b0b0d" metalness={0.25} roughness={0.22} />
        </mesh>
        {/* A thin lit edge keeps the record's circle readable against a dark background. */}
        <mesh>
          <torusGeometry args={[0.6, 0.008, 6, 96]} />
          <meshBasicMaterial color={material.emissive} toneMapped={false} />
        </mesh>
        {[0.012, -0.012].map((z) => (
          <group key={z} position={[0, 0, z]} rotation={[0, z < 0 ? Math.PI : 0, 0]}>
            {[0.28, 0.36, 0.44, 0.52].map((r) => (
              <mesh key={r}>
                <ringGeometry args={[r, r + 0.004, 96]} />
                <meshBasicMaterial color="#2a2a2e" />
              </mesh>
            ))}
            <mesh position={[0, 0, 0.001]}>
              <circleGeometry args={[0.2, 48]} />
              <meshStandardMaterial color={material.emissive} emissive={material.emissive} emissiveIntensity={0.35 + material.emissiveIntensity * 0.5 + boost * 0.6} roughness={0.5} />
            </mesh>
          </group>
        ))}
      </group>
      {/* Sleeve: satin card with the cover printed on the front. */}
      <mesh>
        <boxGeometry args={[1.32, 1.32, 0.05]} />
        <BrandMaterial m={material} boost={boost * 0.2} emissiveScale={0.12} />
      </mesh>
      {cover && (
        <mesh position={[0, 0, 0.0262]}>
          <planeGeometry args={[1.28, 1.28]} />
          {/* The print is self-lit a little (emissiveMap), so the cover reads in a dark room without its own light. */}
          <meshStandardMaterial map={cover} emissiveMap={cover} emissive="#ffffff" emissiveIntensity={0.55 + boost * 0.35} roughness={0.55} metalness={0.05} />
        </mesh>
      )}
    </group>
  );
}

/**
 * WS-18 campaign: a gate with a lit path leading to it — the "step in and take part"
 * route, distinct from the release card and the hero. Hover / selection sends a pulse
 * along the path toward the gate. Params: steps (path tiles, 3..7).
 */
function CampaignGate({ material, boost, params }: GenProps) {
  const steps = Math.max(3, Math.min(7, Math.round(params["steps"] ?? 5)));
  const tiles = useRef<(MeshBasicMaterial | null)[]>([]);
  const t = useRef(0);
  const invalidate = useThree((s) => s.invalidate);
  const base = (i: number) => 0.18 + 0.5 * (1 - i / steps);
  useFrame((_, delta) => {
    const active = boost > 0;
    if (active) t.current += Math.min(delta, 0.1);
    tiles.current.forEach((m, i) => {
      if (!m) return;
      // Pulse travels from the outermost tile toward the gate.
      const phase = ((t.current * 1.4 - (steps - 1 - i) / steps) % 1 + 1) % 1;
      const want = active ? base(i) + 0.55 * Math.exp(-((phase - 0.5) ** 2) / 0.02) : base(i);
      if (Math.abs(m.opacity - want) > 1e-3) m.opacity = want;
    });
    if (active) invalidate();
  });
  return (
    <group>
      {/* Pillars and arch: dark metal, barely self-lit, so the edge light carries the shape. */}
      {[-0.82, 0.82].map((x) => (
        <mesh key={x} position={[x, 1.0, 0]}>
          <boxGeometry args={[0.14, 2.0, 0.22]} />
          <BrandMaterial m={material} boost={boost * 0.3} emissiveScale={0.06} />
        </mesh>
      ))}
      <mesh position={[0, 2.0, 0]}>
        <torusGeometry args={[0.82, 0.07, 16, 72, Math.PI]} />
        <BrandMaterial m={material} boost={boost * 0.3} emissiveScale={0.06} />
      </mesh>
      {/* Inner edge light and a faint membrane. */}
      <mesh position={[0, 2.0, 0]}>
        <torusGeometry args={[0.74, 0.012, 8, 72, Math.PI]} />
        <meshBasicMaterial color={material.emissive} toneMapped={false} />
      </mesh>
      {[-0.74, 0.74].map((x) => (
        <mesh key={x} position={[x, 1.0, 0]}>
          <boxGeometry args={[0.024, 2.0, 0.024]} />
          <meshBasicMaterial color={material.emissive} toneMapped={false} />
        </mesh>
      ))}
      <mesh position={[0, 1.0, 0]}>
        <planeGeometry args={[1.48, 2.0]} />
        <meshBasicMaterial color={material.emissive} transparent opacity={0.035 + boost * 0.1} side={DoubleSide} depthWrite={false} />
      </mesh>
      <mesh position={[0, 2.0, 0]}>
        <circleGeometry args={[0.74, 48, 0, Math.PI]} />
        <meshBasicMaterial color={material.emissive} transparent opacity={0.035 + boost * 0.1} side={DoubleSide} depthWrite={false} />
      </mesh>
      {/* Threshold and the lit path toward the viewer. */}
      <mesh position={[0, 0.03, 0]}>
        <boxGeometry args={[1.9, 0.06, 0.4]} />
        <meshStandardMaterial color="#141418" metalness={0.4} roughness={0.45} />
      </mesh>
      {Array.from({ length: steps }, (_, i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 0.42 + i * 0.42]}>
          <planeGeometry args={[1.0 - i * 0.06, 0.26]} />
          <meshBasicMaterial
            ref={(m) => {
              tiles.current[i] = m;
            }}
            color={material.emissive}
            transparent
            opacity={base(i)}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>
      ))}
    </group>
  );
}

// Builder primitives: unit-sized (bounding radius ≈ 0.5), centred on the origin.
function Sphere({ material, boost }: GenProps) {
  return (
    <mesh>
      <sphereGeometry args={[0.5, 48, 32]} />
      <BrandMaterial m={material} boost={boost} />
    </mesh>
  );
}

function Box({ material, boost }: GenProps) {
  return (
    <mesh>
      <boxGeometry args={[0.7, 0.7, 0.7]} />
      <BrandMaterial m={material} boost={boost} />
    </mesh>
  );
}

function Torus({ material, boost }: GenProps) {
  return (
    <mesh>
      <torusGeometry args={[0.38, 0.12, 24, 72]} />
      <BrandMaterial m={material} boost={boost} />
    </mesh>
  );
}

function Cylinder({ material, boost }: GenProps) {
  return (
    <mesh>
      <cylinderGeometry args={[0.32, 0.32, 0.8, 48]} />
      <BrandMaterial m={material} boost={boost} />
    </mesh>
  );
}

const GENERATORS: Record<ProceduralGenerator, (p: GenProps) => React.ReactElement> = {
  "identity-sculpture": IdentitySculpture,
  "release-disc": ReleaseDisc,
  "campaign-portal": CampaignPortal,
  pedestal: Pedestal,
  crystal: Crystal,
  sphere: Sphere,
  box: Box,
  torus: Torus,
  cylinder: Cylinder,
  "sound-ribbon": SoundRibbon,
  "release-sleeve": ReleaseSleeve,
  "campaign-gate": CampaignGate,
};

export function ProceduralObject({ generator, ...rest }: GenProps & { generator: ProceduralGenerator }) {
  const Gen = GENERATORS[generator];
  return <Gen {...rest} />;
}

export type GltfStatus = "loading" | "ready" | "failed";

/**
 * glTF model from the trusted pipeline. The cached scene is cloned per mount and its
 * materials are cloned too (then re-themed from the asset material), so highlight changes
 * never leak into other placements or views; cloned materials are disposed on unmount.
 * Geometry stays shared with the cache and is not disposed here.
 */
export function GltfObject({
  source,
  material,
  boost,
  onStatus,
}: {
  source: Extract<ResolvedSource, { kind: "gltf" }>;
  material: ResolvedMaterial;
  boost: number;
  onStatus: (status: GltfStatus, detail?: string) => void;
}) {
  const [root, setRoot] = useState<Object3D | null>(null);
  const [failed, setFailed] = useState(false);
  /** Materials created for this instance (themed below, disposed on unmount). */
  const owned = useRef<MeshStandardMaterial[]>([]);

  useEffect(() => {
    let live = true;
    const mine: MeshStandardMaterial[] = [];
    owned.current = mine;
    onStatus("loading");
    loadTrustedGlb(source).then(
      ({ gltf }) => {
        if (!live) return;
        const clone = gltf.scene.clone(true);
        clone.traverse((o) => {
          if (o instanceof Mesh) {
            const m = new MeshStandardMaterial({ flatShading: true });
            mine.push(m);
            o.material = m;
          }
        });
        setRoot(clone);
        onStatus("ready");
      },
      (err: unknown) => {
        if (!live) return;
        setFailed(true);
        onStatus("failed", err instanceof Error ? err.message : String(err));
      }
    );
    return () => {
      live = false;
      for (const m of mine) m.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the asset changes
  }, [source.assetKey]);

  const invalidate = useThree((s) => s.invalidate);
  const fx = useContext(AudioEffectContext);
  const holder = useRef<Group>(null);
  // WS-15: audio emissive offset on this instance's own (cloned) materials.
  useFrame(() => {
    const h = holder.current;
    if (!fx || !h) return;
    const want = material.emissiveIntensity + boost + fx.emissive;
    h.traverse((o) => {
      if (o instanceof Mesh && o.material instanceof MeshStandardMaterial && o.material.emissiveIntensity !== want) o.material.emissiveIntensity = want;
    });
  });
  // Theme the per-instance materials from the asset material (+ highlight boost).
  useEffect(() => {
    for (const m of root ? owned.current : []) {
      // Uniform-only changes: no shader recompile needed (flatShading is fixed at creation).
      m.setValues({
        color: material.color,
        emissive: material.emissive,
        emissiveIntensity: material.emissiveIntensity + boost,
        metalness: material.metalness,
        roughness: material.roughness,
      });
    }
    invalidate();
  }, [root, material, boost, invalidate]);

  if (failed) return <ProceduralObject generator={source.fallback} material={material} boost={boost} params={{}} />;
  if (!root) {
    return (
      <mesh>
        <octahedronGeometry args={[0.35, 0]} />
        <meshBasicMaterial color={material.color} wireframe />
      </mesh>
    );
  }
  return (
    <group ref={holder}>
      <primitive object={root} />
    </group>
  );
}

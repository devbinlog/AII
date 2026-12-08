"use client";

// Procedural 3D objects for the spatial runtime + the trusted glTF model wrapper.
// Every generator builds its own geometry/materials per mount (R3F disposes them on
// unmount), so two views of the same asset never share a mutable material.

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { DoubleSide, Mesh, MeshStandardMaterial, type Group, type Object3D } from "three";
import type { ProceduralGenerator } from "@/lib/spatial/types";
import type { ResolvedMaterial, ResolvedSource } from "@/lib/spatial/resolve";
import type { PlacementAudioEffect } from "@/lib/spatial/audio-runtime";
import { loadTrustedGlb } from "./gltf-loader";

interface GenProps {
  material: ResolvedMaterial;
  /** Extra emissive intensity for hover/selection feedback. */
  boost: number;
  params: Record<string, number>;
}

/**
 * WS-15: the transient audio offsets of the placement being drawn (null = no sound mapping,
 * and always null in the Studio builder's editing canvas). Read inside useFrame only.
 */
export const AudioEffectContext = createContext<PlacementAudioEffect | null>(null);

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

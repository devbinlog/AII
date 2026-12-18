"use client";

// Scene pieces shared by the fan viewer (spatial-canvas.tsx) and the Studio builder
// (editor/editor-canvas.tsx), so both draw the same environment, lights and objects.

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { ContactShadows, Environment as DreiEnvironment, Lightformer } from "@react-three/drei";
import { BackSide, CanvasTexture, SRGBColorSpace, type Light } from "three";
import type { ResolvedScene } from "@/lib/spatial/resolve";

type Environment = ResolvedScene["environment"];
type Lighting = ResolvedScene["lighting"];

export function GalleryFloor() {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <circleGeometry args={[14, 64]} />
        <meshStandardMaterial color="#0d0f14" roughness={0.95} />
      </mesh>
      {[3, 6, 9].map((r) => (
        <mesh key={r} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
          <ringGeometry args={[r, r + 0.02, 96]} />
          <meshBasicMaterial color="#1f2533" />
        </mesh>
      ))}
      <mesh position={[0, 4, 0]}>
        <cylinderGeometry args={[13, 13, 8, 64, 1, true]} />
        <meshStandardMaterial color="#0a0c11" side={BackSide} roughness={1} />
      </mesh>
    </group>
  );
}

/** WS-15: reads the transient light gain (fraction added to each light's intensity); absent in the builder. */
export type LightGain = () => number;

export function SceneLights({ lighting, gain }: { lighting: Lighting; gain?: LightGain }) {
  const refs = useRef<(Light | null)[]>([]);
  useFrame(() => {
    if (!gain) return;
    const g = gain();
    lighting.lights.forEach((l, i) => {
      const light = refs.current[i];
      // WS-18: a scene can scope the sound response to some lights (e.g. the rim only).
      const want = l.intensity * (1 + (l.audioReactive ? g : 0));
      if (light && light.intensity !== want) light.intensity = want;
    });
  });
  const at = (i: number) => (el: Light | null) => {
    refs.current[i] = el;
  };
  return (
    <>
      <ambientLight intensity={lighting.ambient} />
      {lighting.lights.map((l, i) =>
        l.kind === "directional" ? (
          <directionalLight key={i} ref={at(i)} position={l.position} color={l.color} intensity={l.intensity} />
        ) : l.kind === "point" ? (
          <pointLight key={i} ref={at(i)} position={l.position} color={l.color} intensity={l.intensity} distance={30} decay={2} />
        ) : (
          <spotLight key={i} ref={at(i)} position={l.position} color={l.color} intensity={l.intensity} angle={0.55} penumbra={0.7} distance={30} decay={2} />
        )
      )}
    </>
  );
}

/**
 * WS-18 "stage" floor: a dark satin disc whose centre is lifted by a radial pool texture
 * (drawn once into a small canvas), soft contact shadows rendered ONCE (frames = 1), and no
 * wall — the fog carries the depth. Tuned to read on phones as well as desktop.
 */
/** WS-18 quality tier: "low" (touch devices) halves the one-off shadow and reflection bakes. */
export type StageQuality = "high" | "low";

export function StageFloor({ background, quality = "high" }: { background: string; quality?: StageQuality }) {
  const pool = useMemo(() => {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, "rgba(255,255,255,0.16)");
    g.addColorStop(0.35, "rgba(255,255,255,0.06)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    const t = new CanvasTexture(c);
    t.colorSpace = SRGBColorSpace;
    return t;
  }, []);
  // The texture is created here (not by R3F): dispose it with the floor.
  useEffect(() => () => pool?.dispose(), [pool]);
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.002, 0]}>
        <circleGeometry args={[18, 96]} />
        <meshStandardMaterial color={background} metalness={0.2} roughness={0.5} envMapIntensity={0.12} />
      </mesh>
      {pool && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.003, -0.4]}>
          <circleGeometry args={[7.5, 64]} />
          <meshBasicMaterial map={pool} transparent depthWrite={false} toneMapped={false} />
        </mesh>
      )}
      <ContactShadows position={[0, 0.006, 0]} scale={18} far={4} blur={2.4} opacity={0.75} resolution={quality === "low" ? 256 : 512} frames={1} color="#000000" />
    </group>
  );
}

/**
 * WS-18 studio reflections: soft light panels rendered once into the scene environment map,
 * so metal and satin surfaces show form-revealing highlights. No HDR file, no network.
 */
export function StudioReflections({ intensity, tint, quality = "high" }: { intensity: number; tint: string; quality?: StageQuality }) {
  return (
    <DreiEnvironment resolution={quality === "low" ? 64 : 128} frames={1} environmentIntensity={intensity}>
      {/* Key softbox above-front, a long strip on the right, a cool fill on the left, a tinted rim behind. */}
      <Lightformer form="rect" intensity={2.2} color="#fff6ec" position={[0, 6, 4]} rotation={[-Math.PI / 3, 0, 0]} scale={[8, 3, 1]} />
      <Lightformer form="rect" intensity={1.4} color="#ffffff" position={[7, 2.5, 0]} rotation={[0, -Math.PI / 2, 0]} scale={[1.2, 8, 1]} />
      <Lightformer form="rect" intensity={0.6} color="#9fb4ff" position={[-7, 2, 1]} rotation={[0, Math.PI / 2, 0]} scale={[4, 4, 1]} />
      <Lightformer form="ring" intensity={2.4} color={tint} position={[0, 3, -8]} scale={4} />
    </DreiEnvironment>
  );
}

/** Background colour, fog, lights, reflections and floor of a scene. */
export function SceneBackdrop({ environment, lighting, lightGain, quality = "high" }: { environment: Environment; lighting: Lighting; lightGain?: LightGain; quality?: StageQuality }) {
  return (
    <>
      <color attach="background" args={[environment.background]} />
      {environment.fog && <fog attach="fog" args={[environment.background, environment.fog.near, environment.fog.far]} />}
      <SceneLights lighting={lighting} {...(lightGain ? { gain: lightGain } : {})} />
      {environment.reflections && <StudioReflections intensity={environment.reflections.intensity} tint={environment.reflections.tint} quality={quality} />}
      {environment.floor === "gallery" && <GalleryFloor />}
      {environment.floor === "stage" && <StageFloor background={environment.background} quality={quality} />}
    </>
  );
}

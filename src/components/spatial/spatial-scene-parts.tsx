"use client";

// Scene pieces shared by the fan viewer (spatial-canvas.tsx) and the Studio builder
// (editor/editor-canvas.tsx), so both draw the same environment, lights and objects.

import { BackSide } from "three";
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

export function SceneLights({ lighting }: { lighting: Lighting }) {
  return (
    <>
      <ambientLight intensity={lighting.ambient} />
      {lighting.lights.map((l, i) =>
        l.kind === "directional" ? (
          <directionalLight key={i} position={l.position} color={l.color} intensity={l.intensity} />
        ) : l.kind === "point" ? (
          <pointLight key={i} position={l.position} color={l.color} intensity={l.intensity} distance={30} decay={2} />
        ) : (
          <spotLight key={i} position={l.position} color={l.color} intensity={l.intensity} angle={0.55} penumbra={0.7} distance={30} decay={2} />
        )
      )}
    </>
  );
}

/** Background colour, fog, lights and floor of a scene. */
export function SceneBackdrop({ environment, lighting }: { environment: Environment; lighting: Lighting }) {
  return (
    <>
      <color attach="background" args={[environment.background]} />
      {environment.fog && <fog attach="fog" args={[environment.background, environment.fog.near, environment.fog.far]} />}
      <SceneLights lighting={lighting} />
      {environment.floor === "gallery" && <GalleryFloor />}
    </>
  );
}

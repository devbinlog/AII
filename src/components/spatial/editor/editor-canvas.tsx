"use client";

// WS-13 builder viewport. Draws the draft with the SAME scene parts and object
// renderers as the fan viewer (spatial-scene-parts / spatial-objects); adds editor-only
// tools that never reach the viewer: TransformControls gizmo, grid, selection marker,
// view presets. Renders on demand: nothing animates while you are not editing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, addAfterEffect, useThree, type ThreeEvent } from "@react-three/fiber";
import { Grid, OrbitControls, TransformControls } from "@react-three/drei";
import { type Group, type Object3D, Vector3 } from "three";
import type { CameraPose } from "@/lib/spatial/camera";
import { focusPose, roundVec } from "@/lib/spatial/camera";
import { effectiveMaterial, resolveColor, resolveMaterial, resolveSource, type BrandPalette } from "@/lib/spatial/resolve";
import type { Asset3D, Placement3D, Scene3D, Vec3 } from "@/lib/spatial/types";
import { GltfObject, ProceduralObject } from "../spatial-objects";
import { SceneBackdrop } from "../spatial-scene-parts";

export type GizmoMode = "translate" | "rotate" | "scale";
export type ViewPreset = "perspective" | "front" | "top" | "side";
export type EditorViewCommand = { kind: "preset"; view: ViewPreset; nonce: number } | { kind: "focus"; nonce: number } | { kind: "scene"; nonce: number };

export interface LiveTransform {
  position: Vec3;
  rotation: Vec3;
  scale: number;
}

export interface EditorCanvasProps {
  scene: Scene3D;
  assets: Asset3D[];
  palette: BrandPalette;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  gizmo: GizmoMode;
  space: "world" | "local";
  snap: boolean;
  showGrid: boolean;
  view: EditorViewCommand | null;
  /** Gizmo drag lifecycle: start (remember the document), live values, end (one history step). */
  onDragStart: () => void;
  onDrag: (t: LiveTransform) => void;
  onDragEnd: () => void;
  /** Lets the editor read the current viewport camera ("Save as starting camera"). */
  poseRef: React.MutableRefObject<(() => CameraPose) | null>;
  diagnostics: (key: string, value: string) => void;
}

interface ControlsLike {
  target: Vector3;
  update: () => void;
}

function EditorObject({
  placement,
  asset,
  palette,
  selected,
  register,
  onSelect,
  blockPick,
}: {
  placement: Placement3D;
  asset: Asset3D | undefined;
  palette: BrandPalette;
  selected: boolean;
  register: (id: string, o: Object3D | null) => void;
  onSelect: (id: string) => void;
  blockPick: () => boolean;
}) {
  const material = useMemo(() => {
    // Asset default + this placement's override (WS-14) — the same rule the viewer uses.
    const m = resolveMaterial(effectiveMaterial(asset?.material ?? { color: "#888888" }, placement.materialOverride), palette);
    // Hidden placements stay editable but are drawn as ghosts (the viewer skips them).
    return placement.visible ? m : { ...m, opacity: Math.min(m.opacity, 0.22) };
  }, [asset, palette, placement.visible, placement.materialOverride]);
  const source = useMemo(() => (asset ? resolveSource(asset).source : null), [asset]);
  const radius = asset?.bounds.radius ?? 0.5;
  // Stable ref callback: an inline one would detach/re-attach on every render.
  const ref = useCallback((o: Object3D | null) => register(placement.placementId, o), [register, placement.placementId]);
  if (!source) return null;
  return (
    <group
      ref={ref}
      position={placement.position}
      rotation={placement.rotation}
      scale={placement.scale}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        if (e.delta > 6 || blockPick()) return;
        e.stopPropagation();
        onSelect(placement.placementId);
      }}
    >
      {source.kind === "procedural" ? (
        <ProceduralObject generator={source.generator} params={source.params} material={material} boost={selected ? 0.35 : 0} />
      ) : (
        <GltfObject source={source} material={material} boost={selected ? 0.35 : 0} onStatus={() => {}} />
      )}
      {selected && (
        <mesh raycast={() => null}>
          <sphereGeometry args={[radius * 1.15, 20, 14]} />
          <meshBasicMaterial color="#f5f5f0" wireframe transparent opacity={0.25} />
        </mesh>
      )}
    </group>
  );
}

const PRESET_DIRS: Record<ViewPreset, Vec3> = {
  perspective: [0.55, 0.45, 1],
  front: [0, 0.0001, 1],
  top: [0, 1, 0.0001],
  side: [1, 0.0001, 0],
};

function ViewRig({ scene, selectedId, view, poseRef, objects }: Pick<EditorCanvasProps, "scene" | "selectedId" | "view" | "poseRef"> & { objects: React.MutableRefObject<Map<string, Object3D>> }) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const controls = useThree((s) => s.controls) as unknown as ControlsLike | null;

  useEffect(() => {
    poseRef.current = () => ({
      position: roundVec([camera.position.x, camera.position.y, camera.position.z]),
      target: controls ? roundVec([controls.target.x, controls.target.y, controls.target.z]) : [...scene.camera.target],
    });
    return () => {
      poseRef.current = null;
    };
  }, [camera, controls, poseRef, scene.camera.target]);

  useEffect(() => {
    if (!view || !controls) return;
    const target = new Vector3(controls.target.x, controls.target.y, controls.target.z);
    let pose: CameraPose | null = null;
    if (view.kind === "scene") pose = { position: [...scene.camera.position], target: [...scene.camera.target] };
    else if (view.kind === "preset") {
      const d = PRESET_DIRS[view.view];
      const dist = view.view === "perspective" ? 12 : 14;
      const n = Math.hypot(...d);
      const t: Vec3 = view.view === "perspective" ? [0, 1, 0] : [target.x, view.view === "top" ? 0 : 1, target.z];
      pose = { position: [t[0] + (d[0] / n) * dist, t[1] + (d[1] / n) * dist, t[2] + (d[2] / n) * dist], target: t };
    } else if (view.kind === "focus" && selectedId) {
      const o = objects.current.get(selectedId);
      if (o) {
        const p = new Vector3();
        o.getWorldPosition(p);
        pose = focusPose(
          { position: [camera.position.x, camera.position.y, camera.position.z], target: [target.x, target.y, target.z] },
          [p.x, p.y, p.z],
          Math.max(0.5, o.scale.x * 0.8),
          { fov: 50, minDistance: 1.5, maxDistance: 40 }
        );
      }
    }
    if (!pose) return;
    camera.position.set(...pose.position);
    controls.target.set(...pose.target);
    controls.update();
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a view command runs once per nonce
  }, [view, controls]);
  return null;
}

/** Writes diagnostics after each rendered frame (no React state per frame). */
function Probe({ selectedId, objects, diagnostics }: { selectedId: string | null; objects: React.MutableRefObject<Map<string, Object3D>>; diagnostics: EditorCanvasProps["diagnostics"] }) {
  const get = useThree((s) => s.get);
  const v = useMemo(() => new Vector3(), []);
  const frames = useRef(0);
  useEffect(
    () =>
      addAfterEffect(() => {
        const { camera, size, gl, controls } = get();
        frames.current += 1;
        diagnostics("frames", String(frames.current));
        const t = (controls as unknown as ControlsLike | null)?.target;
        diagnostics(
          "camera",
          JSON.stringify({ position: roundVec([camera.position.x, camera.position.y, camera.position.z]), target: t ? roundVec([t.x, t.y, t.z]) : null })
        );
        const screen: Record<string, [number, number]> = {};
        for (const [id, o] of objects.current) {
          o.getWorldPosition(v);
          v.project(camera);
          screen[id] = [Math.round(((v.x + 1) / 2) * size.width), Math.round(((1 - v.y) / 2) * size.height)];
        }
        diagnostics("screen", JSON.stringify(screen));
        diagnostics("stats", JSON.stringify({ calls: gl.info.render.calls, triangles: gl.info.render.triangles, geometries: gl.info.memory.geometries }));
      }),
    [get, diagnostics, objects, v]
  );
  useEffect(() => diagnostics("selectedObject", selectedId ?? ""), [selectedId, diagnostics]);
  return null;
}

/** Clicking the gizmo or finishing a drag must not deselect via onPointerMissed. */
function useDragGuard() {
  const until = useRef(0);
  const dragging = useRef(false);
  return {
    start() {
      dragging.current = true;
    },
    end() {
      dragging.current = false;
      until.current = performance.now() + 250;
    },
    blocked: () => dragging.current || performance.now() < until.current,
  };
}

export function EditorCanvas(props: EditorCanvasProps) {
  const { scene, assets, palette, selectedId, onSelect, gizmo, space, snap, showGrid, view, poseRef, diagnostics } = props;
  const objects = useRef(new Map<string, Object3D>());
  const guard = useDragGuard();
  const assetById = useMemo(() => new Map(assets.map((a) => [a.assetId, a])), [assets]);
  const environment = useMemo(
    () => ({
      background: resolveColor(scene.environment.background, palette),
      fog: scene.environment.fog,
      floor: scene.environment.floor,
      // WS-18: the builder shows the same studio reflections as the viewer.
      reflections: scene.environment.reflections
        ? { intensity: scene.environment.reflections.intensity, tint: resolveColor(scene.environment.reflections.tint, palette) }
        : null,
    }),
    [scene.environment, palette]
  );
  const lighting = useMemo(
    () => ({ ambient: scene.lighting.ambient, lights: scene.lighting.lights.map((l) => ({ kind: l.kind, position: l.position, color: resolveColor(l.color, palette), intensity: l.intensity, audioReactive: false })) }),
    [scene.lighting, palette]
  );
  // The gizmo needs the selected object's Object3D, which exists only after that object
  // mounted (e.g. right after "Add"): re-render once when the selected one registers.
  // (Objects mount rarely — add, duplicate, undo — so one extra render per mount is cheap.)
  const [registry, setRegistry] = useState<ReadonlyMap<string, Object3D>>(() => new Map());
  const register = useMemo(
    () => (id: string, o: Object3D | null) => {
      if (o) objects.current.set(id, o);
      else objects.current.delete(id);
      setRegistry((m) => {
        if ((m.get(id) ?? null) === o) return m;
        const n = new Map(m);
        if (o) n.set(id, o);
        else n.delete(id);
        return n;
      });
    },
    []
  );
  // The editor view starts where fans start, then moves independently. Captured once:
  // a fresh array per render would make R3F re-apply it and snap the view back.
  const [start] = useState(() => ({ position: [...scene.camera.position] as Vec3, target: [...scene.camera.target] as Vec3 }));
  const selected = selectedId ? scene.placements.find((p) => p.placementId === selectedId) ?? null : null;
  const target = selected ? registry.get(selected.placementId) : undefined;
  const lastScale = useRef(1);

  useEffect(() => {
    lastScale.current = selected?.scale ?? 1;
  }, [selected?.scale]);

  const readLive = (o: Object3D): LiveTransform => {
    // Uniform scale is the stored contract: take the axis the user moved the most.
    const prev = lastScale.current;
    const axes = [o.scale.x, o.scale.y, o.scale.z];
    const s = axes.reduce((best, x) => (Math.abs(x - prev) > Math.abs(best - prev) ? x : best), prev);
    return { position: [o.position.x, o.position.y, o.position.z], rotation: [o.rotation.x, o.rotation.y, o.rotation.z], scale: s };
  };

  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.5]}
      camera={{ position: start.position, fov: 50, near: 0.1, far: 150 }}
      gl={{ antialias: true, preserveDrawingBuffer: process.env.NODE_ENV !== "production", powerPreference: "default" }}
      onPointerMissed={() => {
        if (!guard.blocked()) onSelect(null);
      }}
      style={{ touchAction: "none" }}
      data-testid="editor-canvas"
    >
      <SceneBackdrop environment={environment} lighting={lighting} />
      {showGrid && (
        <Grid position={[0, 0.006, 0]} args={[24, 24]} cellSize={0.5} cellThickness={0.5} cellColor="#2a3346" sectionSize={2} sectionThickness={1} sectionColor="#3d4a66" infiniteGrid={false} fadeDistance={40} />
      )}
      {scene.placements.map((p) => (
        <EditorObject
          key={p.placementId}
          placement={p}
          asset={assetById.get(p.assetId)}
          palette={palette}
          selected={p.placementId === selectedId}
          register={register}
          onSelect={onSelect}
          blockPick={guard.blocked}
        />
      ))}
      {selected && target && (
        <TransformControls
          key={`${selected.placementId}-${gizmo}`}
          object={target}
          mode={gizmo}
          space={space}
          translationSnap={snap ? 0.25 : null}
          rotationSnap={snap ? Math.PI / 12 : null}
          scaleSnap={snap ? 0.1 : null}
          size={0.85}
          onMouseDown={() => {
            guard.start();
            props.onDragStart();
            diagnostics("dragging", "true");
          }}
          onObjectChange={() => props.onDrag(readLive(target))}
          onMouseUp={() => {
            guard.end();
            props.onDragEnd();
            diagnostics("dragging", "false");
          }}
        />
      )}
      <OrbitControls makeDefault target={start.target} minDistance={1.5} maxDistance={40} maxPolarAngle={Math.PI / 2 + 0.3} />
      <ViewRig scene={scene} selectedId={selectedId} view={view} poseRef={poseRef} objects={objects} />
      <Probe selectedId={selectedId} objects={objects} diagnostics={diagnostics} />
    </Canvas>
  );
}

export type { Group };

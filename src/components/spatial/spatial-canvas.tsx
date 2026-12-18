"use client";

// WS-12 shared 3D runtime: one R3F canvas that renders any ResolvedScene.
// Viewer-only: selection/hover/camera — no editing (the Stage editor keeps its own
// drag tooling in components/stage/stage-canvas.tsx).
//
// Rendering strategy:
//   frameloop "always"  while visible AND (some object has idle motion AND motion is allowed,
//                       OR sound is playing and the scene has audio mappings — WS-15)
//   frameloop "demand"  otherwise (renders on input, prop changes, camera moves, one-shot animations)
//   frameloop "never"   while paused (offscreen / tab hidden)

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, addAfterEffect, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls, PerformanceMonitor } from "@react-three/drei";
import { type Group, Vector3 } from "three";
import { clampPanTarget, dolly, easeInOutCubic, flightDuration, framePose, focusPose, initialPose, interpolatePose, orbit, roundVec, type CameraPose } from "@/lib/spatial/camera";
import type { ResolvedPlacement, ResolvedScene } from "@/lib/spatial/resolve";
import type { AnimationKind, Vec3 } from "@/lib/spatial/types";
import { createAudioReactor, type AudioReactor, type PlacementAudioEffect } from "@/lib/spatial/audio-runtime";
import { SILENT_FEATURES } from "@/lib/audio/features";
import type { AudioFeatureSource } from "@/lib/audio/engine";
import { AudioEffectContext, GltfObject, ProceduralObject, type GltfStatus } from "./spatial-objects";
import { SpatialLiveContext, publishLevels, type SpatialLive } from "./spatial-live";
import { spatialKeys, spatialSession } from "./spatial-session";
import { SceneBackdrop, type LightGain } from "./spatial-scene-parts";

export type CameraCommand =
  | { kind: "reset"; nonce: number }
  | { kind: "focus"; placementId: string; nonce: number }
  | { kind: "orbit"; dAzimuth: number; dPolar: number; nonce: number }
  | { kind: "dolly"; factor: number; nonce: number }
  /** WS-17: leave a focused object — fly back to the view the focus started from (if the viewer has not moved since). */
  | { kind: "unfocus"; nonce: number };

export interface AnimationTrigger {
  animation: AnimationKind;
  durationMs: number;
  nonce: number;
}

/** WS-15: where audio features come from and whether the scene should react right now. */
export interface SpatialAudioInput {
  source: AudioFeatureSource;
  /** Sound playing (or test features injected) AND the viewer's "3D reacts" switch on. */
  active: boolean;
  /** Effect strength 0..1 chosen by the viewer. */
  intensity: number;
}

export interface SpatialCanvasProps {
  scene: ResolvedScene;
  selectedId: string | null;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  /** Click/tap on a selectable object (id) or on empty space (null). */
  onPick: (id: string | null) => void;
  command: CameraCommand | null;
  animations: Record<string, AnimationTrigger>;
  reducedMotion: boolean;
  paused: boolean;
  /** "page-scroll": vertical swipes scroll the page, no wheel/pinch zoom (embedded). "full": all gestures (immersive). */
  gestureMode: "page-scroll" | "full";
  maxDpr: number;
  /** Diagnostics sink (frames, camera, projected positions, renderer stats) — written outside React state. */
  diagnostics: (key: string, value: string) => void;
  onGltfStatus?: (placementId: string, status: GltfStatus, detail?: string) => void;
  onContextLost?: () => void;
  /** WS-15: sound reactivity (absent = the scene is drawn exactly as in WS-12..14). */
  audio?: SpatialAudioInput | null;
}

interface ControlsLike {
  target: Vector3;
  enabled: boolean;
  update: () => void;
  addEventListener: (type: "change" | "end" | "start", fn: () => void) => void;
  removeEventListener: (type: "change" | "end" | "start", fn: () => void) => void;
}

/** Aspect ratio the scene compositions are framed for; narrower viewports back the camera off. */
const REF_ASPECT = 1.35;

/** Artist-namespaced: continuity never crosses from one artist to another. */
const sceneKey = (s: ResolvedScene) => spatialKeys.scene(s);

function SpatialObject({
  artistId,
  placement,
  fx,
  highlight,
  trigger,
  reducedMotion,
  onHover,
  onPick,
  onGltfStatus,
}: {
  artistId: string;
  /** Transient audio offsets for this placement (null = no mapping). */
  fx: PlacementAudioEffect | null;
  placement: ResolvedPlacement;
  highlight: 0 | 1 | 2;
  trigger: AnimationTrigger | undefined;
  reducedMotion: boolean;
  onHover: (id: string | null) => void;
  onPick: (id: string | null) => void;
  onGltfStatus?: SpatialCanvasProps["onGltfStatus"];
}) {
  const inner = useRef<Group>(null);
  const invalidate = useThree((s) => s.invalidate);
  const spin = useRef(placement.idle?.animation === "spin" ? spatialSession.getSpin(artistId, placement.assetId) ?? 0 : 0);
  const clock = useRef(0);
  const oneShot = useRef<{ animation: AnimationKind; start: number; duration: number } | null>(null);

  useEffect(() => {
    if (!trigger || reducedMotion) return;
    oneShot.current = { animation: trigger.animation, start: performance.now(), duration: trigger.durationMs };
    invalidate();
  }, [trigger, reducedMotion, invalidate]);

  useEffect(() => {
    const id = placement.assetId;
    const s = spin;
    return () => {
      if (placement.idle?.animation === "spin") spatialSession.setSpin(artistId, id, s.current);
    };
  }, [artistId, placement.assetId, placement.idle]);

  useFrame((_, delta) => {
    const g = inner.current;
    if (!g) return;
    const dt = Math.min(delta, 0.1);
    let rotY = 0;
    let lift = 0;
    let scale = 1;
    const idle = placement.idle;
    if (idle && !reducedMotion) {
      clock.current += dt * idle.speed;
      if (idle.animation === "spin") spin.current += dt * idle.speed;
      if (idle.animation === "float") lift = Math.sin(clock.current * 2) * 0.12;
      if (idle.animation === "pulse") scale = 1 + Math.sin(clock.current * Math.PI * 2) * 0.035;
    }
    rotY = spin.current;
    const shot = oneShot.current;
    if (shot) {
      const p = Math.min(1, (performance.now() - shot.start) / shot.duration);
      const ease = 1 - Math.pow(1 - p, 3);
      if (shot.animation === "spin") rotY += ease * Math.PI * 2;
      if (shot.animation === "pulse") scale *= 1 + Math.sin(Math.PI * p) * 0.18;
      if (shot.animation === "float") lift += Math.sin(Math.PI * p) * 0.4;
      if (p >= 1) {
        if (shot.animation === "spin") spin.current += Math.PI * 2;
        oneShot.current = null;
      } else invalidate();
    }
    // Audio offsets are added on the inner group only; the stored transform is never touched.
    if (fx) {
      rotY += fx.rotation;
      scale *= 1 + fx.scale;
    }
    g.rotation.y = rotY;
    g.position.y = lift;
    g.scale.setScalar(scale);
  });

  const boost = highlight === 2 ? 1.1 : highlight === 1 ? 0.55 : 0;
  const hitR = placement.radius / placement.scale;
  return (
    <group position={placement.position} rotation={placement.rotation} scale={placement.scale} userData={{ placementId: placement.placementId }}>
      <group ref={inner}>
        <AudioEffectContext.Provider value={fx}>
        {placement.source.kind === "procedural" ? (
          <ProceduralObject generator={placement.source.generator} params={placement.source.params} material={placement.material} boost={boost} />
        ) : (
          <GltfObject
            source={placement.source}
            material={placement.material}
            boost={boost}
            onStatus={(s, d) => onGltfStatus?.(placement.placementId, s, d)}
          />
        )}
        </AudioEffectContext.Provider>
      </group>
      {placement.selectable && (
        <mesh
          visible={false}
          position={[0, placement.kind === "campaign" ? 1.1 : 0, 0]}
          onPointerOver={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            onHover(placement.placementId);
          }}
          onPointerOut={() => onHover(null)}
          onClick={(e: ThreeEvent<MouseEvent>) => {
            // A drag that started on the object orbits the camera; it is not a pick.
            if (e.delta > 6) return;
            e.stopPropagation();
            onPick(placement.placementId);
          }}
        >
          <sphereGeometry args={[hitR, 16, 12]} />
          <meshBasicMaterial />
        </mesh>
      )}
      {highlight === 2 && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, placement.kind === "campaign" ? 0.02 : -hitR * 0.95, 0]}>
          <ringGeometry args={[hitR * 0.9, hitR * 0.96, 64]} />
          <meshBasicMaterial color="#f5f5f0" transparent opacity={0.85} />
        </mesh>
      )}
    </group>
  );
}

/** Camera commands (reset/focus/orbit/zoom), eased moves, pan clamp, persistence and gesture mode. */
function CameraRig({
  scene,
  command,
  reducedMotion,
  gestureMode,
  diagnostics,
}: Pick<SpatialCanvasProps, "scene" | "command" | "reducedMotion" | "gestureMode" | "diagnostics">) {
  const camera = useThree((s) => s.camera);
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const controls = useThree((s) => s.controls) as unknown as ControlsLike | null;
  /** WS-17: the running eased flight (interrupted by any direct camera input). */
  const flight = useRef<{ from: CameraPose; to: CameraPose; start: number; duration: number; persist: boolean } | null>(null);
  /** The view a focus flight started from, kept until the viewer moves the camera themselves. */
  const beforeFocus = useRef<CameraPose | null>(null);
  const key = sceneKey(scene);
  /** The scene's initial pose, backed off for narrow viewports (used on first view and Reset). */
  const home = useCallback(() => {
    const { width, height } = get().size;
    // WS-18: narrow viewports frame the selectable content (see framePose) instead of a fixed back-off.
    const items = scene.placements
      .filter((p) => p.selectable)
      .map((p) => ({ center: [p.position[0], p.position[1] + (p.kind === "campaign" ? 1.15 * p.scale : 0), p.position[2]] as Vec3, radius: p.radius }));
    return framePose(initialPose(scene.camera), width / Math.max(1, height), REF_ASPECT, scene.camera, items);
  }, [get, scene.camera, scene.placements]);

  const current = (): CameraPose => ({
    position: [camera.position.x, camera.position.y, camera.position.z],
    target: controls ? [controls.target.x, controls.target.y, controls.target.z] : scene.camera.target,
  });

  // Restore the pose this scene was left in (Back/Forward, return visits).
  useEffect(() => {
    if (!controls) return;
    const saved = spatialSession.getCamera(key);
    const pose = saved ? { position: saved.position, target: clampPanTarget(saved.target, scene.camera) } : home();
    camera.position.set(...pose.position);
    controls.target.set(...pose.target);
    controls.update();
    invalidate();
    // OrbitControls sets touch-action:none on the element it listens to (R3F's event source,
    // not the <canvas>); touch-action intersects down the tree, so both must be set.
    // Embedded views hand vertical swipes back to the page; horizontal drags still orbit.
    const touchAction = gestureMode === "page-scroll" ? "pan-y" : "none";
    const { gl, events } = get();
    for (const el of [gl.domElement, events.connected as unknown]) if (el instanceof HTMLElement) el.style.touchAction = touchAction;
    const onChange = () => {
      const t = controls.target;
      const c = clampPanTarget([t.x, t.y, t.z], scene.camera);
      if (c[0] !== t.x || c[1] !== t.y || c[2] !== t.z) t.set(...c);
    };
    const onEnd = () => spatialSession.setCamera(key, { position: roundVec([camera.position.x, camera.position.y, camera.position.z]), target: roundVec([controls.target.x, controls.target.y, controls.target.z]) });
    // Direct input (drag, wheel, pinch) takes over at once: the running flight stops where
    // it is, and "back to the previous view" is forgotten because the viewer chose a new one.
    const onStart = () => {
      flight.current = null;
      beforeFocus.current = null;
    };
    controls.addEventListener("change", onChange);
    controls.addEventListener("end", onEnd);
    controls.addEventListener("start", onStart);
    return () => {
      controls.removeEventListener("change", onChange);
      controls.removeEventListener("end", onEnd);
      controls.removeEventListener("start", onStart);
    };
  }, [controls, camera, get, home, key, scene.camera, gestureMode, invalidate]);

  useEffect(() => {
    if (!command || !controls) return;
    const now = current();
    let next: CameraPose | null = null;
    if (command.kind === "reset") {
      next = home();
      spatialSession.clearCamera(key);
      beforeFocus.current = null;
    } else if (command.kind === "focus") {
      const p = scene.placements.find((x) => x.placementId === command.placementId);
      if (p) {
        const center: Vec3 = [p.position[0], p.position[1] + (p.kind === "campaign" ? 1.15 * p.scale : 0), p.position[2]];
        next = focusPose(now, center, p.radius, scene.camera);
        next = { ...next, target: clampPanTarget(next.target, { target: scene.camera.target, panRadius: Math.max(scene.camera.panRadius, 6) }) };
        // Chained focus moves keep the ORIGINAL overview as the way back.
        beforeFocus.current ??= now;
      }
    } else if (command.kind === "unfocus") {
      next = beforeFocus.current;
      beforeFocus.current = null;
    } else if (command.kind === "orbit") next = orbit(now, scene.camera, command.dAzimuth, command.dPolar);
    else if (command.kind === "dolly") next = dolly(now, scene.camera, command.factor);
    if (!next) return;
    const persist = command.kind !== "reset";
    if (reducedMotion) {
      // Reduced motion: no camera animation — the view changes in one step.
      flight.current = null;
      camera.position.set(...next.position);
      controls.target.set(...next.target);
      controls.update();
      if (persist) spatialSession.setCamera(key, { position: roundVec(next.position), target: roundVec(next.target) });
      // The pose changed without a frame. If the canvas is paused (off-screen: frameloop
      // "never"), invalidate() renders nothing and the per-frame camera diagnostic would keep
      // the previous pose, so report the camera that was actually set here as well.
      const t = controls.target;
      diagnostics("camera", JSON.stringify({ position: roundVec([camera.position.x, camera.position.y, camera.position.z]), target: roundVec([t.x, t.y, t.z]) }));
    } else {
      // A new command starts from wherever the camera is now (including mid-flight).
      const quick = command.kind === "orbit" || command.kind === "dolly";
      flight.current = { from: now, to: next, start: performance.now(), duration: flightDuration(now, next, quick) * 1000, persist };
    }
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a command runs once per nonce
  }, [command, controls]);

  useFrame(() => {
    const f = flight.current;
    if (!f || !controls) return;
    const p = Math.min(1, (performance.now() - f.start) / Math.max(1, f.duration));
    const pose = interpolatePose(f.from, f.to, easeInOutCubic(p));
    camera.position.set(...pose.position);
    controls.target.set(...pose.target);
    controls.update();
    if (p >= 1) {
      flight.current = null;
      if (f.persist) spatialSession.setCamera(key, { position: roundVec(f.to.position), target: roundVec(f.to.target) });
    } else invalidate();
  });
  return null;
}

/** Hover cursor follows React state (no DOM writes inside pointer handlers). */
function CursorSync({ hovered }: { hovered: boolean }) {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const el = get().gl.domElement;
    el.style.cursor = hovered ? "pointer" : "";
    return () => {
      el.style.cursor = "";
    };
  }, [hovered, get]);
  return null;
}

/** Reports diagnostics through the sink each rendered frame (no React state updates per frame). */
function Probe({ scene, diagnostics }: { scene: ResolvedScene; diagnostics: SpatialCanvasProps["diagnostics"] }) {
  const camera = useThree((s) => s.camera);
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const controls = useThree((s) => s.controls) as unknown as ControlsLike | null;
  const v = useMemo(() => new Vector3(), []);
  const frames = useRef(0);
  const win = useRef({ start: 0, frames: 0 });
  const fps = useRef(0);
  // Renderer counters are read AFTER the frame is drawn (useFrame runs before render).
  // fps is averaged over ~1 s of rendered frames — meaningful only while frameloop="always".
  useEffect(
    () =>
      addAfterEffect(() => {
        const now = performance.now();
        if (win.current.start === 0) win.current.start = now;
        win.current.frames += 1;
        if (now - win.current.start >= 1000) {
          fps.current = Math.round((win.current.frames * 1000) / (now - win.current.start));
          win.current = { start: now, frames: 0 };
        }
        const gl = get().gl;
        const info = gl.info;
        diagnostics(
          "stats",
          JSON.stringify({
            fps: fps.current,
            calls: info.render.calls,
            triangles: info.render.triangles,
            geometries: info.memory.geometries,
            textures: info.memory.textures,
            programs: info.programs?.length ?? 0,
            dpr: gl.getPixelRatio(),
          })
        );
      }),
    [get, diagnostics]
  );
  useFrame(() => {
    frames.current += 1;
    diagnostics("frames", String(frames.current));
    const t = controls?.target;
    diagnostics("camera", JSON.stringify({ position: roundVec([camera.position.x, camera.position.y, camera.position.z]), target: t ? roundVec([t.x, t.y, t.z]) : null }));
    const screen: Record<string, [number, number, boolean]> = {};
    for (const p of scene.placements) {
      if (!p.selectable) continue;
      v.set(p.position[0], p.position[1] + (p.kind === "campaign" ? 1.1 * p.scale : 0), p.position[2]).project(camera);
      const on = v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
      screen[p.placementId] = [Math.round(((v.x + 1) / 2) * size.width), Math.round(((1 - v.y) / 2) * size.height), on];
    }
    diagnostics("screen", JSON.stringify(screen));
  });
  return null;
}

/**
 * WS-15: advances the scene's audio reactor once per rendered frame. Features are sampled by
 * the source at its own rate (the engine throttles the FFT); offsets are written into the
 * reactor's objects, never into React state. When the sound stops it keeps the demand loop
 * going until every offset is back at exactly 0.
 */
function AudioDriver({
  reactor,
  audio,
  reducedMotion,
  diagnostics,
  live,
}: {
  reactor: AudioReactor;
  audio: SpatialAudioInput;
  reducedMotion: boolean;
  diagnostics: SpatialCanvasProps["diagnostics"];
  /** WS-17: band levels published to generators that read the bands themselves (sound-ribbon). */
  live: SpatialLive;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const resting = useRef(true);
  useEffect(() => invalidate(), [audio.active, invalidate]);
  useFrame((_, delta) => {
    const f = audio.active ? audio.source.read(performance.now()) : SILENT_FEATURES;
    // Same source and the same viewer strength as the mappings; the generator smooths itself.
    const k = audio.active ? Math.min(1, Math.max(0, Number.isFinite(audio.intensity) ? audio.intensity : 1)) : 0;
    publishLevels(live, f, k);
    const moving = reactor.step(f, delta, { reducedMotion, intensity: audio.intensity });
    if (!audio.active && moving) invalidate();
    if (moving || audio.active || !resting.current) {
      const r = (v: number) => Math.round(v * 1000) / 1000;
      diagnostics(
        "audio",
        JSON.stringify({ active: audio.active, features: { bass: r(f.bass), mid: r(f.mid), treble: r(f.treble), rms: r(f.rms), peak: r(f.peak) }, ...reactor.snapshot() })
      );
    }
    resting.current = !moving && !audio.active;
  });
  return null;
}

function ContextWatch({ onLost }: { onLost?: () => void }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const el = gl.domElement;
    const lost = (e: Event) => {
      e.preventDefault();
      onLost?.();
    };
    el.addEventListener("webglcontextlost", lost);
    return () => el.removeEventListener("webglcontextlost", lost);
  }, [gl, onLost]);
  return null;
}

export function SpatialCanvas(props: SpatialCanvasProps) {
  const { scene, selectedId, hoveredId, onHover, onPick, command, animations, reducedMotion, paused, gestureMode, maxDpr, diagnostics } = props;
  const [dpr, setDpr] = useState(maxDpr);
  const idle = scene.placements.some((p) => p.idle);
  // One reactor per mounted scene: offsets never cross to another canvas, page or placement.
  const reactor = useMemo(() => createAudioReactor({ placements: scene.placements, lighting: scene.audio?.lighting ?? null }), [scene]);
  const lightGain = useCallback<LightGain>(() => reactor.light, [reactor]);
  const audio = props.audio ?? null;
  // WS-17: generators that read the bands directly make a scene sound-reactive on their own.
  const bandReader = scene.placements.some((p) => p.source.kind === "procedural" && p.source.generator === "sound-ribbon");
  const reacting = !!audio?.active && (reactor.reactive || bandReader);
  const frameloop = paused ? "never" : (idle && !reducedMotion) || reacting ? "always" : "demand";
  // Phones and tablets get the lighter ribbon mesh (fewer samples; same shape).
  const [quality] = useState<"high" | "low">(() => (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? "low" : "high"));
  const live = useMemo<SpatialLive>(() => ({ levels: { bass: 0, mid: 0, treble: 0 }, reducedMotion, quality, diagnostics }), [reducedMotion, quality, diagnostics]);
  // Initial pose is read once per mount; later changes go through CameraRig, never props.
  const [start] = useState<CameraPose>(() => spatialSession.getCamera(sceneKey(scene)) ?? initialPose(scene.camera));

  useEffect(() => diagnostics("frameloop", frameloop), [frameloop, diagnostics]);

  return (
    <Canvas
      frameloop={frameloop}
      dpr={[1, dpr]}
      camera={{ position: start.position, fov: scene.camera.fov, near: 0.1, far: 120 }}
      // preserveDrawingBuffer lets E2E read pixels back from the canvas; it costs a buffer
      // copy per frame on tile-based (mobile) GPUs, so production builds leave it off.
      gl={{ antialias: true, preserveDrawingBuffer: process.env.NODE_ENV !== "production", powerPreference: "default" }}
      onPointerMissed={() => onPick(null)}
      style={{ touchAction: gestureMode === "page-scroll" ? "pan-y" : "none" }}
      data-testid="spatial-canvas"
    >
      <PerformanceMonitor onDecline={() => setDpr(1)} onIncline={() => setDpr(maxDpr)} />
      {audio && (reactor.reactive || bandReader) && <AudioDriver reactor={reactor} audio={audio} reducedMotion={reducedMotion} diagnostics={diagnostics} live={live} />}
      <SceneBackdrop environment={scene.environment} lighting={scene.lighting} quality={quality} {...(scene.audio?.lighting ? { lightGain } : {})} />
      <SpatialLiveContext.Provider value={live}>
      {scene.placements.map((p) => (
        <SpatialObject
          key={p.placementId}
          artistId={scene.artistId}
          placement={p}
          fx={reactor.effectFor(p.placementId)}
          highlight={p.placementId === selectedId ? 2 : p.placementId === hoveredId ? 1 : 0}
          trigger={animations[p.placementId]}
          reducedMotion={reducedMotion}
          onHover={onHover}
          onPick={onPick}
          {...(props.onGltfStatus ? { onGltfStatus: props.onGltfStatus } : {})}
        />
      ))}
      </SpatialLiveContext.Provider>
      <OrbitControls
        makeDefault
        target={start.target}
        enablePan={scene.camera.enablePan && gestureMode === "full"}
        enableZoom={gestureMode === "full"}
        enableDamping={!reducedMotion}
        minDistance={scene.camera.minDistance}
        maxDistance={scene.camera.maxDistance}
        maxPolarAngle={scene.camera.maxPolarAngle}
        screenSpacePanning={false}
      />
      <CameraRig scene={scene} command={command} reducedMotion={reducedMotion} gestureMode={gestureMode} diagnostics={diagnostics} />
      <Probe scene={scene} diagnostics={diagnostics} />
      <CursorSync hovered={hoveredId !== null} />
      <ContextWatch {...(props.onContextLost ? { onLost: props.onContextLost } : {})} />
    </Canvas>
  );
}

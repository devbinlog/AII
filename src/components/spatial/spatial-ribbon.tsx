"use client";

// WS-17 "sound-ribbon": an audio-reactive ribbon sculpture drawn by the shared runtime.
//
// Allocation model: one BufferGeometry and one material per mount. Positions are rewritten
// in place (DynamicDrawUsage) only while something drives the ribbon (sound, pointer or the
// glide back to rest); a resting ribbon costs nothing per frame. The bounding sphere is fixed
// to the largest possible extent, so culling stays correct without per-frame recomputation.

import { useContext, useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Ray,
  Sphere,
  Vector2,
  Vector3,
  type Mesh,
  type MeshStandardMaterial,
} from "three";
import { createRibbonBuffers, ribbonShape, writeRibbon, type RibbonDrive } from "@/lib/spatial/ribbon";
import { REDUCED_MOTION_BRIGHTNESS } from "@/lib/spatial/audio-runtime";
import { SILENT_LEVELS, bounded, follow, roleDrive } from "@/lib/visual/contract";
import type { GenProps } from "./spatial-objects";
import { AudioEffectContext, SpatialLiveContext } from "./spatial-live";

/** Emissive added at full treble ("detail" lights the band's edges). */
const DETAIL_GLOW = 1.4;
/** A pointer that stops moving lets go of the ribbon after this long. */
const POINTER_HOLD_MS = 1400;

export function SoundRibbon({ material, boost, params }: GenProps) {
  const live = useContext(SpatialLiveContext);
  const fx = useContext(AudioEffectContext);
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);

  // Shape is derived from the stored (bounded) params; the key keeps it stable across renders.
  const paramKey = JSON.stringify(params);
  const shape = useMemo(() => ribbonShape(JSON.parse(paramKey) as Record<string, number>, live.quality), [paramKey, live.quality]);
  const speed = bounded(params["speed"], 0, 2, 1);
  const buffers = useMemo(() => createRibbonBuffers(shape), [shape]);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(buffers.positions, 3).setUsage(DynamicDrawUsage));
    g.setAttribute("color", new BufferAttribute(buffers.colors, 3));
    g.setIndex(new BufferAttribute(buffers.indices, 1));
    g.computeVertexNormals();
    g.boundingSphere = new Sphere(new Vector3(), buffers.maxRadius);
    return g;
  }, [buffers]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const mesh = useRef<Mesh>(null);
  const mat = useRef<MeshStandardMaterial>(null);
  // resting starts false so the first frame writes (and reports) the rest pose once, then idles.
  const state = useRef({ form: 0, rhythm: 0, detail: 0, glow: 0, ptr: 0, phase: 0, resting: false, diag: "" });
  const pointer = useRef({ ndc: new Vector2(), inside: false, lastMove: 0 });
  const tmp = useMemo(() => ({ ray: new Ray(), sphere: new Sphere(), hit: new Vector3(), centre: new Vector3(), local: new Vector3() }), []);

  // Pointer over the canvas (mouse, pen or touch drag). Local feedback only: it never picks.
  useEffect(() => {
    const el = gl.domElement;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      pointer.current.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      pointer.current.inside = true;
      pointer.current.lastMove = performance.now();
      invalidate();
    };
    const leave = () => {
      pointer.current.inside = false;
      invalidate();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("pointercancel", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("pointercancel", leave);
    };
  }, [gl, invalidate]);

  const baseGlow = material.emissiveIntensity + boost;

  useFrame(({ camera }, delta) => {
    const m = mesh.current;
    if (!m) return;
    const s = state.current;
    const dt = Math.min(delta, 0.1);
    const reduced = live.reducedMotion;
    const drive = roleDrive(live.levels ?? SILENT_LEVELS, shape.response);

    // Under reduced motion the shape stays still; treble only brightens the edges a little.
    s.form = follow(s.form, reduced ? 0 : drive.form, dt);
    s.rhythm = follow(s.rhythm, reduced ? 0 : drive.rhythm, dt);
    s.detail = follow(s.detail, reduced ? 0 : drive.detail, dt);
    s.glow = follow(s.glow, drive.detail * (reduced ? REDUCED_MOTION_BRIGHTNESS : 1), dt, 0.04, 0.3);

    // Pointer → the nearest point on a sphere around the ribbon, in the ribbon's local space.
    const p = pointer.current;
    let ptrTarget = 0;
    if (!reduced && p.inside && performance.now() - p.lastMove < POINTER_HOLD_MS) {
      m.getWorldPosition(tmp.centre);
      const scale = m.getWorldScale(tmp.local).x || 1;
      tmp.ray.origin.setFromMatrixPosition(camera.matrixWorld);
      tmp.ray.direction.set(p.ndc.x, p.ndc.y, 0.5).unproject(camera).sub(tmp.ray.origin).normalize();
      tmp.sphere.set(tmp.centre, shape.radius * 1.05 * scale);
      if (tmp.ray.intersectSphere(tmp.sphere, tmp.hit)) {
        m.worldToLocal(tmp.local.copy(tmp.hit));
        ptrTarget = 1;
      }
    }
    s.ptr = follow(s.ptr, ptrTarget, dt, 0.08, 0.45);

    const moving = s.form > 0 || s.rhythm > 0 || s.detail > 0 || s.ptr > 0;
    if (s.rhythm > 0 || s.detail > 0) s.phase = (s.phase + dt * 2.6 * speed) % (Math.PI * 200);
    if (moving || !s.resting) {
      const d: RibbonDrive = {
        form: s.form,
        rhythm: s.rhythm,
        detail: s.detail,
        phase: s.phase,
        pointer: s.ptr > 0 ? { x: tmp.local.x, y: tmp.local.y, z: tmp.local.z, strength: s.ptr } : null,
      };
      const metrics = writeRibbon(buffers, shape, d);
      const pos = geometry.getAttribute("position") as BufferAttribute;
      pos.needsUpdate = true;
      geometry.computeVertexNormals();
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      const diag = JSON.stringify({
        drive: { form: r3(s.form), rhythm: r3(s.rhythm), detail: r3(s.detail), pointer: r3(s.ptr) },
        metrics: { span: r3(metrics.span), wave: r3(metrics.wave), ripple: r3(metrics.ripple), push: r3(metrics.push) },
        resting: !moving,
      });
      if (diag !== s.diag) {
        s.diag = diag;
        live.diagnostics("ribbon", diag);
      }
      s.resting = !moving;
      if (moving) invalidate();
    }

    const want = baseGlow + (fx?.emissive ?? 0) + s.glow * DETAIL_GLOW;
    const mm = mat.current;
    if (mm && mm.emissiveIntensity !== want) mm.emissiveIntensity = want;
    if (s.glow > 0) invalidate();
  });

  return (
    <mesh ref={mesh} geometry={geometry}>
      <meshStandardMaterial
        ref={mat}
        vertexColors
        color={material.color}
        emissive={material.emissive}
        emissiveIntensity={baseGlow}
        metalness={material.metalness}
        roughness={material.roughness}
        transparent={material.opacity < 1}
        opacity={material.opacity}
        side={DoubleSide}
      />
    </mesh>
  );
}

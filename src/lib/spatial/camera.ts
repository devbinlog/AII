// Camera math for the spatial viewer, kept pure so it is unit-testable and shared by
// pointer (OrbitControls), keyboard and button controls alike.

import type { Scene3DCamera, Vec3 } from "./types";

export interface CameraPose {
  position: Vec3;
  target: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const round = (n: number) => Math.round(n * 1000) / 1000;
export const roundVec = (v: Vec3): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/** Spherical coordinates of the camera around its target (y up). */
export function toSpherical(pose: CameraPose): { radius: number; azimuth: number; polar: number } {
  const o = sub(pose.position, pose.target);
  const radius = Math.max(1e-6, len(o));
  return { radius, azimuth: Math.atan2(o[0], o[2]), polar: Math.acos(Math.min(1, Math.max(-1, o[1] / radius))) };
}

export function fromSpherical(target: Vec3, radius: number, azimuth: number, polar: number): Vec3 {
  const s = Math.sin(polar);
  return add(target, [radius * s * Math.sin(azimuth), radius * Math.cos(polar), radius * s * Math.cos(azimuth)]);
}

/** Rotates around the target (keyboard / button orbit), respecting the polar limit. */
export function orbit(pose: CameraPose, limits: Pick<Scene3DCamera, "maxPolarAngle">, dAzimuth: number, dPolar = 0): CameraPose {
  const s = toSpherical(pose);
  const polar = Math.min(limits.maxPolarAngle, Math.max(0.05, s.polar + dPolar));
  return { position: fromSpherical(pose.target, s.radius, s.azimuth + dAzimuth, polar), target: [...pose.target] as Vec3 };
}

/** Moves the camera along its view ray; factor < 1 zooms in. Clamped to the scene limits. */
export function dolly(pose: CameraPose, limits: Pick<Scene3DCamera, "minDistance" | "maxDistance">, factor: number): CameraPose {
  const o = sub(pose.position, pose.target);
  const d = len(o);
  const next = Math.min(limits.maxDistance, Math.max(limits.minDistance, d * factor));
  const k = next / Math.max(1e-6, d);
  return { position: add(pose.target, [o[0] * k, o[1] * k, o[2] * k]), target: [...pose.target] as Vec3 };
}

/** Keeps the pan target within `panRadius` of the scene's initial target (horizontal), y in [0, 6]. */
export function clampPanTarget(target: Vec3, camera: Pick<Scene3DCamera, "target" | "panRadius">): Vec3 {
  const dx = target[0] - camera.target[0];
  const dz = target[2] - camera.target[2];
  const d = Math.hypot(dx, dz);
  const k = d > camera.panRadius ? camera.panRadius / Math.max(1e-6, d) : 1;
  return [camera.target[0] + dx * k, Math.min(6, Math.max(0, target[1])), camera.target[2] + dz * k];
}

/**
 * Camera goal that frames an object of `radius` at `center`, approached from the current
 * viewing direction so the move feels continuous. Distance respects the scene limits.
 */
export function focusPose(current: CameraPose, center: Vec3, radius: number, camera: Pick<Scene3DCamera, "fov" | "minDistance" | "maxDistance">): CameraPose {
  const fit = (radius * 1.6) / Math.tan(((camera.fov / 2) * Math.PI) / 180);
  const dist = Math.min(camera.maxDistance, Math.max(camera.minDistance, fit));
  const dir = sub(current.position, current.target);
  const l = Math.max(1e-6, len(dir));
  // Keep a slightly elevated view even if the current view is level.
  const n: Vec3 = [dir[0] / l, Math.max(0.2, dir[1] / l), dir[2] / l];
  const nl = len(n);
  return { position: add(center, [(n[0] / nl) * dist, (n[1] / nl) * dist, (n[2] / nl) * dist]), target: [...center] as Vec3 };
}

/**
 * Narrow (portrait) viewports see less horizontally: back the camera off along its view
 * ray so a composition framed for `refAspect` still fits. Never closer than the input.
 */
export function fitToAspect(pose: CameraPose, aspect: number, refAspect: number, maxDistance: number): CameraPose {
  const k = Math.max(1, refAspect / Math.max(0.1, aspect));
  if (k === 1) return pose;
  const o = sub(pose.position, pose.target);
  const d = len(o);
  const next = Math.min(maxDistance, d * k);
  const f = next / Math.max(1e-6, d);
  return { position: add(pose.target, [o[0] * f, o[1] * f, o[2] * f]), target: [...pose.target] as Vec3 };
}

export function initialPose(camera: Pick<Scene3DCamera, "position" | "target">): CameraPose {
  return { position: [...camera.position] as Vec3, target: [...camera.target] as Vec3 };
}

// ── WS-17 camera flights ───────────────────────────────────────

export const easeInOutCubic = (t: number): number => {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 1));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

/** Shortest signed angle from a to b (radians, −π..π). */
function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * The pose at progress `k` (0..1, already eased) of a flight from `a` to `b`. The target
 * moves in a straight line; the camera keeps orbiting around the moving target (radius,
 * azimuth along the shorter arc, and polar angle interpolated), so a focus move swings
 * around the scene like a dolly-and-orbit instead of cutting through it. k = 1 is exactly `b`.
 */
export function interpolatePose(a: CameraPose, b: CameraPose, k: number): CameraPose {
  if (!(k < 1)) return { position: [...b.position] as Vec3, target: [...b.target] as Vec3 };
  const t = Math.max(0, k);
  const target: Vec3 = [a.target[0] + (b.target[0] - a.target[0]) * t, a.target[1] + (b.target[1] - a.target[1]) * t, a.target[2] + (b.target[2] - a.target[2]) * t];
  const sa = toSpherical(a);
  const sb = toSpherical(b);
  const radius = sa.radius + (sb.radius - sa.radius) * t;
  const azimuth = sa.azimuth + angleDelta(sa.azimuth, sb.azimuth) * t;
  const polar = sa.polar + (sb.polar - sa.polar) * t;
  return { position: fromSpherical(target, radius, azimuth, polar), target };
}

/**
 * Flight length in seconds: longer for bigger moves, bounded so it never feels sluggish.
 * Short nudges (keyboard/button orbit and zoom) use `quick`.
 */
export function flightDuration(a: CameraPose, b: CameraPose, quick = false): number {
  const sa = toSpherical(a);
  const sb = toSpherical(b);
  const travel = len(sub(a.target, b.target)) + Math.abs(sa.radius - sb.radius) * 0.6 + Math.abs(angleDelta(sa.azimuth, sb.azimuth)) * 1.5;
  const d = Number.isFinite(travel) ? travel : 0;
  return quick ? Math.min(0.45, 0.22 + d * 0.05) : Math.min(1.5, Math.max(0.65, 0.55 + d * 0.11));
}

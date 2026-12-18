import { describe, expect, it } from "vitest";
import { easeInOutCubic, flightDuration, interpolatePose, toSpherical, type CameraPose } from "../camera";
import { narrativeOrder } from "../narrative";

const a: CameraPose = { position: [0, 2.6, 8.2], target: [0, 1.45, -0.6] };
const b: CameraPose = { position: [-2.5, 2.4, 1.2], target: [-3.8, 1.6, -2.6] };

describe("WS-17 camera flights", () => {
  it("easing is monotonic from exactly 0 to exactly 1", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const v = easeInOutCubic(i / 100);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(easeInOutCubic(NaN)).toBe(1);
  });

  it("starts at the start pose and lands exactly on the goal", () => {
    const s = interpolatePose(a, b, 0);
    s.position.forEach((v, i) => expect(v).toBeCloseTo(a.position[i]!, 9));
    expect(interpolatePose(a, b, 1)).toEqual(b);
    expect(interpolatePose(a, b, 1.5)).toEqual(b);
  });

  it("orbits around the moving target instead of cutting a straight line", () => {
    const mid = interpolatePose(a, b, 0.5);
    const r = toSpherical(mid).radius;
    const ra = toSpherical(a).radius;
    const rb = toSpherical(b).radius;
    // distance to the target is interpolated, not shortened by a chord through the scene
    expect(r).toBeCloseTo((ra + rb) / 2, 6);
  });

  it("takes the shorter way around", () => {
    const left: CameraPose = { position: [Math.sin(3) * 5, 1, Math.cos(3) * 5], target: [0, 1, 0] };
    const right: CameraPose = { position: [Math.sin(-3) * 5, 1, Math.cos(-3) * 5], target: [0, 1, 0] };
    const mid = toSpherical(interpolatePose(left, right, 0.5));
    // via ±π (behind), not via 0 (front)
    expect(Math.abs(Math.abs(mid.azimuth) - Math.PI)).toBeLessThan(0.01);
  });

  it("flight durations are bounded; nudges are quick", () => {
    expect(flightDuration(a, b)).toBeGreaterThanOrEqual(0.65);
    expect(flightDuration(a, b)).toBeLessThanOrEqual(1.5);
    expect(flightDuration(a, a)).toBeGreaterThanOrEqual(0.65);
    expect(flightDuration(a, b, true)).toBeLessThanOrEqual(0.45);
    const far: CameraPose = { position: [900, 900, 900], target: [0, 0, 0] };
    expect(flightDuration(a, far)).toBe(1.5);
  });
});

describe("narrative order", () => {
  it("identity, releases, campaigns, then other objects; scene order within a kind; non-selectable left out", () => {
    const ps = [
      { id: "prism", kind: "object" as const, selectable: true },
      { id: "cmp", kind: "campaign" as const, selectable: true },
      { id: "rel1", kind: "release" as const, selectable: true },
      { id: "ribbon", kind: "object" as const, selectable: false },
      { id: "id", kind: "artist" as const, selectable: true },
      { id: "rel2", kind: "release" as const, selectable: true },
    ];
    expect(narrativeOrder(ps).map((p) => p.id)).toEqual(["id", "rel1", "rel2", "cmp", "prism"]);
  });
});

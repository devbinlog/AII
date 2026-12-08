"use client";

// Viewer interaction state + the allow-listed action dispatcher shared by the embedded
// object and the immersive space. Actions come pre-resolved from the server (resolve.ts);
// this only executes the fixed set below — there is no code path that evaluates data.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { ResolvedAction, ResolvedPlacement, ResolvedScene } from "@/lib/spatial/resolve";
import type { AnimationTrigger, CameraCommand } from "./spatial-canvas";
import { spatialKeys, spatialSession } from "./spatial-session";

const INTERNAL_HREF = /^\/(releases|campaigns|artists)\/[A-Za-z0-9_%-]+$/;

export function isInternalHref(href: string): boolean {
  return INTERNAL_HREF.test(href);
}

export interface SpatialController {
  scene: ResolvedScene;
  selectedId: string | null;
  hoveredId: string | null;
  infoId: string | null;
  selected: ResolvedPlacement | null;
  info: ResolvedPlacement | null;
  command: CameraCommand | null;
  animations: Record<string, AnimationTrigger>;
  /** Polite status text for screen readers (selection, camera moves). */
  announcement: string;
  setHovered: (id: string | null) => void;
  /** Canvas pick: first pick selects, a second pick on the selected object activates it. */
  pick: (id: string | null) => void;
  select: (id: string | null) => void;
  activate: (id: string) => void;
  reset: () => void;
  zoom: (direction: "in" | "out") => void;
  orbitBy: (dAzimuth: number, dPolar?: number) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

export function useSpatialController(
  scene: ResolvedScene,
  opts: { focusOnSelect?: boolean; /** Overrides OPEN_* navigation (Studio preview); default router.push. */ navigate?: (href: string) => void } = {}
): SpatialController {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHovered] = useState<string | null>(null);
  const [infoId, setInfoId] = useState<string | null>(null);
  const [command, setCommand] = useState<CameraCommand | null>(null);
  const [animations, setAnimations] = useState<Record<string, AnimationTrigger>>({});
  const [announcement, setAnnouncement] = useState("");
  const nonce = useRef(0);
  const next = () => ++nonce.current;

  const byId = useMemo(() => new Map(scene.placements.map((p) => [p.placementId, p])), [scene]);
  const key = spatialKeys.scene(scene);

  // WS-14: Back/Forward returns to the object the fan had selected (no actions re-run: no
  // camera move, no navigation). Fresh visits start unselected; a stale id is ignored.
  useEffect(() => {
    if (!spatialSession.isHistoryTraversal()) return;
    const saved = spatialSession.getSelection(key);
    const p = saved ? byId.get(saved) : undefined;
    if (!p?.selectable) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore needs sessionStorage, which exists only after mount
    setSelectedId(p.placementId);
    setInfoId(p.placementId);
  }, [key, byId]);
  useEffect(() => {
    spatialSession.setSelection(key, selectedId);
  }, [key, selectedId]);

  const run = useCallback(
    (actions: ResolvedAction[]) => {
      for (const a of actions) {
        switch (a.action) {
          case "FOCUS_OBJECT":
            if (opts.focusOnSelect !== false) setCommand({ kind: "focus", placementId: a.placementId, nonce: next() });
            break;
          case "PLAY_ANIMATION":
            setAnimations((s) => ({ ...s, [a.placementId]: { animation: a.animation, durationMs: a.durationMs, nonce: next() } }));
            break;
          case "RESET_CAMERA":
            setCommand({ kind: "reset", nonce: next() });
            setAnnouncement("Camera reset");
            break;
          case "SHOW_INFORMATION":
            setInfoId(a.placementId);
            break;
          case "OPEN_RELEASE":
          case "OPEN_CAMPAIGN":
            if (isInternalHref(a.href)) (opts.navigate ?? router.push)(a.href);
            break;
        }
      }
    },
    [router, opts.focusOnSelect, opts.navigate]
  );

  const select = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      if (id === null) {
        setInfoId(null);
        return;
      }
      const p = byId.get(id);
      if (!p) return;
      setInfoId(id);
      setAnnouncement(`${p.label} selected`);
      run(p.onSelect);
    },
    [byId, run]
  );

  const activate = useCallback(
    (id: string) => {
      const p = byId.get(id);
      if (p) run(p.onActivate);
    },
    [byId, run]
  );

  const pick = useCallback(
    (id: string | null) => {
      if (id !== null && id === selectedId) activate(id);
      else select(id);
    },
    [selectedId, activate, select]
  );

  const reset = useCallback(() => {
    setCommand({ kind: "reset", nonce: next() });
    setAnnouncement("Camera reset");
  }, []);
  const zoom = useCallback((d: "in" | "out") => setCommand({ kind: "dolly", factor: d === "in" ? 0.8 : 1.25, nonce: next() }), []);
  const orbitBy = useCallback((dAzimuth: number, dPolar = 0) => setCommand({ kind: "orbit", dAzimuth, dPolar, nonce: next() }), []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
      const step = Math.PI / 12;
      const handled = (() => {
        switch (e.key) {
          case "ArrowLeft":
            orbitBy(-step);
            return true;
          case "ArrowRight":
            orbitBy(step);
            return true;
          case "ArrowUp":
            orbitBy(0, -step / 2);
            return true;
          case "ArrowDown":
            orbitBy(0, step / 2);
            return true;
          case "+":
          case "=":
            zoom("in");
            return true;
          case "-":
          case "_":
            zoom("out");
            return true;
          case "r":
          case "R":
          case "0":
            reset();
            return true;
          case "Escape":
            if (selectedId === null) return false;
            select(null);
            return true;
          default:
            return false;
        }
      })();
      if (handled) e.preventDefault();
    },
    [orbitBy, zoom, reset, select, selectedId]
  );

  return {
    scene,
    selectedId,
    hoveredId,
    infoId,
    selected: selectedId ? byId.get(selectedId) ?? null : null,
    info: infoId ? byId.get(infoId) ?? null : null,
    command,
    animations,
    announcement,
    setHovered,
    pick,
    select,
    activate,
    reset,
    zoom,
    orbitBy,
    onKeyDown,
  };
}

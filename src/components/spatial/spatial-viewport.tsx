"use client";

// DOM shell around the shared 3D runtime: capability check, lazy mount, pause when
// offscreen/hidden, loading + error recovery, keyboard focus target, diagnostics output.

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CanvasBoundary, useReducedMotion, useWebGLSupport } from "@/components/three/webgl-support";
import type { GltfStatus } from "./spatial-objects";
import type { SpatialController } from "./use-spatial-controller";
import type { SpatialAudioInput } from "./spatial-canvas";

const SpatialCanvas = dynamic(() => import("./spatial-canvas").then((m) => m.SpatialCanvas), {
  ssr: false,
  loading: () => <Loading />,
});

function Loading() {
  return (
    <div className="absolute inset-0 grid place-items-center text-sm text-[rgba(245,245,240,0.7)]" role="status" data-testid="spatial-loading">
      <span className="inline-flex items-center gap-2">
        <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-[rgba(245,245,240,0.7)]" />
        Loading 3D…
      </span>
    </div>
  );
}

export interface SpatialViewportProps {
  controller: SpatialController;
  label: string;
  helpId: string;
  gestureMode: "page-scroll" | "full";
  maxDpr: number;
  /** Mount the canvas only when the viewport scrolls near the screen. */
  lazy: boolean;
  className: string;
  fallback: ReactNode;
  children?: ReactNode;
  /** WS-15: sound reactivity for the canvas (absent = static scene). */
  audio?: SpatialAudioInput | null;
}

export function SpatialViewport({ controller, label, helpId, gestureMode, maxDpr, lazy, className, fallback, children, audio }: SpatialViewportProps) {
  const webgl = useWebGLSupport();
  const reducedMotion = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLOutputElement>(null);
  const diagnostics = useCallback((key: string, value: string) => {
    const el = probe.current;
    if (el && el.dataset[key] !== value) el.dataset[key] = value;
  }, []);
  const [near, setNear] = useState(!lazy);
  const [onScreen, setOnScreen] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [lost, setLost] = useState(false);
  const [gltf, setGltf] = useState<Record<string, { status: GltfStatus; detail?: string }>>({});

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          setOnScreen(e.isIntersecting);
          if (e.isIntersecting) setNear(true);
        }
      },
      { rootMargin: "200px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const on = () => setTabVisible(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  const onGltfStatus = useCallback((id: string, status: GltfStatus, detail?: string) => {
    setGltf((s) => ({ ...s, [id]: detail ? { status, detail } : { status } }));
  }, []);
  const onContextLost = useCallback(() => setLost(true), []);
  const retry = () => {
    setLost(false);
    setGltf({});
    setAttempt((n) => n + 1);
  };

  const errorView = (
    <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[rgba(245,245,240,0.75)]" role="alert">
      <div>
        <p className="font-medium text-[#f5f5f0]">The 3D view stopped working.</p>
        <p className="mt-1">Everything on this page is still available without it.</p>
        <button type="button" onClick={retry} className="mt-3 h-9 border border-[rgba(245,245,240,0.4)] px-3 text-[#f5f5f0] hover:border-[#f5f5f0]">
          Retry 3D view
        </button>
      </div>
    </div>
  );

  const failedGltf = Object.entries(gltf).filter(([, v]) => v.status === "failed");
  const state = webgl === false ? "unsupported" : lost ? "lost" : webgl && near ? "mounted" : "pending";

  return (
    <div
      ref={box}
      className={`relative overflow-hidden ${className}`}
      data-testid="spatial-viewport"
      data-state={state}
      tabIndex={webgl ? 0 : -1}
      role="group"
      aria-roledescription="3D viewer"
      aria-label={label}
      aria-describedby={helpId}
      onKeyDown={controller.onKeyDown}
    >
      {webgl === false ? (
        <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-[rgba(245,245,240,0.75)]" data-testid="spatial-fallback">
          {fallback}
        </div>
      ) : lost ? (
        errorView
      ) : webgl && near ? (
        <CanvasBoundary key={attempt} fallback={errorView}>
          <SpatialCanvas
            scene={controller.scene}
            selectedId={controller.selectedId}
            hoveredId={controller.hoveredId}
            onHover={controller.setHovered}
            onPick={controller.pick}
            command={controller.command}
            animations={controller.animations}
            reducedMotion={reducedMotion}
            paused={!onScreen || !tabVisible}
            gestureMode={gestureMode}
            maxDpr={maxDpr}
            diagnostics={diagnostics}
            onGltfStatus={onGltfStatus}
            onContextLost={onContextLost}
            audio={audio ?? null}
          />
        </CanvasBoundary>
      ) : (
        <Loading />
      )}
      {failedGltf.length > 0 && (
        <p className="pointer-events-none absolute left-2 top-2 bg-[rgba(10,10,10,0.8)] px-2 py-1 text-[11px] text-[rgba(245,245,240,0.8)]" data-testid="spatial-asset-warning">
          A 3D model could not be loaded; a simpler shape is shown instead.
        </p>
      )}
      {children}
      <output
        ref={probe}
        hidden
        aria-hidden="true"
        data-testid="spatial-state"
        data-scene={controller.scene.sceneId}
        data-artist={controller.scene.artistId}
        data-materials={JSON.stringify(
          Object.fromEntries(controller.scene.placements.map((p) => [p.placementId, { asset: p.assetId, color: p.material.color, emissive: p.material.emissive, override: p.materialOverride }]))
        )}
        data-selected={controller.selectedId ?? ""}
        data-hovered={controller.hoveredId ?? ""}
        data-info={controller.infoId ?? ""}
        data-reduced-motion={String(reducedMotion)}
        data-paused={String(!onScreen || !tabVisible)}
        data-gltf={JSON.stringify(gltf)}
        data-audio-active={String(!!audio?.active)}
      />
      <p className="sr-only" aria-live="polite">
        {controller.announcement}
      </p>
    </div>
  );
}

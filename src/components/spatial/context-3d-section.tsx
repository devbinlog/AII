"use client";

// WS-14: the 3D section of a release or campaign page, rendered by the shared WS-12
// runtime (SpatialViewport + useSpatialController — nothing is re-implemented here).
//
// The section is additive: the page's own information, links and CTAs never depend on
// it. Everything the 3D view offers also exists as HTML here (object buttons, plain links,
// CTA links), the canvas mounts lazily when scrolled near, and vertical swipes keep
// scrolling the page on touch screens.

import Link from "next/link";
import type { ResolvedScene } from "@/lib/spatial/resolve";
import { useReducedMotion } from "@/components/three/webgl-support";
import { SpatialViewport } from "./spatial-viewport";
import { useSpatialController } from "./use-spatial-controller";
import { SceneAudioPanel, useSceneAudio } from "./scene-audio";

const btn =
  "inline-flex h-11 min-w-11 items-center justify-center border border-[rgba(245,245,240,0.3)] px-3 text-sm text-[#f5f5f0] hover:border-[#f5f5f0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]";

export interface Context3DLink {
  href: string;
  label: string;
}

export function Context3DSection({
  scene,
  context,
  label,
  intro,
  selfHref,
  ctas,
  spaceHref,
}: {
  scene: ResolvedScene;
  context: "release" | "campaign";
  /** Accessible name of the 3D viewer. */
  label: string;
  intro: string;
  /** This page's own URL: object links pointing here are not repeated. */
  selfHref: string;
  /** Page actions repeated next to the viewer as plain links (never canvas-only). */
  ctas: Context3DLink[];
  spaceHref: string | null;
}) {
  const c = useSpatialController(scene);
  const sound = useSceneAudio(scene);
  const reducedMotion = useReducedMotion();
  const objects = scene.placements.filter((p) => p.selectable);
  const helpId = `${context}-3d-help`;
  const infoLink = c.info?.link && c.info.link.href !== selfHref ? c.info.link : null;

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-12 md:items-start" data-testid="context-3d" data-context={context}>
      <SpatialViewport
        controller={c}
        label={label}
        helpId={helpId}
        gestureMode="page-scroll"
        maxDpr={1.5}
        lazy
        audio={sound.input}
        className="aspect-[4/3] w-full border border-[rgba(245,245,240,0.12)] bg-[#06080f] md:col-span-7 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]"
        fallback={
          <div>
            <p className="font-medium text-[#f5f5f0]">3D isn&apos;t available in this browser.</p>
            <p className="mt-1">WebGL is turned off or unsupported. Everything on this page works without it.</p>
          </div>
        }
      >
        <p className="pointer-events-none absolute bottom-2 left-2 right-2 text-[11px] text-[rgba(245,245,240,0.62)]">
          Drag sideways to rotate · tap an object
        </p>
      </SpatialViewport>

      <div className="flex flex-col gap-4 md:col-span-5">
        <div aria-live="polite" className="min-h-24" data-testid="context-3d-info">
          {c.info ? (
            <>
              <p className="caption-label" style={{ color: "rgba(245,245,240,0.62)" }}>{c.info.info.eyebrow}</p>
              <p className="mt-1 text-2xl font-semibold text-[#f5f5f0]">{c.info.info.title}</p>
              {c.info.info.body && <p className="mt-1 text-sm text-[rgba(245,245,240,0.7)]">{c.info.info.body}</p>}
              {infoLink && (
                <Link href={infoLink.href} className="mt-2 inline-block text-sm text-[#f5f5f0] underline underline-offset-4">
                  {infoLink.label}
                </Link>
              )}
            </>
          ) : (
            <p className="text-sm leading-relaxed text-[rgba(245,245,240,0.7)]">{intro}</p>
          )}
        </div>

        <p id={helpId} className="text-xs text-[rgba(245,245,240,0.55)]">
          Keyboard: focus the 3D view, then use the arrow keys to rotate, + and − to zoom, R to reset. Touch: drag sideways to
          rotate; swipe up and down to keep scrolling.
        </p>

        <div className="flex flex-wrap gap-2" role="toolbar" aria-label="3D view controls">
          <button type="button" className={btn} onClick={() => c.orbitBy(-Math.PI / 8)} aria-label="Rotate left">
            ⟲
          </button>
          <button type="button" className={btn} onClick={() => c.orbitBy(Math.PI / 8)} aria-label="Rotate right">
            ⟳
          </button>
          <button type="button" className={btn} onClick={() => c.zoom("in")} aria-label="Zoom in">
            +
          </button>
          <button type="button" className={btn} onClick={() => c.zoom("out")} aria-label="Zoom out">
            −
          </button>
          <button type="button" className={btn} onClick={c.reset}>
            Reset view
          </button>
        </div>

        <SceneAudioPanel audio={sound} variant="context" reducedMotion={reducedMotion} />

        {objects.length > 0 && (
          <div role="group" aria-label="Objects in the 3D view" className="flex flex-wrap gap-2" data-testid="context-3d-objects">
            {objects.map((p) => (
              <button
                key={p.placementId}
                type="button"
                className={`${btn} ${c.selectedId === p.placementId ? "bg-[#f5f5f0] text-[#0a0a0a]" : ""}`}
                aria-pressed={c.selectedId === p.placementId}
                onClick={() => (c.selectedId === p.placementId ? c.activate(p.placementId) : c.select(p.placementId))}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        {(ctas.length > 0 || spaceHref) && (
          <div className="flex flex-wrap gap-3 border-t border-[rgba(245,245,240,0.12)] pt-4" data-testid="context-3d-cta">
            {ctas.map((l, i) => (
              <Link
                key={l.href}
                href={l.href}
                className={
                  i === 0
                    ? "inline-flex h-11 items-center px-5 text-sm font-semibold transition-opacity hover:opacity-85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]"
                    : "inline-flex h-11 items-center border border-[rgba(245,245,240,0.4)] px-4 text-sm text-[#f5f5f0] hover:border-[#f5f5f0]"
                }
                style={i === 0 ? { backgroundColor: "#f5f5f0", color: "#0a0a0a" } : undefined}
              >
                {l.label}
              </Link>
            ))}
            {spaceHref && (
              <Link href={spaceHref} className="inline-flex h-11 items-center border border-[rgba(245,245,240,0.4)] px-4 text-sm text-[#f5f5f0] hover:border-[#f5f5f0]">
                Walk through the artist&apos;s 3D space →
              </Link>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

// Artist profile: one interactive identity object rendered by the shared runtime.
// The section is additive — the profile's name, bio, releases and campaigns do not
// depend on it, and it is mounted lazily when scrolled near.

import Link from "next/link";
import type { ResolvedScene } from "@/lib/spatial/resolve";
import { SpatialViewport } from "./spatial-viewport";
import { useSpatialController } from "./use-spatial-controller";

const btn =
  "inline-flex h-11 min-w-11 items-center justify-center border border-[rgba(245,245,240,0.3)] px-3 text-sm text-[#f5f5f0] hover:border-[#f5f5f0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]";

export function Embedded3DObject({ scene, artistName, spaceHref }: { scene: ResolvedScene; artistName: string; spaceHref: string | null }) {
  const c = useSpatialController(scene);
  const object = scene.placements.find((p) => p.selectable) ?? null;
  const helpId = "identity-object-help";

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-12 md:items-center">
      <SpatialViewport
        controller={c}
        label={`${artistName} identity object, interactive 3D`}
        helpId={helpId}
        gestureMode="page-scroll"
        maxDpr={1.5}
        lazy
        className="aspect-[4/3] w-full border border-[rgba(245,245,240,0.12)] bg-[#0a0a0a] md:col-span-7 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]"
        fallback={
          <div>
            <p className="font-medium text-[#f5f5f0]">3D isn&apos;t available in this browser.</p>
            <p className="mt-1">WebGL is turned off or unsupported. The rest of the profile works as usual.</p>
          </div>
        }
      >
        <p className="pointer-events-none absolute bottom-2 left-2 right-2 text-[11px] text-[rgba(245,245,240,0.62)]">
          Drag sideways to rotate · tap the object
        </p>
      </SpatialViewport>

      <div className="md:col-span-5">
        <div aria-live="polite" className="min-h-24" data-testid="identity-object-info">
          {c.info ? (
            <>
              <p className="caption-label" style={{ color: "rgba(245,245,240,0.62)" }}>{c.info.info.eyebrow}</p>
              <p className="mt-1 text-2xl font-semibold text-[#f5f5f0]">{c.info.info.title}</p>
              {c.info.info.body && <p className="mt-1 text-sm text-[rgba(245,245,240,0.7)]">{c.info.info.body}</p>}
            </>
          ) : (
            <p className="text-sm leading-relaxed text-[rgba(245,245,240,0.7)]">
              {object ? `${object.assetName}: a 3D form generated from ${artistName}'s brand colours. Turn it, zoom in, or tap it.` : null}
            </p>
          )}
        </div>
        <p id={helpId} className="mt-3 text-xs text-[rgba(245,245,240,0.55)]">
          Keyboard: focus the 3D view, then use the arrow keys to rotate, + and − to zoom, R to reset.
        </p>
        <div className="mt-4 flex flex-wrap gap-2" role="toolbar" aria-label="3D object controls">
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
          {object && (
            <button type="button" className={btn} aria-pressed={c.selectedId === object.placementId} onClick={() => c.select(c.selectedId === object.placementId ? null : object.placementId)}>
              {c.selectedId === object.placementId ? "Hide details" : "Show details"}
            </button>
          )}
        </div>
        {spaceHref && (
          <Link
            href={spaceHref}
            className="mt-5 inline-flex h-11 items-center gap-2 px-5 text-sm font-semibold transition-opacity hover:opacity-85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f5f5f0]"
            style={{ backgroundColor: "#f5f5f0", color: "#0a0a0a" }}
          >
            Enter the 3D space
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M3 8h10M9 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </Link>
        )}
      </div>
    </div>
  );
}

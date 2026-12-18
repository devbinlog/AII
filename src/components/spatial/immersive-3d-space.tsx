"use client";

// Artist immersive space: a digital gallery rendered by the shared runtime.
// Every object is also listed as DOM (buttons + plain links), so nothing needs the canvas.

import Link from "next/link";
import type { ResolvedPlacement, ResolvedScene } from "@/lib/spatial/resolve";
import { useReducedMotion } from "@/components/three/webgl-support";
import { SpatialViewport } from "./spatial-viewport";
import { useSpatialController } from "./use-spatial-controller";
import { SceneAudioPanel, useSceneAudio } from "./scene-audio";

const btn =
  "inline-flex h-10 min-w-10 shrink-0 items-center justify-center border border-[var(--color-border-strong)] px-3 text-sm hover:border-[var(--color-fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-fg)]";

const KIND_DOT: Record<ResolvedPlacement["kind"], string> = { artist: "#e8192c", release: "#f5f5f0", campaign: "#38d9f2", object: "#a7a5a0" };

/** WS-17: the space as a story. Each chip jumps to the first object of its chapter. */
const CHAPTERS: { kind: ResolvedPlacement["kind"]; label: string }[] = [
  { kind: "artist", label: "Identity" },
  { kind: "release", label: "Releases" },
  { kind: "campaign", label: "Campaign" },
];

/** The fan-creation step of a campaign: its creator page (an internal route, built from the resolved link). */
function createHref(p: ResolvedPlacement): string | null {
  return p.kind === "campaign" && p.link && /^\/campaigns\/[A-Za-z0-9_%-]+$/.test(p.link.href) ? `${p.link.href}/create` : null;
}

export function Immersive3DSpace({
  scene,
  artistName,
  onNavigate,
}: {
  scene: ResolvedScene;
  artistName: string;
  /** Studio preview: intercept OPEN_RELEASE / OPEN_CAMPAIGN instead of navigating. */
  onNavigate?: (href: string) => void;
}) {
  const c = useSpatialController(scene, onNavigate ? { navigate: onNavigate } : {});
  const sound = useSceneAudio(scene);
  const reducedMotion = useReducedMotion();
  const objects = scene.placements.filter((p) => p.selectable);
  const helpId = "space-help";
  const info = c.info;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 overflow-x-auto pb-1" role="toolbar" aria-label="Camera">
        <button type="button" className={btn} onClick={c.reset}>
          Reset camera
        </button>
        <button type="button" className={btn} onClick={() => c.zoom("in")} aria-label="Zoom in">
          +
        </button>
        <button type="button" className={btn} onClick={() => c.zoom("out")} aria-label="Zoom out">
          −
        </button>
        <button type="button" className={btn} onClick={() => c.orbitBy(-Math.PI / 8)} aria-label="Rotate left">
          ⟲
        </button>
        <button type="button" className={btn} onClick={() => c.orbitBy(Math.PI / 8)} aria-label="Rotate right">
          ⟳
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <SpatialViewport
          controller={c}
          label={`${artistName} 3D space`}
          helpId={helpId}
          gestureMode="full"
          maxDpr={2}
          lazy={false}
          audio={sound.input}
          className="h-[min(62vh,112vw)] min-h-[360px] w-full border border-[var(--color-border)] bg-[#07090d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-fg)]"
          fallback={
            <div>
              <p className="font-medium text-[#f5f5f0]">The 3D space can&apos;t be shown in this browser.</p>
              <p className="mt-1">WebGL is turned off or unavailable. Everything in the space is listed alongside.</p>
            </div>
          }
        >
          <nav aria-label="Story of this space" className="absolute left-2 top-2 flex flex-wrap gap-1" data-testid="space-chapters">
            {CHAPTERS.filter((ch) => c.journey.some((p) => p.kind === ch.kind)).map((ch, i) => {
              const first = c.journey.find((p) => p.kind === ch.kind)!;
              const active = c.selected?.kind === ch.kind;
              return (
                <button
                  key={ch.kind}
                  type="button"
                  onClick={() => c.select(first.placementId)}
                  aria-pressed={active}
                  className={`inline-flex h-8 items-center gap-1.5 border px-2.5 text-[11px] font-mono uppercase tracking-widest backdrop-blur-sm transition-colors ${active ? "border-[#f5f5f0] bg-[rgba(245,245,240,0.14)] text-[#f5f5f0]" : "border-[rgba(245,245,240,0.22)] bg-[rgba(5,7,11,0.55)] text-[rgba(245,245,240,0.72)] hover:border-[rgba(245,245,240,0.6)]"}`}
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: KIND_DOT[ch.kind] }} />
                  <span aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
                  {ch.label}
                </button>
              );
            })}
          </nav>
          <p className="pointer-events-none absolute bottom-2 left-2 right-2 text-[11px] text-[rgba(245,245,240,0.62)]">
            Drag to orbit · right-drag or two fingers to pan · scroll or pinch to zoom · tap an object, tap again to open
          </p>
        </SpatialViewport>

        <aside className="flex flex-col gap-4">
          <section className="min-h-36 border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-4" aria-live="polite" data-testid="space-info">
            {info ? (
              <>
                <p className="text-xs font-mono uppercase tracking-widest text-[var(--color-fg-muted)]">{info.info.eyebrow}</p>
                <h2 className="mt-1 text-lg font-semibold">{info.info.title}</h2>
                {info.info.body && <p className="mt-1 text-sm text-[var(--color-fg-muted)]">{info.info.body}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {info.link && info.kind !== "artist" && (
                    <Link href={info.link.href} className="inline-flex h-10 items-center border border-[var(--color-fg)] px-3 text-sm font-semibold hover:bg-[var(--color-fg)] hover:text-[var(--color-bg)]">
                      {info.kind === "release" ? "Open release →" : "Open campaign →"}
                    </Link>
                  )}
                  {createHref(info) && (
                    <Link href={createHref(info)!} className="inline-flex h-10 items-center border border-[var(--color-border-strong)] px-3 text-sm hover:border-[var(--color-fg)]">
                      Create your artwork
                    </Link>
                  )}
                  {c.selectedId && (
                    <button type="button" onClick={c.leave} className="inline-flex h-10 items-center px-2 text-sm text-[var(--color-fg-muted)] underline underline-offset-4 hover:text-[var(--color-fg)]">
                      Back to overview
                    </button>
                  )}
                </div>
              </>
            ) : (
              <p className="text-sm text-[var(--color-fg-muted)]">Select an object in the space or from the list below.</p>
            )}
          </section>

          <section className="border border-[var(--color-border)] bg-[var(--color-bg-secondary)]" aria-labelledby="space-objects-title">
            <h2 id="space-objects-title" className="border-b border-[var(--color-border)] px-3 py-2 text-xs font-mono font-semibold uppercase tracking-widest text-[var(--color-fg-muted)]">
              In this space
            </h2>
            <ul className="divide-y divide-[var(--color-border)]" data-testid="space-objects">
              {objects.map((p) => (
                <li key={p.placementId} className="flex items-center gap-2 px-3 py-2">
                  <button
                    type="button"
                    aria-pressed={c.selectedId === p.placementId}
                    onClick={() => c.select(p.placementId)}
                    className={`flex min-h-10 flex-1 items-center gap-2 text-left text-sm ${c.selectedId === p.placementId ? "font-semibold" : ""}`}
                  >
                    <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: KIND_DOT[p.kind] }} />
                    <span>
                      {p.label}
                      <span className="block text-xs font-normal text-[var(--color-fg-muted)]">{p.info.eyebrow}</span>
                    </span>
                  </button>
                  {p.link && p.kind !== "artist" && (
                    <Link href={p.link.href} className="shrink-0 text-xs underline underline-offset-4" aria-label={p.link.label}>
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {/* After the object list: on phones the list (and its links) keeps its WS-12 position. */}
          <SceneAudioPanel audio={sound} variant="space" reducedMotion={reducedMotion} />

          <details className="border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-3 text-sm" id={helpId}>
            <summary className="cursor-pointer font-medium">How to explore</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--color-fg-muted)]">
              <li>Mouse: drag to orbit, right-drag to pan, scroll to zoom.</li>
              <li>Touch: one finger orbits, two fingers pan and pinch to zoom.</li>
              <li>Keyboard: focus the 3D view, arrows rotate, + and − zoom, ] and [ step through the space, R resets, Esc returns to the overview.</li>
              <li>Tap an object to focus it; tap it again to open its release or campaign.</li>
            </ul>
          </details>
        </aside>
      </div>
    </div>
  );
}

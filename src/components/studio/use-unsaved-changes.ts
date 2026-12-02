"use client";

// Protects unsaved Studio edits.
// - Reload, tab close, typed URL, external link: the browser's beforeunload prompt.
// - In-app links (Studio sidebar, breadcrumbs, any <a> on the page): a confirm
//   before the client-side navigation starts. The App Router has no navigation
//   blocking API, so the click is intercepted in the capture phase, before
//   next/link's handler runs.
// - Browser Back: on the first unsaved edit one extra same-URL history entry
//   (a "guard" entry that keeps the router's own state) is pushed. Back then
//   lands on the real entry of this same page, and the user is asked there:
//   staying re-arms the guard, leaving steps back once more. That same-URL
//   popstate is not handed to the router (nothing to render, and it must not
//   restore an older tree). Once the page is clean again, a Back from the guard
//   passes straight through, so no Back press is ever swallowed.
//   (Forward has nothing to guard: pushing the guard drops forward history.)

import { useEffect, useRef } from "react";

export const UNSAVED_LEAVE_MESSAGE = "You have unsaved changes. Leave this page without saving?";
const GUARD_KEY = "__aiiUnsavedGuard";

function isPlainNavigation(event: MouseEvent, anchor: HTMLAnchorElement): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#")) return false;
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin) return true; // leaving the app: still worth a prompt
  return url.pathname !== window.location.pathname || url.search !== window.location.search;
}

function isGuardState(state: unknown): boolean {
  return typeof state === "object" && state !== null && (state as Record<string, unknown>)[GUARD_KEY] === true;
}

function pushGuard(): void {
  const state: unknown = window.history.state;
  window.history.pushState({ ...(typeof state === "object" && state !== null ? state : {}), [GUARD_KEY]: true }, "", window.location.href);
}

export function useUnsavedChanges(dirty: boolean): void {
  const dirtyRef = useRef(dirty);
  // True while the current history entry is this page's guard entry.
  const onGuardRef = useRef(false);
  // The URL the guard belongs to.
  const guardUrlRef = useRef<string | null>(null);
  // Set once the user chose to leave, so the next popstate / unload is not asked again.
  const leavingRef = useRef(false);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  // Arm the guard on the first unsaved edit; it stays for the life of the page,
  // so edits that toggle dirty never add more history entries.
  useEffect(() => {
    if (!dirty || guardUrlRef.current !== null) return;
    guardUrlRef.current = window.location.href;
    if (isGuardState(window.history.state)) {
      onGuardRef.current = true;
      return;
    }
    pushGuard();
    onGuardRef.current = true;
  }, [dirty]);

  useEffect(() => {
    // Back from another page onto this page's guard entry: it is armed already.
    if (isGuardState(window.history.state)) {
      guardUrlRef.current = window.location.href;
      onGuardRef.current = true;
    }
    const onPopState = (e: PopStateEvent) => {
      if (leavingRef.current) {
        // The step back the user chose; the router renders it.
        leavingRef.current = false;
        onGuardRef.current = isGuardState(e.state);
        return;
      }
      const wasOnGuard = onGuardRef.current;
      onGuardRef.current = isGuardState(e.state);
      // Only the step from the guard entry to the real entry of this same page is ours.
      if (!wasOnGuard || onGuardRef.current || window.location.href !== guardUrlRef.current) return;
      e.stopImmediatePropagation();
      if (dirtyRef.current && !window.confirm(UNSAVED_LEAVE_MESSAGE)) {
        pushGuard();
        onGuardRef.current = true;
        return;
      }
      leavingRef.current = true;
      window.history.back();
    };
    // A capture listener on window runs before the router's own popstate listener.
    window.addEventListener("popstate", onPopState, true);
    return () => window.removeEventListener("popstate", onPopState, true);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      e.preventDefault();
      // Legacy browsers need a returnValue to show the prompt.
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (!dirtyRef.current) return;
      const anchor = (e.target as Element | null)?.closest?.("a");
      if (!anchor || !isPlainNavigation(e, anchor)) return;
      if (window.confirm(UNSAVED_LEAVE_MESSAGE)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}

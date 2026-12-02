"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils/cn";

/**
 * A modal built on the native <dialog> element, opened with showModal():
 * the browser keeps focus inside it (the rest of the page is inert), Escape asks
 * to close it, and it sits in the top layer above sticky headers. Focus moves to
 * the first focusable control inside and returns to the opener on close.
 * Render it only while open (the parent decides by mounting it).
 */
export function ModalDialog({
  onClose,
  busy = false,
  alert = false,
  labelledBy,
  describedBy,
  className,
  style,
  children,
}: {
  /** Escape / backdrop dismissal. Ignored while busy. */
  onClose: () => void;
  busy?: boolean;
  /** A confirmation that interrupts (role="alertdialog"). */
  alert?: boolean;
  labelledBy: string;
  describedBy?: string;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  // close() calls we made ourselves (unmount, or Strict Mode re-running the effect).
  const selfClosesRef = useRef(0);
  useEffect(() => {
    busyRef.current = busy;
    onCloseRef.current = onClose;
  }, [busy, onClose]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) {
        selfClosesRef.current += 1;
        dialog.close();
      }
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      role={alert ? "alertdialog" : undefined}
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onCancel={(e) => {
        // Escape: the parent unmounts the dialog; nothing closes it behind React's back.
        e.preventDefault();
        if (!busyRef.current) onCloseRef.current();
      }}
      onClose={() => {
        // The browser may still force-close (e.g. repeated Escape); keep the parent in sync.
        if (selfClosesRef.current > 0) {
          selfClosesRef.current -= 1;
          return;
        }
        onCloseRef.current();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> element itself.
        if (e.target === e.currentTarget && !busyRef.current) onCloseRef.current();
      }}
      className="m-auto w-[calc(100%-3rem)] bg-transparent p-0 text-[var(--color-fg)] backdrop:bg-black/70"
    >
      {/* Padding lives on this wrapper so a click inside never counts as a backdrop click. */}
      <div className={cn("mx-auto p-6", className)} style={style}>
        {children}
      </div>
    </dialog>
  );
}

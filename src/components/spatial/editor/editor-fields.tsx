"use client";

// Form fields for the builder. Numbers and colours commit ONCE per change (Enter, blur,
// picker closed) — never per keystroke or per picker drag — so each commit is one Undo step.

import { useEffect, useId, useRef, useState } from "react";
import type { ColorRef } from "@/lib/spatial/types";
import type { BrandPalette } from "@/lib/spatial/resolve";

export const fieldCls =
  "h-9 w-full min-w-0 border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-2 text-sm text-[var(--color-fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fg)] disabled:opacity-50";
export const btnCls =
  "inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 border border-[var(--color-border-strong)] px-2.5 text-sm hover:border-[var(--color-fg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fg)] disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:bg-[var(--color-fg)] aria-pressed:text-[var(--color-bg)]";
export const labelCls = "block text-[11px] font-mono uppercase tracking-wider text-[var(--color-fg-muted)]";

export function NumberField({
  label,
  value,
  onCommit,
  step = 0.1,
  min,
  max,
  suffix,
  disabled,
  testId,
}: {
  label: string;
  value: number;
  onCommit: (n: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  disabled?: boolean;
  testId?: string;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  // Follow outside changes (gizmo, undo) unless the user is typing here.
  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  const commit = () => {
    const n = Number(text.trim().replace(",", "."));
    if (text.trim() === "" || !Number.isFinite(n)) {
      setText(String(value)); // NaN / empty: keep the last good value
      return;
    }
    if (n !== value) onCommit(n);
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={labelCls}>
        {label}
        {suffix ? <span className="normal-case"> ({suffix})</span> : null}
      </label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        max={max}
        value={text}
        disabled={disabled}
        data-testid={testId}
        className={fieldCls}
        onFocus={() => (focused.current = true)}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            setText(String(value));
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
    </div>
  );
}

export function Vec3Fields({
  legend,
  value,
  onCommit,
  step,
  suffix,
  disabled,
  testId,
}: {
  legend: string;
  value: readonly [number, number, number];
  onCommit: (v: [number, number, number]) => void;
  step?: number;
  suffix?: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={labelCls}>
        {legend}
        {suffix ? <span className="normal-case"> ({suffix})</span> : null}
      </legend>
      <div className="mt-1 grid grid-cols-3 gap-1.5">
        {(["X", "Y", "Z"] as const).map((axis, i) => (
          <NumberField
            key={axis}
            label={`${legend} ${axis}`}
            value={value[i]!}
            step={step ?? 0.1}
            disabled={disabled ?? false}
            {...(testId ? { testId: `${testId}-${axis.toLowerCase()}` } : {})}
            onCommit={(n) => {
              const next: [number, number, number] = [value[0], value[1], value[2]];
              next[i] = n;
              onCommit(next);
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

const BRAND_OPTIONS: { ref: ColorRef; label: string }[] = [
  { ref: "brand:primary", label: "Brand primary" },
  { ref: "brand:secondary", label: "Brand secondary" },
  { ref: "brand:accent", label: "Brand accent" },
  { ref: "brand:background", label: "Brand background" },
];

/** Brand colour reference or a custom #rrggbb (native picker, committed when it closes). */
export function ColorField({
  label,
  value,
  palette,
  onCommit,
  disabled,
}: {
  label: string;
  value: ColorRef;
  palette: BrandPalette;
  onCommit: (c: ColorRef) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const isBrand = value.startsWith("brand:");
  const hex = isBrand ? palette[value.slice(6) as keyof BrandPalette] : value;
  const [live, setLive] = useState(hex);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the document value into the picker
    setLive(hex);
  }, [hex]);
  useEffect(() => {
    const el = picker.current;
    if (!el) return;
    const onChange = () => {
      if (/^#[0-9a-f]{6}$/i.test(el.value) && el.value.toLowerCase() !== value.toLowerCase()) onCommit(el.value.toLowerCase());
    };
    el.addEventListener("change", onChange); // native "change" = picker closed
    return () => el.removeEventListener("change", onChange);
  }, [onCommit, value]);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={labelCls}>
        {label}
      </label>
      <div className="mt-1 flex gap-1.5">
        <select
          id={id}
          className={fieldCls}
          disabled={disabled}
          value={isBrand ? value : "custom"}
          onChange={(e) => onCommit(e.target.value === "custom" ? hex : (e.target.value as ColorRef))}
        >
          {BRAND_OPTIONS.map((o) => (
            <option key={o.ref} value={o.ref}>
              {o.label}
            </option>
          ))}
          <option value="custom">Custom colour</option>
        </select>
        <input
          ref={picker}
          type="color"
          aria-label={`${label}: custom colour`}
          value={live}
          disabled={disabled}
          onChange={(e) => setLive(e.target.value)}
          className="h-9 w-11 shrink-0 cursor-pointer border border-[var(--color-border-strong)] bg-transparent p-0.5"
        />
      </div>
    </div>
  );
}

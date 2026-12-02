"use client";

import { useEffect, useId, useState } from "react";
import type { EditableParameter } from "@/types/domain";

// ============================================================
// Types
// ============================================================

interface ParameterEditorProps {
  param: EditableParameter;
  value: unknown;
  onChange: (paramId: string, value: unknown) => void;
  onReset: (paramId: string) => void;
}

// ============================================================
// Validation helpers
// ============================================================

function validateAndCoerce(param: EditableParameter, raw: unknown): unknown {
  switch (param.type) {
    case "color": {
      if (typeof raw === "string" && /^#[0-9A-Fa-f]{3,8}$/.test(raw)) {
        return raw;
      }
      return param.defaultValue;
    }
    case "number": {
      const n = typeof raw === "string" ? parseFloat(raw) : Number(raw);
      if (isNaN(n)) return param.defaultValue;
      const min = param.min ?? -Infinity;
      const max = param.max ?? Infinity;
      return Math.min(max, Math.max(min, n));
    }
    case "text": {
      if (typeof raw === "string") return raw.slice(0, 100);
      return param.defaultValue;
    }
    case "select": {
      if (typeof raw === "string" && param.options?.includes(raw)) return raw;
      return param.defaultValue;
    }
  }
}

// ============================================================
// ParameterEditor
// ============================================================

export function ParameterEditor({
  param,
  value,
  onChange,
  onReset,
}: ParameterEditorProps) {
  function handleChange(raw: unknown) {
    const coerced = validateAndCoerce(param, raw);
    onChange(param.id, coerced);
  }

  const isDefault =
    JSON.stringify(value) === JSON.stringify(param.defaultValue);

  // Controls are server-rendered but only work once hydrated. Until then they are
  // visibly disabled, so a drag during hydration is never silently reset.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  // The visible label names the main control; a paired field gets its own name.
  const controlId = useId();

  return (
    <div
      className="flex flex-col gap-2 pb-4"
      style={{
        borderBottom: "1px solid var(--color-neutral-800)",
      }}
    >
      {/* Label row */}
      <div className="flex items-center justify-between">
        <label
          htmlFor={controlId}
          className="text-sm font-semibold"
          style={{ color: "var(--color-neutral-100)" }}
        >
          {param.label}
        </label>
        <button
          onClick={() => onReset(param.id)}
          disabled={isDefault}
          aria-label={`Reset ${param.label}`}
          type="button"
          className="min-h-8 text-xs font-mono px-2.5 rounded transition-opacity disabled:opacity-30"
          style={{
            color: "var(--color-neutral-400)",
            border: "1px solid var(--color-neutral-700)",
            cursor: isDefault ? "default" : "pointer",
          }}
        >
          Reset
        </button>
      </div>

      <fieldset disabled={!hydrated} className="contents" aria-busy={!hydrated}>
      {/* Control by type */}
      {param.type === "color" && (
        <ColorInput
          id={controlId}
          label={param.label}
          value={typeof value === "string" ? value : String(param.defaultValue)}
          onChange={handleChange}
        />
      )}

      {param.type === "number" && (
        <NumberInput
          id={controlId}
          label={param.label}
          value={typeof value === "number" ? value : Number(param.defaultValue)}
          {...(param.min !== undefined ? { min: param.min } : {})}
          {...(param.max !== undefined ? { max: param.max } : {})}
          onChange={handleChange}
        />
      )}

      {param.type === "text" && (
        <TextInput
          id={controlId}
          value={typeof value === "string" ? value : String(param.defaultValue)}
          onChange={handleChange}
        />
      )}

      {param.type === "select" && (
        <SelectInput
          id={controlId}
          value={typeof value === "string" ? value : String(param.defaultValue)}
          options={param.options ?? []}
          onChange={handleChange}
        />
      )}
      </fieldset>

      {/* Meta info */}
      <p
        className="text-xs font-mono"
        style={{ color: "var(--color-neutral-400)" }}
      >
        {param.id} · {param.property}
      </p>
    </div>
  );
}

// ============================================================
// Sub-inputs
// ============================================================

function inputBaseStyle(): React.CSSProperties {
  return {
    backgroundColor: "var(--color-neutral-900)",
    color: "var(--color-neutral-50)",
    border: "1px solid var(--color-neutral-700)",
    outline: "none",
  };
}

// ── Color ─────────────────────────────────────────────────────

interface ColorInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: unknown) => void;
}

const FULL_HEX = /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/;

function ColorInput({ id, label, value, onChange }: ColorInputProps) {
  // The hex field keeps what is being typed; only a complete colour is applied.
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const shown = editing ? draft : value;
  const invalid = editing && draft.trim() !== "" && !FULL_HEX.test(draft.trim());
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="color"
        value={/^#[0-9A-Fa-f]{6}$/.test(value) ? value : "#000000"}
        onChange={(e) => onChange(e.target.value)}
        className="w-10 h-10 shrink-0 rounded cursor-pointer border-0 p-0"
        style={{
          backgroundColor: "transparent",
        }}
      />
      <input
        type="text"
        aria-label={`${label} hex value`}
        aria-invalid={invalid || undefined}
        value={shown}
        maxLength={7}
        spellCheck={false}
        autoComplete="off"
        onFocus={() => {
          setDraft(value);
          setEditing(true);
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setDraft(raw);
          if (FULL_HEX.test(raw.trim())) onChange(raw.trim());
        }}
        onBlur={() => {
          // An incomplete value is dropped; the last applied colour stays.
          setEditing(false);
        }}
        className="flex-1 min-w-0 px-2 py-1.5 rounded text-sm font-mono"
        style={{ ...inputBaseStyle(), ...(invalid ? { borderColor: "var(--color-accent)" } : {}) }}
        placeholder="#e8192c"
      />
    </div>
  );
}

// ── Number ────────────────────────────────────────────────────

interface NumberInputProps {
  id: string;
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (v: unknown) => void;
}

function NumberInput({ id, label, value, min = 0, max = 1, onChange }: NumberInputProps) {
  const step = max - min <= 1 ? 0.01 : 1;

  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="flex-1 h-6 cursor-pointer"
        style={{ accentColor: "var(--color-accent)" }}
      />
      <input
        type="number"
        aria-label={`${label} value`}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const n = parseFloat(e.target.value);
          if (!isNaN(n)) onChange(n);
        }}
        className="w-20 px-2 py-1.5 rounded text-sm font-mono text-right"
        style={inputBaseStyle()}
      />
    </div>
  );
}

// ── Text ──────────────────────────────────────────────────────

interface TextInputProps {
  id: string;
  value: string;
  onChange: (v: unknown) => void;
}

function TextInput({ id, value, onChange }: TextInputProps) {
  return (
    <div className="flex flex-col gap-1">
      <input
        id={id}
        type="text"
        value={value}
        maxLength={100}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-2 py-1.5 rounded text-sm"
        style={inputBaseStyle()}
        placeholder="Enter text..."
      />
      <span
        className="text-xs font-mono text-right"
        style={{ color: "var(--color-neutral-400)" }}
      >
        {value.length}/100
      </span>
    </div>
  );
}

// ── Select ────────────────────────────────────────────────────

interface SelectInputProps {
  id: string;
  value: string;
  options: string[];
  onChange: (v: unknown) => void;
}

function SelectInput({ id, value, options, onChange }: SelectInputProps) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full px-2 py-1.5 rounded text-sm cursor-pointer"
      style={inputBaseStyle()}
    >
      {options.map((opt) => (
        <option key={opt} value={opt}>
          {opt}
        </option>
      ))}
    </select>
  );
}

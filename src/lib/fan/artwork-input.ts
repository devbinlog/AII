// WS-09: server-side validation of fan artwork input (pure — no I/O).
//
// A fan artwork stores only parameter values for the ExperienceVersion it was
// made on (ArtworkCustomization). It never carries scene DSL, so a fan can
// never change an artist's published scenes. Everything here is re-checked on
// the server; the Fan Creator's own clamping is a convenience, not a control.

import type { ArtworkCustomization, EditableParameter, Experience, ExperienceVersion } from "@/types";

export const ARTWORK_TITLE_MAX = 200;
/** Serialized customization limit. Real values are a few hundred bytes. */
export const CUSTOMIZATION_MAX_BYTES = 16 * 1024;
export const TEXT_PARAM_MAX = 500;
/** Longest capture position accepted (1 hour). */
const CAPTURE_MAX_MS = 60 * 60 * 1000;

export type InputResult<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateArtworkTitle(raw: unknown): InputResult<string> {
  if (typeof raw !== "string") return fail("title must be a string");
  const title = raw.trim();
  if (title.length === 0 || title.length > ARTWORK_TITLE_MAX) {
    return fail(`title must be 1–${ARTWORK_TITLE_MAX} characters`);
  }
  return { ok: true, value: title };
}

/**
 * The parameters fans may set for a version: those frozen into the version,
 * or — for versions published before WS-05 froze them — the experience's own,
 * exactly as the Fan Creator page resolves them.
 */
export function allowedParameters(version: ExperienceVersion, experience: Experience | null): EditableParameter[] {
  return version.snapshot.editableParameters ?? experience?.editableParameters ?? [];
}

function checkValue(param: EditableParameter, value: unknown): string | null {
  switch (param.type) {
    case "color":
      return typeof value === "string" && /^#[0-9A-Fa-f]{3,8}$/.test(value) ? null : `"${param.label}" must be a hex colour`;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return `"${param.label}" must be a number`;
      if (param.min !== undefined && value < param.min) return `"${param.label}" is below its minimum`;
      if (param.max !== undefined && value > param.max) return `"${param.label}" is above its maximum`;
      return null;
    }
    case "text":
      return typeof value === "string" && value.length <= TEXT_PARAM_MAX ? null : `"${param.label}" must be text of at most ${TEXT_PARAM_MAX} characters`;
    case "select":
      return typeof value === "string" && (param.options ?? []).includes(value) ? null : `"${param.label}" must be one of its options`;
    default:
      return `"${param.label}" has an unsupported type`;
  }
}

/**
 * Validates a customization against the version it claims to be made on.
 * Returns a normalized copy containing only known fields.
 */
export function validateCustomization(
  raw: unknown,
  version: ExperienceVersion,
  experience: Experience | null
): InputResult<ArtworkCustomization> {
  if (!isPlainObject(raw)) return fail("customization must be an object");

  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return fail("customization must be plain JSON");
  }
  if (size > CUSTOMIZATION_MAX_BYTES) return fail(`customization is larger than ${CUSTOMIZATION_MAX_BYTES} bytes`);

  if (raw.versionId !== version.id) return fail("customization.versionId does not match the experience version");

  const values = raw.editableParameters ?? {};
  if (!isPlainObject(values)) return fail("customization.editableParameters must be an object");
  const params = new Map(allowedParameters(version, experience).map((p) => [p.id, p]));
  const editableParameters: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(values)) {
    const param = params.get(id);
    if (!param) return fail(`Unknown parameter ${id.slice(0, 64)}`);
    const problem = checkValue(param, value);
    if (problem) return fail(problem);
    editableParameters[id] = value;
  }

  const states = raw.sceneStates ?? {};
  if (!isPlainObject(states)) return fail("customization.sceneStates must be an object");
  const sceneIds = new Set(version.snapshot.scenes.map((s) => s.sceneId));
  const sceneStates: Record<string, Record<string, unknown>> = {};
  for (const [sceneId, state] of Object.entries(states)) {
    if (!sceneIds.has(sceneId) || !isPlainObject(state)) return fail("customization.sceneStates must map this version's scenes to objects");
    sceneStates[sceneId] = state;
  }

  const capture = raw.captureFrameMs ?? 0;
  if (typeof capture !== "number" || !Number.isFinite(capture) || capture < 0 || capture > CAPTURE_MAX_MS) {
    return fail("customization.captureFrameMs is out of range");
  }
  const seed = raw.deterministicSeed ?? 42;
  if (typeof seed !== "number" || !Number.isInteger(seed)) return fail("customization.deterministicSeed must be an integer");

  return { ok: true, value: { versionId: version.id, editableParameters, sceneStates, captureFrameMs: capture, deterministicSeed: seed } };
}

/** Only null, a site-relative path, or an https URL — never javascript:/data: payloads. */
export function validateImageUrl(raw: unknown): InputResult<string | null> {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "string" || raw.length > 2048) return fail("imageUrl must be a string of at most 2048 characters or null");
  if (/^\/(?!\/)/.test(raw) || /^https:\/\//i.test(raw)) return { ok: true, value: raw };
  return fail("imageUrl must be an https:// URL or a site path");
}

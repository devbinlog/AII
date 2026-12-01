import { describe, expect, it } from "vitest";
import { CUSTOMIZATION_MAX_BYTES, allowedParameters, validateArtworkTitle, validateCustomization, validateImageUrl } from "../artwork-input";
import { canViewArtwork, isListedArtwork } from "@/lib/auth/artwork-access";
import { deriveShareToken } from "@/lib/fan/share-token";
import type { EditableParameter, Experience, ExperienceVersion, FanArtwork, Session } from "@/types";

const params: EditableParameter[] = [
  { id: "p_color", sceneId: "scn_a", objectId: "o1", property: "style.fill", label: "Color", type: "color", defaultValue: "#ffffff" },
  { id: "p_num", sceneId: "scn_a", objectId: "o2", property: "transform.opacity", label: "Opacity", type: "number", defaultValue: 1, min: 0, max: 1 },
  { id: "p_text", sceneId: "scn_a", objectId: "o3", property: "data.content", label: "Text", type: "text", defaultValue: "hi" },
  { id: "p_sel", sceneId: "scn_a", objectId: "o4", property: "style.fill", label: "Pick", type: "select", defaultValue: "a", options: ["a", "b"] },
];

function version(withParams = true): ExperienceVersion {
  return {
    id: "expv_x",
    experienceId: "exp_x",
    version: "1.0.0",
    schemaVersions: {},
    snapshot: {
      scenes: [{ sceneId: "scn_a", order: 0, transitionType: "cut", transitionDuration: 0 }],
      sceneSchemas: {},
      ...(withParams ? { editableParameters: params } : {}),
    },
    rendererVersion: "1.0.0",
    publishedAt: "2026-11-26T00:00:00Z",
    publishedBy: "usr",
  };
}

const base = { versionId: "expv_x", editableParameters: {}, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 };

describe("validateArtworkTitle", () => {
  it("trims and bounds the title", () => {
    expect(validateArtworkTitle("  Mine  ")).toEqual({ ok: true, value: "Mine" });
    expect(validateArtworkTitle("   ").ok).toBe(false);
    expect(validateArtworkTitle("x".repeat(201)).ok).toBe(false);
    expect(validateArtworkTitle(42).ok).toBe(false);
  });
});

describe("validateCustomization", () => {
  it("accepts values that fit each parameter and drops unknown top-level fields", () => {
    const r = validateCustomization(
      { ...base, editableParameters: { p_color: "#112233", p_num: 0.5, p_text: "yo", p_sel: "b" }, injected: "<script>" },
      version(),
      null
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toEqual({ ...base, editableParameters: { p_color: "#112233", p_num: 0.5, p_text: "yo", p_sel: "b" } });
      expect("injected" in r.value).toBe(false);
    }
  });

  it("rejects a customization made for another version", () => {
    expect(validateCustomization({ ...base, versionId: "expv_other" }, version(), null).ok).toBe(false);
  });

  it("rejects unknown parameters and out-of-contract values", () => {
    const bad = (editableParameters: Record<string, unknown>) => validateCustomization({ ...base, editableParameters }, version(), null).ok;
    expect(bad({ p_unknown: 1 })).toBe(false);
    expect(bad({ p_color: "red" })).toBe(false);
    expect(bad({ p_num: 2 })).toBe(false);
    expect(bad({ p_num: -0.1 })).toBe(false);
    expect(bad({ p_num: "0.5" })).toBe(false);
    expect(bad({ p_text: "x".repeat(501) })).toBe(false);
    expect(bad({ p_sel: "c" })).toBe(false);
  });

  it("only accepts scene states for the version's own scenes", () => {
    expect(validateCustomization({ ...base, sceneStates: { scn_a: {} } }, version(), null).ok).toBe(true);
    expect(validateCustomization({ ...base, sceneStates: { scn_other: {} } }, version(), null).ok).toBe(false);
  });

  it("enforces the size limit and numeric fields", () => {
    const huge = { ...base, sceneStates: { scn_a: { blob: "x".repeat(CUSTOMIZATION_MAX_BYTES) } } };
    expect(validateCustomization(huge, version(), null).ok).toBe(false);
    expect(validateCustomization({ ...base, captureFrameMs: -1 }, version(), null).ok).toBe(false);
    expect(validateCustomization({ ...base, deterministicSeed: 1.5 }, version(), null).ok).toBe(false);
    expect(validateCustomization([], version(), null).ok).toBe(false);
  });

  it("falls back to the experience's parameters for versions published before they were frozen", () => {
    const experience = { editableParameters: params } as Experience;
    expect(allowedParameters(version(false), experience)).toBe(params);
    expect(validateCustomization({ ...base, editableParameters: { p_num: 1 } }, version(false), experience).ok).toBe(true);
    expect(validateCustomization({ ...base, editableParameters: { p_num: 1 } }, version(false), null).ok).toBe(false);
  });
});

describe("validateImageUrl", () => {
  it("allows null, site paths and https only", () => {
    expect(validateImageUrl(null)).toEqual({ ok: true, value: null });
    expect(validateImageUrl("/exports/a.png").ok).toBe(true);
    expect(validateImageUrl("https://cdn.example/a.png").ok).toBe(true);
    for (const bad of ["javascript:alert(1)", "data:image/png;base64,AAA", "//evil.example/a.png", "http://x/a.png", 5]) {
      expect(validateImageUrl(bad).ok).toBe(false);
    }
  });
});

describe("artwork visibility rules", () => {
  const owner = { userId: "usr_owner", role: "fan", expiresAt: "2999-01-01T00:00:00Z" } as Session;
  const other = { userId: "usr_other", role: "fan", expiresAt: "2999-01-01T00:00:00Z" } as Session;
  const admin = { userId: "usr_admin", role: "platform_admin", expiresAt: "2999-01-01T00:00:00Z" } as Session;
  const art = (patch: Partial<FanArtwork>) =>
    ({ creatorId: "usr_owner", permission: "public", status: "published", moderationStatus: "approved", shareKey: null, ...patch }) as FanArtwork;

  it("a reported (flagged) artwork is hidden from everyone but its creator and platform admins", () => {
    const flagged = art({ status: "flagged" });
    expect(canViewArtwork(flagged, null)).toBe(false);
    expect(canViewArtwork(flagged, other)).toBe(false);
    expect(canViewArtwork(flagged, owner)).toBe(true);
    expect(canViewArtwork(flagged, admin)).toBe(true);
  });

  it("only published + public + approved artworks are listed", () => {
    expect(isListedArtwork(art({}))).toBe(true);
    expect(isListedArtwork(art({ moderationStatus: "pending" }))).toBe(false);
    expect(isListedArtwork(art({ moderationStatus: "removed" }))).toBe(false);
    expect(isListedArtwork(art({ permission: "unlisted" }))).toBe(false);
    expect(isListedArtwork(art({ permission: "private" }))).toBe(false);
    expect(isListedArtwork(art({ status: "draft" }))).toBe(false);
    expect(isListedArtwork(art({ status: "saved" }))).toBe(false);
    expect(isListedArtwork(art({ status: "flagged" }))).toBe(false);
    expect(isListedArtwork(art({ status: "removed" }))).toBe(false);
  });

  it("unlisted needs the current share token; the id alone is not enough", () => {
    const key = "s".repeat(22);
    const token = deriveShareToken("art_u", key);
    const unlisted = art({ id: "art_u", permission: "unlisted", shareKey: key });
    expect(canViewArtwork(unlisted, null)).toBe(false);
    expect(canViewArtwork(unlisted, other)).toBe(false);
    expect(canViewArtwork(unlisted, null, "c".repeat(43))).toBe(false);
    expect(canViewArtwork(unlisted, null, token.slice(1))).toBe(false);
    expect(canViewArtwork(unlisted, null, token)).toBe(true);
    expect(canViewArtwork(unlisted, owner)).toBe(true);
    // Revoked (no key): only the creator.
    expect(canViewArtwork(art({ id: "art_u", permission: "unlisted", shareKey: null }), null, token)).toBe(false);
    // A token is bound to its artwork: the same key on another id does not match.
    expect(canViewArtwork(art({ id: "art_other", permission: "unlisted", shareKey: key }), null, token)).toBe(false);
    // Rotated key: the old token stops working.
    expect(canViewArtwork(art({ id: "art_u", permission: "unlisted", shareKey: "t".repeat(22) }), null, token)).toBe(false);
  });

  it("drafts and artworks waiting for (or refused) review are hidden from everyone but the creator", () => {
    for (const patch of [{ status: "draft" as const }, { status: "saved" as const }, { moderationStatus: "pending" as const }, { moderationStatus: "removed" as const }]) {
      expect(canViewArtwork(art(patch), other)).toBe(false);
      expect(canViewArtwork(art(patch), owner)).toBe(true);
    }
  });
});

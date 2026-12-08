import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { apiError, isResponse, readJson, requireStudio } from "@/lib/studio/api";
import { getSpatialDraftStore, getSpatialRepository } from "@/lib/spatial/repository";
import { validateDocument } from "@/lib/spatial/editor/document";
import { BUILDER_SCENE_TYPE } from "@/lib/spatial/editor/server";

// Studio 3D builder draft (WS-13). Drafts are private to the artist's Studio: public
// pages never read them, and publishing is a separate, later step.

const MAX_BODY_BYTES = 256 * 1024;

/** The artist's draft (or null) with its revision. */
export async function GET(req: NextRequest) {
  const ctx = await requireStudio(req, "studio.view");
  if (isResponse(ctx)) return ctx;
  const store = getSpatialDraftStore();
  if (!store) return apiError("UNAVAILABLE", 503, "3D drafts need persistent storage, which this data mode does not have yet");
  const [draft, published] = await Promise.all([
    store.getDraft(ctx.artistId, BUILDER_SCENE_TYPE),
    getSpatialRepository().getPublishedScene(ctx.artistId, BUILDER_SCENE_TYPE),
  ]);
  return NextResponse.json({
    ok: true,
    storage: "memory",
    draft,
    published: published ? { sceneId: published.scene.sceneId, version: published.scene.version } : null,
  });
}

/**
 * Save the draft. Body: { document: { scene, assets }, baseRevision: number | null }.
 * The server re-validates everything the editor checks (strict schemas, references,
 * ownership, trusted models, size) — client checks are only for the UI. artistId comes
 * from the session; a stale baseRevision is a 409 and nothing is written.
 */
export async function PUT(req: NextRequest) {
  const ctx = await requireStudio(req, "content.edit");
  if (isResponse(ctx)) return ctx;
  const store = getSpatialDraftStore();
  if (!store) return apiError("UNAVAILABLE", 503, "3D drafts need persistent storage, which this data mode does not have yet");

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return apiError("PAYLOAD_TOO_LARGE", 413, "Scene is too large");
  const json = await readJson(req);
  if (!json.ok) return json.response;
  if (JSON.stringify(json.body ?? null).length > MAX_BODY_BYTES) return apiError("PAYLOAD_TOO_LARGE", 413, "Scene is too large");

  const body = json.body as { document?: unknown; baseRevision?: unknown } | null;
  if (!body || typeof body !== "object") return apiError("INVALID_INPUT", 400, "Expected { document, baseRevision }");
  const baseRevision = body.baseRevision;
  if (!(baseRevision === null || (typeof baseRevision === "number" && Number.isInteger(baseRevision) && baseRevision >= 1)))
    return apiError("INVALID_INPUT", 400, "baseRevision must be null or a positive integer");

  const checked = validateDocument(body.document, ctx.artistId);
  if (!checked.ok) return apiError("INVALID_SCENE", 422, checked.issues[0]?.message ?? "Invalid scene", checked.issues);
  if (checked.doc.scene.sceneType !== BUILDER_SCENE_TYPE) return apiError("INVALID_SCENE", 422, "Only the 3D space scene can be edited here");

  const [artist, published] = await Promise.all([
    getRepository().artist.findById(ctx.artistId),
    getSpatialRepository().getPublishedScene(ctx.artistId, BUILDER_SCENE_TYPE),
  ]);
  if (!artist) return apiError("NOT_FOUND", 404);

  const result = await store.saveDraft({
    artistId: ctx.artistId,
    sceneType: BUILDER_SCENE_TYPE,
    scene: checked.doc.scene,
    assets: checked.doc.assets,
    baseRevision,
    updatedBy: ctx.session.userId,
    basedOnVersion: published?.scene.version ?? null,
  });
  if (!result.ok) {
    return apiError("CONFLICT", 409, "This draft was saved elsewhere since you opened it. Reload to get the latest version.", result.current);
  }
  return NextResponse.json({ ok: true, draft: result.draft });
}

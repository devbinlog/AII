import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import {
  applyPublicationRules,
  canDeleteArtwork,
  canEditArtwork,
  canViewArtwork,
  isArtworkOwner,
  isPlatformAdmin,
  toArtworkResponse,
  validateArtworkUpdate,
} from "@/lib/auth/artwork-access";
import { shareTokenFromRequest } from "@/lib/fan/share-token";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const NO_STORE = { "Cache-Control": "private, no-store" };

function error(code: string, status: number, message?: string) {
  // Per-viewer answers (owner, share token): never stored by shared caches.
  return NextResponse.json({ ok: false, error: message ? { code, message } : { code } }, { status, headers: NO_STORE });
}

/**
 * Unlisted artworks need their share token (`x-artwork-share` header or
 * `?share=`); the id alone answers 404 like a missing artwork.
 */
export async function GET(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);

  // Removed, hidden, unapproved, private-for-others and unlisted-without-token
  // artworks all look missing: a 403 would confirm that they exist.
  // Anonymous artworks (creatorId === null) have no owner until claimed.
  const session = await getRequestSession(req);
  if (!artwork || !canViewArtwork(artwork, session, shareTokenFromRequest(req))) return error("NOT_FOUND", 404);

  return NextResponse.json({ ok: true, artwork: toArtworkResponse(artwork, session) }, { headers: NO_STORE });
}

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);

  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);
  if (!artwork) return error("NOT_FOUND", 404);

  // Only the creator or a platform admin can update. Callers who cannot even
  // see it get the same 404 as for a missing artwork.
  if (!canEditArtwork(artwork, session)) {
    return canViewArtwork(artwork, session, shareTokenFromRequest(req)) ? error("FORBIDDEN", 403) : error("NOT_FOUND", 404);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return error("INVALID_INPUT", 400, "Request body must be valid JSON");
  }

  const needsVersion = typeof body === "object" && body !== null && "customization" in body;
  const version = needsVersion ? await repo.experience.findVersionById(artwork.experienceVersionId) : null;
  const experience = version ? await repo.experience.findById(version.experienceId) : null;
  const result = validateArtworkUpdate(body, artwork, session, { version, experience });
  if (!result.ok) return error(result.code, result.status, result.message);

  const campaign = await repo.campaign.findById(artwork.campaignId);
  if (!campaign) return error("NOT_FOUND", 404);
  const updated = await repo.artwork.update(id, applyPublicationRules(result.update, artwork, session, campaign.participationPolicy));
  // A platform admin changing someone else's status is a moderation act: record it like one.
  if (result.update.status !== undefined && !isArtworkOwner(artwork, session) && isPlatformAdmin(session)) {
    await repo.audit.log({
      actorId: session.userId,
      action: "artwork.moderated",
      resourceType: "artwork",
      resourceId: id,
      metadata: { via: "patch", from: artwork.status, to: updated.status, moderationStatus: updated.moderationStatus },
    });
  }
  return NextResponse.json({ ok: true, artwork: toArtworkResponse(updated, session) }, { headers: NO_STORE });
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);

  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);
  if (!artwork) return error("NOT_FOUND", 404);
  if (!canDeleteArtwork(artwork, session)) {
    return canViewArtwork(artwork, session, shareTokenFromRequest(req)) ? error("FORBIDDEN", 403) : error("NOT_FOUND", 404);
  }

  await repo.artwork.delete(id, session.userId);
  return NextResponse.json({ ok: true });
}

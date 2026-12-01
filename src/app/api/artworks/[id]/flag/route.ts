import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import { canViewArtwork, isArtworkOwner } from "@/lib/auth/artwork-access";
import { shareTokenFromRequest } from "@/lib/fan/share-token";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const REASON_MAX = 500;

function error(code: string, status: number, message?: string) {
  return NextResponse.json({ ok: false, error: message ? { code, message } : { code } }, { status });
}

/**
 * Report an artwork. A report is recorded for moderators and changes nothing
 * else: the artwork stays visible until a moderator hides it
 * (POST /api/moderation/artworks/:id). One open report per fan and artwork.
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);

  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);
  // Artworks the caller cannot see are reported as not found (no existence leak)
  if (!artwork || !canViewArtwork(artwork, session, shareTokenFromRequest(req))) return error("NOT_FOUND", 404);
  // Creators cannot report their own work.
  if (isArtworkOwner(artwork, session)) return error("CANNOT_FLAG_OWN", 400, "You cannot report your own artwork");

  let reason: unknown;
  try {
    reason = ((await req.json()) as { reason?: unknown } | null)?.reason;
  } catch {
    return error("INVALID_INPUT", 400, "Request body must be valid JSON");
  }
  if (typeof reason !== "string" || reason.trim().length === 0 || reason.trim().length > REASON_MAX) {
    return error("INVALID_INPUT", 400, `reason must be 1–${REASON_MAX} characters`);
  }

  const outcome = await repo.artwork.flag(id, reason.trim(), session.userId);
  if (outcome === "duplicate") return error("ALREADY_REPORTED", 409, "You have already reported this artwork");
  await repo.audit.log({ actorId: session.userId, action: "artwork.flagged", resourceType: "artwork", resourceId: id });
  return NextResponse.json({ ok: true, reported: true }, { status: 201 });
}

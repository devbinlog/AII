import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import { canViewArtwork, isArtworkOwner } from "@/lib/auth/artwork-access";
import { generateShareKey, shareTokenFromRequest, shareUrlFor } from "@/lib/fan/share-token";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function error(code: string, status: number, message?: string) {
  return NextResponse.json({ ok: false, error: message ? { code, message } : { code } }, { status });
}

/**
 * Creator-only management of an unlisted artwork's share link.
 * Body: { action: "rotate" | "revoke" }
 * - rotate: issue a new token; every earlier link stops working
 * - revoke: stop sharing; nobody but the creator can open it until the next rotate
 * The link is returned only in this response and in the creator's own reads.
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);

  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);
  if (!artwork) return error("NOT_FOUND", 404);
  if (!isArtworkOwner(artwork, session)) {
    return canViewArtwork(artwork, session, shareTokenFromRequest(req)) ? error("FORBIDDEN", 403) : error("NOT_FOUND", 404);
  }
  if (artwork.permission !== "unlisted") return error("NOT_UNLISTED", 409, "Only unlisted artworks have a share link");

  let action: unknown;
  try {
    action = ((await req.json()) as { action?: unknown } | null)?.action;
  } catch {
    return error("INVALID_INPUT", 400, "Request body must be valid JSON");
  }

  if (action === "rotate") {
    const shareKey = generateShareKey();
    await repo.artwork.update(id, { shareKey });
    await repo.audit.log({ actorId: session.userId, action: "artwork.share_rotated", resourceType: "artwork", resourceId: id });
    return NextResponse.json({ ok: true, shareUrl: shareUrlFor(id, shareKey) }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (action === "revoke") {
    await repo.artwork.update(id, { shareKey: null });
    await repo.audit.log({ actorId: session.userId, action: "artwork.share_revoked", resourceType: "artwork", resourceId: id });
    return NextResponse.json({ ok: true, shareUrl: null });
  }
  return error("INVALID_INPUT", 400, 'action must be "rotate" or "revoke"');
}

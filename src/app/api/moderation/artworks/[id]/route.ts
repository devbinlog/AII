import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import { canModerateCampaign, isPlatformAdmin, toArtworkResponse } from "@/lib/auth/artwork-access";
import { decideModeration, isModerationAction, MODERATION_ACTIONS } from "@/lib/fan/moderation";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function error(code: string, status: number, message?: string) {
  return NextResponse.json({ ok: false, error: message ? { code, message } : { code } }, { status });
}

/**
 * Moderator decision on an artwork. Body: { action: "approve" | "reject" | "hide" | "restore" }.
 * 401 anonymous · 403 not a moderator role · 404 artwork outside the moderator's campaigns.
 */
export async function POST(req: NextRequest, ctx: RouteContext) {
  const { id } = await ctx.params;
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);
  // Fans and editors are refused before any lookup, so nothing about the artwork leaks.
  if (!isPlatformAdmin(session) && session.role !== "artist_admin") return error("FORBIDDEN", 403, "Moderator access required");

  const repo = getRepository();
  const artwork = await repo.artwork.findById(id);
  const campaign = artwork ? await repo.campaign.findById(artwork.campaignId) : null;
  // Private artworks are the creator's alone — moderators cannot see or act on them either.
  if (!artwork || !campaign || artwork.status === "removed" || artwork.permission === "private" || !canModerateCampaign(session, campaign)) {
    return error("NOT_FOUND", 404);
  }

  let action: unknown;
  try {
    action = ((await req.json()) as { action?: unknown } | null)?.action;
  } catch {
    return error("INVALID_INPUT", 400, "Request body must be valid JSON");
  }
  if (!isModerationAction(action)) return error("INVALID_INPUT", 400, `action must be one of: ${MODERATION_ACTIONS.join(", ")}`);

  const decision = decideModeration(artwork, action);
  if (!decision.ok) return error(decision.code, 409, decision.message);

  const updated = await repo.artwork.update(id, decision.update);
  const resolvedReports = await repo.artwork.resolveReports(id, decision.reports, session.userId);
  await repo.audit.log({
    actorId: session.userId,
    action: "artwork.moderated",
    resourceType: "artwork",
    resourceId: id,
    metadata: { action, resolvedReports },
  });
  return NextResponse.json({ ok: true, artwork: toArtworkResponse(updated, null), resolvedReports });
}

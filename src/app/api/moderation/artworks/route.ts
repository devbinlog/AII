import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import { isPlatformAdmin, toArtworkResponse } from "@/lib/auth/artwork-access";

function error(code: string, status: number, message?: string) {
  return NextResponse.json({ ok: false, error: message ? { code, message } : { code } }, { status });
}

/**
 * Moderation queue: published artworks waiting for review and artworks with
 * open reports, limited to the campaigns the caller moderates
 * (platform admin: all; artist admin: their artist's campaigns).
 * Reporter ids are included for moderators only; share tokens never are.
 */
export async function GET(req: NextRequest) {
  const session = await getRequestSession(req);
  if (!session) return error("UNAUTHORIZED", 401);
  if (!isPlatformAdmin(session) && session.role !== "artist_admin") return error("FORBIDDEN", 403, "Moderator access required");

  const repo = getRepository();
  let campaignIds: string[];
  if (isPlatformAdmin(session)) {
    const all = await Promise.all((await repo.artist.list({ page: 1, pageSize: 500 })).artists.map((a) => repo.campaign.listByArtist(a.id, { page: 1, pageSize: 500 })));
    campaignIds = all.flatMap((r) => r.campaigns.map((c) => c.id));
  } else {
    campaignIds = session.artistId ? (await repo.campaign.listByArtist(session.artistId, { page: 1, pageSize: 500 })).campaigns.map((c) => c.id) : [];
  }
  const requested = req.nextUrl.searchParams.get("campaignId");
  if (requested) campaignIds = campaignIds.filter((id) => id === requested);

  const [pending, reports] = await Promise.all([
    repo.artwork.listPendingReview(campaignIds),
    repo.artwork.listReports({ status: "open", campaignIds }),
  ]);
  const reportedIds = [...new Set(reports.map((r) => r.artworkId))];
  // Private artworks are never shown to moderators (they are visible to their creator only).
  const reported = (await Promise.all(reportedIds.map((id) => repo.artwork.findById(id)))).filter(
    (a) => a !== null && a.status !== "removed" && a.permission !== "private"
  );

  return NextResponse.json({
    ok: true,
    pending: pending.filter((a) => a.permission !== "private").map((a) => toArtworkResponse(a, null)),
    reported: reported.map((a) => ({
      artwork: toArtworkResponse(a!, null),
      reports: reports.filter((r) => r.artworkId === a!.id).map((r) => ({ id: r.id, reporterId: r.reporterId, reason: r.reason, createdAt: r.createdAt })),
    })),
  });
}

import { type NextRequest, NextResponse } from "next/server";
import { getRepository } from "@/lib/repository";
import { getRequestSession } from "@/lib/auth/request-session";
import { validateArtworkTitle, validateCustomization } from "@/lib/fan/artwork-input";
import { toArtworkResponse } from "@/lib/auth/artwork-access";

function error(code: string, status: number, message: string) {
  return NextResponse.json({ ok: false, error: { code, message } }, { status });
}

/**
 * Create a fan artwork (always a private draft; publishing is a later PATCH).
 * The server decides everything that matters: the campaign must be live, the
 * version must belong to the campaign's experience, values must fit that
 * version's fan parameters, and the campaign's participation policy applies.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return error("INVALID_INPUT", 400, "Request body must be a JSON object");
  }

  if (typeof body.campaignId !== "string" || typeof body.experienceVersionId !== "string") {
    return error("INVALID_INPUT", 400, "Missing required fields");
  }
  const title = validateArtworkTitle(body.title);
  if (!title.ok) return error("INVALID_INPUT", 400, title.message);

  try {
    const repo = getRepository();
    const session = await getRequestSession(req);

    const campaign = await repo.campaign.findById(body.campaignId);
    // Drafts are not public: report them exactly like a missing campaign.
    if (!campaign || campaign.status === "draft") return error("NOT_FOUND", 404, "Campaign not found");
    if (campaign.status !== "active") return error("CAMPAIGN_NOT_ACTIVE", 403, "Campaign is not active");

    const policy = campaign.participationPolicy;
    if (!session && (policy.requireLogin || !policy.allowAnonymousCreate)) {
      return error("LOGIN_REQUIRED", 401, "Login required to create artwork");
    }

    // The version must be a published version of THIS campaign's experience.
    const version = await repo.experience.findVersionById(body.experienceVersionId);
    if (!version || version.experienceId !== campaign.experienceId) {
      return error("INVALID_INPUT", 400, "Experience version does not belong to this campaign");
    }
    const experience = await repo.experience.findById(campaign.experienceId);
    if (!experience || experience.artistId !== campaign.artistId) {
      return error("INVALID_INPUT", 400, "Experience version does not belong to this campaign");
    }

    const customization = validateCustomization(body.customization, version, experience);
    if (!customization.ok) return error("INVALID_INPUT", 400, customization.message);

    if (session && policy.maxArtworksPerUser > 0) {
      const { artworks } = await repo.artwork.listByUser(session.userId, { page: 1, pageSize: 1000 });
      const inCampaign = artworks.filter((a) => a.campaignId === campaign.id && a.status !== "removed").length;
      if (inCampaign >= policy.maxArtworksPerUser) {
        return error("LIMIT_REACHED", 409, `This campaign allows ${policy.maxArtworksPerUser} artworks per fan`);
      }
    }

    const created = await repo.artwork.create({
      campaignId: campaign.id,
      experienceVersionId: version.id,
      title: title.value,
      customization: customization.value,
      ...(session ? { creatorId: session.userId } : {}),
      ...(!session && typeof body.sessionToken === "string" ? { sessionToken: body.sessionToken.slice(0, 200) } : {}),
    });

    return NextResponse.json({ ok: true, artwork: toArtworkResponse(created, session) }, { status: 201 });
  } catch {
    // Never echo internal error text to the client.
    return error("ERROR", 500, "Failed to create artwork");
  }
}

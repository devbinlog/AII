export const dynamic = "force-dynamic";

import { HydrationGate } from "@/components/ui/hydration-gate";
import { notFound } from "next/navigation";
import { getRepository } from "@/lib/repository";
import { isPublicCampaign } from "@/lib/public-visibility";
import { getSession } from "@/lib/auth/session";
import { isArtworkOwner } from "@/lib/auth/artwork-access";
import { FanCreatorClient } from "./_components/fan-creator-client";
import type { ExperienceVersion } from "@/types";

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ artworkId?: string }>;
}

export async function generateMetadata({ params }: PageProps) {
  const { slug } = await params;
  const repo = getRepository();
  const campaign = await repo.campaign.findBySlug(slug);
  return {
    title: campaign && isPublicCampaign(campaign) ? `Create — ${campaign.title}` : "Create Artwork",
  };
}

export default async function CreatePage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const requestedArtwork = (await searchParams)?.artworkId;
  const repo = getRepository();

  // Load campaign
  const campaign = await repo.campaign.findBySlug(slug);
  if (!campaign || !isPublicCampaign(campaign)) return notFound();

  // Check campaign is active
  if (campaign.status !== "active") {
    return (
      <div
        className="flex flex-col items-center justify-center min-h-[60vh] px-6 text-center"
        style={{
          backgroundColor: "var(--color-neutral-950)",
          color: "var(--color-neutral-50)",
        }}
      >
        <span
          className="font-mono text-xs font-semibold uppercase tracking-widest px-3 py-1 rounded mb-6"
          style={{
            backgroundColor: "rgba(228,73,66,0.1)",
            color: "var(--color-accent)",
            border: "1px solid rgba(228,73,66,0.25)",
          }}
        >
          {campaign.status}
        </span>
        <h1
          className="text-4xl font-bold mb-3"
          style={{ color: "var(--color-neutral-50)" }}
        >
          Campaign Not Active
        </h1>
        <p
          className="text-base max-w-sm"
          style={{ color: "var(--color-neutral-400)" }}
        >
          &ldquo;{campaign.title}&rdquo; is not currently accepting new artworks.
          Check back later or explore other campaigns.
        </p>
      </div>
    );
  }

  // Load experience
  const experience = await repo.experience.findById(campaign.experienceId);
  if (!experience) return notFound();

  if (!experience.currentVersionId) return notFound();

  // Load experience version
  let experienceVersion: ExperienceVersion | null = await repo.experience.findVersionById(
    experience.currentVersionId
  );
  if (!experienceVersion) return notFound();

  // Check session (for logged-in state)
  const session = await getSession();
  const isLoggedIn = session !== null;

  // ?artworkId= (the existing "Edit Artwork" link): reopen one of the signed-in fan's own saved artworks for this campaign.
  // The id alone grants nothing: ownership, campaign and state are checked here,
  // and the PATCH that saves it re-checks ownership on the server.
  let initialArtwork = null;
  let resumeUnavailable = false;
  if (requestedArtwork) {
    const artwork = await repo.artwork.findById(requestedArtwork);
    // Continue on the version the artwork was made on, so republishing the
    // experience never silently reinterprets a fan's saved values.
    const version = artwork ? await repo.experience.findVersionById(artwork.experienceVersionId) : null;
    const usable =
      artwork !== null &&
      isArtworkOwner(artwork, session) &&
      artwork.campaignId === campaign.id &&
      artwork.status !== "removed" &&
      artwork.status !== "flagged" &&
      version !== null &&
      version.experienceId === experience.id;
    if (usable && artwork && version) {
      experienceVersion = version;
      initialArtwork = {
        id: artwork.id,
        title: artwork.title,
        paramValues: artwork.customization.editableParameters,
        status: artwork.status,
        permission: artwork.permission,
      };
    } else {
      resumeUnavailable = true;
    }
  }

  return (
    <HydrationGate>
    <FanCreatorClient
      campaign={campaign}
      experience={experience}
      experienceVersion={experienceVersion}
      editableParameters={experienceVersion.snapshot.editableParameters ?? experience.editableParameters}
      isLoggedIn={isLoggedIn}
      campaignSlug={slug}
      initialArtwork={initialArtwork}
      resumeUnavailable={resumeUnavailable}
    />
    </HydrationGate>
  );
}

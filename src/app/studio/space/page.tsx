export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import Link from "next/link";
import { HydrationGate } from "@/components/ui/hydration-gate";
import { getRepository } from "@/lib/repository";
import { getStudioAccess } from "@/lib/studio/session";
import { StudioForbidden } from "@/components/studio/studio-forbidden";
import { StudioPageHeader } from "@/components/studio/ui";
import { loadBuilderState } from "@/lib/spatial/editor/server";
import { SpatialEditor } from "@/components/spatial/editor/spatial-editor";

export const metadata: Metadata = { title: "Space 3D" };

export default async function StudioSpacePage() {
  const access = await getStudioAccess("/studio/space");
  if (access.status !== "ok") return <StudioForbidden />;
  const repo = getRepository();
  const [releases, campaigns] = await Promise.all([
    repo.release.listByArtist(access.artist.id, { page: 1, pageSize: 200 }),
    repo.campaign.listByArtist(access.artist.id, { page: 1, pageSize: 200 }),
  ]);
  const state = await loadBuilderState(access.artist, releases.releases, campaigns.campaigns);

  return (
    <>
      <StudioPageHeader
        eyebrow="Space 3D"
        title="3D space builder"
        description="Place objects, light the room and decide what each object does when a fan taps it. Drafts stay private until publishing, which is a separate step."
      />
      <p className="mb-4 text-xs text-[var(--color-fg-muted)]">
        Fans currently see{" "}
        {state.published ? (
          <Link href={`/artists/${access.artist.slug}/space`} className="underline underline-offset-4">
            the published space (version {state.published.scene.version})
          </Link>
        ) : (
          "no 3D space"
        )}
        . Saving here never changes it.
      </p>
      <HydrationGate>
        <SpatialEditor artist={{ id: access.artist.id, name: access.artist.name, slug: access.artist.slug }} state={state} canEdit={access.can("content.edit")} />
      </HydrationGate>
    </>
  );
}

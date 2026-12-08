// force-dynamic: slug lookup reads the (mock) repository at request time.
export const dynamic = "force-dynamic";

import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getRepository } from "@/lib/repository";
import { loadResolvedScene } from "@/lib/spatial/server";
import { Immersive3DSpace } from "@/components/spatial/immersive-3d-space";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const artist = await getRepository().artist.findBySlug((await params).slug);
  if (!artist) return { title: "Artist Not Found" };
  return { title: `${artist.name} — 3D Space`, description: `Explore ${artist.name}'s interactive 3D gallery.` };
}

export default async function ArtistSpacePage({ params }: PageProps) {
  const { slug } = await params;
  const repo = getRepository();
  const artist = await repo.artist.findBySlug(slug);
  if (!artist) notFound();

  const [releaseResult, campaignResult] = await Promise.all([
    repo.release.listByArtist(artist.id, { page: 1, pageSize: 50 }),
    repo.campaign.listByArtist(artist.id, { page: 1, pageSize: 50 }),
  ]);
  const result = await loadResolvedScene(artist, releaseResult.releases, campaignResult.campaigns, "immersive");
  const scene = result?.ok && result.scene.placements.length > 0 ? result.scene : null;

  return (
    <main className="studio flex-1 bg-[var(--color-bg)] text-[var(--color-fg)]">
      <div className="mx-auto max-w-[var(--container-2xl)] px-4 py-8 md:px-6 md:py-12">
        <Link href={`/artists/${artist.slug}`} className="text-xs text-[var(--color-fg-muted)] hover:text-[var(--color-fg)]">
          ← {artist.name}
        </Link>
        <header className="mb-6 mt-4 flex flex-col gap-2 border-b pb-5 md:flex-row md:items-end md:justify-between" style={{ borderColor: artist.branding.primaryColor }}>
          <div>
            <p className="caption-label border-l-2 pl-2 text-[color:var(--color-fg-muted)]" style={{ borderColor: artist.branding.primaryColor }}>3D Space</p>
            <h1 className="heading-display mt-2" style={{ fontSize: "clamp(2.25rem,6vw,4.5rem)", lineHeight: 0.95 }}>
              {artist.name}
            </h1>
          </div>
          <p className="text-sm text-[var(--color-fg-muted)] md:max-w-sm md:text-right">Make Your Sound Visible — walk around the artist&apos;s identity, releases and campaigns.</p>
        </header>

        {scene ? (
          <Immersive3DSpace scene={scene} artistName={artist.name} />
        ) : (
          <section className="border border-dashed border-[var(--color-border-strong)] px-6 py-12 text-center" data-testid="space-empty">
            <h2 className="text-lg font-semibold">No 3D space yet</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-[var(--color-fg-muted)]">
              {artist.name} hasn&apos;t opened a 3D space. Their releases and campaigns are on the profile.
            </p>
            <Link href={`/artists/${artist.slug}`} className="mt-4 inline-flex h-10 items-center border border-[var(--color-fg)] px-4 text-sm font-semibold">
              Go to the profile
            </Link>
          </section>
        )}
      </div>
    </main>
  );
}

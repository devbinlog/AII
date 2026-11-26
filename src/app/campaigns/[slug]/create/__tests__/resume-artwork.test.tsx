// @vitest-environment node
/**
 * WS-09: /campaigns/[slug]/create?artworkId= reopens a saved artwork only for
 * its owner, only within its own campaign, and on the version it was made on.
 * The id alone grants nothing. Server component called directly (mock repo).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { Session } from "@/types";

vi.mock("@/lib/repository", async () => {
  const { mockRegistry } = await import("@/lib/mock/adapters");
  return { getRepository: () => mockRegistry, resetRepository: () => {} };
});

let current: Session | null = null;
vi.mock("@/lib/auth/session", () => ({ getSession: async () => current }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import { getRepository } from "@/lib/repository";
import CreatePage from "../page";

interface CreatorProps {
  initialArtwork: { id: string; paramValues: Record<string, unknown> } | null;
  resumeUnavailable: boolean;
  experienceVersion: { id: string };
}

const fan = (userId: string) => ({ userId, role: "fan", artistId: null, expiresAt: "2999-01-01T00:00:00Z" }) as Session;
async function render(artworkId?: string): Promise<CreatorProps> {
  // The page renders <HydrationGate><FanCreatorClient …/></HydrationGate>.
  const gate = (await CreatePage({
    params: Promise.resolve({ slug: "moonwave-fan-artwork" }),
    searchParams: Promise.resolve(artworkId ? { artworkId } : {}),
  })) as ReactElement<{ children: ReactElement<CreatorProps> }>;
  return gate.props.children.props;
}

let ownId: string;

beforeAll(async () => {
  const art = await getRepository().artwork.create({
    campaignId: "cmp_001",
    experienceVersionId: "expv_001",
    title: "Saved",
    customization: { versionId: "expv_001", editableParameters: { ep_001: "#123456" }, sceneStates: {}, captureFrameMs: 0, deterministicSeed: 42 },
    creatorId: "usr_fan_001",
  });
  ownId = art.id;
});

describe("Fan Creator resume (?artworkId=)", () => {
  it("the owner continues their saved artwork with its values", async () => {
    current = fan("usr_fan_001");
    const props = await render(ownId);
    expect(props.resumeUnavailable).toBe(false);
    expect(props.initialArtwork?.id).toBe(ownId);
    expect(props.initialArtwork?.paramValues).toEqual({ ep_001: "#123456" });
    expect(props.experienceVersion.id).toBe("expv_001");
  });

  it("another fan or an anonymous visitor gets a blank creator, not the artwork", async () => {
    for (const who of [fan("usr_fan_002"), null]) {
      current = who;
      const props = await render(ownId);
      expect(props.initialArtwork).toBeNull();
      expect(props.resumeUnavailable).toBe(true);
    }
  });

  it("unknown or reported artworks are not reopened", async () => {
    current = fan("usr_fan_001");
    expect((await render("art_fw_missing")).initialArtwork).toBeNull();
    await getRepository().artwork.update(ownId, { status: "flagged" });
    const props = await render(ownId);
    expect(props.initialArtwork).toBeNull();
    expect(props.resumeUnavailable).toBe(true);
  });

  it("without ?artworkId= the creator starts fresh", async () => {
    current = fan("usr_fan_001");
    const props = await render();
    expect(props.initialArtwork).toBeNull();
    expect(props.resumeUnavailable).toBe(false);
  });
});

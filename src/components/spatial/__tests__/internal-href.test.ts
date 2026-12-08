import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { isInternalHref } from "../use-spatial-controller";

describe("3D navigation allow-list", () => {
  it("allows only same-origin release/campaign/artist paths", () => {
    expect(isInternalHref("/releases/rel_001")).toBe(true);
    expect(isInternalHref("/campaigns/moonwave-fan-artwork")).toBe(true);
    expect(isInternalHref("/artists/freefallers")).toBe(true);
  });

  it("refuses external, protocol-relative, script and traversal targets", () => {
    for (const href of [
      "https://evil.example/releases/x",
      "//evil.example/releases/x",
      "javascript:alert(1)",
      "/releases/../studio",
      "/releases/x?next=https://evil.example",
      "/studio/releases/rel_001",
      "/releases/",
    ]) {
      expect(isInternalHref(href), href).toBe(false);
    }
  });
});

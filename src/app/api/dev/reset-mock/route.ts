import { NextResponse } from "next/server";
import { InvalidMockNamespaceError, requestMockNamespace, runInMockNamespace } from "@/lib/mock/namespace";

/**
 * Dev/E2E only: reset the in-memory mock store to its fixtures (sessions kept).
 * Unavailable in production and outside MOCK_ONLY mode (src/proxy.ts also blocks it).
 * With E2E namespaces on (WS-16) a request carrying a namespace resets only that namespace;
 * E2E runs no longer reset the shared store at all.
 */
export async function POST() {
  const mode = process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY";
  if (process.env.NODE_ENV === "production" || mode !== "MOCK_ONLY") {
    return new NextResponse(null, { status: 404 });
  }
  let ns: string | undefined;
  try {
    ns = await requestMockNamespace();
  } catch (e) {
    if (e instanceof InvalidMockNamespaceError) return NextResponse.json({ error: "INVALID_MOCK_NAMESPACE" }, { status: 400 });
    throw e;
  }
  const { resetMockData } = await import("@/lib/mock/adapters");
  // WS-13 builder drafts live in their own store (src/lib/spatial/repository.ts).
  const { resetSpatialDrafts } = await import("@/lib/spatial/repository");
  const reset = () => {
    resetMockData({ keepSessions: true });
    resetSpatialDrafts();
  };
  if (ns === undefined) reset();
  else runInMockNamespace(ns, reset);
  return NextResponse.json({ ok: true, reset: "mock-fixtures", keptSessions: true, namespace: ns ?? null });
}

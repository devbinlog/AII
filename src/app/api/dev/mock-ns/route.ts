import { NextResponse } from "next/server";
import {
  InvalidMockNamespaceError,
  disposeMockNamespace,
  mockNamespaceStats,
  mockNamespacesEnabled,
  requestMockNamespace,
} from "@/lib/mock/namespace";

/**
 * Dev/E2E only (WS-16): report whether this server isolates E2E namespaces, which namespace
 * the request carries, and the lifecycle counters; DELETE disposes the request's namespace.
 * 404 in production, outside MOCK_ONLY and when namespaces are not enabled (src/proxy.ts
 * also blocks /api/dev/* in production). It never creates users, sessions or permissions.
 */
function unavailable() {
  return process.env.NODE_ENV === "production" || (process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY") !== "MOCK_ONLY";
}

async function namespaceOf(): Promise<{ ns: string | undefined } | NextResponse> {
  try {
    return { ns: await requestMockNamespace() };
  } catch (e) {
    if (e instanceof InvalidMockNamespaceError) return NextResponse.json({ error: "INVALID_MOCK_NAMESPACE" }, { status: 400 });
    throw e;
  }
}

export async function GET() {
  if (unavailable()) return new NextResponse(null, { status: 404 });
  if (!mockNamespacesEnabled()) return NextResponse.json({ enabled: false }, { status: 404 });
  const r = await namespaceOf();
  if (r instanceof NextResponse) return r;
  return NextResponse.json({ enabled: true, namespace: r.ns ?? null, stats: mockNamespaceStats() });
}

export async function DELETE() {
  if (unavailable() || !mockNamespacesEnabled()) return new NextResponse(null, { status: 404 });
  const r = await namespaceOf();
  if (r instanceof NextResponse) return r;
  if (r.ns === undefined) return NextResponse.json({ error: "NAMESPACE_REQUIRED" }, { status: 400 });
  return NextResponse.json({ disposed: disposeMockNamespace(r.ns) });
}

// WS-09 unlisted share credentials (server only).
//
// The store never holds a usable credential. Each unlisted artwork stores a
// random `shareKey` (16 bytes from the OS CSPRNG); the share token in the URL
// is derived from it:
//
//   token = base64url(HMAC-SHA256(ARTWORK_SHARE_SECRET, "aii-share-v1:" + artworkId + ":" + shareKey))
//
// 43 characters, 256 bits. A leaked database row (id + shareKey) cannot open
// the artwork without the server secret, yet the creator can be shown the
// same link again. The token is bound to the artwork id, so a token for one
// artwork never opens another.
//
// Lifecycle (see docs/design/ws09-unlisted-and-moderation.md):
// - a key is issued when an artwork becomes unlisted (or on "rotate")
// - the key is cleared when it stops being unlisted, or on "revoke"
// - rotating replaces the key, so every earlier link stops working
//
// The artwork id alone grants nothing.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 16;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MIN_SECRET_LENGTH = 32;

const globalForShare = globalThis as typeof globalThis & { __aiiShareSecret?: Buffer };

/**
 * ARTWORK_SHARE_SECRET (≥ 32 chars) is required outside MOCK_ONLY development.
 * MOCK_ONLY dev/test uses a random per-process secret — the mock store lives
 * in the same process, so links and data disappear together on restart.
 */
function shareSecret(): Buffer {
  const configured = process.env["ARTWORK_SHARE_SECRET"];
  if (configured && configured.length >= MIN_SECRET_LENGTH) return Buffer.from(configured, "utf8");
  const mode = process.env["NEXT_PUBLIC_DATA_MODE"] ?? "MOCK_ONLY";
  if (mode === "MOCK_ONLY" && process.env.NODE_ENV !== "production") {
    globalForShare.__aiiShareSecret ??= randomBytes(32);
    return globalForShare.__aiiShareSecret;
  }
  throw new Error(`[AII] ARTWORK_SHARE_SECRET must be set (at least ${MIN_SECRET_LENGTH} characters)`);
}

/** A new random share key — stored on the artwork; not a credential by itself. */
export function generateShareKey(): string {
  return randomBytes(KEY_BYTES).toString("base64url");
}

/** The share token (credential) for an artwork's current key. */
export function deriveShareToken(artworkId: string, shareKey: string): string {
  return createHmac("sha256", shareSecret()).update(`aii-share-v1:${artworkId}:${shareKey}`).digest("base64url");
}

/** Shape check only — cheap rejection of junk before any comparison. */
export function isWellFormedShareToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/** Constant-time check of a presented token; false when sharing is off or the token is malformed. */
export function shareTokenMatches(artwork: { id: string; shareKey: string | null }, presented: string | null | undefined): boolean {
  if (!artwork.shareKey || !isWellFormedShareToken(presented)) return false;
  const expected = Buffer.from(deriveShareToken(artwork.id, artwork.shareKey));
  const given = Buffer.from(presented);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Where callers present a token: `?share=` on pages, `x-artwork-share` header on API calls. */
export const SHARE_QUERY_PARAM = "share";
export const SHARE_HEADER = "x-artwork-share";

export function shareTokenFromRequest(req: { headers: Headers; nextUrl?: URL }): string | null {
  return req.headers.get(SHARE_HEADER) ?? req.nextUrl?.searchParams.get(SHARE_QUERY_PARAM) ?? null;
}

/** Relative share URL for an artwork's current key (creator-facing only). */
export function shareUrlFor(artworkId: string, shareKey: string): string {
  return `/artworks/${encodeURIComponent(artworkId)}?${SHARE_QUERY_PARAM}=${deriveShareToken(artworkId, shareKey)}`;
}

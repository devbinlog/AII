# WS-09 — Unlisted share links, reports and moderation

Status: implemented and verified in **MOCK_ONLY** (branch `feat/ws09-fan-experience`).
The Supabase branches (`feat/supabase-secure-integration`, `feat/supabase-schema-rls`)
are **not** changed; section 6 lists what they must adopt.

## 1. Visibility contract (one rule for API, pages, lists)

`canViewArtwork(artwork, session, shareToken?)` in `src/lib/auth/artwork-access.ts`:

| Viewer | Sees the artwork when |
|---|---|
| anyone | never if `status = removed` |
| creator | always (drafts, pending review, rejected, hidden, private) |
| platform admin | any non-private artwork |
| everyone else | `status = published` **and** `moderationStatus = approved` **and** (`permission = public` **or** (`permission = unlisted` **and** a valid share token)) |

`isListedArtwork` (gallery, ranking, totals): `published` + `public` + `approved` — nothing else.
Unlisted is never listed, even with a token.

Anything a viewer may not see answers **404 `NOT_FOUND`**, byte-identical to a missing id
(GET, PATCH, DELETE, like, flag, share). 403 is used only when the viewer can already see
the artwork but may not change it.

Responses go through `toArtworkResponse`: `sessionToken` (anonymous recovery), `likedBy`
and `shareKey` are always stripped; `shareUrl` is filled only for the creator of a shared
unlisted artwork. Artwork API responses carry `Cache-Control: private, no-store`.

## 2. Unlisted share links

- Store: `FanArtwork.shareKey` — 16 random bytes (base64url) from the OS CSPRNG. **Not a credential.**
- Token: `base64url(HMAC-SHA256(ARTWORK_SHARE_SECRET, "aii-share-v1:" + artworkId + ":" + shareKey))`
  — 43 chars / 256 bits, bound to the artwork id, compared in constant time.
- A leaked DB row (id + key) does not open the artwork without the server secret; the
  creator can still be shown the same link again (no one-time display).
- `ARTWORK_SHARE_SECRET` (≥ 32 chars) is **required outside MOCK_ONLY dev/test** (fail closed:
  the server throws). MOCK_ONLY dev/test uses a random per-process secret held on `globalThis`
  (the mock store dies with the process too).
- Presentation: `?share=<token>` on `/artworks/:id`; `x-artwork-share` header on API calls
  (the detail page forwards the visitor's token for likes and reports).

Lifecycle:

| Event | shareKey |
|---|---|
| artwork becomes unlisted (PATCH permission) | new key |
| `POST /api/artworks/:id/share {action:"rotate"}` (creator) | new key → all earlier links 404 |
| `POST /api/artworks/:id/share {action:"revoke"}` (creator) | `null` → only the creator can open it |
| unlisted chosen again after a revoke | new key (revoked links stay dead) |
| artwork leaves unlisted (private or public) | `null`; coming back issues a new key |

Rotate/revoke are audited (`artwork.share_rotated`, `artwork.share_revoked`) without the token.

Leak surfaces reviewed:
- Referer: artwork pages emit `<meta name="referrer" content="no-referrer">`.
- Search engines: non-listed artwork pages and 404s emit `robots: noindex, nofollow`;
  `<title>`/OG never contain a title the viewer may not see.
- Caches: API responses `private, no-store`; the page is dynamic (session-dependent).
- Logs: application code never logs tokens; audit metadata never includes them.
  **Residual:** `next dev` prints request lines including the query string (`?share=`).
  Production `next start` does not log requests, but any reverse proxy / CDN access log
  will record the URL unless query strings are scrubbed there (see section 7).
- Analytics: there is no analytics client in this codebase today; any future one must
  drop the `share` query parameter.

## 3. Reports (intake is separate from enforcement)

`POST /api/artworks/:id/flag { reason }`:

- 401 anonymous · 404 if the reporter cannot see the artwork (unlisted needs the token)
- 400 `CANNOT_FLAG_OWN` for the creator · 400 `INVALID_INPUT` for missing/blank/non-string/>500-char
  reason or malformed JSON
- 409 `ALREADY_REPORTED` while the same fan has an open report on the artwork
- 201 → an `ArtworkReport { id, artworkId, campaignId, reporterId, reason, status: open }` is stored
  and `artwork.flagged` is audited. **The artwork is not changed** — no threshold, no auto-hide.

## 4. Moderation

Moderators: platform admins (all campaigns), artist admins (their own artist's campaigns) —
`canModerateCampaign`. Artist editors, fans, the creator and anonymous users cannot moderate.

`GET /api/moderation/artworks[?campaignId=]` — queue: `pending` (published, non-private,
`moderationStatus = pending`) and `reported` (open reports with reasons). Sanitized artworks;
private artworks never appear.

`POST /api/moderation/artworks/:id { action }` — 401 / 403 (role) / 404 (outside the moderator's
campaigns, removed, or private) / 409 (action does not fit the state):

| action | requires | sets | open reports → |
|---|---|---|---|
| approve | published | `moderationStatus = approved` | dismissed |
| reject | published | `moderationStatus = removed` | actioned |
| hide | published | `status = flagged`, `moderationStatus = flagged` (creator locked out of status changes) | actioned |
| restore | flagged | `status = published`, `moderationStatus = approved` | dismissed |

Every decision is audited as `artwork.moderated` with `{ action, resolvedReports }`.
A platform admin changing someone else's status through `PATCH /api/artworks/:id` is audited
the same way (`via: "patch"`). No decision changes ownership, permission or the experience version.

## 5. Campaign moderation policy

`campaignRequiresReview(policy) = moderationEnabled && !autoPublishArtworks`
(`applyPublicationRules`, applied server-side on every PATCH):

- **Review off** — publishing sets `moderationStatus = approved`: immediate, as before WS-09 hardening.
- **Review on** — publishing sets `pending`; only the creator (and moderators, if not private) see it;
  not listed, not openable by share link, not likeable/reportable by others. Approve → visible per
  its permission. Reject → `removed`; the creator may republish ("Ask for another review") → `pending`.
  Editing title / image / customization of a published artwork puts it back to `pending`.
  Permission changes alone do not re-trigger review.
- A platform admin publishing an artwork approves it.

`published` (the creator's choice) and `moderationStatus = approved` (the moderator's decision) are
separate fields and separate concepts. Studio-created campaigns default to `moderationEnabled: true`;
the fixture campaign `cmp_001` is `moderationEnabled: true, autoPublishArtworks: false`, so new
artworks there now wait for review. Existing fixture artworks are already `approved`.

## 6. Supabase adapter / RLS changes required (not done on the Supabase branches)

Schema:
- `fan_artworks.share_key text null` (no index needed for lookup — access is by id).
- `artwork_reports(id, artwork_id fk, campaign_id fk, reporter_id fk users, reason text check (length(btrim(reason)) between 1 and 500), status text check in ('open','actioned','dismissed'), created_at, resolved_at, resolved_by)`
  with a **partial unique index** `(artwork_id, reporter_id) where status = 'open'`; the adapter maps
  the unique violation to `"duplicate"`.
- `fan_artworks.moderation_status` already exists in the domain; make sure new rows default to `pending`
  and the adapter never lets a fan write it.

RLS (anon/authenticated keys):
- `select` on `fan_artworks` for non-owners: `status = 'published' and moderation_status = 'approved' and permission = 'public'`.
  **Unlisted must not be selectable by id through RLS** — serve unlisted reads through the server
  (service role) after the HMAC check, or a `security definer` function `get_shared_artwork(id, token)`
  that recomputes the HMAC with a secret stored outside the table (e.g. Vault). The table policy must
  never expose `share_key`, `session_token` or likers to anyone but the owner (column privileges or a view).
- Owners: full `select`; `update` only of title/image/customization/permission/status in
  (draft, saved, published) and only when status not in (flagged, removed); never `moderation_status`,
  `share_key` (server sets it), `creator_id`, `campaign_id`, `experience_version_id`.
- `artwork_reports`: `insert` by authenticated users for artworks they can see and do not own
  (`reporter_id = auth.uid()`); `select/update` only for moderators of the campaign.
- Moderation writes (`status`, `moderation_status`, report resolution) only for platform admins and
  artist admins of the campaign's artist — via a `security definer` function that also writes the audit log.
- Gallery/ranking queries keep filtering `published + public + approved` server-side (pagination totals included).

Environment: `ARTWORK_SHARE_SECRET` (≥ 32 chars, server only, never `NEXT_PUBLIC_`). Rotating the
secret invalidates every share link at once (acceptable emergency kill switch).

## 7. Known residual risks / follow-ups

- Dev-server and proxy access logs record `?share=` tokens; scrub the `share` parameter at the edge in
  production, or move to a fragment-based link (`#share=`, read client-side and sent as a header) in a
  later iteration. Measured 2026-12-01: in a full E2E run the only occurrences were `next dev`'s own
  request lines (18 per run); application and audit logs contained none. `next dev` can drop them with
  `logging.incomingRequests.ignore` in next.config (dev only — production does not log requests);
  not applied yet because it needs its own verification run.
- The token is in the browser URL/history of whoever opens it (inherent to link sharing); rotate/revoke
  is the remedy.
- No moderator UI yet — moderation is API-only (Studio queue page is a follow-up).
- No rate limiting on reports, likes or token guessing (256-bit tokens make guessing infeasible;
  report spam is bounded to one open report per account but accounts are cheap in a real deployment).
- Reports on artworks that later turn private stay open but invisible to moderators until it is public again.
- Mock data lives in memory only; share keys reset with the process (production must persist `share_key`).

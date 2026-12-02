# WS-11 — Frontend experience and design refinement

Branch `feat/ws11-frontend-refinement`, from `main` 57d1e37. Frontend only: no API,
repository, schema or Supabase change. Published versions, ownership and visibility
rules are untouched (UI states mirror the server rules, they never replace them).

## How the audit was done

- Every page reachable as anonymous visitor, fan (`fan1`) and artist admin
  (`studio@freefallers.com`) was crawled at 390, 820 and 1366 px in system Edge
  (Playwright emulation, not a real phone). Per page: horizontal overflow, axe-core
  WCAG 2.1 A/AA rules (axe injected ad hoc from the existing transitive copy; no new
  dependency), interactive targets under 24 px at 390 px, console errors, `h1` count.
- Screenshots of suspicious pages, then code reading of each editor's save / leave
  handling, the creator controls and the modals.
- Each fix has an E2E check in `src/test/e2e/ws11-frontend.spec.ts`; with the fixes
  stashed, 8+ of those checks fail on main, all pass with them.

Same pages before → after (99 page × viewport pairs): axe `label` 12 → 0,
`aria-prohibited-attr` 6 → 0, pages without an `h1` 12 → 0, dead footer links 2 → 0,
horizontal overflow 0 → 0. Colour contrast fell on every touched page (creator 4 → 0,
My Artworks → 0, sign-in 8 → 0); what remains is listed under open items.

## Findings and changes

| # | Sev | Finding (evidence) | Change |
|---|-----|--------------------|--------|
| 1 | P1 | Fan creator at 390 px: fixed 320 px panel beside the preview squeezed the canvas to ~70 px; Play / Export clipped (screenshot). | Below `md` the preview sits on top, sticky under the navbar, and the panel follows; desktop unchanged. |
| 2 | P1 | Data loss: Identity had no unsaved state or leave protection; Stage tracked dirty but never guarded; Scene editor guarded only reload; browser Back was guarded nowhere (WS-08 follow-up). | `useUnsavedChanges` used on Identity, Stage and Scene editor; Identity shows the shared save indicator. The hook now also guards browser Back (below). |
| 3 | P2 | Sign-in `h1` was `#f5f5f0` on Paper (1.05:1, invisible). | `--color-fg`. |
| 4 | P2 | Creator parameter labels were not tied to their controls (axe `label`); the hex field could not be typed into (controlled input rejected every partial value). | `useId` labels; paired fields named "… hex value" / "… value"; hex field keeps the typed draft, applies only a complete colour, marks a partial one `aria-invalid`, drops it on blur. |
| 5 | P2 | Report, delete (artwork page) and delete (My Artworks) modals: no focus containment, no focus return; the My Artworks one had no dialog role or Escape. | New `components/ui/modal-dialog.tsx` on native `<dialog>.showModal()`: inert background, Escape (ignored while busy), backdrop click, focus to first control and back to the opener. |
| 6 | P2 | My Artworks said "Published" for work only the owner can see (in review, not approved, private) and offered Edit on hidden (flagged) work, which the creator refuses. Artwork page also offered Edit there. | `lib/fan/owner-state.ts` maps status × moderation × permission to the owner's label and note; a unit test checks "only you can see it" against `canViewArtwork`. Edit hidden for flagged work on both pages. |
| 7 | P2 | Footer linked `/terms` and `/privacy`, both 404. | Links removed (no policy text to publish yet). |
| 8 | P2 | My Artworks visibility menu: no `aria-expanded`, no Escape / outside close; delete icon had no accessible name; tabs had no pressed state. | Added. |
| 9 | P3 | `aria-label` on a role-less `div` (experience demo note, scene canvas, stage status). Creator and Scene editor had no `h1`. | Demo note is a visually hidden paragraph; canvas `role="application"`; status `role="group"`; creator campaign title is the `h1`; Scene editor has a visually hidden `h1`. |
| 10 | P3 | Contrast: `neutral-400` 4.39:1 on dark cards, Signal at 70 % on dark, emerald-500 on Paper, 40 % white captions. | Token and colour fixes (visual-identity.md, 2026-12-02). |
| 11 | P3 | Small targets at 390 px: creator Undo / Redo / Reset 22 px, sliders 4 px, gallery like 31×16, dashboard "All" links 14×16 (three identical link names). | 32 px buttons, 24 px slider hit area, 32 px like target, "All campaigns / experiences / releases". |

## Browser Back guard

The App Router has no navigation-blocking API. On the first unsaved edit the hook
pushes one same-URL history entry that keeps the router's own state plus a marker.
Back then lands on the page's real entry; a capture-phase `popstate` listener (it
runs before the router's) stops that one same-URL event and asks. Stay → the marker
entry is pushed again; Leave → `history.back()` once more, which the router handles
normally. When the page is clean, a Back from the marker passes straight through, so
no Back press is swallowed (E2E: "a clean editor never swallows a Back press").
Forward needs no guard: pushing the marker drops forward history.

After leaving an edited page by a link, the history keeps that page's marker
entry. Back from the next page lands on it (the page mounts clean and re-arms),
and the following Back passes straight through to the page before: one stop per
page, as without the guard. Checked 2026-12-02 with an ad-hoc probe: history grows
by exactly one entry however often dirty toggles, dismissed Backs add nothing, no
spontaneous navigation, reload and tab close still prompt (beforeunload).

## Open items (not changed)

- Freefallers' `#e8192c` on artist dark surfaces is 4.1–4.3:1 for 12 px text. It is
  artist branding; a per-artist "accent on dark" token would fix it.
- Fan pages (campaign, gallery, creator, My Artworks) still style with inline
  `neutral-*` values instead of the theme tokens the Studio uses. Moving them to a
  `.fan-dark` theme scope is a larger refactor.
- Analytics bars are 10 px wide buttons at 390 px (chart; a table view would be the
  accessible alternative).
- Only Playwright emulation was used for mobile; no real device check. Firefox /
  WebKit not run on this machine.
- Creator on a phone: the preview comes first visually but the panel comes first in
  tab order (DOM order kept for the desktop layout).

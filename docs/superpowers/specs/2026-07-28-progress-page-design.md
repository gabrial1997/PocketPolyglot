# Progress page — complete the screen (design)

**Date:** 2026-07-28 · **Status:** approved by founder (brainstorm session)
**Drivers:** bug reports `9a108b0f` ("The percent sign is cutoff and I can not scroll down on
the screen", screen `prog`, 2026-07-28) and `bec17358` ("This page needs to be completed",
screen `prog`, 2026-07-27).

## Goal

Fix the two reported rendering bugs and complete the Progress page with the two content
additions the founder chose: a per-band **word browser** and a **phrase progress** section.
Everything stays coverage-framed (no points, no gamification) and inside the existing Tier-B
pattern: `ProgressScreen` pure, `ProgressHost` owns all fetching.

## 1. Bug fixes

- **Scroll:** `ProgressScreen`'s body is a fixed `View` (`styles.body`, `flex: 1`), so content
  taller than the viewport is clipped — on the founder's iPhone the 601–1000 band is invisible
  and the page cannot scroll. Wrap the body in a `ScrollView` with enough bottom padding to
  clear the tab bar. All four bands must be reachable on any screen height.
- **Hero `%` clipping:** the `heroPct` glyph (Spectral serif, fontSize 34 / lineHeight 38) is
  clipped on device. Give it (and re-check `heroNum`, fontSize 72 / lineHeight 84) enough
  line-height/baseline room that the serif ascenders never clip — same defect class as the
  earlier big-serif-number fix (`e8c0909`).

## 2. Tappable bands → word sheet

- The four band rows become `Pressable` with a subtle chevron affordance (calm styling, theme
  tokens only).
- Tapping opens a **modal sheet** (RN `Modal`) titled with the band label + sub
  ("Top 100 — the everyday core") listing that band's words ordered by frequency rank:
  - **Known** words: lit — Latvian + English gloss.
  - **Not-yet-learned** words: dimmed — Latvian only, **no gloss**. What's ahead stays
    visible but unearned.
- Data: new `ProgressService.getBandWords(startRank, endRank)` returning
  `{ rank, lemma, gloss }[]` (slim select of `freq_rank, lemma, gloss` from ranked lemmas;
  user-independent). Known-ness is derived client-side from the `knownRanks` the screen
  already holds.
- The sheet **lazy-loads on first open**, caches per band for the screen's lifetime, and has
  its own loading and retryable error states — no silent empty list (honest-data convention).

## 3. Phrases section

- New section below the bands: header **"Phrases"**, one row in the same visual language as
  the band rows — "N of M unlocked" + progress bar — tappable, opening a sheet listing the
  **unlocked** phrases (Latvian + gloss), most recently unlocked first.
- Definitions: a phrase is *unlocked* iff a `review_state` row with `item_type='phrase'`
  exists for the user (`review_state` PK is `(user_id, item_type, item_id)`, migration 0001).
  `total` = count of all rows in the `phrases` table (no QA/audio filtering — the honest
  corpus size).
- Data: new `ProgressService.getPhraseProgress()` returning
  `{ total: number; unlocked: { text: string; gloss: string; unlockedAt: string }[] }`
  (user's phrase `review_state` rows joined to phrase text/gloss). Recency: `review_state`
  has **no** `created_at` column, so `unlockedAt` = the phrase's earliest
  `review_log.created_at` (`min(created_at)` grouped by `item_id` where
  `item_type='phrase'`), ordered descending. If a phrase has a state row but no log rows
  yet (unlocked this session, not yet answered), sort it first.
- Copy stays coverage-framed; no celebration here (the unlock chime already happened
  in-session).

## 4. Boundaries, services, testing

- **Tier-B pattern untouched.** `ProgressScreen` stays pure; new props carry the phrase stat
  and tap callbacks. The two sheets are their own pure components (one file each) fed by
  `ProgressHost`. No navigator/route changes.
- `ProgressService` (interface in `src/services/index.ts`) grows `getBandWords` and
  `getPhraseProgress`; `SupabaseProgressService` implements them; `StubProgressService` grows
  matching stubs. No DB migrations — both queries work against existing tables.
- **Tests:** pure-component tests for both sheets with fixture data (known lit + glossed,
  unknown dimmed + gloss hidden; phrase list order), host tests for lazy-load / cache /
  error-retry, and a regression test that the screen body renders inside a `ScrollView`
  (band 4 reachable).

## Out of scope

Modality breakdown (hear/choose/say stats), listening/podcast progress, nav-route detail
screens, DB migrations, and any perf work (session load/exit perf is a separate parallel
branch, `perf/session-load`).

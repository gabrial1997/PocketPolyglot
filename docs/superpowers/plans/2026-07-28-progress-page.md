# Progress Page Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Progress screen's scroll + hero-`%` clipping bugs and complete it with tappable band → word-list sheets and a phrase-progress section (spec: `docs/superpowers/specs/2026-07-28-progress-page-design.md`).

**Architecture:** Tier-B pattern stays intact — `ProgressScreen` and the two new sheet components are pure (props in, callbacks out); `ProgressHost` owns all fetching, sheet-open state, and the per-band lazy cache. `ProgressService` grows `getBandWords` and `getPhraseProgress`; no DB migrations (existing tables/views only).

**Tech Stack:** Expo / React Native, TypeScript, Jest + @testing-library/react-native, Supabase JS client (mocked in tests with the existing chainable fake).

**Branch:** work on `feat/progress-page` (already created off `origin/main` in this worktree; the spec is committed there as `1c76f16`).

## Global Constraints

- **Cards/screens pure: data-in / events-out.** Screens never import a service; `ProgressHost` is the only fetching piece (CLAUDE.md boundary).
- **No gamification, no points.** Coverage framing only; no streaks/XP/confetti; never the word "quiet" in copy; no time claims.
- **Honest data:** no silent defaults — every fetch has explicit loading and retryable error states.
- **Theme tokens only** (`useTheme()` `T.*`, `fonts` from `src/theme/tokens`) — no magic colors.
- **TypeScript everywhere; no `any` in contracts.**
- **CI green on every commit:** `npx jest <changed test files>` per task, full `npm test` + `npm run lint` + `npm run typecheck` in the final task.
- Commit trailer on every commit: `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`

---

### Task 1: Explicit band ranges in `coverageBands.ts`

The band rows become tappable and the host needs each band's `[lo, hi]` rank range to fetch its words. Today `lo` is derived by a running counter inside `computeBands`; make it explicit data on `BAND_DEFS`.

**Files:**
- Modify: `src/screens/coverageBands.ts`
- Test: `src/screens/coverageBands.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `BAND_DEFS: readonly { label: string; sub: string; lo: number; hi: number }[]` — Task 8's host reads `BAND_DEFS[i].lo / .hi` for `getBandWords`. `computeBands` signature unchanged.

- [ ] **Step 1: Write the failing test** — append to `src/screens/coverageBands.test.ts`:

```ts
describe('BAND_DEFS ranges', () => {
  it('carries an explicit contiguous [lo, hi] per band, starting at rank 1', () => {
    expect(BAND_DEFS[0].lo).toBe(1);
    for (let i = 1; i < BAND_DEFS.length; i++) {
      expect(BAND_DEFS[i].lo).toBe(BAND_DEFS[i - 1].hi + 1);
    }
    expect(BAND_DEFS[BAND_DEFS.length - 1].hi).toBe(1000);
  });
});
```

(Import `BAND_DEFS` in the test file's existing import from `./coverageBands` if not already imported.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/screens/coverageBands.test.ts`
Expected: FAIL — `Property 'lo' does not exist` (TS) / `expect(received).toBe(1)` with `undefined`.

- [ ] **Step 3: Add `lo` to `BAND_DEFS` and use it in `computeBands`** — in `src/screens/coverageBands.ts` replace the defs and the loop's running counter:

```ts
/** The four bands from the design mockup. `lo`/`hi` = inclusive rank cutoffs (contiguous from 1). */
export const BAND_DEFS = [
  { label: 'Top 100', sub: 'the everyday core', lo: 1, hi: 100 },
  { label: '101 – 300', sub: 'common conversation', lo: 101, hi: 300 },
  { label: '301 – 600', sub: 'broader topics', lo: 301, hi: 600 },
  { label: '601 – 1000', sub: 'fuller fluency', lo: 601, hi: 1000 },
] as const;
```

and in `computeBands` delete `let lo = 1;` / `lo = def.hi + 1;` and use `def.lo`:

```ts
export function computeBands(knownRanks: readonly number[], total: number): CoverageBand[] {
  return BAND_DEFS.map((def) => {
    const hi = Math.min(def.hi, total);
    const bandTotal = Math.max(0, hi - def.lo + 1);
    const known = knownRanks.filter((r) => r >= def.lo && r <= hi).length;
    return {
      label: def.label,
      sub: def.sub,
      known,
      total: bandTotal,
      pct: bandTotal > 0 ? Math.round((100 * known) / bandTotal) : 0,
    };
  });
}
```

- [ ] **Step 4: Run the file's tests to verify all pass** (existing `computeBands` tests must stay green)

Run: `npx jest src/screens/coverageBands.test.ts`
Expected: PASS (all).

- [ ] **Step 5: Commit**

```bash
git add src/screens/coverageBands.ts src/screens/coverageBands.test.ts
git commit -m "refactor(prog): explicit lo/hi rank ranges on BAND_DEFS

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 2: `ProgressService.getBandWords` — contract, stub, Supabase impl

**Files:**
- Modify: `src/services/index.ts` (ProgressService block, ~lines 48–59)
- Modify: `src/services/stubs.ts` (`StubProgressService`, ~line 96)
- Modify: `src/services/supabase/SupabaseProgressService.ts`
- Test: `src/services/supabase/SupabaseProgressService.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `interface BandWord { rank: number; lemma: string; gloss: string }` and `ProgressService.getBandWords(startRank: number, endRank: number): Promise<BandWord[]>` — Tasks 6 and 8 import `BandWord` from `../services/index`.

- [ ] **Step 1: Write the failing tests** — in `src/services/supabase/SupabaseProgressService.test.ts`, first extend the fake client so filters that matter are applied. Replace the existing `fakeClient` helper with:

```ts
/** Minimal chainable fake. `eq`/`in` filters ARE applied when the row has that column (so
 *  user-scoped and id-set queries behave); gte/lte/order/range are recorded but not applied —
 *  tests seed exactly the rows the real query would return, in order. A head-count select
 *  resolves `count` to the table's row count. Errors are injectable per table. */
function fakeClient(
  tables: Record<string, Row[]>,
  errors: Record<string, { message: string }> = {},
): SupabaseClient {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const error = errors[table] ?? null;
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          rows = rows.filter((r) => !(col in r) || r[col] === val);
          return builder;
        },
        in: (col: string, vals: unknown[]) => {
          rows = rows.filter((r) => !(col in r) || (vals as unknown[]).includes(r[col]));
          return builder;
        },
        not: () => builder,
        gte: () => builder,
        lte: () => builder,
        order: () => builder,
        range: () => builder,
        then: (onFulfilled: (v: { data: Row[]; error: unknown; count: number }) => unknown) =>
          Promise.resolve({ data: rows, error, count: rows.length }).then(onFulfilled),
      };
      return builder;
    },
  } as unknown as SupabaseClient;
}
```

Then append the new describe block:

```ts
describe('SupabaseProgressService.getBandWords', () => {
  it('maps ranked lemmas to { rank, lemma, gloss } in the returned order', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({
        lemmas: [
          { freq_rank: 101, lemma: 'nams', gloss_en: 'building' },
          { freq_rank: 102, lemma: 'iela', gloss_en: 'street' },
        ],
      }),
      'u1',
    );
    await expect(svc.getBandWords(101, 300)).resolves.toEqual([
      { rank: 101, lemma: 'nams', gloss: 'building' },
      { rank: 102, lemma: 'iela', gloss: 'street' },
    ]);
  });

  it('propagates a query error (host renders the sheet error state)', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ lemmas: [] }, { lemmas: { message: 'boom' } }),
      'u1',
    );
    await expect(svc.getBandWords(1, 100)).rejects.toEqual({ message: 'boom' });
  });
});
```

- [ ] **Step 2: Run to verify the new tests fail** (and the pre-existing `getCoverage` tests still pass with the new fake — they must)

Run: `npx jest src/services/supabase/SupabaseProgressService.test.ts`
Expected: `getCoverage` describe PASS; `getBandWords` describe FAIL — `svc.getBandWords is not a function`.

- [ ] **Step 3: Add the contract + stub + implementation.**

In `src/services/index.ts`, below `ProgressCoverage`:

```ts
/** One corpus word for a band's word-list sheet (user-independent — known-ness is derived
 *  client-side from ProgressCoverage.knownRanks). */
export interface BandWord {
  /** 1-based frequency rank. */
  rank: number;
  lemma: string;
  gloss: string;
}
```

and extend the interface:

```ts
/** Tier-B `prog` screen: coverage of the ~1,000 core words (WIRING_MAP §3). NOT a card. */
export interface ProgressService {
  getCoverage(): Promise<ProgressCoverage>;
  /** Words of one frequency band, rank-ascending — feeds the band word sheet (spec 2026-07-28). */
  getBandWords(startRank: number, endRank: number): Promise<BandWord[]>;
}
```

In `src/services/stubs.ts` (add `BandWord` to the type-only import from `./index`):

```ts
export class StubProgressService implements ProgressService {
  async getCoverage(): Promise<ProgressCoverage> {
    return { total: 1000, knownRanks: [] }; // real impl: known_lemmas ranks vs core list (schema §3)
  }
  async getBandWords(): Promise<BandWord[]> {
    return []; // real impl: ranked lemmas slice (spec 2026-07-28)
  }
}
```

In `src/services/supabase/SupabaseProgressService.ts` (add `BandWord` to the type-only import):

```ts
  async getBandWords(startRank: number, endRank: number): Promise<BandWord[]> {
    const res = await this.client
      .from('lemmas')
      .select('freq_rank, lemma, gloss_en')
      .gte('freq_rank', startRank)
      .lte('freq_rank', endRank)
      .order('freq_rank', { ascending: true })
      .range(0, 499); // largest band spans 400 ranks — always one REST page
    if (res.error) throw res.error;
    const rows = (res.data ?? []) as { freq_rank: number; lemma: string; gloss_en: string }[];
    return rows.map((r) => ({ rank: r.freq_rank, lemma: r.lemma, gloss: r.gloss_en }));
  }
```

- [ ] **Step 4: Run tests + typecheck to verify green**

Run: `npx jest src/services/supabase/SupabaseProgressService.test.ts && npm run typecheck`
Expected: PASS / no type errors (if other test files inject partial `progress` stubs they use object literals and will surface in the FULL run of Task 9 — fix by spreading `createStubServices()`'s progress or adding the method there, not by loosening the interface).

- [ ] **Step 5: Commit**

```bash
git add src/services/index.ts src/services/stubs.ts src/services/supabase/SupabaseProgressService.ts src/services/supabase/SupabaseProgressService.test.ts
git commit -m "feat(prog): ProgressService.getBandWords — ranked band slice for the word sheet

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 3: `ProgressService.getPhraseProgress` — contract, stub, Supabase impl

**Files:**
- Modify: `src/services/index.ts`
- Modify: `src/services/stubs.ts`
- Modify: `src/services/supabase/SupabaseProgressService.ts`
- Test: `src/services/supabase/SupabaseProgressService.test.ts`

**Interfaces:**
- Consumes: fake client from Task 2 (applies `eq`/`in`, resolves `count`).
- Produces:

```ts
export interface PhraseProgress {
  total: number;
  unlocked: { text: string; gloss: string; unlockedAt: string | null }[];
}
```

and `ProgressService.getPhraseProgress(): Promise<PhraseProgress>` — Tasks 7 and 8 consume both.

Definitions (spec §3): unlocked ⇔ a `review_state` row with `item_type='phrase'` exists for the user; `total` = ALL rows in `phrases` (no QA/audio filter); `unlockedAt` = the phrase's earliest `review_log.created_at` (`review_state` has no `created_at`); a state row with no log rows yet sorts first, then descending recency.

- [ ] **Step 1: Write the failing tests** — append to `src/services/supabase/SupabaseProgressService.test.ts`:

```ts
describe('SupabaseProgressService.getPhraseProgress', () => {
  const phrases = [
    { id: 'p1', target: 'Labrīt!', gloss_en: 'Good morning!' },
    { id: 'p2', target: 'Kā iet?', gloss_en: 'How is it going?' },
    { id: 'p3', target: 'Paldies.', gloss_en: 'Thank you.' },
  ];

  it('counts the whole corpus and lists unlocked phrases, newest unlock first', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({
        phrases,
        review_state: [
          { user_id: 'u1', item_type: 'phrase', item_id: 'p1' },
          { user_id: 'u1', item_type: 'phrase', item_id: 'p2' },
        ],
        review_log: [
          // ascending created_at, as the query orders; first row per item = unlock moment
          { user_id: 'u1', item_type: 'phrase', item_id: 'p1', created_at: '2026-07-01T10:00:00Z' },
          { user_id: 'u1', item_type: 'phrase', item_id: 'p2', created_at: '2026-07-20T10:00:00Z' },
          { user_id: 'u1', item_type: 'phrase', item_id: 'p1', created_at: '2026-07-25T10:00:00Z' },
        ],
      }),
      'u1',
    );
    await expect(svc.getPhraseProgress()).resolves.toEqual({
      total: 3,
      unlocked: [
        { text: 'Kā iet?', gloss: 'How is it going?', unlockedAt: '2026-07-20T10:00:00Z' },
        { text: 'Labrīt!', gloss: 'Good morning!', unlockedAt: '2026-07-01T10:00:00Z' },
      ],
    });
  });

  it('a phrase with a state row but no log rows yet sorts first (unlocked this session)', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({
        phrases,
        review_state: [
          { user_id: 'u1', item_type: 'phrase', item_id: 'p1' },
          { user_id: 'u1', item_type: 'phrase', item_id: 'p3' },
        ],
        review_log: [
          { user_id: 'u1', item_type: 'phrase', item_id: 'p1', created_at: '2026-07-01T10:00:00Z' },
        ],
      }),
      'u1',
    );
    const res = await svc.getPhraseProgress();
    expect(res.unlocked.map((p) => p.text)).toEqual(['Paldies.', 'Labrīt!']);
    expect(res.unlocked[0].unlockedAt).toBeNull();
  });

  it('a fresh user gets total with an empty unlocked list, not an error', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ phrases, review_state: [], review_log: [] }),
      'u1',
    );
    await expect(svc.getPhraseProgress()).resolves.toEqual({ total: 3, unlocked: [] });
  });

  it('propagates a query error', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ phrases, review_state: [], review_log: [] }, { phrases: { message: 'boom' } }),
      'u1',
    );
    await expect(svc.getPhraseProgress()).rejects.toEqual({ message: 'boom' });
  });
});
```

- [ ] **Step 2: Run to verify the new tests fail**

Run: `npx jest src/services/supabase/SupabaseProgressService.test.ts`
Expected: FAIL — `svc.getPhraseProgress is not a function`.

- [ ] **Step 3: Add the contract + stub + implementation.**

`src/services/index.ts` — below `BandWord`:

```ts
/** Phrase-unlock progress for the `prog` screen's Phrases section (spec 2026-07-28).
 *  A phrase is unlocked iff a review_state row (item_type='phrase') exists for the user. */
export interface PhraseProgress {
  /** All rows in `phrases` — the honest corpus size, no QA/audio filter. */
  total: number;
  /** Unlocked phrases, most recently unlocked first (null unlockedAt = this session, first). */
  unlocked: { text: string; gloss: string; unlockedAt: string | null }[];
}
```

extend the interface:

```ts
  /** Phrase-unlock stat + list — feeds the Phrases section and its sheet (spec 2026-07-28). */
  getPhraseProgress(): Promise<PhraseProgress>;
```

`src/services/stubs.ts` (add `PhraseProgress` to the type-only import):

```ts
  async getPhraseProgress(): Promise<PhraseProgress> {
    return { total: 0, unlocked: [] }; // real impl: phrase review_state × phrases (spec 2026-07-28)
  }
```

`src/services/supabase/SupabaseProgressService.ts` (add `PhraseProgress` to the type-only import):

```ts
  async getPhraseProgress(): Promise<PhraseProgress> {
    const [totalRes, stateRes, logRes] = await Promise.all([
      this.client.from('phrases').select('id', { count: 'exact', head: true }),
      this.client
        .from('review_state')
        .select('item_id')
        .eq('user_id', this.userId)
        .eq('item_type', 'phrase'),
      // Ascending so the FIRST row per item is its unlock moment. One REST page; if a user ever
      // exceeds 1,000 phrase log rows, overflow items merely sort as "no log yet" (first).
      this.client
        .from('review_log')
        .select('item_id, created_at')
        .eq('user_id', this.userId)
        .eq('item_type', 'phrase')
        .order('created_at', { ascending: true })
        .range(0, 999),
    ]);
    if (totalRes.error) throw totalRes.error;
    if (stateRes.error) throw stateRes.error;
    if (logRes.error) throw logRes.error;

    const unlockedIds = ((stateRes.data ?? []) as { item_id: string }[]).map((r) => r.item_id);
    let rows: { id: string; target: string; gloss_en: string }[] = [];
    if (unlockedIds.length > 0) {
      const phraseRes = await this.client
        .from('phrases')
        .select('id, target, gloss_en')
        .in('id', unlockedIds);
      if (phraseRes.error) throw phraseRes.error;
      rows = (phraseRes.data ?? []) as typeof rows;
    }

    const firstLog = new Map<string, string>();
    for (const r of (logRes.data ?? []) as { item_id: string; created_at: string }[]) {
      if (!firstLog.has(r.item_id)) firstLog.set(r.item_id, r.created_at);
    }

    const unlocked = rows
      .map((p) => ({ text: p.target, gloss: p.gloss_en, unlockedAt: firstLog.get(p.id) ?? null }))
      .sort((a, b) => {
        if (a.unlockedAt === null) return b.unlockedAt === null ? 0 : -1;
        if (b.unlockedAt === null) return 1;
        return b.unlockedAt.localeCompare(a.unlockedAt);
      });

    return { total: totalRes.count ?? 0, unlocked };
  }
```

- [ ] **Step 4: Run tests + typecheck to verify green**

Run: `npx jest src/services/supabase/SupabaseProgressService.test.ts && npm run typecheck`
Expected: PASS / no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/services/index.ts src/services/stubs.ts src/services/supabase/SupabaseProgressService.ts src/services/supabase/SupabaseProgressService.test.ts
git commit -m "feat(prog): ProgressService.getPhraseProgress — unlocked phrases + honest corpus total

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 4: Scroll + hero `%` clipping fixes in `ProgressScreen`

Bug reports `9a108b0f` (both symptoms). The body is a fixed `View` (`flex: 1`) so content taller than the viewport is clipped with no scroll; the `%` glyph clips because `heroPct` has only 4px of line-height headroom (fontSize 34 / lineHeight 38) while the Spectral serif needs more — the `e8c0909` precedent gave `heroNum` fontSize + 12.

**Files:**
- Modify: `src/screens/ProgressScreen.tsx`
- Test: `src/screens/ProgressScreen.test.tsx`

**Interfaces:**
- Consumes: existing `ProgressScreen` props (unchanged in this task).
- Produces: the screen body renders inside a `ScrollView` with `testID="prog-scroll"` — Task 7's tests rely on the band rows still rendering inside it.

- [ ] **Step 1: Write the failing regression test** — append to `src/screens/ProgressScreen.test.tsx` (match the file's existing render helper/providers):

```tsx
it('renders the body in a ScrollView so all four bands are reachable (bug 9a108b0f)', () => {
  const u = renderScreen(); // the file's existing helper; any fixture props
  expect(u.getByTestId('prog-scroll')).toBeTruthy();
  expect(u.getByText('601 – 1000')).toBeTruthy();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/screens/ProgressScreen.test.tsx`
Expected: FAIL — `Unable to find an element with testID: prog-scroll`.

- [ ] **Step 3: Implement.** In `src/screens/ProgressScreen.tsx`:

Add `ScrollView` to the `react-native` import. Replace the body wrapper:

```tsx
    <Screen>
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        showsVerticalScrollIndicator={false}
        testID="prog-scroll"
      >
        {/* ...existing children unchanged... */}
      </ScrollView>
    </Screen>
```

and in `styles`:

```ts
  body: { flex: 1 },
  bodyContent: { paddingTop: 46, paddingBottom: 96 }, // bottom padding clears the tab bar
```

Fix the `%` clip (same ratio as heroNum's fontSize + 12):

```ts
  heroPct: { fontSize: 34, fontWeight: '500', lineHeight: 46 },
```

(`heroRow` is already `alignItems: 'baseline'`, so the glyph stays seated on the number's baseline.)

- [ ] **Step 4: Run the screen tests to verify green**

Run: `npx jest src/screens/ProgressScreen.test.tsx`
Expected: PASS (all, including pre-existing).

- [ ] **Step 5: Commit**

```bash
git add src/screens/ProgressScreen.tsx src/screens/ProgressScreen.test.tsx
git commit -m "fix(prog): scrollable body + unclipped hero % (bug 9a108b0f)

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 5: `BandWordsSheet` pure component

**Files:**
- Create: `src/screens/BandWordsSheet.tsx`
- Test: `src/screens/BandWordsSheet.test.tsx`

**Interfaces:**
- Consumes: `BandWord` from `../services/index` (Task 2).
- Produces (Task 8 consumes exactly this):

```ts
export type BandWordsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; words: BandWord[] };

export function BandWordsSheet(props: {
  visible: boolean;
  title: string;   // band label, e.g. "Top 100"
  sub: string;     // band sub, e.g. "the everyday core"
  state: BandWordsState;
  knownRanks: readonly number[];
  onClose: () => void;
  onRetry: () => void;
}): React.JSX.Element;
```

- [ ] **Step 1: Write the failing tests** — create `src/screens/BandWordsSheet.test.tsx`:

```tsx
// BandWordsSheet — pure band word-list sheet (spec 2026-07-28 §2): known words lit with gloss,
// not-yet-learned dimmed WITHOUT gloss (visible but unearned); explicit loading/error states.
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeProvider';
import { BandWordsSheet, type BandWordsState } from './BandWordsSheet';

const words = [
  { rank: 1, lemma: 'un', gloss: 'and' },
  { rank: 2, lemma: 'būt', gloss: 'to be' },
];

function renderSheet(
  state: BandWordsState = { status: 'ready', words },
  overrides: Partial<React.ComponentProps<typeof BandWordsSheet>> = {},
) {
  const onClose = jest.fn();
  const onRetry = jest.fn();
  const u = render(
    <ThemeProvider>
      <BandWordsSheet
        visible
        title="Top 100"
        sub="the everyday core"
        state={state}
        knownRanks={[1]}
        onClose={onClose}
        onRetry={onRetry}
        {...overrides}
      />
    </ThemeProvider>,
  );
  return { u, onClose, onRetry };
}

describe('BandWordsSheet', () => {
  it('shows the band title and every word, with a gloss ONLY for known ranks', () => {
    const { u } = renderSheet();
    expect(u.getByText('Top 100')).toBeTruthy();
    expect(u.getByText('un')).toBeTruthy();
    expect(u.getByText('and')).toBeTruthy();       // rank 1 is known → gloss shown
    expect(u.getByText('būt')).toBeTruthy();       // rank 2 unknown → word visible…
    expect(u.queryByText('to be')).toBeNull();     // …but its gloss is NOT
  });

  it('loading state shows a spinner, no words', () => {
    const { u } = renderSheet({ status: 'loading' });
    expect(u.getByLabelText('Loading words')).toBeTruthy();
    expect(u.queryByText('un')).toBeNull();
  });

  it('error state offers a retry that fires onRetry', () => {
    const { u, onRetry } = renderSheet({ status: 'error' });
    fireEvent.press(u.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('tapping the scrim fires onClose', () => {
    const { u, onClose } = renderSheet();
    fireEvent.press(u.getByLabelText('Dismiss'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx jest src/screens/BandWordsSheet.test.tsx`
Expected: FAIL — cannot find module `./BandWordsSheet`.

- [ ] **Step 3: Implement** — create `src/screens/BandWordsSheet.tsx`:

```tsx
// BandWordsSheet — pure modal sheet listing one frequency band's words (spec 2026-07-28 §2).
// Known words are lit (Latvian + gloss); not-yet-learned words are dimmed, Latvian only —
// what's ahead stays visible but unearned. Data arrives via props (ProgressHost owns fetching);
// loading/error are explicit — never a silent empty list. NOT a card.
import React, { useMemo } from 'react';
import { View, Text, Pressable, Modal, ScrollView, ActivityIndicator, StyleSheet } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts } from '../theme/tokens';
import type { BandWord } from '../services/index';

export type BandWordsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; words: BandWord[] };

export function BandWordsSheet({
  visible,
  title,
  sub,
  state,
  knownRanks,
  onClose,
  onRetry,
}: {
  visible: boolean;
  title: string;
  sub: string;
  state: BandWordsState;
  knownRanks: readonly number[];
  onClose: () => void;
  onRetry: () => void;
}): React.JSX.Element {
  const T = useTheme();
  const known = useMemo(() => new Set(knownRanks), [knownRanks]);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Dismiss" onPress={onClose} style={styles.scrim} />
      <View style={[styles.sheet, { backgroundColor: T.surface }]}>
        <View style={[styles.grab, { backgroundColor: T.hair }]} />
        <Text style={[styles.title, { color: T.ink, fontFamily: fonts.headline }]}>{title}</Text>
        <Text style={[styles.sub, { color: T.sub }]}>{sub}</Text>

        {state.status === 'loading' && (
          <View style={styles.center}>
            <ActivityIndicator color={T.faint} accessibilityLabel="Loading words" />
          </View>
        )}

        {state.status === 'error' && (
          <View style={styles.center}>
            <Text style={[styles.errorText, { color: T.sub }]}>
              Couldn’t load these words right now. Check your connection and give it another try.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              style={[styles.retry, { borderColor: T.hair }]}
            >
              <Text style={[styles.retryText, { color: T.primary }]}>Try again</Text>
            </Pressable>
          </View>
        )}

        {state.status === 'ready' && (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {state.words.map((w) => {
              const isKnown = known.has(w.rank);
              return (
                <View key={w.rank} style={styles.row}>
                  <Text style={[styles.rank, { color: T.faint }]}>{w.rank}</Text>
                  <Text
                    style={[
                      styles.lemma,
                      { color: isKnown ? T.ink : T.faint, opacity: isKnown ? 1 : 0.6 },
                    ]}
                  >
                    {w.lemma}
                  </Text>
                  {isKnown ? (
                    <Text style={[styles.gloss, { color: T.sub }]} numberOfLines={1}>
                      {w.gloss}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 10,
    paddingHorizontal: 22,
    paddingBottom: 28,
    maxHeight: '75%',
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 99, marginBottom: 14 },
  title: { fontSize: 24, fontWeight: '500', letterSpacing: -0.2 },
  sub: { fontSize: 13.5, marginTop: 2, marginBottom: 10 },
  center: { paddingVertical: 32, alignItems: 'center' },
  errorText: { fontSize: 14.5, lineHeight: 21, textAlign: 'center', maxWidth: 280 },
  retry: { marginTop: 14, borderWidth: 1, borderRadius: 99, paddingVertical: 8, paddingHorizontal: 18 },
  retryText: { fontSize: 14, fontWeight: '600' },
  list: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'baseline', columnGap: 12, paddingVertical: 7 },
  rank: { width: 34, fontSize: 12, fontVariant: ['tabular-nums'], textAlign: 'right' },
  lemma: { fontSize: 16, fontWeight: '600', minWidth: 90 },
  gloss: { flex: 1, fontSize: 14 },
});
```

- [ ] **Step 4: Run to verify green**

Run: `npx jest src/screens/BandWordsSheet.test.tsx`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/screens/BandWordsSheet.tsx src/screens/BandWordsSheet.test.tsx
git commit -m "feat(prog): BandWordsSheet — band word list, known lit with gloss, upcoming dimmed

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 6: `PhrasesSheet` pure component

The phrase list arrives with the page's initial fetch (the stat row needs the counts anyway), so this sheet has NO loading/error states — data comes in as props, already sorted.

**Files:**
- Create: `src/screens/PhrasesSheet.tsx`
- Test: `src/screens/PhrasesSheet.test.tsx`

**Interfaces:**
- Consumes: `PhraseProgress['unlocked']` element shape from Task 3.
- Produces (Task 8 consumes exactly this):

```ts
export function PhrasesSheet(props: {
  visible: boolean;
  total: number;
  phrases: { text: string; gloss: string }[]; // already sorted, newest unlock first
  onClose: () => void;
}): React.JSX.Element;
```

- [ ] **Step 1: Write the failing tests** — create `src/screens/PhrasesSheet.test.tsx`:

```tsx
// PhrasesSheet — pure unlocked-phrase list (spec 2026-07-28 §3). No fetching, no loading state:
// the host already holds the list (the stat row needed it). Calm empty state, no celebration.
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeProvider';
import { PhrasesSheet } from './PhrasesSheet';

function renderSheet(overrides: Partial<React.ComponentProps<typeof PhrasesSheet>> = {}) {
  const onClose = jest.fn();
  const u = render(
    <ThemeProvider>
      <PhrasesSheet
        visible
        total={276}
        phrases={[
          { text: 'Kā iet?', gloss: 'How is it going?' },
          { text: 'Labrīt!', gloss: 'Good morning!' },
        ]}
        onClose={onClose}
        {...overrides}
      />
    </ThemeProvider>,
  );
  return { u, onClose };
}

describe('PhrasesSheet', () => {
  it('shows the stat line and each unlocked phrase with its gloss', () => {
    const { u } = renderSheet();
    expect(u.getByText('2 of 276 unlocked')).toBeTruthy();
    expect(u.getByText('Kā iet?')).toBeTruthy();
    expect(u.getByText('How is it going?')).toBeTruthy();
    expect(u.getByText('Labrīt!')).toBeTruthy();
  });

  it('renders a calm empty state when nothing is unlocked yet', () => {
    const { u } = renderSheet({ phrases: [] });
    expect(u.getByText('0 of 276 unlocked')).toBeTruthy();
    expect(u.getByText(/unlock as you learn the words inside them/)).toBeTruthy();
  });

  it('tapping the scrim fires onClose', () => {
    const { u, onClose } = renderSheet();
    fireEvent.press(u.getByLabelText('Dismiss'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx jest src/screens/PhrasesSheet.test.tsx`
Expected: FAIL — cannot find module `./PhrasesSheet`.

- [ ] **Step 3: Implement** — create `src/screens/PhrasesSheet.tsx`:

```tsx
// PhrasesSheet — pure modal sheet listing the learner's unlocked phrases (spec 2026-07-28 §3).
// Data-in via props (already sorted, newest unlock first); no fetching, no loading state — the
// host holds the list because the page's stat row needs it. Coverage-framed copy, no
// celebration (the unlock chime already happened in-session). NOT a card.
import React from 'react';
import { View, Text, Pressable, Modal, ScrollView, StyleSheet } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts } from '../theme/tokens';

export function PhrasesSheet({
  visible,
  total,
  phrases,
  onClose,
}: {
  visible: boolean;
  total: number;
  phrases: { text: string; gloss: string }[];
  onClose: () => void;
}): React.JSX.Element {
  const T = useTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Dismiss" onPress={onClose} style={styles.scrim} />
      <View style={[styles.sheet, { backgroundColor: T.surface }]}>
        <View style={[styles.grab, { backgroundColor: T.hair }]} />
        <Text style={[styles.title, { color: T.ink, fontFamily: fonts.headline }]}>Phrases</Text>
        <Text style={[styles.sub, { color: T.sub }]}>
          {phrases.length} of {total} unlocked
        </Text>

        {phrases.length === 0 ? (
          <Text style={[styles.empty, { color: T.sub }]}>
            Nothing here yet — phrases unlock as you learn the words inside them.
          </Text>
        ) : (
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {phrases.map((p) => (
              <View key={p.text} style={styles.row}>
                <Text style={[styles.text, { color: T.ink }]}>{p.text}</Text>
                <Text style={[styles.gloss, { color: T.sub }]}>{p.gloss}</Text>
              </View>
            ))}
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingTop: 10,
    paddingHorizontal: 22,
    paddingBottom: 28,
    maxHeight: '75%',
  },
  grab: { alignSelf: 'center', width: 40, height: 4, borderRadius: 99, marginBottom: 14 },
  title: { fontSize: 24, fontWeight: '500', letterSpacing: -0.2 },
  sub: { fontSize: 13.5, marginTop: 2, marginBottom: 10 },
  empty: { fontSize: 14.5, lineHeight: 21, paddingVertical: 24, maxWidth: 300 },
  list: { flexGrow: 0 },
  row: { paddingVertical: 8 },
  text: { fontSize: 16, fontWeight: '600' },
  gloss: { fontSize: 13.5, marginTop: 2 },
});
```

- [ ] **Step 4: Run to verify green**

Run: `npx jest src/screens/PhrasesSheet.test.tsx`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/screens/PhrasesSheet.tsx src/screens/PhrasesSheet.test.tsx
git commit -m "feat(prog): PhrasesSheet — unlocked phrase list with calm empty state

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 7: `ProgressScreen` — tappable bands + Phrases section

**Files:**
- Modify: `src/screens/ProgressScreen.tsx`
- Test: `src/screens/ProgressScreen.test.tsx`

**Interfaces:**
- Consumes: `CardIcon` `chevR` (exists in `src/components/cardChrome.tsx`, `IconName` union).
- Produces — new optional `ProgressScreen` props (Task 8 passes all of them):

```ts
{
  total?: number;
  knownRanks?: number[];
  /** Phrase stat row (spec 2026-07-28 §3); section hidden when absent (older fixtures). */
  phrases?: { total: number; unlockedCount: number };
  onBandPress?: (band: number) => void;  // index into BAND_DEFS
  onPhrasesPress?: () => void;
}
```

- [ ] **Step 1: Write the failing tests** — append to `src/screens/ProgressScreen.test.tsx` (adapt to the file's render helper; pass the new props through it):

```tsx
describe('tappable bands + phrases section (spec 2026-07-28)', () => {
  it('tapping a band row reports its BAND_DEFS index', () => {
    const onBandPress = jest.fn();
    const u = renderScreen({ onBandPress });
    fireEvent.press(u.getByLabelText('101 – 300 — see words'));
    expect(onBandPress).toHaveBeenCalledWith(1);
  });

  it('shows the phrases stat row and reports taps', () => {
    const onPhrasesPress = jest.fn();
    const u = renderScreen({
      phrases: { total: 276, unlockedCount: 12 },
      onPhrasesPress,
    });
    expect(u.getByText('12 of 276 unlocked')).toBeTruthy();
    fireEvent.press(u.getByLabelText('Phrases — see list'));
    expect(onPhrasesPress).toHaveBeenCalledTimes(1);
  });

  it('omits the phrases section when the stat is absent', () => {
    const u = renderScreen();
    expect(u.queryByText(/unlocked/)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify the new tests fail**

Run: `npx jest src/screens/ProgressScreen.test.tsx`
Expected: FAIL — no element with label `101 – 300 — see words`.

- [ ] **Step 3: Implement.** In `src/screens/ProgressScreen.tsx`:

Extend the props signature:

```tsx
export function ProgressScreen({
  total = 1000,
  knownRanks = [],
  phrases,
  onBandPress,
  onPhrasesPress,
}: {
  /** Size of the core-word corpus (spec 2026-07-06). */
  total?: number;
  /** Frequency ranks (1-based) of the learner's known words — drives hero, bands, and grid. */
  knownRanks?: number[];
  /** Phrase-unlock stat (spec 2026-07-28 §3); the section is hidden when absent. */
  phrases?: { total: number; unlockedCount: number };
  /** Band row tapped — index into BAND_DEFS. */
  onBandPress?: (band: number) => void;
  onPhrasesPress?: () => void;
}): React.JSX.Element {
```

Import `Pressable` from `react-native`. Replace the band-row `<View key={i} style={styles.bandRow}>` with a `Pressable`, adding a chevron after the pct column:

```tsx
        {/* frequency bands — tappable, each opens its word sheet (spec 2026-07-28 §2) */}
        <View style={styles.bands}>
          {bands.map((b, i) => {
            const done = b.pct >= 100;
            return (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={`${b.label} — see words`}
                onPress={() => onBandPress?.(i)}
                style={styles.bandRow}
              >
                <View style={styles.bandMeta}>
                  <Text style={[styles.bandLabel, { color: T.ink }]}>{b.label}</Text>
                  <Text style={[styles.bandSub, { color: T.faint }]}>{b.sub}</Text>
                </View>
                <View style={[styles.bandTrack, { backgroundColor: T.dark ? 'rgba(255,255,255,0.07)' : 'rgba(26,39,51,0.06)' }]}>
                  <View style={{ width: `${b.pct}%`, height: '100%', borderRadius: 99, backgroundColor: done ? T.good : T.primary }} />
                </View>
                <View style={styles.bandPct}>
                  {done ? <CardIcon name="check" size={16} color={T.good} sw={2.4} /> : <Text style={[styles.bandPctText, { color: T.sub }]}>{b.pct}%</Text>}
                </View>
                <CardIcon name="chevR" size={13} color={T.faint} sw={2} />
              </Pressable>
            );
          })}
        </View>
```

Below the bands block, add the phrases section:

```tsx
        {/* phrases — unlocked so far (spec 2026-07-28 §3); same visual language as the bands */}
        {phrases ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Phrases — see list"
            onPress={() => onPhrasesPress?.()}
            style={styles.phraseRow}
          >
            <View style={styles.bandMeta}>
              <Text style={[styles.bandLabel, { color: T.ink }]}>Phrases</Text>
              <Text style={[styles.bandSub, { color: T.faint }]}>
                {phrases.unlockedCount} of {phrases.total} unlocked
              </Text>
            </View>
            <View style={[styles.bandTrack, { backgroundColor: T.dark ? 'rgba(255,255,255,0.07)' : 'rgba(26,39,51,0.06)' }]}>
              <View
                style={{
                  width: `${phrases.total > 0 ? Math.floor((100 * phrases.unlockedCount) / phrases.total) : 0}%`,
                  height: '100%',
                  borderRadius: 99,
                  backgroundColor: T.primary,
                }}
              />
            </View>
            <CardIcon name="chevR" size={13} color={T.faint} sw={2} />
          </Pressable>
        ) : null}
```

Add the style:

```ts
  phraseRow: { flexDirection: 'row', alignItems: 'center', columnGap: 14, marginTop: 22 },
```

- [ ] **Step 4: Run the screen tests to verify green** (all pre-existing tests must still pass — band labels/pcts render exactly as before)

Run: `npx jest src/screens/ProgressScreen.test.tsx`
Expected: PASS (all).

- [ ] **Step 5: Commit**

```bash
git add src/screens/ProgressScreen.tsx src/screens/ProgressScreen.test.tsx
git commit -m "feat(prog): tappable band rows + phrases stat section on ProgressScreen

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 8: `ProgressHost` — phrase fetch, sheet state, lazy band cache

**Files:**
- Modify: `src/screens/ProgressHost.tsx`
- Test: `src/screens/ProgressHost.test.tsx`

**Interfaces:**
- Consumes: `ProgressService.getCoverage/getBandWords/getPhraseProgress` (Tasks 2–3), `BAND_DEFS` with `lo`/`hi` (Task 1), `BandWordsSheet`/`BandWordsState` (Task 5), `PhrasesSheet` (Task 6), `ProgressScreen` new props (Task 7).
- Produces: nothing consumed later — this is the integration.

- [ ] **Step 1: Write the failing tests.** In `src/screens/ProgressHost.test.tsx`, extend the render helper so the injected `progress` service always has all three methods, with overridable spies:

```tsx
function renderHost(overrides: Partial<import('../services/index').ProgressService> = {}) {
  const progress = {
    getCoverage: async () => ({ total: 1000, knownRanks: ranks(1, 250) }),
    getBandWords: jest.fn(async (lo: number, hi: number) =>
      Array.from({ length: 3 }, (_, i) => ({ rank: lo + i, lemma: `w${lo + i}`, gloss: `g${lo + i}` })),
    ),
    getPhraseProgress: async () => ({
      total: 276,
      unlocked: [{ text: 'Kā iet?', gloss: 'How is it going?', unlockedAt: '2026-07-20T10:00:00Z' }],
    }),
    ...overrides,
  };
  const u = render(
    <ThemeProvider>
      <ServiceProvider services={{ ...createStubServices(), progress }}>
        <ProgressHost />
      </ServiceProvider>
    </ThemeProvider>,
  );
  return { u, progress };
}
```

(Migrate the existing tests' `renderHost(getCoverage)` call sites to `renderHost({ getCoverage })` — behavior assertions unchanged.)

Append:

```tsx
describe('band word sheet (spec 2026-07-28 §2)', () => {
  it('lazy-loads a band on first tap with the band’s lo/hi and shows its words', async () => {
    const { u, progress } = renderHost();
    await u.findByText('25'); // page ready
    fireEvent.press(u.getByLabelText('101 – 300 — see words'));
    expect(progress.getBandWords).toHaveBeenCalledWith(101, 300);
    expect(await u.findByText('w101')).toBeTruthy();
  });

  it('caches a fetched band — reopening does not refetch', async () => {
    const { u, progress } = renderHost();
    await u.findByText('25');
    fireEvent.press(u.getByLabelText('Top 100 — see words'));
    await u.findByText('w1');
    fireEvent.press(u.getByLabelText('Dismiss'));
    fireEvent.press(u.getByLabelText('Top 100 — see words'));
    await u.findByText('w1');
    expect(progress.getBandWords).toHaveBeenCalledTimes(1);
  });

  it('a failed band fetch shows the sheet error, and retry refetches', async () => {
    const getBandWords = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([{ rank: 1, lemma: 'un', gloss: 'and' }]);
    const { u } = renderHost({ getBandWords });
    await u.findByText('25');
    fireEvent.press(u.getByLabelText('Top 100 — see words'));
    fireEvent.press(await u.findByText('Try again'));
    expect(await u.findByText('un')).toBeTruthy();
    expect(getBandWords).toHaveBeenCalledTimes(2);
  });
});

describe('phrases section (spec 2026-07-28 §3)', () => {
  it('renders the stat from getPhraseProgress and opens the sheet with the list', async () => {
    const { u } = renderHost();
    expect(await u.findByText('1 of 276 unlocked')).toBeTruthy();
    fireEvent.press(u.getByLabelText('Phrases — see list'));
    expect(await u.findByText('Kā iet?')).toBeTruthy();
    expect(u.getByText('How is it going?')).toBeTruthy();
  });

  it('a failed phrase fetch fails the page to the retryable host error (honest data)', async () => {
    const { u } = renderHost({ getPhraseProgress: async () => { throw new Error('boom'); } });
    expect(await u.findByText(/Couldn’t load this right now/)).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run to verify the new tests fail**

Run: `npx jest src/screens/ProgressHost.test.tsx`
Expected: new describes FAIL (no band press label / no stat row); migrated pre-existing tests PASS.

- [ ] **Step 3: Implement** — replace `src/screens/ProgressHost.tsx` with:

```tsx
// ProgressHost — Tier-B host for the prog screen (WIRING_MAP §3). Mirrors CardHost/HomeHost:
// pulls data from the injected services and renders the PURE ProgressScreen + sheets via props.
// The screen never touches a service. Page data = getCoverage() + getPhraseProgress() (the stat
// row needs the phrase list up front; the sheet reuses it). Band word lists are LAZY: fetched on
// first tap per band, cached for the host's lifetime, with explicit loading/error in the sheet
// (spec 2026-07-28). LOCKED: no streaks/gamification — coverage is progress, not a game.
import React, { useEffect, useRef, useState } from 'react';
import { useServices } from '../services/ServiceProvider';
import type { PhraseProgress, ProgressCoverage } from '../services/index';
import { ProgressScreen } from './ProgressScreen';
import { BandWordsSheet, type BandWordsState } from './BandWordsSheet';
import { PhrasesSheet } from './PhrasesSheet';
import { BAND_DEFS } from './coverageBands';
import { HostLoading, HostError } from './hostStates';

type State =
  | { status: 'loading' }
  | { status: 'error' }
  | ({ status: 'ready' } & ProgressCoverage & { phrases: PhraseProgress });

export function ProgressHost(): React.JSX.Element {
  const { progress } = useServices();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [openBand, setOpenBand] = useState<number | null>(null);
  const [bandStates, setBandStates] = useState<Record<number, BandWordsState>>({});
  const [phrasesOpen, setPhrasesOpen] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    setState({ status: 'loading' });
    Promise.all([progress.getCoverage(), progress.getPhraseProgress()])
      .then(([c, p]) => {
        if (alive.current) setState({ status: 'ready', total: c.total, knownRanks: c.knownRanks, phrases: p });
      })
      .catch(() => {
        if (alive.current) setState({ status: 'error' });
      });
    return () => {
      alive.current = false;
    };
  }, [progress, attempt]);

  const fetchBand = (band: number): void => {
    setBandStates((s) => ({ ...s, [band]: { status: 'loading' } }));
    progress
      .getBandWords(BAND_DEFS[band].lo, BAND_DEFS[band].hi)
      .then((words) => {
        if (alive.current) setBandStates((s) => ({ ...s, [band]: { status: 'ready', words } }));
      })
      .catch(() => {
        if (alive.current) setBandStates((s) => ({ ...s, [band]: { status: 'error' } }));
      });
  };

  const onBandPress = (band: number): void => {
    setOpenBand(band);
    const cached = bandStates[band];
    if (!cached || cached.status === 'error') fetchBand(band);
  };

  if (state.status === 'loading') return <HostLoading />;
  if (state.status === 'error') return <HostError onRetry={() => setAttempt((a) => a + 1)} />;

  return (
    <>
      <ProgressScreen
        total={state.total}
        knownRanks={state.knownRanks}
        phrases={{ total: state.phrases.total, unlockedCount: state.phrases.unlocked.length }}
        onBandPress={onBandPress}
        onPhrasesPress={() => setPhrasesOpen(true)}
      />
      <BandWordsSheet
        visible={openBand !== null}
        title={openBand !== null ? BAND_DEFS[openBand].label : ''}
        sub={openBand !== null ? BAND_DEFS[openBand].sub : ''}
        state={(openBand !== null && bandStates[openBand]) || { status: 'loading' }}
        knownRanks={state.knownRanks}
        onClose={() => setOpenBand(null)}
        onRetry={() => {
          if (openBand !== null) fetchBand(openBand);
        }}
      />
      <PhrasesSheet
        visible={phrasesOpen}
        total={state.phrases.total}
        phrases={state.phrases.unlocked}
        onClose={() => setPhrasesOpen(false)}
      />
    </>
  );
}
```

- [ ] **Step 4: Run the host tests to verify green**

Run: `npx jest src/screens/ProgressHost.test.tsx`
Expected: PASS (all — migrated + new).

- [ ] **Step 5: Commit**

```bash
git add src/screens/ProgressHost.tsx src/screens/ProgressHost.test.tsx
git commit -m "feat(prog): wire band word sheets (lazy, cached) + phrases sheet into ProgressHost

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

---

### Task 9: Docs + full verification

**Files:**
- Modify: `docs/WIRING_MAP.md` (the `prog` row, ~line 62)
- Modify: `docs/superpowers/specs/2026-07-28-progress-page-design.md` (status line only)

**Interfaces:** none — verification and documentation.

- [ ] **Step 1: Update the WIRING_MAP `prog` row.** Extend the existing data-source cell so it reads (keep the row's structure, adjust wording to fit the table):

> coverage of the 1,000 core words: `ProgressService.getCoverage()` → `{ total, knownRanks }` (hero %, band bars, dot grid); `getBandWords(lo, hi)` → lazy band word sheets; `getPhraseProgress()` → phrases stat + unlocked-list sheet (spec 2026-07-28)

- [ ] **Step 2: Mark the spec implemented.** In the spec header change `**Status:** approved by founder (brainstorm session)` to `**Status:** implemented 2026-07-28 (this plan)`.

- [ ] **Step 3: Full verification — run and READ the output:**

Run: `npm test`
Expected: ALL suites pass, 0 failures (count grows from the 889 baseline by the new tests).

Run: `npm run lint && npm run typecheck`
Expected: both clean.

- [ ] **Step 4: Commit**

```bash
git add docs/WIRING_MAP.md docs/superpowers/specs/2026-07-28-progress-page-design.md
git commit -m "docs(prog): WIRING_MAP prog row + spec status for the completed Progress page

Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>"
```

- [ ] **Step 5: On-device note (not automatable).** The `%`-clip fix and sheet feel need a real-device eyeball: `npm run phone`, open Progress, check the hero `%` is whole, the page scrolls to the 601–1000 band, band sheets open/dismiss smoothly in light + dark. Flag this in the PR body for the founder.

---

## Out of scope (per spec)

Modality breakdown, listening/podcast progress, nav-route detail screens, DB migrations, session perf work (parallel branch `perf/session-load`).

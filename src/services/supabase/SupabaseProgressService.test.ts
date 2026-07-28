// SupabaseProgressService — coverage from known_lemmas × lemmas.freq_rank (spec 2026-07-06).
import { SupabaseProgressService } from './SupabaseProgressService';
import type { SupabaseClient } from '@supabase/supabase-js';

type Row = Record<string, unknown>;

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

const corpus = [
  { id: 'l1', freq_rank: 1 },
  { id: 'l2', freq_rank: 2 },
  { id: 'l3', freq_rank: 3 },
  { id: 'l9', freq_rank: 9 },
];

describe('SupabaseProgressService.getCoverage', () => {
  it('joins known lemma ids to their ranks, ascending, with total = ranked corpus size', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ known_lemmas: [{ lemma_id: 'l9' }, { lemma_id: 'l1' }], lemmas: corpus }),
      'u1',
    );
    await expect(svc.getCoverage()).resolves.toEqual({ total: 4, knownRanks: [1, 9] });
  });

  it('drops known lemmas that are not in the ranked corpus (off-list content)', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ known_lemmas: [{ lemma_id: 'l2' }, { lemma_id: 'off-list' }], lemmas: corpus }),
      'u1',
    );
    await expect(svc.getCoverage()).resolves.toEqual({ total: 4, knownRanks: [2] });
  });

  it('a fresh user (no known rows) gets empty ranks, not an error', async () => {
    const svc = new SupabaseProgressService(fakeClient({ known_lemmas: [], lemmas: corpus }), 'u1');
    await expect(svc.getCoverage()).resolves.toEqual({ total: 4, knownRanks: [] });
  });

  it('propagates a query error (the host renders its retryable error state)', async () => {
    const svc = new SupabaseProgressService(
      fakeClient({ known_lemmas: [], lemmas: corpus }, { lemmas: { message: 'boom' } }),
      'u1',
    );
    await expect(svc.getCoverage()).rejects.toEqual({ message: 'boom' });
  });
});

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
    expect(res.unlocked[0]!.unlockedAt).toBeNull();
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

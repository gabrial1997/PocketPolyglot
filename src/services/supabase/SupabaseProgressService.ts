// Supabase-backed ProgressService (spec 2026-07-06). Coverage is framed against the FIXED
// core-word corpus (lemmas with a freq_rank — 1,000 in v1), NOT the QA-approved subset the old
// user_coverage view counted (18 rows while content QA is in flight → a nonsense denominator).
// Client-side join over existing RLS-safe sources; no migration:
//   known_lemmas (security_invoker view — the user's own known lemma ids)
//   × lemmas.freq_rank (content table) → the known ranks the screen renders.
// A known lemma WITHOUT a rank (off-list content) doesn't count toward "of the 1,000".
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ProgressService, ProgressCoverage, BandWord, PhraseProgress } from '../index';

/** REST page-size ceiling for the corpus fetch. The API caps a page at 1,000 rows — exactly the
 *  corpus size by design. If the corpus ever grows past that, replace this client-side join with
 *  a server-side user_rank_coverage view. */
const CORPUS_RANGE_END = 1499;

export class SupabaseProgressService implements ProgressService {
  constructor(
    private readonly client: SupabaseClient,
    private readonly userId: string,
  ) {}

  async getCoverage(): Promise<ProgressCoverage> {
    const [knownRes, corpusRes] = await Promise.all([
      this.client.from('known_lemmas').select('lemma_id').eq('user_id', this.userId),
      this.client
        .from('lemmas')
        .select('id, freq_rank')
        .not('freq_rank', 'is', null)
        .range(0, CORPUS_RANGE_END),
    ]);
    if (knownRes.error) throw knownRes.error;
    if (corpusRes.error) throw corpusRes.error;

    const corpus = (corpusRes.data ?? []) as { id: string; freq_rank: number }[];
    const known = (knownRes.data ?? []) as { lemma_id: string }[];

    const rankById = new Map(corpus.map((row) => [row.id, row.freq_rank]));
    const knownRanks = known
      .map((row) => rankById.get(row.lemma_id))
      .filter((rank): rank is number => typeof rank === 'number')
      .sort((a, b) => a - b);

    return { total: rankById.size, knownRanks };
  }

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
}

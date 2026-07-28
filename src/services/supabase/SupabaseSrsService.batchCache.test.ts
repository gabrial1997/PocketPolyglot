// Session-scoped batch cache (perf: session entry/exit round-trips).
//
// getDueSummary() derives Home's preview from the SAME pipeline the session runs, and the
// session's reload() calls getDueBatch() again seconds later — so the assembled batch is cached
// per service instance with a short TTL. These tests pin the cache contract:
//   • back-to-back getDueBatch calls hit the network ONCE;
//   • getDueSummary reuses a fresh cached batch (and vice versa);
//   • concurrent callers share one in-flight fetch;
//   • submit() invalidates (never serve a stale batch after a grade) — but does NOT re-arm
//     the one-time drill seeding;
//   • the cache is stale once the injected clock moves past the TTL — or BACKWARD (dev
//     reset-progress snaps the clock back to real time);
//   • invalidateBatchCache() (dev skip-day / reset-progress UI) clears the cache AND re-arms
//     drill seeding.
//
// The fake client here is deliberately minimal: every query resolves empty, which still runs
// the full pipeline (drill-seed gate, due query, context, candidates, practice fallback) and
// lets us count round-trips per table without duplicating the big ordering fake.
import { SupabaseSrsService } from './SupabaseSrsService';
import type { CardResult } from '../../types/cardResult';

interface CallRecord {
  table: string;
  /** true for the head-count query — ensureDrillsSeeded's gate is the only one in the pipeline. */
  head: boolean;
}

function makeCountingClient(calls: CallRecord[]) {
  const makeBuilder = (table: string) => {
    const record: CallRecord = { table, head: false };
    calls.push(record);
    const builder: Record<string, unknown> = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) record.head = true;
        return builder;
      },
      eq: () => builder,
      neq: () => builder,
      lte: () => builder,
      gte: () => builder,
      like: () => builder,
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      in: () => builder,
      maybeSingle: async () => ({ data: null, error: null }),
      upsert: async () => ({ error: null }),
      insert: async () => ({ error: null }),
      then: (resolve: (v: { data: unknown[]; error: null; count: number }) => unknown) =>
        resolve({ data: [], error: null, count: 0 }),
    };
    return builder;
  };
  return {
    from: (table: string) => makeBuilder(table),
    rpc: async () => ({ data: [], error: null }),
  } as never;
}

function correctMc(itemId = 'w-1'): CardResult {
  return { itemId, cardKind: 'word/hear', correct: true } as CardResult;
}

describe('SupabaseSrsService — session-scoped batch cache', () => {
  let calls: CallRecord[];
  let nowMs: number;
  let svc: SupabaseSrsService;

  beforeEach(() => {
    calls = [];
    nowMs = new Date('2026-07-28T10:00:00.000Z').getTime();
    svc = new SupabaseSrsService(makeCountingClient(calls), 'u1', undefined, () => new Date(nowMs));
  });

  it('two back-to-back getDueBatch calls hit the network once (same batch served)', async () => {
    const first = await svc.getDueBatch();
    const afterFirst = calls.length;
    expect(afterFirst).toBeGreaterThan(0);

    const second = await svc.getDueBatch();
    expect(calls.length).toBe(afterFirst); // zero additional round-trips
    expect(second).toBe(first); // the very same assembled batch
  });

  it('getDueSummary reuses the cached batch — and warms it for a later getDueBatch', async () => {
    await svc.getDueSummary();
    const afterSummary = calls.length;

    await svc.getDueBatch(); // session entry right after Home — must be free
    expect(calls.length).toBe(afterSummary);

    await svc.getDueSummary(); // Home re-mount within the TTL — also free
    expect(calls.length).toBe(afterSummary);
  });

  it('concurrent callers share one in-flight fetch', async () => {
    // Reference: one full pipeline on an identical fresh service.
    const refCalls: CallRecord[] = [];
    const ref = new SupabaseSrsService(makeCountingClient(refCalls), 'u1', undefined, () => new Date(nowMs));
    await ref.getDueBatch();

    const [a, b] = await Promise.all([svc.getDueBatch(), svc.getDueBatch()]);
    expect(calls.length).toBe(refCalls.length); // one pipeline, not two
    expect(b).toBe(a);
  });

  it('submit() invalidates the cache — the next batch is refetched, never stale', async () => {
    await svc.getDueBatch();
    const afterBatch = calls.length;

    await svc.submit(correctMc());
    const afterSubmit = calls.length; // submit's own writes, not a batch refetch

    await svc.getDueBatch();
    expect(calls.length).toBeGreaterThan(afterSubmit); // full refetch happened
    expect(afterSubmit).toBeGreaterThan(afterBatch); // sanity: submit did query too
  });

  it('submit() does NOT re-arm drill seeding (the seeded flag survives grades)', async () => {
    await svc.getDueBatch();
    expect(calls.filter((c) => c.head).length).toBe(1); // drill-seed gate ran once

    await svc.submit(correctMc());
    await svc.getDueBatch(); // refetch after invalidation…
    expect(calls.filter((c) => c.head).length).toBe(1); // …but no second drill-seed check
  });

  it('the cache expires after the TTL', async () => {
    await svc.getDueBatch();
    const afterFirst = calls.length;

    nowMs += 5 * 60_000; // Home left open for five minutes
    await svc.getDueBatch();
    expect(calls.length).toBeGreaterThan(afterFirst);
  });

  it('a clock that moved BACKWARD is stale too (dev reset-progress clears the day offset)', async () => {
    await svc.getDueBatch();
    const afterFirst = calls.length;

    nowMs -= 1; // any backward move → refetch
    await svc.getDueBatch();
    expect(calls.length).toBeGreaterThan(afterFirst);
  });

  it('invalidateBatchCache() clears the cache AND re-arms drill seeding', async () => {
    await svc.getDueBatch();
    const afterFirst = calls.length;
    expect(calls.filter((c) => c.head).length).toBe(1);

    svc.invalidateBatchCache();
    await svc.getDueBatch();
    expect(calls.length).toBeGreaterThan(afterFirst);
    expect(calls.filter((c) => c.head).length).toBe(2); // drill-seed gate re-ran
  });

  it('a submit during an in-flight fetch stops that result from being cached', async () => {
    const inflight = svc.getDueBatch(); // not awaited — still fetching
    await svc.submit(correctMc()); // grade lands mid-flight
    await inflight;
    const afterInflight = calls.length;

    await svc.getDueBatch(); // must refetch — the in-flight result predates the grade
    expect(calls.length).toBeGreaterThan(afterInflight);
  });
});

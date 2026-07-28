// Behavior test for ProgressHost — the Tier-B prog host (WIRING_MAP §3). The host pulls coverage
// from the injected ProgressService and renders the PURE ProgressScreen. We inject a service that
// returns fixed known ranks and assert the screen derives the hero stat and the LIVE band bars
// from them (spec 2026-07-06 — bands are no longer hard-coded mockup values). Also pins the
// loading/error contract: no coverage is ever shown before the fetch resolves, and a failure
// renders a retryable error — never a silent "0 known" default.
//
// spec 2026-07-28 extends the host: it also fetches phrase progress up front (the stat row needs
// it), and lazily fetches+caches each band's word list on first sheet open (§2/§3).
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ServiceProvider } from '../services/ServiceProvider';
import { createStubServices } from '../services/stubs';
import { ProgressHost } from './ProgressHost';
import type { ProgressService } from '../services/index';

const ranks = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

function renderHost(overrides: Partial<ProgressService> = {}) {
  const progress = {
    getCoverage: async () => ({ total: 1000, knownRanks: ranks(1, 250) }),
    getBandWords: jest.fn(async (lo: number, _hi: number) =>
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

describe('ProgressHost', () => {
  it('fetches coverage from the injected service and renders the word count', async () => {
    const { u } = renderHost();
    // The count line reads "<known> of the <total> most common words" (total gets a thousands
    // separator), with <known> in its own emphasized node.
    expect(await u.findByText(/of the 1,000 most common words/)).toBeTruthy();
    expect(u.getByText('250')).toBeTruthy();
  });

  it('renders the derived percentage of the core vocabulary', async () => {
    const { u } = renderHost();
    // The percentage is the hero stat ("25" + "%") above the framing line.
    expect(await u.findByText('25')).toBeTruthy();
    expect(u.getByText('of everyday Latvian speech you can already follow.')).toBeTruthy();
  });

  it('shows a loading placeholder before the fetch resolves — never premature coverage', async () => {
    let resolve!: (c: { total: number; knownRanks: number[] }) => void;
    const u = renderHost({
      getCoverage: () => new Promise((r) => { resolve = r; }),
    }).u;
    expect(u.getByLabelText('Loading')).toBeTruthy();
    expect(u.queryByText('of everyday Latvian speech you can already follow.')).toBeNull();
    resolve({ total: 1000, knownRanks: ranks(1, 250) });
    expect(await u.findByText('25')).toBeTruthy();
  });

  it('shows a retryable error on fetch failure instead of a fake "0 known" screen', async () => {
    let calls = 0;
    const { u } = renderHost({
      getCoverage: async () => {
        calls += 1;
        if (calls === 1) throw new Error('offline');
        return { total: 1000, knownRanks: ranks(1, 250) };
      },
    });
    expect(await u.findByText('Try again')).toBeTruthy();
    // No fabricated coverage behind the error.
    expect(u.queryByText('of everyday Latvian speech you can already follow.')).toBeNull();
    fireEvent.press(u.getByText('Try again'));
    expect(await u.findByText('25')).toBeTruthy();
  });

  it('derives LIVE band bars from the known ranks (no hard-coded mockup values)', async () => {
    const { u } = renderHost(); // ranks 1..250 → Top 100 complete; 101–300 at 150/200 = 75%
    expect(await u.findByText('75%')).toBeTruthy();
    // The completed Top 100 band shows the check instead of a percent label...
    expect(u.queryByText('100%')).toBeNull();
    // ...and the untouched tail bands read 0%.
    expect(u.getAllByText('0%')).toHaveLength(2);
  });

  it('scattered known ranks land in their true bands', async () => {
    // 2 words in Top 100 → 2%; 1 word in 601–1000 → rounds to 0%; middle bands untouched.
    const { u } = renderHost({ getCoverage: async () => ({ total: 1000, knownRanks: [1, 2, 650] }) });
    expect(await u.findByText('2%')).toBeTruthy();
    expect(u.getByText('3')).toBeTruthy(); // the emphasized "3 of the 1,000" count
    expect(u.getAllByText('0%')).toHaveLength(3);
  });
});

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

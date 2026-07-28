// ProgressScreen honesty tests — the screen renders ONLY what it is given (locked constraint:
// progress = honest coverage, never fabricated). Pins the removal of the mockup sample data
// (spec 2026-07-06): the hero stat, known count, and bands all derive from `knownRanks`/`total`
// rather than a fixed 1,000-word sample. Per-band math itself is covered by coverageBands.test.ts;
// live derivation against a real service is covered by ProgressHost.test.tsx — this file pins the
// screen's own rendering (defaults, hero text formatting, dot-grid size).
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ProgressScreen } from './ProgressScreen';

function renderScreen(props: React.ComponentProps<typeof ProgressScreen> = {}) {
  return render(
    <ThemeProvider>
      <ProgressScreen {...props} />
    </ThemeProvider>,
  );
}

describe('ProgressScreen (honest coverage)', () => {
  it('a brand-new user (no known ranks) sees an honest 0%, not fabricated sample data', () => {
    const u = renderScreen({ total: 1000, knownRanks: [] });
    // "0" appears as both the hero percent and the known-word count — both honest zeros.
    expect(u.getAllByText('0').length).toBeGreaterThanOrEqual(1);
    expect(u.getByText(/of the 1,000 most common words/)).toBeTruthy();
    // Every band still renders (real, computed data — just all at 0%), never the old fabricated
    // mockup values (e.g. a Top 100 band already at some non-zero sample percentage).
    expect(u.getByText('Top 100')).toBeTruthy();
    expect(u.getAllByText('0%')).toHaveLength(4);
  });

  it('defaults to the 1,000-word corpus and empty ranks when no props are supplied', () => {
    const u = renderScreen();
    expect(u.getByText(/of the 1,000 most common words/)).toBeTruthy();
    expect(u.getAllByText('0').length).toBeGreaterThanOrEqual(1);
  });

  it('derives the hero percent and known count from knownRanks', () => {
    const u = renderScreen({ total: 200, knownRanks: [1, 2, 3, 4] });
    expect(u.getByText('4')).toBeTruthy(); // known count
    expect(u.getByText('2')).toBeTruthy(); // hero pct: 4/200 = 2%
    expect(u.getByText(/of the 200 most common words/)).toBeTruthy();
  });

  it('renders the coverage grid with its frequency-axis labels regardless of which ranks are known', () => {
    const u = renderScreen({ total: 1000, knownRanks: [1, 500, 999] });
    expect(u.getByText('most common')).toBeTruthy();
    expect(u.getByText('rarer')).toBeTruthy();
  });

  it('floors the hero percent — 249/1000 (24.9%) reads 24%, not a rounded-up 25%', () => {
    // Keeps Progress from ever reading a % point ahead of the podcast lock screen, which
    // gates at 25% and also floors (PodcastHost.tsx).
    const ranks = Array.from({ length: 249 }, (_, i) => i + 1);
    const u = renderScreen({ total: 1000, knownRanks: ranks });
    expect(u.getByText('24')).toBeTruthy();
  });

  it('renders the body in a ScrollView so all four bands are reachable (bug 9a108b0f)', () => {
    const u = renderScreen(); // the file's existing helper; any fixture props
    expect(u.getByTestId('prog-scroll')).toBeTruthy();
    expect(u.getByText('601 – 1000')).toBeTruthy();
  });
});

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

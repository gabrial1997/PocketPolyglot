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

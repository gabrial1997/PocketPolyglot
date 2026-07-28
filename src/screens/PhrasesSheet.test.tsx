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

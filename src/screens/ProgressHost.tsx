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
      .getBandWords(BAND_DEFS[band]!.lo, BAND_DEFS[band]!.hi)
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
        title={openBand !== null ? BAND_DEFS[openBand]!.label : ''}
        sub={openBand !== null ? BAND_DEFS[openBand]!.sub : ''}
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

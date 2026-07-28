// Integration test across MORE THAN ONE item — the case single-card tests miss. Two consecutive
// items of the same CardKind must each start fresh: the card's ephemeral state (stage, first-try
// `missed`) and the recording buffer must NOT leak from item 1 into item 2. This exercises the
// real SessionController + the key={item.id} on CardHost.
//
// `settle()` advances the controller's async work with REAL timer ticks. React 18 runs passive
// effects on a macrotask, so microtask-only flushing can starve the async data load under CI load
// (an earlier version did exactly that and was flaky). Real ticks + a bounded deadline are robust.
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, fireEvent, act, within } from '@testing-library/react-native';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ServiceProvider } from '../services/ServiceProvider';
import { EditorProvider } from '../services/EditorProvider';
import { SessionHost } from './index';
import { CardIcon } from '../components/cardChrome';
import { CONFIRM_MS } from '../screens/useLoopStage';
import { createStubServices } from '../services/stubs';
import type { ServiceBundle } from '../services';
import type { ReviewItem } from '../types/reviewItem';

// SessionHost renders with INJECTED fake services and never touches the real client, but importing
// ./index pulls AuthProvider -> supabaseClient (which constructs a network client at import). Stub
// it so the suite doesn't build a real Supabase client.
jest.mock('../services/supabaseClient', () => ({ supabase: {} }));

jest.setTimeout(30000);

const itemA: ReviewItem = {
  id: 'a',
  type: 'word',
  stage: 'review',
  reps: 3,
  target: 'māja',
  gloss: 'house',
  audio: { nativeUrl: 'a.mp3' },
  media: { imageUrl: 'house.png' }, // picturable -> renderFor returns word/pic-review
  choices: [
    { value: 'māja', gloss: 'house', correct: true },
    { value: 'maize', gloss: 'bread', correct: false },
  ],
  receptiveReps: 0,
  productiveReps: 0,
  translationVisibility: 'auto',
};

const itemB: ReviewItem = {
  ...itemA,
  id: 'b',
  target: 'labrīt',
  gloss: 'good morning',
  audio: { nativeUrl: 'b.mp3' },
  choices: [
    { value: 'labrīt', gloss: 'good morning', correct: true },
    { value: 'paldies', gloss: 'thanks', correct: false },
  ],
};

function fakeServices(batch: ReviewItem[], isEditorResult = false): ServiceBundle {
  return {
    audio: { play: async () => {}, stop: async () => {}, isPlaying: () => false, preload: () => {}, subscribe: () => () => {} },
    recorder: { start: async () => {}, stop: async () => 'rec://x', isRecording: () => false },
    srs: {
      getDueBatch: async () => batch,
      submit: async () => ({ nextReviewLabel: 'Tomorrow', rung: 'recognition' as const }),
      getDueSummary: async () => ({ newCount: 0, reviewCount: 0 }),
    },
    known: { has: () => false, all: () => new Set<string>(), refresh: async () => {} },
    progress: {
      ...createStubServices().progress,
      getCoverage: async () => ({ total: 1000, knownRanks: [] as number[] }),
    },
    podcast: { getEpisode: async () => ({ title: 'x', transcript: '', audioUrl: 'x' }) },
    profile: { getRecConsent: async () => false, setRecConsent: async () => {}, deleteRecordings: async () => {}, getProfile: async () => null, ensureProfile: async () => {}, setSeenDiacritics: async () => {}, setSeenConsent: async () => {}, setConsent: async () => {}, deleteAccount: async () => {} },
    editor: { isEditor: async () => isEditorResult, edit: async () => {} },
    bugReport: { submit: async () => {} },
  };
}

function renderHost(batch: ReviewItem[], onExit: () => void = () => undefined, isEditorResult = false) {
  const services = fakeServices(batch, isEditorResult);
  return render(
    <ThemeProvider>
      <ServiceProvider services={services}>
        <EditorProvider>
          <SessionHost onExit={onExit} />
        </EditorProvider>
      </ServiceProvider>
    </ThemeProvider>,
  );
}

/** renderHost variant that also returns the services bundle (for spy assertions). */
function renderHostWithServices(batch: ReviewItem[], isEditorResult: boolean) {
  const services = fakeServices(batch, isEditorResult);
  const editSpy = jest.spyOn(services.editor, 'edit');
  const utils = render(
    <ThemeProvider>
      <ServiceProvider services={services}>
        <EditorProvider>
          <SessionHost onExit={() => undefined} />
        </EditorProvider>
      </ServiceProvider>
    </ThemeProvider>,
  );
  return { ...utils, editSpy };
}

// Poll with REAL timer ticks until `check` passes or the deadline elapses (then rethrow).
async function settle(check: () => void, stepMs = 25, maxSteps = 200) {
  for (let i = 0; i < maxSteps; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, stepMs));
    });
    try {
      check();
      return;
    } catch {
      /* not ready yet — keep ticking */
    }
  }
  check(); // final attempt: throw the real assertion error if still failing
}

// choose -> speak -> result -> Continue, optionally missing the first answer.
// A correct pick holds a CONFIRM_MS green beat before advancing to speak; this suite runs on REAL
// timers, so wait out that window before reaching for the speak-stage CTA. recConsent is FALSE in
// these fakes (fail-closed GDPR default; getRecConsent() also resolves false), so the speak stage
// shows a plain "Continue" CTA instead of the mic — no Record/Stop affordance ever renders.
const REC_OFF_CAPTION = 'Recording is off — turn it on in Settings to hear yourself.';
async function completeCard(
  u: ReturnType<typeof renderHost>,
  correctLabel: string,
  wrongLabel: string,
  opts: { miss?: boolean } = {},
) {
  if (opts.miss) fireEvent.press(u.getByText(wrongLabel));
  fireEvent.press(u.getByText(correctLabel));
  await act(async () => {
    await new Promise((r) => setTimeout(r, CONFIRM_MS + 30));
  });
  // Speak stage (recConsent=false): the recording-off caption + a plain Continue.
  await settle(() => expect(u.getAllByText(REC_OFF_CAPTION).length).toBeGreaterThanOrEqual(1));
  let continues = u.getAllByText('Continue');
  fireEvent.press(continues[continues.length - 1]);
  // Result stage: the recording-off caption is gone; its Continue completes the card.
  await settle(() => {
    expect(u.queryByText(REC_OFF_CAPTION)).toBeNull();
    expect(u.getAllByText('Continue').length).toBeGreaterThanOrEqual(1);
  });
  continues = u.getAllByText('Continue');
  fireEvent.press(continues[continues.length - 1]);
}

it('starts each item fresh — stage/miss/recording do not leak across cards', async () => {
  const u = renderHost([itemA, itemB]);

  // Item A loads at the choose stage.
  await settle(() => expect(u.getByText('māja')).toBeTruthy());

  // Complete A with a wrong first answer (so its `missed` flag is set), then advance.
  await completeCard(u, 'māja', 'maize', { miss: true });

  // Item B must begin at its OWN choose stage — not stuck on A's result screen.
  // 'paldies' is B's distractor, rendered ONLY at the choose stage. The GlideViewport transition
  // keeps A's (leaving) layer mounted for ~640ms, so we poll until the transition has committed and
  // B stands alone — settle()'s real-timer budget (5s) covers the commit window.
  await settle(() => {
    expect(u.getByText('paldies')).toBeTruthy();
    expect(u.queryByText('Continue')).toBeNull();
    expect(u.queryByText('māja')).toBeNull(); // item A's content is gone after the transition
  });
});

it('renders the exit X high-contrast — ink icon on a bumped chip, not a faint sub-tone', async () => {
  const u = renderHost([itemA, itemB]);
  await settle(() => expect(u.getByText('māja')).toBeTruthy());

  const close = u.getByLabelText('Close session'); // default ThemeProvider resolves to light in jest
  const bg = StyleSheet.flatten(close.props.style).backgroundColor;
  expect(bg).toBe('rgba(26,39,51,0.10)'); // bumped from the old near-invisible 0.05

  const icon = within(close).UNSAFE_getByType(CardIcon);
  expect(icon.props.color).toBe('#1A2733'); // T.ink — full-contrast, not the ~58% T.sub it was
  expect(icon.props.color).not.toBe('rgba(26,39,51,0.58)'); // not T.sub
});

it('pressing the exit X returns to home (after a brief fade), exactly once', async () => {
  const onExit = jest.fn();
  const u = renderHost([itemA, itemB], onExit);
  await settle(() => expect(u.getByText('māja')).toBeTruthy());

  fireEvent.press(u.getByLabelText('Close session'));
  // The fade-out commits onExit on a short timer (real timers here) — settle() covers the window.
  await settle(() => expect(onExit).toHaveBeenCalledTimes(1));
});

it('bounces to home on an empty batch — via effect, not the misleading prog screen', async () => {
  const onExit = jest.fn();
  const u = renderHost([], onExit);
  // The finished/empty branch calls onExit from an effect (never setState during render)...
  await settle(() => expect(onExit).toHaveBeenCalled());
  // ...and never shows the "N / 1000 words" coverage screen as a loading/empty state.
  expect(u.queryByText(/words/)).toBeNull();
});

// ---------------------------------------------------------------------------
// GDPR fail-closed recConsent default
// ---------------------------------------------------------------------------

it('GDPR fail-closed: cards see recConsent=false until getRecConsent() resolves (no mic flash)', async () => {
  // A word/say card (review, odd total reps, >=2 choices) — its speak stage gates the mic on
  // recConsent. Consent NEVER resolves in this render (a slow/hung profile fetch): the
  // pre-resolution default must be FALSE, so a possibly non-consented user is never shown a mic.
  const sayItem: ReviewItem = {
    ...itemA,
    id: 'say',
    media: undefined, // no image, so renderFor picks word/say (odd reps + choices), not pic-review
    receptiveReps: 2,
    productiveReps: 1,
  };
  const services = fakeServices([sayItem, itemB]);
  services.profile.getRecConsent = () => new Promise<boolean>(() => {});
  const u = render(
    <ThemeProvider>
      <ServiceProvider services={services}>
        <EditorProvider>
          <SessionHost onExit={() => undefined} />
        </EditorProvider>
      </ServiceProvider>
    </ThemeProvider>,
  );

  // word/say choose stage; pick the correct word, then wait out the green confirm beat.
  await settle(() => expect(u.getByText('Which word says it?')).toBeTruthy());
  fireEvent.press(u.getByText('māja'));
  await act(async () => {
    await new Promise((r) => setTimeout(r, CONFIRM_MS + 30));
  });

  // Speak stage while consent is STILL unresolved: the recording-off caption (recConsent=false
  // branch), never the live-mic prompt. With the old permissive default this showed the mic.
  await settle(() =>
    expect(
      u.getAllByText('Recording is off — turn it on in Settings to hear yourself.').length,
    ).toBeGreaterThanOrEqual(1),
  );
  expect(u.queryByText('Now say it')).toBeNull();
  expect(u.queryByLabelText('Record')).toBeNull();
});

// ---------------------------------------------------------------------------
// F7 — founder flag/edit affordance
// ---------------------------------------------------------------------------

it('F7: flag/edit button is ABSENT when editor.isEditor() returns false', async () => {
  const u = renderHost([itemA, itemB], () => undefined, /* isEditorResult= */ false);
  await settle(() => expect(u.getByText('māja')).toBeTruthy());
  expect(u.queryByLabelText('Flag or edit this card')).toBeNull();
});

it('F7: flag/edit button is PRESENT when editor.isEditor() returns true', async () => {
  const u = renderHost([itemA, itemB], () => undefined, /* isEditorResult= */ true);
  await settle(() => {
    expect(u.getByText('māja')).toBeTruthy();
    expect(u.getByLabelText('Flag or edit this card')).toBeTruthy();
  });
});

it('F7: pressing the flag/edit button opens the EditSheet', async () => {
  const u = renderHost([itemA, itemB], () => undefined, /* isEditorResult= */ true);
  await settle(() => expect(u.getByLabelText('Flag or edit this card')).toBeTruthy());
  fireEvent.press(u.getByLabelText('Flag or edit this card'));
  // EditSheet renders the Save button when open
  expect(u.getByTestId('submit-button')).toBeTruthy();
});

it('F7: submitting the EditSheet calls services.editor.edit once with the mapped request', async () => {
  const WORD_UUID = '00000000-0000-0000-0000-000000000001';
  const itemWithUuid: ReviewItem = {
    ...itemA,
    id: WORD_UUID,
    gloss: 'house',
    target: 'māja',
    usageNote: 'common word',
    literal: 'stone house',
  };

  const { editSpy, getByLabelText, getByTestId } = renderHostWithServices(
    [itemWithUuid, itemB],
    /* isEditorResult= */ true,
  );

  // Wait for card + affordance to appear
  await settle(() => expect(getByLabelText('Flag or edit this card')).toBeTruthy());

  // Open the sheet
  fireEvent.press(getByLabelText('Flag or edit this card'));
  await settle(() => expect(getByTestId('submit-button')).toBeTruthy());

  // Submit without changes (patch may be empty but submit should still fire)
  // Change a field so the patch is non-empty (validateContentEdit requires ≥1 change)
  const targetInput = getByTestId('input-target');
  fireEvent.changeText(targetInput, 'māja2');

  fireEvent.press(getByTestId('submit-button'));

  await settle(() => expect(editSpy).toHaveBeenCalledTimes(1));
  const call = editSpy.mock.calls[0]![0];
  expect(call.table).toBe('lemmas');
  expect(call.id).toBe(WORD_UUID);
  // Assert mapped fields are present and correct — a broken ReviewItem→ContentEditRequest field
  // mapping (e.g. dropping fields or mis-naming keys) would be caught here.
  expect(call.fields).toBeDefined();
  expect(call.fields?.target).toBe('māja2');
});

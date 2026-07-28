/**
 * shouldShowGloss — pure helper that maps translationVisibility mode + transient reveal state
 * to a boolean. Cards call this to decide whether to render the gloss (English meaning).
 *
 * Pure: no side-effects, no imports, no theme. Cards own the `missed` + `tappedReveal` state.
 *
 * Modes (from ReviewItem.translationVisibility, derived by computeRung in Module C2):
 *   'auto'      — recognition scaffolding; gloss is always visible.
 *   'hint'      — recall; gloss is hidden until the learner misses (wrong pick / Again) OR
 *                 explicitly taps "Show meaning". Cards render the reveal pill whenever the
 *                 gloss is hidden, so hint MUST honor the tap — ignoring it made the pill a
 *                 dead button (founder bug 8a191f4e).
 *   'on-demand' — production; gloss is hidden until the learner explicitly taps "Show meaning" —
 *                 UNLESS the gloss was already shown on this card as the stimulus (`glossWasCue`,
 *                 e.g. word/say's choose-stage cue): once shown, it is not hidden again behind a
 *                 tap on the same card (founder decision 2026-07-28, review finding 4). Hint
 *                 mode's contract is unchanged by `glossWasCue` (miss or tap still required).
 *
 * Known exception: phrase/hear deliberately bypasses this helper — listen-first pedagogy keeps
 * its meaning behind a toggle in every mode (see the `shown` state in PhraseHear.tsx).
 */
export function shouldShowGloss(
  mode: 'auto' | 'hint' | 'on-demand',
  missed: boolean,
  tappedReveal: boolean,
  glossWasCue = false,
): boolean {
  if (mode === 'auto') return true;
  if (mode === 'hint') return missed || tappedReveal;
  // on-demand
  return glossWasCue || tappedReveal;
}

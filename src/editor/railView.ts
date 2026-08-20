import { cueTexts, type TrackTranscript } from '@shared/captions';

/**
 * What the right rail resolves to, how the creator moves between its two
 * levels, and what the Captions section says about the transcript sitting
 * behind its button.
 *
 * All three are decisions over plain data — a slot, a transition and a pair
 * of counts — pulled out of the Inspector so they can be checked without
 * mounting anything. Nothing here touches React, the DOM, or the platform:
 * that is the whole point of the file, and it is what keeps the test run
 * on plain node with no jsdom.
 */

/** The four things the rail can be showing. Exactly one at a time. */
export type RailView = 'transcript' | 'zoom-clip' | 'scene' | 'empty';

/**
 * The rail's level 2, if the creator has navigated to one.
 *
 * One slot rather than a flag per detail: two details open at once stops
 * being a state anything has to have an opinion about, because it can no
 * longer be constructed. A third detail kind — a trim clip, say — is a new
 * member of this union and nothing else.
 */
export type RailDetail =
  | null
  | { kind: 'transcript' }
  | { kind: 'zoom-clip'; clipId: string };

/** Everything that can move the rail between its levels. */
export type RailAction =
  /** A click on a zoom clip in the timeline. */
  | { kind: 'select-zoom-clip'; clipId: string }
  /** The Captions section's Edit transcript button. */
  | { kind: 'open-transcript' }
  /** The Back to scene link, or Escape. */
  | { kind: 'back' }
  /** A click on empty timeline background, or selecting a trim clip. */
  | { kind: 'deselect-clip' }
  /** The Remove clip button, or the Delete key. */
  | { kind: 'clip-removed'; clipId: string };

/**
 * Where an action leaves the rail.
 *
 * Navigating to a detail is unconditional — the creator asked for it, so
 * it replaces whatever was there. `back` is the one place the "always to
 * level 1" promise is kept, and it keeps it from anywhere. The two
 * remaining actions are narrower on purpose: deselecting pops a clip but
 * leaves a transcript the creator is reading, and a removal only moves the
 * rail when it is the clip the rail is showing that went away.
 *
 * The four exit routes collapse to two actions because the back link and
 * Escape are the same rule, and a background click and a trim selection
 * are the same rule — not two rules that agree by coincidence.
 */
export function nextRailDetail(detail: RailDetail, action: RailAction): RailDetail {
  switch (action.kind) {
    case 'select-zoom-clip':
      return { kind: 'zoom-clip', clipId: action.clipId };
    case 'open-transcript':
      return { kind: 'transcript' };
    case 'back':
      return null;
    case 'deselect-clip':
      return detail?.kind === 'zoom-clip' ? null : detail;
    case 'clip-removed':
      return detail?.kind === 'zoom-clip' && detail.clipId === action.clipId
        ? null
        : detail;
  }
}

/**
 * Which view the rail is showing.
 *
 * A detail owns the whole rail, so an open one decides the view on its
 * own; level 1 is the scene settings, or a prompt to pick a scene when
 * there isn't one.
 */
export function resolveRailView(detail: RailDetail, sceneSelected: boolean): RailView {
  // Every detail kind names its own view, so a fourth one needs nothing
  // here — which is the same promise `RailDetail` makes above.
  if (detail) return detail.kind;
  return sceneSelected ? 'scene' : 'empty';
}

/** What the Captions section reports about a transcript it isn't showing. */
export interface TranscriptSummary {
  /** Caption lines the panel would show, across every ready track. */
  cueCount: number;
  /** Corrections the user has made, wherever they made them. */
  correctionCount: number;
}

/**
 * Count what is behind the Edit transcript button.
 *
 * The two counts are scoped differently, on purpose. Cues are counted over
 * the tracks that are ready, because that is what the panel will show:
 * counting a transcript for a track no scene plays any more would promise
 * lines that aren't there. A ready track whose transcript hasn't landed
 * contributes nothing rather than throwing — the two arrive separately.
 *
 * Corrections are counted over every transcript held, because that is what
 * a regeneration would throw away. This number and the one in the discard
 * warning have to be the same number, or the section and the dialog tell
 * the user two different things about the same decision.
 *
 * Corrections are counted, not judged: zero is returned as zero and the
 * caller decides whether a clause saying so is worth showing.
 */
export function transcriptSummary(
  transcripts: Record<string, TrackTranscript>,
  readyTrackIds: readonly string[],
): TranscriptSummary {
  let cueCount = 0;
  for (const trackId of readyTrackIds) {
    const transcript = transcripts[trackId];
    if (!transcript) continue;
    cueCount += cueTexts(transcript.words).length;
  }
  const correctionCount = Object.values(transcripts).reduce(
    (total, transcript) => total + Object.keys(transcript.edits ?? {}).length,
    0,
  );
  return { cueCount, correctionCount };
}

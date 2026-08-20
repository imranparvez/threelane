/**
 * How short a zoom clip is allowed to get, and how long its transitions
 * are when nobody has said otherwise.
 *
 * Clip creation and the timeline's resize drag both take their floor from
 * here. They used to disagree — the drag stopped at 100ms while creation
 * clamped to 1ms — which meant the system's real floor was whichever path
 * the creator happened to take.
 */

/**
 * The transition durations a new clip gets. Neither is surfaced as a
 * control, so nothing but clip creation writes them; the floor below is
 * still written as the formula so it stays correct if that changes.
 */
export const DEFAULT_ZOOM_TRANSITION_MS = 400;

/** No zoom clip is shorter than this, whatever its transitions ask for. */
export const MIN_ZOOM_CLIP_DURATION_MS = 400;

/**
 * The shortest this clip may be: long enough to hold both its own
 * transitions, and never below the floor. Dragging an edge inward simply
 * stops here rather than producing a clip whose movement doesn't fit.
 */
export function minZoomClipDurationMs(clip: {
  transitionInMs: number;
  transitionOutMs: number;
}): number {
  return Math.max(
    MIN_ZOOM_CLIP_DURATION_MS,
    clip.transitionInMs + clip.transitionOutMs,
  );
}

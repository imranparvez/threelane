import { DEFAULT_ZOOM_TRANSITION_MS, minZoomClipDurationMs } from '@shared/zoom';

/**
 * Where a newly added zoom clip lands, and how long its transitions are.
 *
 * This is the "way in" the validity model rests on: a clip can only
 * become invalid by being shorter than its own transitions, and that is
 * guarded here rather than clamped at render time. The alternative puts
 * the same rule inside both renderers, which is exactly the drift this
 * feature is otherwise trying to close.
 */
export interface NewZoomClipShape {
  start: number;
  end: number;
  transitionInMs: number;
  transitionOutMs: number;
}

/**
 * Fit the range the creator drew into `scene`, on the same floor the
 * timeline's resize drag stops at.
 *
 * A range drawn too short is widened; one drawn against the end of the
 * scene slides back rather than overhanging it. A scene with no room for
 * a full pair of transitions — reachable by splitting a scene down to
 * under a second — gets shorter ones instead, because a clip whose
 * movement doesn't fit inside it teleports mid-clip.
 */
export function newZoomClipShape(
  scene: { start: number; end: number },
  drawnStart: number,
  drawnEnd: number,
): NewZoomClipShape {
  const floor = minZoomClipDurationMs({
    transitionInMs: DEFAULT_ZOOM_TRANSITION_MS,
    transitionOutMs: DEFAULT_ZOOM_TRANSITION_MS,
  });
  let start = Math.max(scene.start, Math.min(scene.end, drawnStart));
  let end = Math.max(start + floor, Math.min(scene.end, drawnEnd));
  if (end > scene.end) {
    end = scene.end;
    start = Math.max(scene.start, end - floor);
  }
  const transition = Math.min(DEFAULT_ZOOM_TRANSITION_MS, (end - start) / 2);
  return { start, end, transitionInMs: transition, transitionOutMs: transition };
}

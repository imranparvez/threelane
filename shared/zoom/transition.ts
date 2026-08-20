/**
 * The curve a zoom clip's framing travels on, and the pose it produces at
 * a given moment.
 *
 * Nothing here touches a canvas or an ffmpeg graph — a pose in, a pose
 * out. That is the point: the preview moves the screen by asking this
 * module where it should be, and the exporter is to move it by asking
 * the same function rather than by growing its own copy of the
 * arithmetic. Until it does, the export still cuts where the preview
 * eases.
 */

import type { AuthoredRange, ZoomClipPose, ZoomPose } from './types';

/**
 * Ease-in-out cubic — the one curve, both directions, not configurable.
 * It reads as a camera move rather than as a CSS transition, and it puts
 * the velocity peak at the middle of the transition, which is where the
 * motion blur that follows this change will want it.
 *
 * `t` is progress through the transition in 0..1; out-of-range inputs are
 * treated as the nearest endpoint so a caller sampling slightly past a
 * boundary gets the pose it was heading for rather than an overshoot.
 */
export function easeInOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Where the screen sits at output-time `ms`, given the pose it comes from
 * (the scene's baseline framing) and the clip it is inside.
 *
 * Both transitions live *inside* `authored`: a 0–2000ms clip with 400/400
 * scales in across 0–400, holds 400–1600, and scales out across
 * 1600–2000. The rectangle drawn on the timeline is the effect's entire
 * footprint, so adding a transition never retimes a neighbour.
 *
 * The whole pose interpolates, zoom and pan together. Interpolating zoom
 * alone would snap the framing to the clip's offsets at 1×, showing an
 * off-centre uncropped frame before the scaling starts.
 */
export function screenPoseAt(
  from: ZoomPose,
  clip: ZoomClipPose,
  authored: AuthoredRange,
  ms: number,
): ZoomPose {
  const elapsed = ms - authored.start;
  if (clip.transitionInMs > 0 && elapsed < clip.transitionInMs) {
    return lerpPose(from, clip, easeInOutCubic(elapsed / clip.transitionInMs));
  }
  const remaining = authored.end - ms;
  if (clip.transitionOutMs > 0 && remaining < clip.transitionOutMs) {
    return lerpPose(from, clip, easeInOutCubic(remaining / clip.transitionOutMs));
  }
  return { zoom: clip.zoom, offsetX: clip.offsetX, offsetY: clip.offsetY };
}

function lerpPose(a: ZoomPose, b: ZoomPose, t: number): ZoomPose {
  return {
    zoom: a.zoom + (b.zoom - a.zoom) * t,
    offsetX: a.offsetX + (b.offsetX - a.offsetX) * t,
    offsetY: a.offsetY + (b.offsetY - a.offsetY) * t,
  };
}

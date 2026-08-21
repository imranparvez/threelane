/**
 * How hard the screen smears while it is moving.
 *
 * Strength is derived from instantaneous zoom velocity, which is what
 * makes it self-consistent: the smear peaks exactly where the movement
 * peaks and is exactly zero during the hold. There is no control for it
 * and so no way to leave it in a wrong state.
 */

import {
  easeInOutCubicVelocity,
  screenPoseAt,
  transitionPhaseAt,
} from './transition';
import type { AuthoredRange, ZoomClipPose, ZoomPose } from './types';

/**
 * How much of the movement one drawn frame smears over: one output frame
 * at the 30fps both renderers produce. A full-frame shutter rather than
 * the half-frame a real camera uses, because the thing being blurred is
 * a resample rather than light hitting a sensor, and half of this is
 * barely visible once it is only six samples deep.
 */
const BLUR_SHUTTER_MS = 1000 / 30;

/**
 * How many times the frame is drawn across that step, and the number the
 * export's `tmix` will have to use: differing sample counts between the
 * two renderers would be a parity gap chosen for no reason. The export
 * moves the screen but does not yet smear it, so this is still a
 * contract for it to meet rather than a description of what it does.
 *
 * Six samples spread across `BLUR_SHUTTER_MS` are six frames five
 * intervals apart, so `tmix=frames=6` covers the same window only at
 * 150fps — six consecutive frames at 150 span exactly one 30fps frame.
 * Writing the number down here because it is derived rather than
 * chosen, and a transition block encoded at some other rate would smear
 * by a different amount while looking correct in the graph.
 */
export const MOTION_BLUR_SAMPLES = 6;

/**
 * As far as the smear is ever allowed to run, as a fraction of the
 * frame. It exists only for the pathological corner — a large zoom range
 * raced across a minimum-length clip, where the honest physical answer
 * is a frame that has stopped being a picture. Deliberately above the
 * 0.3 a 4x clip on default transitions produces, so the hardest punch
 * the controls can actually ask for comes through untouched and the
 * ceiling stays the exception rather than a second, quieter curve.
 */
export const MAX_BLUR_SPREAD = 0.35;

/**
 * The smear the screen carries at output-time `ms`, as a fraction of its
 * own current zoom: the relative scale change over the step just taken.
 *
 * Signed, because the step just taken is behind the screen in both
 * directions — positive scaling in (the frames behind it were smaller),
 * negative scaling out. Zero during the hold and zero outside the clip.
 */
export function blurSpreadAt(
  from: ZoomPose,
  clip: ZoomClipPose,
  authored: AuthoredRange,
  ms: number,
): number {
  // Unlike the pose, which clamps to the nearest endpoint, a moment
  // outside the clip is not merely at the end of its curve — there is no
  // clip there and so nothing is moving.
  if (ms < authored.start || ms > authored.end) return 0;
  const phase = transitionPhaseAt(clip, authored, ms);
  if (!phase) return 0;

  // Zoom units per ms, signed the way the screen is travelling: toward
  // the clip's framing on the way in, back toward the scene's on the way
  // out.
  const travel =
    phase.direction === 'in' ? clip.zoom - from.zoom : from.zoom - clip.zoom;
  const velocity =
    (travel / phase.durationMs) * easeInOutCubicVelocity(phase.t);
  // Standing still — at a clip's edges, or on a clip framed at its
  // scene's own zoom. Returned early so a signed zero never reaches a
  // caller comparing against 0.
  if (velocity === 0) return 0;

  // Relative to where the screen actually is: the same absolute step
  // reads as a heavier smear on a frame that is barely zoomed than on
  // one already scaled well past it.
  const { zoom } = screenPoseAt(from, clip, authored, ms);
  const spread = (velocity * BLUR_SHUTTER_MS) / zoom;
  return Math.sign(spread) * Math.min(Math.abs(spread), MAX_BLUR_SPREAD);
}

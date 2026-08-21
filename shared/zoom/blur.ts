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
 * The rate both renderers deliver at: what the preview draws for and
 * what the exporter encodes to. It lives here because the smear is
 * measured against one frame of it — the two halves of the app have to
 * agree on the number or they smear by different amounts, which is the
 * kind of agreement this directory exists to hold.
 */
export const OUTPUT_FPS = 30;

/**
 * How much of the movement one drawn frame smears over: one output
 * frame. A full-frame shutter rather than the half-frame a real camera
 * uses, because the thing being blurred is a resample rather than light
 * hitting a sensor, and half of this is barely visible once it is only
 * six samples deep.
 */
const BLUR_SHUTTER_MS = 1000 / OUTPUT_FPS;

/**
 * How many times the frame is drawn across that step, and the number the
 * export's `tmix` uses: differing sample counts between the two
 * renderers would be a parity gap chosen for no reason.
 *
 * The samples tile the step rather than spanning it end to end — sample
 * `i` sits `i / MOTION_BLUR_SAMPLES` of a shutter back, so the six of
 * them are the six equal slices of `BLUR_SHUTTER_MS` and their mean is
 * that step's box average. That tiling is what the export arrives at by
 * its own means: `tmix=frames=6` over a stream encoded at
 * `OUTPUT_FPS × MOTION_BLUR_SAMPLES` averages the six frames that make
 * up one output frame, which are those same six slices. Spanning the step
 * endpoint to endpoint instead would put the samples a sixth further
 * apart than any whole-numbered frame rate can reproduce, and the two
 * renderers would smear by different amounts while both looked right.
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

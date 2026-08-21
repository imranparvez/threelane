/**
 * Public surface of the shared zoom module.
 *
 * Both halves of the app import from here and nowhere deeper: the
 * renderer for the preview canvas, and the main process for the
 * exporter's block planner. Both now come here for the curve, and a test
 * holds them to it — the export planner's sampled pose stream is
 * asserted against the pose the preview computes at the same moments. A
 * second copy of this arithmetic on either side is a preview that lies
 * about the export, which is the whole reason the directory exists and
 * the reason this is not modelled on the cursor-follow code, whose
 * duplicated constants can only be kept honest by a comment.
 */

export type { AuthoredRange, ZoomClipPose, ZoomPose } from './types';
export { easeInOutCubic, screenPoseAt } from './transition';
export {
  MAX_BLUR_SPREAD,
  MOTION_BLUR_SAMPLES,
  OUTPUT_FPS,
  blurSpreadAt,
} from './blur';
export {
  DEFAULT_ZOOM_TRANSITION_MS,
  MIN_ZOOM_CLIP_DURATION_MS,
  minZoomClipDurationMs,
} from './duration';

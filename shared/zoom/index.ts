/**
 * Public surface of the shared zoom module.
 *
 * Both halves of the app import from here and nowhere deeper: the
 * renderer for the preview canvas today, the main process for the
 * exporter as soon as the export learns to move — the exporter still
 * cuts, and this module is where it will come for the curve when it
 * stops. A second copy of this arithmetic on either side is a preview
 * that lies about the export, which is the whole reason the directory
 * exists and the reason this is not modelled on the cursor-follow code,
 * whose duplicated constants can only be kept honest by a comment.
 */

export type { AuthoredRange, ZoomClipPose, ZoomPose } from './types';
export { easeInOutCubic, screenPoseAt } from './transition';
export { MAX_BLUR_SPREAD, MOTION_BLUR_SAMPLES, blurSpreadAt } from './blur';
export {
  DEFAULT_ZOOM_TRANSITION_MS,
  MIN_ZOOM_CLIP_DURATION_MS,
  minZoomClipDurationMs,
} from './duration';

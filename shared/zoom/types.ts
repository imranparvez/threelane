/**
 * The framing of the screen in one frame: how far in, and how far the
 * view is panned from centre. Offsets are a fraction of the target rect,
 * the same convention the renderer's `SourceTransform` uses — this is
 * that type's moving part, without the `fit` that never animates.
 */
export interface ZoomPose {
  zoom: number;
  offsetX: number;
  offsetY: number;
}

/**
 * What a zoom clip contributes to the maths: the framing it is heading
 * for, and how long the screen takes to get there and back. Neither
 * duration is surfaced as a control — see `ZoomClip` in the renderer's
 * types for why.
 */
export interface ZoomClipPose extends ZoomPose {
  transitionInMs: number;
  transitionOutMs: number;
}

/**
 * The range the transition curve is measured against — always the range
 * the creator drew, never one a trim produced. A truncated clip renders a
 * slice of the curve it would have had rather than a re-fitted one.
 */
export interface AuthoredRange {
  start: number;
  end: number;
}

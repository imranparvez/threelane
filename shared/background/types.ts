/**
 * A rectangle in canvas pixels, in the `w`/`h` spelling the renderer's
 * `roleTargetRect` already uses — the card is that function's output
 * shrunk, and the two have to be interchangeable at every call site.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Intrinsic pixel dimensions. Used for both the canvas and the screen
 * recording, which is not a conflation: the card's shape comes from the
 * footage and its inset comes from the canvas, and both arrive here as
 * nothing more than a width and a height.
 */
export interface Size {
  width: number;
  height: number;
}

/**
 * Where the screen recording is drawn, and how rounded its corners are.
 * `radius` is zero whenever there is no card — with no background, or
 * before the recording's dimensions are known — so a caller draws the
 * same rect either way and only the decoration differs.
 */
export interface CardRect extends Rect {
  radius: number;
}

/**
 * The card's fixed look, resolved for one canvas. Everything here is
 * derived from the canvas min dimension, so re-orienting a project moves
 * the card without restyling it.
 */
export interface CardMetrics {
  paddingPx: number;
  radiusPx: number;
  shadowOffsetYPx: number;
  shadowBlurPx: number;
}

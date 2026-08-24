/**
 * Where the screen recording sits once there is something behind it.
 *
 * The preview canvas and the ffmpeg exporter are both to draw the card,
 * and both are to come here for its rectangle — the preview does today,
 * the exporter when it learns to draw one. Deriving it twice from
 * different inputs is exactly the drift this directory exists to
 * prevent, the same reason `shared/zoom` holds the transition curve.
 */

import type { CardMetrics, CardRect, CardShadow, Rect, Size } from './types';

/**
 * The card's look, as fractions of the canvas min dimension. Nothing here
 * has a control and nothing here is going to get one: this follows the
 * line the motion blur constants already draw, that a derived look with
 * no knob is a look with no way to leave in a wrong state. Radius and
 * shadow in particular have one good answer per canvas size that a
 * dragged slider can only make worse.
 *
 * Min dimension rather than width or height, so the portrait, landscape
 * and square presets — which share a 1080 min dim — render the identical
 * treatment and re-orienting a project moves the card without restyling
 * it.
 */
export const CARD_STYLE = {
  /** Gap between the card and its target rect, on all four sides. */
  paddingRatio: 0.06,
  cornerRadiusRatio: 32 / 1080,
  /** How far the shadow is dropped below the card. No X offset: the
   *  light is overhead, which is what every tool this is measured
   *  against does. */
  shadowOffsetYRatio: 0.01,
  shadowBlurRatio: 0.04,
  /** Split from the opacity because ffmpeg wants the two separately —
   *  the same shape `CAPTION_BOX` uses for the caption backing. */
  shadowColor: '#000000',
  shadowOpacity: 0.3,
} as const;

/** The card's fixed look in pixels, for one canvas. Both renderers call this. */
export function cardMetrics(canvas: Size): CardMetrics {
  const minDim = Math.min(canvas.width, canvas.height);
  return {
    paddingPx: minDim * CARD_STYLE.paddingRatio,
    radiusPx: minDim * CARD_STYLE.cornerRadiusRatio,
    shadowOffsetYPx: minDim * CARD_STYLE.shadowOffsetYRatio,
    shadowBlurPx: minDim * CARD_STYLE.shadowBlurRatio,
  };
}

/**
 * The card's drop shadow in pixels, for one canvas — the offset, blur and
 * colour the renderer is to cast beneath the card. Everything here scales
 * with the canvas min dimension (see `CARD_STYLE`), so the portrait,
 * landscape and square presets get the identical shadow and re-orienting a
 * project moves the card without restyling the depth under it.
 */
export function cardShadow(canvas: Size): CardShadow {
  const { shadowOffsetYPx, shadowBlurPx } = cardMetrics(canvas);
  return {
    color: CARD_STYLE.shadowColor,
    opacity: CARD_STYLE.shadowOpacity,
    blurPx: shadowBlurPx,
    offsetYPx: shadowOffsetYPx,
  };
}

/**
 * The rect the screen recording is drawn into.
 *
 * `target` is the rect the screen role occupies in the current layout —
 * the full canvas for `screen-only` and `screen-with-bubble`, the
 * appropriate half for `split-horizontal`. `source` is the recording's
 * intrinsic pixel dimensions.
 *
 * With no background this is the identity on `target`, at zero radius,
 * which is how "None" stays one code path rather than a branch at every
 * caller. With one, the target is inset by the padding and the source's
 * aspect ratio is fitted inside that and centred, so the card hugs the
 * footage and nothing letterboxes inside it — a landscape recording on a
 * portrait canvas becomes a wide card floating in the middle.
 *
 * Everything downstream keeps working by being handed this instead of the
 * canvas: `computeDrawRect` pans and zooms within it, drag-on-preview
 * converts pixel deltas against it, and the cursor projects into it. That
 * property holds only because the card is a plain rect that does not
 * move — see the spec's note on why a card that grows on zoom would cost
 * it.
 */
export function screenCardRect(
  target: Rect,
  source: Size,
  canvas: Size,
  hasBackground: boolean,
): CardRect {
  // Every degradation lands here: no background, a recording whose
  // metadata has not loaded yet, and a target with no room to inset. All
  // three are "draw the screen where the layout put it", which is a
  // picture rather than a NaN rect.
  const edgeToEdge: CardRect = { ...target, radius: 0 };
  if (!hasBackground) return edgeToEdge;
  if (source.width <= 0 || source.height <= 0) return edgeToEdge;

  const { paddingPx, radiusPx } = cardMetrics(canvas);
  const innerW = target.w - paddingPx * 2;
  const innerH = target.h - paddingPx * 2;
  if (innerW <= 0 || innerH <= 0) return edgeToEdge;

  const scale = Math.min(innerW / source.width, innerH / source.height);
  const w = source.width * scale;
  const h = source.height * scale;
  return {
    // The inset rect is concentric with the target, so centring in one
    // centres in the other.
    x: target.x + (target.w - w) / 2,
    y: target.y + (target.h - h) / 2,
    w,
    h,
    // Clamped so an extreme source aspect rounds to a stadium rather
    // than turning the corners inside out.
    radius: Math.min(radiusPx, w / 2, h / 2),
  };
}

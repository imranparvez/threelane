import { describe, expect, it } from 'vitest';
import { CARD_STYLE, cardMetrics, cardShadow, screenCardRect } from './card';

const PORTRAIT = { width: 1080, height: 1920 };
const LANDSCAPE = { width: 1920, height: 1080 };
const SQUARE = { width: 1080, height: 1080 };

/** The whole canvas — what `screen-only` hands the card. */
const fullCanvas = (canvas: { width: number; height: number }) => ({
  x: 0,
  y: 0,
  w: canvas.width,
  h: canvas.height,
});

const LANDSCAPE_SOURCE = { width: 1920, height: 1080 };

describe('screenCardRect with no background', () => {
  it('leaves the screen edge to edge, exactly as it is today', () => {
    expect(
      screenCardRect(fullCanvas(PORTRAIT), LANDSCAPE_SOURCE, PORTRAIT, false),
    ).toEqual({ x: 0, y: 0, w: 1080, h: 1920, radius: 0 });
  });

  it('leaves a half of a split untouched too', () => {
    const half = { x: 0, y: 0, w: 1080, h: 960 };
    expect(screenCardRect(half, LANDSCAPE_SOURCE, PORTRAIT, false)).toEqual({
      ...half,
      radius: 0,
    });
  });
});

describe('screenCardRect with a background', () => {
  it('turns a landscape recording on a portrait canvas into a wide card', () => {
    const card = screenCardRect(
      fullCanvas(PORTRAIT),
      LANDSCAPE_SOURCE,
      PORTRAIT,
      true,
    );
    const { paddingPx } = cardMetrics(PORTRAIT);

    expect(card.w).toBeGreaterThan(card.h);
    // The footage's own shape, so nothing letterboxes inside the card.
    expect(card.w / card.h).toBeCloseTo(1920 / 1080, 6);
    // Centred: the gap left equals the gap right, ditto top and bottom.
    expect(card.x).toBeCloseTo(PORTRAIT.width - (card.x + card.w), 6);
    expect(card.y).toBeCloseTo(PORTRAIT.height - (card.y + card.h), 6);
    // The padding is honoured on all four sides — met exactly on the two
    // sides the fit is limited by, cleared on the other two.
    expect(card.x).toBeCloseTo(paddingPx, 6);
    expect(PORTRAIT.width - (card.x + card.w)).toBeCloseTo(paddingPx, 6);
    expect(card.y).toBeGreaterThanOrEqual(paddingPx);
    expect(PORTRAIT.height - (card.y + card.h)).toBeGreaterThanOrEqual(paddingPx);
  });

  it('gives a source matching the target its shape back, inset by the padding', () => {
    // A square target is the case where insetting by an equal padding on
    // all four sides preserves the target's aspect, so a source of that
    // aspect fills the inset rect exactly rather than fitting inside it.
    const { paddingPx } = cardMetrics(SQUARE);
    const card = screenCardRect(
      fullCanvas(SQUARE),
      { width: 1440, height: 1440 },
      SQUARE,
      true,
    );

    expect(card.x).toBeCloseTo(paddingPx, 6);
    expect(card.y).toBeCloseTo(paddingPx, 6);
    expect(card.w).toBeCloseTo(SQUARE.width - paddingPx * 2, 6);
    expect(card.h).toBeCloseTo(SQUARE.height - paddingPx * 2, 6);
  });

  it('fills the padded area exactly when the footage is that shape', () => {
    const { paddingPx } = cardMetrics(LANDSCAPE);
    const innerW = LANDSCAPE.width - paddingPx * 2;
    const innerH = LANDSCAPE.height - paddingPx * 2;
    const card = screenCardRect(
      fullCanvas(LANDSCAPE),
      { width: innerW * 10, height: innerH * 10 },
      LANDSCAPE,
      true,
    );

    expect(card.x).toBeCloseTo(paddingPx, 6);
    expect(card.y).toBeCloseTo(paddingPx, 6);
    expect(card.w).toBeCloseTo(innerW, 6);
    expect(card.h).toBeCloseTo(innerH, 6);
  });

  it('rounds the corners at the canvas radius, clamped so a thin card cannot invert', () => {
    const { radiusPx } = cardMetrics(PORTRAIT);
    expect(
      screenCardRect(fullCanvas(PORTRAIT), LANDSCAPE_SOURCE, PORTRAIT, true)
        .radius,
    ).toBeCloseTo(radiusPx, 6);

    // A letterbox-shaped recording makes a card shorter than two radii.
    const sliver = screenCardRect(
      fullCanvas(PORTRAIT),
      { width: 4000, height: 50 },
      PORTRAIT,
      true,
    );
    expect(sliver.radius).toBeCloseTo(sliver.h / 2, 6);
  });

  it('degrades to the target rect while the recording has no dimensions yet', () => {
    const target = fullCanvas(PORTRAIT);
    const card = screenCardRect(target, { width: 0, height: 0 }, PORTRAIT, true);

    expect(card).toEqual({ ...target, radius: 0 });
    expect(Number.isNaN(card.x + card.y + card.w + card.h)).toBe(false);
  });

  it('degrades to the target rect when there is no room for the padding', () => {
    // Nothing draws a screen into a rect this small, but the role a
    // layout has no screen in reports a zero rect and it must not come
    // back inside out.
    const empty = { x: 0, y: 0, w: 0, h: 0 };
    expect(screenCardRect(empty, LANDSCAPE_SOURCE, PORTRAIT, true)).toEqual({
      ...empty,
      radius: 0,
    });
  });
});

describe('cardMetrics', () => {
  it('reads the same on every orientation preset, so re-orienting does not restyle', () => {
    expect(cardMetrics(PORTRAIT)).toEqual(cardMetrics(LANDSCAPE));
    expect(cardMetrics(PORTRAIT)).toEqual(cardMetrics(SQUARE));
  });

  it('resolves the documented pixels on a 1080-wide canvas', () => {
    const m = cardMetrics(PORTRAIT);
    expect(Math.round(m.paddingPx)).toBe(65);
    expect(Math.round(m.radiusPx)).toBe(17);
    expect(Math.round(m.shadowOffsetYPx)).toBe(11);
    expect(Math.round(m.shadowBlurPx)).toBe(43);
    expect(CARD_STYLE.shadowOpacity).toBe(0.3);
  });

  it('scales every constant with the canvas min dimension', () => {
    const small = cardMetrics({ width: 1080, height: 1920 });
    const big = cardMetrics({ width: 2160, height: 3840 });

    expect(big.paddingPx).toBeCloseTo(small.paddingPx * 2, 6);
    expect(big.radiusPx).toBeCloseTo(small.radiusPx * 2, 6);
    expect(big.shadowOffsetYPx).toBeCloseTo(small.shadowOffsetYPx * 2, 6);
    expect(big.shadowBlurPx).toBeCloseTo(small.shadowBlurPx * 2, 6);
  });
});

describe('cardShadow', () => {
  it('is the same on every orientation preset, so re-orienting does not restyle', () => {
    expect(cardShadow(PORTRAIT)).toEqual(cardShadow(LANDSCAPE));
    expect(cardShadow(PORTRAIT)).toEqual(cardShadow(SQUARE));
  });

  it('resolves the documented pixels and colour on a 1080 canvas', () => {
    const s = cardShadow(PORTRAIT);
    expect(Math.round(s.offsetYPx)).toBe(11);
    expect(Math.round(s.blurPx)).toBe(43);
    expect(s.color).toBe(CARD_STYLE.shadowColor);
    expect(s.opacity).toBe(CARD_STYLE.shadowOpacity);
  });

  it('scales offset and blur with the canvas min dimension', () => {
    const small = cardShadow({ width: 1080, height: 1920 });
    const big = cardShadow({ width: 2160, height: 3840 });

    expect(big.offsetYPx).toBeCloseTo(small.offsetYPx * 2, 6);
    expect(big.blurPx).toBeCloseTo(small.blurPx * 2, 6);
    // Colour and opacity are not canvas-relative.
    expect(big.color).toBe(small.color);
    expect(big.opacity).toBe(small.opacity);
  });
});

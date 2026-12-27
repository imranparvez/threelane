import { describe, expect, it } from 'vitest';
import { placeCallout } from './placement';

const viewport = { width: 1000, height: 800 };
const callout = { width: 320, height: 160 };

describe('placeCallout', () => {
  it('sits just below the anchor when there is room', () => {
    const p = placeCallout(
      { top: 100, left: 200, width: 240, height: 120 },
      callout,
      viewport,
    );
    expect(p.side).toBe('bottom');
    expect(p.top).toBe(100 + 120 + 12);
    expect(p.left).toBe(200);
  });

  it('flips above the anchor when there is no room below', () => {
    const p = placeCallout(
      { top: 700, left: 200, width: 240, height: 120 },
      callout,
      viewport,
    );
    expect(p.side).toBe('top');
    expect(p.top).toBe(700 - 12 - 160);
  });

  it('never pushes the top above the margin when it fits neither below nor above', () => {
    // A tall card in a short window: no room below, and flipping above would
    // put the callout at a negative top. It must clamp to the margin instead.
    const p = placeCallout(
      { top: 10, left: 200, width: 240, height: 600 },
      callout,
      { width: 1000, height: 640 },
    );
    expect(p.side).toBe('top');
    expect(p.top).toBe(8);
  });

  it('pins to the top margin when the callout is taller than the viewport', () => {
    const p = placeCallout(
      { top: 100, left: 200, width: 240, height: 100 },
      { width: 320, height: 300 },
      { width: 1000, height: 200 },
    );
    expect(p.top).toBe(8);
  });

  it('clamps the left edge inside the viewport', () => {
    const nearRight = placeCallout(
      { top: 100, left: 950, width: 40, height: 40 },
      callout,
      viewport,
    );
    // 1000 - 320 - 8 = 672 is the furthest left the callout may start.
    expect(nearRight.left).toBe(672);

    const offLeft = placeCallout(
      { top: 100, left: -50, width: 40, height: 40 },
      callout,
      viewport,
    );
    expect(offLeft.left).toBe(8);
  });
});

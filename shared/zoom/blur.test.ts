import { describe, expect, it } from 'vitest';
import { blurSpreadAt, MAX_BLUR_SPREAD } from './blur';
import type { ZoomClipPose, ZoomPose } from './types';

/** A scene framed straight on, no zoom, no pan. */
const SCENE: ZoomPose = { zoom: 1, offsetX: 0, offsetY: 0 };

/** A 2x clip with the default 400ms transitions, in a 2s range. */
const CLIP: ZoomClipPose = {
  zoom: 2,
  offsetX: 0.2,
  offsetY: -0.1,
  transitionInMs: 400,
  transitionOutMs: 400,
};

const RANGE = { start: 1000, end: 3000 };

describe('blurSpreadAt', () => {
  it('leaves a held zoom a sharp frame', () => {
    // 1400-2600 is the hold: the screen has arrived and is not moving,
    // so there is nothing to smear and the creator gets a readable frame.
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 1400)).toBe(0);
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 2000)).toBe(0);
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 2600)).toBe(0);
  });

  it('smears a default punch-in by a sixth of the frame at its fastest', () => {
    // Worked from the curve rather than from the code: the standard
    // ease-in-out cubic moves at 3x its average speed at its midpoint,
    // so a 1x -> 2x scale over 400ms covers 1 * 3/400 zoom per ms. Over
    // one 30fps frame that is a quarter of a zoom level, against a
    // screen sitting at 1.5x — a sixth of the frame.
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 1200)).toBeCloseTo(1 / 6, 10);
  });

  it('caps a big zoom crammed into the shortest clip the editor allows', () => {
    // 400ms is the floor a clip can be dragged to, and a clip that short
    // gets 200ms transitions. Racing 1x -> 4x through one of them is a
    // sixth of a second of movement the honest physical answer renders
    // unwatchable, so the ceiling takes over.
    const pathological: ZoomClipPose = {
      ...CLIP,
      zoom: 4,
      transitionInMs: 200,
      transitionOutMs: 200,
    };
    const range = { start: 0, end: 400 };
    expect(blurSpreadAt(SCENE, pathological, range, 100)).toBe(MAX_BLUR_SPREAD);
    expect(blurSpreadAt(SCENE, pathological, range, 300)).toBe(-MAX_BLUR_SPREAD);
  });

  it('leaves the strongest move the editor can actually ask for alone', () => {
    // The ceiling is for the pathological corner only. A 4x clip on the
    // default transitions is the hardest punch the controls can produce
    // and it must still come through as its own physical answer.
    const hardest: ZoomClipPose = { ...CLIP, zoom: 4 };
    const spread = blurSpreadAt(SCENE, hardest, RANGE, 1200);
    expect(spread).toBeLessThan(MAX_BLUR_SPREAD);
    expect(spread).toBeCloseTo(0.3, 10);
  });

  it('is strongest at the middle of each transition, where the screen is fastest', () => {
    // Swept rather than spot-checked: the claim is that the midpoint is
    // the maximum, which a pair of samples either side cannot make.
    for (const [first, last] of [
      [1000, 1400],
      [2600, 3000],
    ]) {
      const at = (ms: number) =>
        Math.abs(blurSpreadAt(SCENE, CLIP, RANGE, ms));
      const middle = at((first + last) / 2);
      for (let ms = first; ms <= last; ms += 5) {
        expect(at(ms)).toBeLessThanOrEqual(middle);
      }
      expect(middle).toBeGreaterThan(0);
    }
  });

  it('smears the other way on the way out', () => {
    // Scaling out, the frames behind the screen were larger than it is,
    // so the smear runs the opposite way from the punch-in's.
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 2800)).toBeCloseTo(-1 / 6, 10);
  });

  it('fades to nothing at a clip’s own edges', () => {
    // The curve is standing still at both ends of a transition, so the
    // frame the creator sees the instant a clip opens or closes is
    // sharp — the smear grows into the movement rather than snapping on.
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 1000)).toBe(0);
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 3000)).toBe(0);
  });

  it('leaves the frame alone outside the clip entirely', () => {
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 500)).toBe(0);
    expect(blurSpreadAt(SCENE, CLIP, RANGE, 3500)).toBe(0);
  });

  it('never smears a clip that was asked to cut', () => {
    // A zero-length transition is the instant cut, and an instant cut
    // has no movement to blur however abrupt it looks.
    const cut: ZoomClipPose = { ...CLIP, transitionInMs: 0, transitionOutMs: 0 };
    expect(blurSpreadAt(SCENE, cut, RANGE, 1000)).toBe(0);
    expect(blurSpreadAt(SCENE, cut, RANGE, 2000)).toBe(0);
    expect(blurSpreadAt(SCENE, cut, RANGE, 3000)).toBe(0);
  });
});

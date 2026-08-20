import { describe, expect, it } from 'vitest';
import { easeInOutCubic, screenPoseAt } from './transition';
import type { ZoomClipPose, ZoomPose } from './types';

describe('easeInOutCubic', () => {
  it('starts where the movement starts and ends where it ends', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
  });

  it('is halfway there at the halfway point', () => {
    expect(easeInOutCubic(0.5)).toBe(0.5);
  });

  it('crawls out of the start and coasts into the end', () => {
    // The quarter marks of the standard curve: a quarter of the way
    // through the transition only 6.25% of the movement has happened,
    // and the last quarter covers the same 6.25%.
    expect(easeInOutCubic(0.25)).toBeCloseTo(0.0625, 10);
    expect(easeInOutCubic(0.75)).toBeCloseTo(0.9375, 10);
  });
});

/** A scene framed straight on, no zoom, no pan. */
const SCENE: ZoomPose = { zoom: 1, offsetX: 0, offsetY: 0 };

/** A 2× clip pushed up and to the left, 400ms in and out of a 2s range. */
const CLIP: ZoomClipPose = {
  zoom: 2,
  offsetX: 0.2,
  offsetY: -0.1,
  transitionInMs: 400,
  transitionOutMs: 400,
};

const RANGE = { start: 1000, end: 3000 };

describe('screenPoseAt', () => {
  it('starts a clip at the scene’s framing rather than at the clip’s', () => {
    expect(screenPoseAt(SCENE, CLIP, RANGE, 1000)).toEqual(SCENE);
  });

  it('is halfway into the clip’s framing at the middle of the transition', () => {
    // 200ms into a 400ms scale-in: half the curve, so half the zoom
    // range and half the pan.
    expect(screenPoseAt(SCENE, CLIP, RANGE, 1200)).toEqual({
      zoom: 1.5,
      offsetX: 0.1,
      offsetY: -0.05,
    });
  });

  it('holds at the clip’s own framing between the two transitions', () => {
    const held = { zoom: 2, offsetX: 0.2, offsetY: -0.1 };
    expect(screenPoseAt(SCENE, CLIP, RANGE, 1400)).toEqual(held);
    expect(screenPoseAt(SCENE, CLIP, RANGE, 2000)).toEqual(held);
    expect(screenPoseAt(SCENE, CLIP, RANGE, 2600)).toEqual(held);
  });

  it('is halfway back to the scene at the middle of the scale-out', () => {
    // 200ms into the 400ms scale-out, which starts 400ms before the end.
    expect(screenPoseAt(SCENE, CLIP, RANGE, 2800)).toEqual({
      zoom: 1.5,
      offsetX: 0.1,
      offsetY: -0.05,
    });
  });

  it('lands back on the scene’s framing at the end of the clip', () => {
    expect(screenPoseAt(SCENE, CLIP, RANGE, 3000)).toEqual(SCENE);
  });

  it('pans a clip framed away from its scene in step with the scaling', () => {
    // A scene already zoomed and panned one way, a clip headed the
    // other: if pan lagged zoom by even a frame the creator would see
    // the picture slide sideways before it started scaling.
    const scene: ZoomPose = { zoom: 1.2, offsetX: -0.3, offsetY: 0.05 };
    const clip: ZoomClipPose = { ...CLIP, offsetX: 0.25, offsetY: -0.15 };
    for (const ms of [1040, 1200, 1360, 2680, 2960]) {
      const pose = screenPoseAt(scene, clip, RANGE, ms);
      const zoomProgress = (pose.zoom - scene.zoom) / (clip.zoom - scene.zoom);
      const panXProgress =
        (pose.offsetX - scene.offsetX) / (clip.offsetX - scene.offsetX);
      const panYProgress =
        (pose.offsetY - scene.offsetY) / (clip.offsetY - scene.offsetY);
      expect(panXProgress).toBeCloseTo(zoomProgress, 10);
      expect(panYProgress).toBeCloseTo(zoomProgress, 10);
    }
  });

  it('never leaves the screen uncropped at the start of a transition', () => {
    // The failure this rules out: snapping to the clip's offsets at 1x
    // and scaling in from there, which shows one off-centre unzoomed
    // frame on any clip whose framing differs from its scene's.
    const scene: ZoomPose = { zoom: 1.2, offsetX: -0.3, offsetY: 0.05 };
    const clip: ZoomClipPose = { ...CLIP, offsetX: 0.25, offsetY: -0.15 };
    expect(screenPoseAt(scene, clip, RANGE, 1000)).toEqual(scene);
    expect(screenPoseAt(scene, clip, RANGE, 3000)).toEqual(scene);
  });
});

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ZOOM_TRANSITION_MS,
  MIN_ZOOM_CLIP_DURATION_MS,
  minZoomClipDurationMs,
} from './duration';

describe('minZoomClipDurationMs', () => {
  it('keeps a freshly added clip long enough for both its transitions', () => {
    expect(
      minZoomClipDurationMs({
        transitionInMs: DEFAULT_ZOOM_TRANSITION_MS,
        transitionOutMs: DEFAULT_ZOOM_TRANSITION_MS,
      }),
    ).toBe(800);
  });

  it('never lets a clip shrink below the floor, however short its transitions', () => {
    expect(
      minZoomClipDurationMs({ transitionInMs: 0, transitionOutMs: 0 }),
    ).toBe(MIN_ZOOM_CLIP_DURATION_MS);
  });

  it('grows with the transitions when they need more room than the floor', () => {
    expect(
      minZoomClipDurationMs({ transitionInMs: 600, transitionOutMs: 300 }),
    ).toBe(900);
  });
});

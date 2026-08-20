import { describe, expect, it } from 'vitest';
import { minDragDurationMs } from './useClipDrag';
import { DEFAULT_ZOOM_TRANSITION_MS, MIN_ZOOM_CLIP_DURATION_MS } from '@shared/zoom';

/**
 * The gesture itself needs a mouse and a ruler element, neither of which
 * this run has. What is worth pinning without them is the floor the drag
 * stops at — the number that decides whether a creator can drag a clip
 * shorter than the movement inside it.
 */
describe('minDragDurationMs', () => {
  it('stops a zoom clip’s resize where its transitions no longer fit', () => {
    expect(
      minDragDurationMs({
        id: 'zc_1',
        start: 0,
        end: 2000,
        transitionInMs: 600,
        transitionOutMs: 300,
      }),
    ).toBe(900);
  });

  it('takes the same floor clip creation takes', () => {
    expect(
      minDragDurationMs({
        id: 'zc_1',
        start: 0,
        end: 2000,
        transitionInMs: DEFAULT_ZOOM_TRANSITION_MS,
        transitionOutMs: DEFAULT_ZOOM_TRANSITION_MS,
      }),
    ).toBe(2 * DEFAULT_ZOOM_TRANSITION_MS);
    expect(
      minDragDurationMs({
        id: 'zc_1',
        start: 0,
        end: 2000,
        transitionInMs: 0,
        transitionOutMs: 0,
      }),
    ).toBe(MIN_ZOOM_CLIP_DURATION_MS);
  });

  it('leaves a trim clip, which has no transitions, on the flat floor', () => {
    expect(minDragDurationMs({ id: 'tc_1', start: 0, end: 2000 })).toBe(100);
  });
});

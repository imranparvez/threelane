import { describe, expect, it } from 'vitest';
import { newZoomClipShape } from './zoomClipRange';
import { DEFAULT_ZOOM_TRANSITION_MS, minZoomClipDurationMs } from '@shared/zoom';

const FLOOR = minZoomClipDurationMs({
  transitionInMs: DEFAULT_ZOOM_TRANSITION_MS,
  transitionOutMs: DEFAULT_ZOOM_TRANSITION_MS,
});

const SCENE = { start: 1000, end: 21000 };

describe('newZoomClipShape', () => {
  it('gives a clip the creator drew the transitions it drew room for', () => {
    expect(newZoomClipShape(SCENE, 4000, 6000)).toEqual({
      start: 4000,
      end: 6000,
      transitionInMs: DEFAULT_ZOOM_TRANSITION_MS,
      transitionOutMs: DEFAULT_ZOOM_TRANSITION_MS,
    });
  });

  it('widens a clip drawn too short to hold its own transitions', () => {
    const shape = newZoomClipShape(SCENE, 4000, 4200);
    expect(shape.end - shape.start).toBe(FLOOR);
    expect(shape.start).toBe(4000);
  });

  it('slides a clip drawn against the end of a scene back inside it', () => {
    const shape = newZoomClipShape(SCENE, 20800, 21000);
    expect(shape.end).toBe(SCENE.end);
    expect(shape.end - shape.start).toBe(FLOOR);
  });

  it('shortens both transitions in a scene too short to hold a full pair', () => {
    // The way-in guard has to hold here too: whatever comes out, the
    // movement fits inside the clip. Otherwise the screen teleports
    // mid-clip — the very glitch the transitions exist to remove.
    const tiny = { start: 0, end: 600 };
    const shape = newZoomClipShape(tiny, 0, 600);
    expect(shape.start).toBe(0);
    expect(shape.end).toBe(600);
    expect(shape.transitionInMs + shape.transitionOutMs).toBeLessThanOrEqual(
      shape.end - shape.start,
    );
    expect(shape.transitionInMs).toBe(shape.transitionOutMs);
  });
});

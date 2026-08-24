import { describe, expect, it } from 'vitest';
import { initialScreenTransform } from './EditorView';
import type { EditorTrack } from './types';

/**
 * When no background is selected the screen must fill the canvas (cover),
 * in every orientation — otherwise square/landscape canvases letterbox the
 * screen against a black frame. Portrait already did this; the bug is that
 * square/landscape were seeded with `contain`.
 */
describe('initialScreenTransform fills the frame with no background', () => {
  const screen: EditorTrack = {
    id: 'screen',
    kind: 'screen',
    url: '',
    mimeType: '',
    startedAtMs: 0,
    durationMs: 0,
    hasVideo: true,
    hasAudio: true,
  };

  it('covers a portrait canvas', () => {
    expect(initialScreenTransform({ width: 1080, height: 1920 }, screen).fit).toBe('cover');
  });

  it('covers a square canvas', () => {
    expect(initialScreenTransform({ width: 1080, height: 1080 }, screen).fit).toBe('cover');
  });

  it('covers a landscape canvas', () => {
    expect(initialScreenTransform({ width: 1920, height: 1080 }, screen).fit).toBe('cover');
  });
});

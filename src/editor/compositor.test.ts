import { describe, expect, it } from 'vitest';
import { roleTargetRect, screenCard } from './compositor';
import { CANVAS_PRESETS, type Layout, type Orientation } from './types';

/**
 * The seam where the layout's geometry meets the card's. `screenCard`
 * only ever shrinks the rect the layout gave it, and these hold it to
 * that on every layout that draws a screen — a card outside its slot
 * would overlap the webcam half of a split.
 */

const SCREEN_LAYOUTS: Layout[] = [
  'screen-only',
  'split-horizontal',
  'screen-with-bubble',
];
const ORIENTATIONS: Orientation[] = ['portrait', 'landscape', 'square'];
/** A landscape recording — the shape a card has to shrink the most for. */
const SOURCE = { width: 1920, height: 1080 };

describe('screenCard', () => {
  it('leaves every layout exactly as it draws today when there is no background', () => {
    for (const orientation of ORIENTATIONS) {
      const canvas = CANVAS_PRESETS[orientation];
      for (const layout of SCREEN_LAYOUTS) {
        expect(screenCard(layout, canvas, SOURCE, false)).toEqual({
          ...roleTargetRect('screen', layout, canvas),
          radius: 0,
        });
      }
    }
  });

  it('keeps the card inside the rect the layout gave it', () => {
    for (const orientation of ORIENTATIONS) {
      const canvas = CANVAS_PRESETS[orientation];
      for (const layout of SCREEN_LAYOUTS) {
        const slot = roleTargetRect('screen', layout, canvas);
        const card = screenCard(layout, canvas, SOURCE, true);
        const where = `${layout} on ${orientation}`;

        expect(card.x, where).toBeGreaterThanOrEqual(slot.x);
        expect(card.y, where).toBeGreaterThanOrEqual(slot.y);
        expect(card.x + card.w, where).toBeLessThanOrEqual(slot.x + slot.w);
        expect(card.y + card.h, where).toBeLessThanOrEqual(slot.y + slot.h);
      }
    }
  });

  it("keeps a split's card in its own half, whichever way the canvas turns", () => {
    const portrait = screenCard(
      'split-horizontal',
      CANVAS_PRESETS.portrait,
      SOURCE,
      true,
    );
    // Portrait splits top/bottom: the card clears the seam at mid-height.
    expect(portrait.y + portrait.h).toBeLessThanOrEqual(
      CANVAS_PRESETS.portrait.height / 2,
    );

    const landscape = screenCard(
      'split-horizontal',
      CANVAS_PRESETS.landscape,
      SOURCE,
      true,
    );
    // Landscape splits left/right.
    expect(landscape.x + landscape.w).toBeLessThanOrEqual(
      CANVAS_PRESETS.landscape.width / 2,
    );
  });
});

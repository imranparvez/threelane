import { describe, expect, it } from 'vitest';
import { backgroundCoverRect, roleTargetRect, screenCard } from './compositor';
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

/**
 * The wallpaper's crop. One file has to cover-crop cleanly to all three
 * canvas presets — that is the rule `assets/backgrounds/README.md` asks
 * every image to obey — so this is the arithmetic that spends it.
 */
describe('backgroundCoverRect', () => {
  /** The floor the README sets, and the shape the shipped set is at. */
  const WALLPAPER = { width: 1920, height: 1920 };

  /** Every image below has dimensions; the undecoded case is its own test. */
  const cropOf = (image: { width: number; height: number }, canvas: typeof WALLPAPER) => {
    const rect = backgroundCoverRect(image, canvas);
    if (!rect) throw new Error(`no crop for ${image.width}x${image.height}`);
    return rect;
  };

  it('fills a portrait canvas by cropping the sides, centred', () => {
    const crop = cropOf(WALLPAPER, CANVAS_PRESETS.portrait);

    // 9:16 out of a square: the full height is used and the width is
    // trimmed evenly from both edges.
    expect(crop.sh).toBeCloseTo(1920, 6);
    expect(crop.sw).toBeCloseTo(1920 * (1080 / 1920), 6);
    expect(crop.sy).toBeCloseTo(0, 6);
    expect(crop.sx).toBeCloseTo((1920 - crop.sw) / 2, 6);
  });

  it('fills a landscape canvas by cropping top and bottom, centred', () => {
    const crop = cropOf(WALLPAPER, CANVAS_PRESETS.landscape);

    expect(crop.sw).toBeCloseTo(1920, 6);
    expect(crop.sh).toBeCloseTo(1920 * (1080 / 1920), 6);
    expect(crop.sx).toBeCloseTo(0, 6);
    expect(crop.sy).toBeCloseTo((1920 - crop.sh) / 2, 6);
  });

  it('spends a square image whole on a square canvas', () => {
    expect(backgroundCoverRect(WALLPAPER, CANVAS_PRESETS.square)).toEqual({
      sx: 0,
      sy: 0,
      sw: 1920,
      sh: 1920,
    });
  });

  it('never samples outside the image, whatever shape it is', () => {
    const shapes = [
      { width: 4000, height: 1000 },
      { width: 1000, height: 4000 },
      { width: 1920, height: 1920 },
    ];
    for (const orientation of ORIENTATIONS) {
      const canvas = CANVAS_PRESETS[orientation];
      for (const image of shapes) {
        const crop = cropOf(image, canvas);
        const where = `${image.width}x${image.height} on ${orientation}`;

        expect(crop.sx, where).toBeGreaterThanOrEqual(0);
        expect(crop.sy, where).toBeGreaterThanOrEqual(0);
        expect(crop.sx + crop.sw, where).toBeLessThanOrEqual(image.width + 1e-6);
        expect(crop.sy + crop.sh, where).toBeLessThanOrEqual(image.height + 1e-6);
        // Cover, so the crop is the canvas's shape and the image is
        // scaled to it rather than letterboxed inside it.
        expect(crop.sw / crop.sh, where).toBeCloseTo(canvas.width / canvas.height, 6);
      }
    }
  });

  it('reports nothing to draw while the image has no dimensions yet', () => {
    // A decode that has not landed. The ground stays black for a frame
    // rather than throwing a NaN rect at the canvas.
    expect(backgroundCoverRect({ width: 0, height: 0 }, CANVAS_PRESETS.portrait)).toBeNull();
  });
});

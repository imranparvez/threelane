import { describe, expect, it } from 'vitest';
import { screenCard } from './compositor';
import { sceneCardRect } from '../../electron/editor/export';

/**
 * The parity assertion that makes `@shared/background` structural for the
 * card rather than aspirational: the rect the export planner computes for
 * a scene must match, within an epsilon, the rect the preview computes for
 * the same scene and source — the same model as the zoom-transition parity
 * test, and for the same reason. Both sides call `screenCardRect`; the only
 * thing that can drift is the screen's slot rect, which each computes for
 * itself, so this pins the two copies together.
 *
 * This lives in `src/` rather than beside the exporter because it compares
 * the export's `sceneCardRect` against the preview's `screenCard`, and the
 * preview pulls in DOM types the electron typecheck doesn't carry.
 */
describe('the export and the preview agree about the card rect', () => {
  const SOURCE = { width: 2560, height: 1440 };
  const CANVASES = {
    portrait: { width: 1080, height: 1920 } as const,
    landscape: { width: 1920, height: 1080 } as const,
    square: { width: 1080, height: 1080 } as const,
  };

  /** Every scene/layout the card ever draws in. */
  const SCREEN_LAYOUTS = ['screen-only', 'split-horizontal', 'screen-with-bubble'] as const;

  for (const orientation of Object.keys(CANVASES) as (keyof typeof CANVASES)[]) {
    const canvas = CANVASES[orientation];
    const fullCanvas = { ...canvas, orientation };
    for (const layout of SCREEN_LAYOUTS) {
      for (const hasBackground of [false, true]) {
        it(`rect for ${layout} / ${orientation} / background=${hasBackground}`, () => {
          const exported = sceneCardRect(
            layout,
            canvas,
            SOURCE,
            hasBackground,
            orientation,
          );
          const previewed = screenCard(layout, fullCanvas, SOURCE, hasBackground);
          // Both sides feed the identical `screenCardRect`; the only
          // freedom either has is its slot rect, which is exactly what a
          // slot-rect typo would break. `toBeCloseTo` is the epsilon the
          // ticket asks for — here it also happens to be exact.
          expect(exported.x).toBeCloseTo(previewed.x, 6);
          expect(exported.y).toBeCloseTo(previewed.y, 6);
          expect(exported.w).toBeCloseTo(previewed.w, 6);
          expect(exported.h).toBeCloseTo(previewed.h, 6);
          expect(exported.radius).toBeCloseTo(previewed.radius, 6);
        });
      }
    }
  }

  it('falls back to edge-to-edge when the source has not loaded', () => {
    // Zero dimensions are what the renderer reports before metadata
    // arrives. Both sides must then draw the screen where the layout put
    // it — the picture, not a NaN rect — so the export never guesses.
    const exported = sceneCardRect(
      'screen-only',
      CANVASES.portrait,
      { width: 0, height: 0 },
      true,
      'portrait',
    );
    expect(exported).toEqual({ x: 0, y: 0, w: 1080, h: 1920, radius: 0 });
  });
});

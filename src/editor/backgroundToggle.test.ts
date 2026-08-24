import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * Regression guard for the stale-closure bug where clicking an empty
 * background ("None") left the screen framed as an inset card over black
 * instead of filling the canvas. The cause was that the rAF draw loop's
 * effect (in Preview.tsx) keyed on `project.canvas` etc. but NOT
 * `project.background`, so toggling the background kept a stale `project`
 * closure and `hasCard` never flipped to false. Changing the canvas size
 * re-ran the effect — which is why that "fixed" it.
 *
 * No jsdom in this repo's test setup, so we assert the wiring directly:
 * the draw-loop dependency array must include `project.background`. This
 * goes red on the original code and green after the fix.
 */
it('the preview draw loop re-runs when the background toggles', () => {
  const src = readFileSync(
    new URL('./Preview.tsx', import.meta.url),
    'utf8',
  );

  // The draw-loop effect's dependency array ends with `playing,`. Assert
  // `project.background` sits inside that same array.
  const depArray = src.slice(
    src.indexOf('project.canvas,'),
    src.lastIndexOf('playing,'),
  );
  expect(depArray).toContain('project.background');
});

/**
 * Pure positioning for the onboarding coach-marks. Kept free of React and the
 * DOM (plain numbers in, plain numbers out) so the placement rules can be
 * unit-tested in the node Vitest run; the component feeds it live
 * `getBoundingClientRect` values and applies the result as `fixed` offsets.
 */

/** A control's viewport rectangle, as from `getBoundingClientRect`. */
export interface AnchorRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface CalloutPlacement {
  top: number;
  left: number;
  /** Which side of the anchor the callout sits on. */
  side: 'top' | 'bottom';
}

/**
 * Place a callout of the given size against an anchor. Prefers sitting just
 * below the anchor; flips above when there isn't room below. The horizontal
 * offset aligns to the anchor's left edge, clamped so the callout never spills
 * past either viewport edge.
 */
export function placeCallout(
  anchor: AnchorRect,
  callout: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 12,
  margin = 8,
): CalloutPlacement {
  const below = anchor.top + anchor.height + gap;
  const fitsBelow = below + callout.height <= viewport.height - margin;
  const side: 'top' | 'bottom' = fitsBelow ? 'bottom' : 'top';
  const rawTop = fitsBelow ? below : anchor.top - gap - callout.height;

  // Clamp the top edge inside the viewport so the callout header (step label
  // and skip control) is never pushed off-screen — e.g. above a tall card in a
  // short window. A callout taller than the viewport pins to the top margin
  // and relies on its own `overflow-y-auto` to stay usable.
  const maxTop = viewport.height - callout.height - margin;
  const top = Math.max(margin, Math.min(rawTop, Math.max(margin, maxTop)));

  const maxLeft = viewport.width - callout.width - margin;
  const left = Math.max(margin, Math.min(anchor.left, Math.max(margin, maxLeft)));

  return { top, left, side };
}

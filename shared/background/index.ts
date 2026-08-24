/**
 * Public surface of the shared background module.
 *
 * Both halves of the app import from here and nowhere deeper: the
 * renderer for the preview canvas, and the main process for the
 * exporter's filter graph. Only the renderer does so today — the
 * exporter still fills the canvas with black and has no card to place —
 * and the directory is where it is so that the exporter arrives at this
 * arithmetic rather than at a second copy of it. The card's geometry is
 * the whole of this feature, and a preview that computes it differently
 * from the export is a preview that lies about the thing the creator
 * chose by eye. The precedent is `shared/zoom`, whose parity test is the
 * shape this is to be held to once both sides draw the card.
 */

export type { BackgroundChoice, CardMetrics, CardRect, CardShadow, Rect, Size } from './types';
export { CARD_STYLE, cardMetrics, cardShadow, screenCardRect } from './card';
export { backgroundCatalog, backgroundName, resolveBackground } from './catalog';

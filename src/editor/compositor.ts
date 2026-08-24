import { MOTION_BLUR_SAMPLES } from '@shared/zoom';
import {
  cardShadow,
  screenCardRect,
  type CardRect,
  type CardShadow,
  type Size,
} from '@shared/background';
import type {
  BubbleCorner,
  CanvasSize,
  Layout,
  SecondarySource,
  SourceTransform,
} from './types';

/**
 * Pure rendering function: draws one frame into a canvas given the current
 * scene layout and the source <video> elements. Called every rAF tick
 * during playback and on demand during scrubbing.
 *
 * Keep this deterministic — same inputs, same output. Used by both the
 * on-screen preview and the ffmpeg export (via an equivalent filter graph).
 *
 * `screenBlurSpread` is motion blur on the screen layer and on nothing
 * else: the webcam bubble is not moving, so smearing it would be
 * inventing motion that isn't there. The cursor overlay and the captions
 * stay sharp for free, because the caller draws them after this returns.
 *
 * `background` is the wallpaper drawn behind everything, or null for
 * None. `hasBackground` is true exactly when a background is chosen — the
 * screen then shrinks to an inset card on top of it, with a rounded clip
 * and a soft drop shadow, rather than running edge to edge over the
 * wallpaper. The two travel together: a project with no wallpaper has no
 * card, and one with a wallpaper always does, so they are the same
 * boolean computed once at the call site.
 */

export interface CompositeSources {
  screen: HTMLVideoElement | null;
  cam: HTMLVideoElement | null;
  mobile: HTMLVideoElement | null;
}

/**
 * An offscreen canvas at the frame's size, allocated lazily on first use
 * and reused across frames so a zoom transition does not reallocate a
 * full-canvas buffer every rAF tick.
 *
 * The screen is accumulated into it over black (see `drawWithTransform`)
 * so its additive motion-blur samples sum to the box average over black
 * and not over the wallpaper — which is exactly the invariant the blur
 * depends on, and the reason the blur never runs straight onto the frame
 * holding the background. `acquire` returns the same backing canvas on
 * every call of the same size; a resize hands back a fresh one.
 */
export interface ScratchBuffer {
  acquire(
    width: number,
    height: number,
  ): { ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement };
}

/** The only production implementation: a single reused `<canvas>`. */
export class ScratchCanvas implements ScratchBuffer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  acquire(
    width: number,
    height: number,
  ): { ctx: CanvasRenderingContext2D; canvas: HTMLCanvasElement } {
    if (!this.canvas || this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = width;
      this.canvas.height = height;
      this.ctx = this.canvas.getContext('2d');
    }
    return { ctx: this.ctx!, canvas: this.canvas };
  }
}

const BUBBLE_SIZE_RATIO = 0.25; // bubble's longest side = 25% of canvas
const BUBBLE_MARGIN_RATIO = 0.04;

/**
 * Compute the draw rect + source sub-rect for a transform. Matches the
 * math the ffmpeg exporter uses so preview and export agree.
 */
export function computeDrawRect(
  srcW: number,
  srcH: number,
  targetX: number,
  targetY: number,
  targetW: number,
  targetH: number,
  t: SourceTransform,
) {
  if (srcW === 0 || srcH === 0) {
    return { sx: 0, sy: 0, sw: 0, sh: 0, dx: targetX, dy: targetY, dw: 0, dh: 0 };
  }
  // Base scale by fit mode.
  const fitScale =
    t.fit === 'cover'
      ? Math.max(targetW / srcW, targetH / srcH)
      : Math.min(targetW / srcW, targetH / srcH);
  const scale = fitScale * t.zoom;

  // Scaled source dimensions in canvas units.
  const scaledW = srcW * scale;
  const scaledH = srcH * scale;

  // Center of target rect, shifted by normalized pan.
  const cx = targetX + targetW / 2 + t.offsetX * targetW;
  const cy = targetY + targetH / 2 + t.offsetY * targetH;

  // Top-left of where scaled source would land.
  const dx = cx - scaledW / 2;
  const dy = cy - scaledH / 2;

  // Clip draw rect to target rect. We do this by computing overlap and
  // back-projecting into source coordinates.
  const clippedLeft = Math.max(targetX, dx);
  const clippedTop = Math.max(targetY, dy);
  const clippedRight = Math.min(targetX + targetW, dx + scaledW);
  const clippedBottom = Math.min(targetY + targetH, dy + scaledH);
  const dw = Math.max(0, clippedRight - clippedLeft);
  const dh = Math.max(0, clippedBottom - clippedTop);

  // How far into the scaled source we're sampling from.
  const offLeft = clippedLeft - dx;
  const offTop = clippedTop - dy;

  const sx = offLeft / scale;
  const sy = offTop / scale;
  const sw = dw / scale;
  const sh = dh / scale;

  return {
    sx,
    sy,
    sw,
    sh,
    dx: clippedLeft,
    dy: clippedTop,
    dw,
    dh,
  };
}

function drawSample(
  ctx: CanvasRenderingContext2D,
  v: HTMLVideoElement,
  tx: number,
  ty: number,
  tw: number,
  th: number,
  t: SourceTransform,
) {
  const r = computeDrawRect(v.videoWidth, v.videoHeight, tx, ty, tw, th, t);
  if (r.dw <= 0 || r.dh <= 0) return;
  ctx.drawImage(v, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
}

/**
 * Draw a source into its rect, optionally smeared by `blurSpread` — the
 * relative scale change over the step just taken, from `@shared/zoom`.
 *
 * Zero is the overwhelmingly common case and costs exactly what it
 * always did: one `drawImage`. Otherwise the frame is accumulated
 * `MOTION_BLUR_SAMPLES` times back across that step, which smears it
 * radially outward from the zoom centre because zoom is the only thing
 * varying between samples. Interpolating the pan across the samples too
 * would drag the smear sideways into a directional streak, which is not
 * what a screen being scaled looks like.
 *
 * Additively, and this is the part that is easy to get wrong: six draws
 * at 1/6 alpha under the default source-over leave the frame at
 * 1 - (5/6)^6, about two thirds brightness, because each draw only
 * covers a sixth of what is left rather than a sixth of the total.
 * Adding instead makes the six weights sum to exactly one, so the result
 * is the box average of the step, which is the same average `tmix` takes
 * and so the same picture the export is to arrive at by resampling.
 *
 * This is only correct over black, and that is now guaranteed by the
 * caller: `composite` renders the screen into the scratch canvas over
 * black and composites the result onto the frame as a single
 * source-over draw. So `globalCompositeOperation` is `'lighter'` here
 * never touches the wallpaper or anything else drawn beneath the
 * screen — a layer underneath would be added to rather than covered,
 * which is the blow-toward-white a zoom over a background used to show.
 * Draw this straight onto the frame only when the ground is already
 * black (no background, no blur): every other path goes through the
 * scratch.
 */
function drawWithTransform(
  ctx: CanvasRenderingContext2D,
  v: HTMLVideoElement,
  tx: number,
  ty: number,
  tw: number,
  th: number,
  t: SourceTransform,
  blurSpread = 0,
) {
  if (blurSpread === 0) {
    drawSample(ctx, v, tx, ty, tw, th, t);
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 1 / MOTION_BLUR_SAMPLES;
  for (let i = 0; i < MOTION_BLUR_SAMPLES; i++) {
    // i = 0 is where the screen is now; the rest walk back across the
    // step, which is behind it whichever way it is travelling — the
    // sign of the spread carries that.
    //
    // Each sample owns a sixth of the step rather than sitting on a
    // fencepost of it, so the six of them tile the step and their mean
    // is its box average. That is the same six slices the export's
    // `tmix` averages, and dividing by the fencepost count instead
    // would stretch the smear a sixth past anything the export's frame
    // rate can reproduce — see MOTION_BLUR_SAMPLES.
    const scale = 1 - blurSpread * (i / MOTION_BLUR_SAMPLES);
    drawSample(ctx, v, tx, ty, tw, th, { ...t, zoom: t.zoom * scale });
  }
  ctx.restore();
}

/**
 * How a wallpaper is placed: filling the canvas, centred, and still.
 *
 * Cover rather than contain, because a background that letterboxed would
 * put black bars back on the frame this feature exists to remove — which
 * is also why `assets/backgrounds/README.md` asks for at least 1920x1920,
 * so one file crops to portrait, landscape and square without a
 * per-orientation variant. Still is a decision too: a background that
 * drifted against a zooming screen is a different feature and a much
 * harder parity problem.
 */
const BACKGROUND_FIT: SourceTransform = {
  fit: 'cover',
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
};

/**
 * The part of a wallpaper that lands on the canvas.
 *
 * Deliberately not its own arithmetic: this is `computeDrawRect` at the
 * canvas's own rect under a fixed cover transform, which is exactly the
 * crop `scale=…:increase,crop=W:H` will give ffmpeg. A second copy of
 * cover-cropping here is the drift that would let the preview and the
 * export disagree about where a wallpaper sits.
 *
 * Null while the image has no dimensions — a decode that has not landed —
 * so the ground stays black for a frame rather than the canvas being
 * handed an empty rect to stretch.
 */
export function backgroundCoverRect(
  image: Size,
  canvas: Size,
): { sx: number; sy: number; sw: number; sh: number } | null {
  const r = computeDrawRect(
    image.width,
    image.height,
    0,
    0,
    canvas.width,
    canvas.height,
    BACKGROUND_FIT,
  );
  if (r.dw <= 0 || r.dh <= 0) return null;
  return { sx: r.sx, sy: r.sy, sw: r.sw, sh: r.sh };
}

/**
 * Paint the project's ground: the wallpaper, or the `#000` that was the
 * only ground there has ever been.
 *
 * Black goes down first either way. It is what None is, and it is also
 * what an image that has not decoded yet falls back to, so the frame is
 * never left showing whatever the previous one drew.
 */
function drawGround(
  ctx: CanvasRenderingContext2D,
  canvas: CanvasSize,
  background: HTMLImageElement | null,
) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!background) return;
  const crop = backgroundCoverRect(
    { width: background.naturalWidth, height: background.naturalHeight },
    canvas,
  );
  if (!crop) return;
  ctx.drawImage(
    background,
    crop.sx,
    crop.sy,
    crop.sw,
    crop.sh,
    0,
    0,
    canvas.width,
    canvas.height,
  );
}

/**
 * The card's soft drop shadow, painted before the screen.
 *
 * The shadow is cast by filling the card's rounded shape with an opaque
 * black — the fill is overdrawn by the screen in the next step, so the
 * only thing left on the frame is the shadow itself. Overhead light, so
 * no X offset; the offset and blur come from `cardShadow`, which scales
 * them with the canvas. A momentary zoom-out can leave the screen short
 * of filling the card, and then this black is what shows in the gap —
 * which is the same ground a background-less frame has, so it never reads
 * as a stray rectangle.
 */
function drawCardShadow(
  ctx: CanvasRenderingContext2D,
  card: CardRect,
  shadow: CardShadow,
) {
  ctx.save();
  ctx.shadowColor = hexToRgba(shadow.color, shadow.opacity);
  ctx.shadowBlur = shadow.blurPx;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = shadow.offsetYPx;
  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.roundRect(card.x, card.y, card.w, card.h, card.radius);
  ctx.fill();
  ctx.restore();
}

/** Compose a `CARD_STYLE.shadowColor` hex with its opacity into a canvas colour. */
function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function composite(
  ctx: CanvasRenderingContext2D,
  canvas: CanvasSize,
  layout: Layout,
  bubble: BubbleCorner,
  secondary: SecondarySource,
  sources: CompositeSources,
  screenT: SourceTransform,
  camT: SourceTransform,
  screenBlurSpread: number,
  background: HTMLImageElement | null,
  hasBackground: boolean,
  scratch: ScratchBuffer,
) {
  const { width: W, height: H } = canvas;
  // The wallpaper is the project's ground, not the screen's frame: it
  // paints the whole canvas in every layout, including `cam-only` and
  // `mobile-only` where there is no screen at all.
  drawGround(ctx, canvas, background);

  const { screen, cam, mobile } = sources;
  // Where the screen goes is asked for rather than decided here: with a
  // background it is an inset card, without one it is the layout's own
  // rect, and the three layouts that show a screen draw it identically
  // either way.
  const drawScreen = () => {
    if (!screen) return;
    const card = screenCard(
      layout,
      canvas,
      { width: screen.videoWidth, height: screen.videoHeight },
      hasBackground,
    );
    // The card's decoration. Both steps key off `radius > 0`, which is
    // the exact case `screenCardRect` returns for a real card — so a
    // recording whose metadata has not loaded yet, or a background-less
    // frame, draws no shadow and no clip and is pixel-identical to before.
    if (card.radius > 0) {
      drawCardShadow(ctx, card, cardShadow(canvas));
    }
    // The floor: no background and no blur is the single draw call the
    // feature started with — straight onto the black frame, no scratch
    // canvas, no extra composite. Every heavier path goes through the
    // scratch so the additive blur never meets the wallpaper.
    const needsScratch = hasBackground || screenBlurSpread > 0;
    if (!needsScratch) {
      drawWithTransform(
        ctx,
        screen,
        card.x,
        card.y,
        card.w,
        card.h,
        screenT,
        screenBlurSpread,
      );
      return;
    }
    // Accumulate the screen into the scratch canvas over black. This is
    // where the blur's `'lighter'` samples sum correctly; the result is
    // then composited onto the frame once, below, as a single
    // source-over draw — so the wallpaper underneath is covered, not
    // added to. With a card the whole scratch (opaque black where the
    // screen does not reach, the screen where it does) lands inside the
    // rounded clip, which is why a zoom-out gap reads as the card's
    // black ground rather than the wallpaper showing through.
    const { ctx: sctx, canvas: scanvas } = scratch.acquire(W, H);
    sctx.save();
    sctx.fillStyle = '#000';
    sctx.fillRect(0, 0, W, H);
    drawWithTransform(
      sctx,
      screen,
      card.x,
      card.y,
      card.w,
      card.h,
      screenT,
      screenBlurSpread,
    );
    sctx.restore();
    ctx.save();
    if (card.radius > 0) {
      // Frame order inside the card: the screen is clipped to the
      // rounded rect, so its corners are the card's corners and never
      // the rectangular canvas edge. The cursor overlay is drawn after
      // this and is deliberately *not* clipped, so it can overhang.
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, card.radius);
      ctx.clip();
    }
    ctx.drawImage(scanvas, 0, 0);
    ctx.restore();
  };
  const isPortrait = canvas.orientation === 'portrait';
  // The secondary slot (split/bubble) is either the laptop webcam or the
  // phone, driven by scene.secondarySource. Fall back to whichever source
  // actually exists if the chosen one is missing — this matters right
  // after switching layouts before the user has picked.
  const secondaryEl =
    secondary === 'mobile' ? mobile ?? cam : cam ?? mobile;

  switch (layout) {
    case 'screen-only':
      drawScreen();
      break;
    case 'cam-only':
      if (cam) drawWithTransform(ctx, cam, 0, 0, W, H, camT);
      break;
    case 'mobile-only':
      // Reuse camT — phone is conceptually "another camera" for framing.
      if (mobile) drawWithTransform(ctx, mobile, 0, 0, W, H, camT);
      break;
    case 'split-horizontal': {
      drawScreen();
      // The secondary keeps the other half of the split untreated — the
      // card is a screen-capture treatment and a webcam is not one.
      if (secondaryEl) {
        if (isPortrait) {
          const h = H / 2;
          drawWithTransform(ctx, secondaryEl, 0, h, W, h, camT);
        } else {
          const w = W / 2;
          drawWithTransform(ctx, secondaryEl, w, 0, w, H, camT);
        }
      }
      break;
    }
    case 'screen-with-bubble': {
      drawScreen();
      if (secondaryEl) {
        const longSide = Math.min(W, H) * BUBBLE_SIZE_RATIO;
        const margin = Math.min(W, H) * BUBBLE_MARGIN_RATIO;
        const bw = longSide;
        const bh = longSide;
        const bx = bubble === 'tr' || bubble === 'br' ? W - bw - margin : margin;
        const by = bubble === 'bl' || bubble === 'br' ? H - bh - margin : margin;
        ctx.save();
        ctx.beginPath();
        ctx.arc(bx + bw / 2, by + bh / 2, bw / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        drawWithTransform(ctx, secondaryEl, bx, by, bw, bh, camT);
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = Math.max(2, longSide * 0.02);
        ctx.beginPath();
        ctx.arc(bx + bw / 2, by + bh / 2, bw / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      break;
    }
  }
}

/**
 * Which source role is the "primary" (draggable) one in a layout?
 * Used to decide what drag-on-preview should pan.
 */
export function primaryRole(layout: Layout): 'screen' | 'cam' | null {
  switch (layout) {
    case 'screen-only':
    case 'screen-with-bubble':
      return 'screen';
    case 'cam-only':
    case 'mobile-only':
      return 'cam';
    case 'split-horizontal':
      // ambiguous — top/left source wins as "primary" for drag purposes.
      return 'screen';
  }
}

/**
 * Target rect (in canvas pixels) occupied by a given role in a layout.
 * Used by drag-on-preview to convert pixel deltas to normalized offsets.
 */
export function roleTargetRect(
  role: 'screen' | 'cam',
  layout: Layout,
  canvas: CanvasSize,
): { x: number; y: number; w: number; h: number } {
  const W = canvas.width;
  const H = canvas.height;
  const isPortrait = canvas.orientation === 'portrait';

  if (layout === 'screen-only') return role === 'screen' ? { x: 0, y: 0, w: W, h: H } : { x: 0, y: 0, w: 0, h: 0 };
  if (layout === 'cam-only' || layout === 'mobile-only')
    return role === 'cam' ? { x: 0, y: 0, w: W, h: H } : { x: 0, y: 0, w: 0, h: 0 };
  if (layout === 'screen-with-bubble') {
    if (role === 'screen') return { x: 0, y: 0, w: W, h: H };
    const longSide = Math.min(W, H) * BUBBLE_SIZE_RATIO;
    return { x: 0, y: 0, w: longSide, h: longSide };
  }
  // split-horizontal
  if (isPortrait) {
    const h = H / 2;
    return role === 'screen' ? { x: 0, y: 0, w: W, h } : { x: 0, y: h, w: W, h };
  }
  const w = W / 2;
  return role === 'screen' ? { x: 0, y: 0, w, h: H } : { x: w, y: 0, w, h: H };
}

/**
 * Where the screen recording is drawn, for a layout and a canvas.
 *
 * The single answer to that question. The compositor draws into it,
 * drag-on-preview converts pixel deltas against it, and the cursor
 * overlay projects into it — three call sites that used to decide the
 * screen's rect separately and had to agree by luck. With no background
 * it is the layout's slot unchanged, so all three see exactly today's
 * picture; with one it is the inset card, and none of them has to know
 * the difference.
 */
export function screenCard(
  layout: Layout,
  canvas: CanvasSize,
  source: Size,
  hasBackground: boolean,
): CardRect {
  return screenCardRect(
    roleTargetRect('screen', layout, canvas),
    source,
    canvas,
    hasBackground,
  );
}

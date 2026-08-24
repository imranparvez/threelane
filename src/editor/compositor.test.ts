import { describe, expect, it, vi } from 'vitest';
import {
  backgroundCoverRect,
  composite,
  roleTargetRect,
  screenCard,
  ScratchCanvas,
  type ScratchBuffer,
} from './compositor';
import { CANVAS_PRESETS, type CanvasSize, type Layout, type Orientation } from './types';
import { MOTION_BLUR_SAMPLES } from '@shared/zoom';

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

/**
 * The screen's blur has to accumulate over black, never over the
 * wallpaper: the additive samples blown into a layer beneath them is the
 * blow-toward-white a zoom over a background used to show. These hold the
 * compositing structure — that the screen is rendered into a scratch
 * canvas over black and composited onto the frame as a single draw, and
 * that the frame's own context never sees `lighter`.
 */

/** A 2D context that records every op so a test can assert on order. */
class RecordingCtx {
  ops: Array<{ op: string; value?: string; args?: unknown[] }> = [];
  globalAlpha = 1;
  fillStyle = '#000';
  shadowColor = '';
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  strokeStyle = '';
  lineWidth = 0;
  private _gco = 'source-over';
  get globalCompositeOperation() {
    return this._gco;
  }
  set globalCompositeOperation(v: string) {
    this.ops.push({ op: 'gco', value: v });
    this._gco = v;
  }
  save() {
    this.ops.push({ op: 'save' });
  }
  restore() {
    this.ops.push({ op: 'restore' });
  }
  fillRect(...args: number[]) {
    this.ops.push({ op: 'fillRect', args });
  }
  drawImage(...args: unknown[]) {
    this.ops.push({ op: 'drawImage', args });
  }
  beginPath() {
    this.ops.push({ op: 'beginPath' });
  }
  roundRect(...args: number[]) {
    this.ops.push({ op: 'roundRect', args });
  }
  clip() {
    this.ops.push({ op: 'clip' });
  }
  arc(...args: number[]) {
    this.ops.push({ op: 'arc', args });
  }
  closePath() {
    this.ops.push({ op: 'closePath' });
  }
  stroke() {
    this.ops.push({ op: 'stroke' });
  }
  fill() {
    this.ops.push({ op: 'fill' });
  }
}

/** A scratch buffer made of recording contexts, so a test can inspect it. */
class FakeScratch implements ScratchBuffer {
  acquires = 0;
  lastCanvas: { __scratch: true } | null = null;
  lastCtx: RecordingCtx | null = null;
  acquire(width: number, height: number) {
    this.acquires++;
    const canvas = { __scratch: true as const, width, height };
    const ctx = new RecordingCtx();
    this.lastCanvas = canvas;
    this.lastCtx = ctx;
    return { ctx: ctx as unknown as CanvasRenderingContext2D, canvas: canvas as unknown as HTMLCanvasElement };
  }
}

const video = (w: number, h: number) =>
  ({ videoWidth: w, videoHeight: h }) as unknown as HTMLVideoElement;

const canvas: CanvasSize = { ...CANVAS_PRESETS.landscape, orientation: 'landscape' };

/** The single drawImage that puts the scratch onto the frame. */
const compositeDraw = (ops: RecordingCtx['ops']) =>
  ops.find(
    (o) => o.op === 'drawImage' && (o.args?.[0] as { __scratch?: boolean })?.__scratch,
  );

describe('composite — scratch isolation of the blurred screen', () => {
  it('keeps the unblurred, no-background frame a single draw call with no scratch', () => {
    const main = new RecordingCtx();
    const scratch = new FakeScratch();
    composite(
      main as unknown as CanvasRenderingContext2D,
      canvas,
      'screen-only',
      'br',
      'mobile',
      { screen: video(1920, 1080), cam: null, mobile: null },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      0,
      null,
      false,
      scratch,
    );

    // No scratch canvas allocated, and the frame's context never blurs.
    expect(scratch.acquires).toBe(0);
    expect(main.ops.filter((o) => o.op === 'gco' && o.value === 'lighter')).toHaveLength(0);
    // Exactly one drawImage — the screen — straight onto the frame.
    expect(main.ops.filter((o) => o.op === 'drawImage')).toHaveLength(1);
    // The black ground goes down first, then the screen.
    const firstDraw = main.ops.findIndex((o) => o.op === 'drawImage');
    expect(main.ops[firstDraw - 1].op).toBe('fillRect');
  });

  it('renders the screen into the scratch over black and composites once over a background', () => {
    const main = new RecordingCtx();
    const scratch = new FakeScratch();
    const bg = { naturalWidth: 1920, naturalHeight: 1920 } as HTMLImageElement;
    composite(
      main as unknown as CanvasRenderingContext2D,
      canvas,
      'screen-only',
      'br',
      'mobile',
      { screen: video(1920, 1080), cam: null, mobile: null },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      0,
      bg,
      true,
      scratch,
    );

    // The scratch was allocated lazily, exactly once.
    expect(scratch.acquires).toBe(1);
    // The frame's context still never blurs...
    expect(main.ops.filter((o) => o.op === 'gco' && o.value === 'lighter')).toHaveLength(0);
    // ...and the wallpaper is drawn before the screen composite.
    const bgDraw = main.ops.findIndex(
      (o) => o.op === 'drawImage' && (o.args?.[0] as HTMLImageElement) === bg,
    );
    const comp = compositeDraw(main.ops);
    expect(comp).toBeDefined();
    expect(bgDraw).toBeGreaterThanOrEqual(0);
    expect(main.ops.indexOf(comp!)).toBeGreaterThan(bgDraw);
    // The screen itself was drawn into the scratch, not the frame.
    const screenDraws = scratch.lastCtx!.ops.filter(
      (o) => o.op === 'drawImage' && (o.args?.[0] as HTMLVideoElement)?.videoWidth === 1920,
    );
    expect(screenDraws.length).toBe(1);
    // The scratch was filled black before the screen was drawn into it.
    const sOps = scratch.lastCtx!.ops;
    const blackFill = sOps.findIndex((o) => o.op === 'fillRect');
    const screenDraw = sOps.findIndex(
      (o) => o.op === 'drawImage' && (o.args?.[0] as HTMLVideoElement)?.videoWidth === 1920,
    );
    expect(blackFill).toBeGreaterThanOrEqual(0);
    expect(screenDraw).toBeGreaterThan(blackFill);
  });

  it('accumulates the blurred samples with lighter only inside the scratch, never on the frame', () => {
    const main = new RecordingCtx();
    const scratch = new FakeScratch();
    composite(
      main as unknown as CanvasRenderingContext2D,
      canvas,
      'screen-only',
      'br',
      'mobile',
      { screen: video(1920, 1080), cam: null, mobile: null },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      0.5,
      null,
      false,
      scratch,
    );

    // The frame's context never sees `lighter` — the blur is isolated.
    expect(main.ops.filter((o) => o.op === 'gco' && o.value === 'lighter')).toHaveLength(0);
    // The scratch took exactly the six additive samples.
    const gco = scratch.lastCtx!.ops.filter((o) => o.op === 'gco' && o.value === 'lighter');
    expect(gco).toHaveLength(1);
    const samples = scratch.lastCtx!.ops.filter(
      (o) => o.op === 'drawImage' && (o.args?.[0] as HTMLVideoElement)?.videoWidth === 1920,
    );
    expect(samples).toHaveLength(MOTION_BLUR_SAMPLES);
    // And the result lands on the frame as a single composite draw.
    const comp = compositeDraw(main.ops);
    expect(comp).toBeDefined();
  });

  it('composites the card through the rounded clip, over the wallpaper', () => {
    const main = new RecordingCtx();
    const scratch = new FakeScratch();
    const bg = { naturalWidth: 1920, naturalHeight: 1920 } as HTMLImageElement;
    composite(
      main as unknown as CanvasRenderingContext2D,
      canvas,
      'screen-with-bubble',
      'tr',
      'mobile',
      {
        screen: video(1920, 1080),
        cam: video(1280, 720),
        mobile: video(1280, 720),
      },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      { fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0 },
      0.4,
      bg,
      true,
      scratch,
    );

    // The frame blurs nowhere; the scratch holds the screen's blur.
    expect(main.ops.filter((o) => o.op === 'gco' && o.value === 'lighter')).toHaveLength(0);
    expect(scratch.lastCtx!.ops.filter((o) => o.op === 'gco' && o.value === 'lighter')).toHaveLength(1);
    // The card's rounded clip was applied on the frame before the screen
    // composite, so the wallpaper outside the card survives.
    const clipIdx = main.ops.findIndex((o) => o.op === 'clip');
    const comp = compositeDraw(main.ops);
    expect(clipIdx).toBeGreaterThanOrEqual(0);
    expect(main.ops.indexOf(comp!)).toBeGreaterThan(clipIdx);
  });
});

describe('ScratchCanvas — lazy allocation and reuse across frames', () => {
  it('allocates nothing until asked and reuses the canvas at a fixed size', () => {
    const creates: HTMLCanvasElement[] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        // Minimal canvas stub: only width/height and getContext are
        // touched by ScratchCanvas.acquire.
        const c = {
          width: 0,
          height: 0,
          getContext: () => new RecordingCtx(),
        } as unknown as HTMLCanvasElement;
        creates.push(c);
        return c;
      },
    });
    try {
      const s = new ScratchCanvas();
      // Lazy: no canvas created before the first acquire.
      expect(creates).toHaveLength(0);
      const a = s.acquire(1920, 1080);
      const b = s.acquire(1920, 1080);
      // Same backing canvas reused across frames of the same size...
      expect(a.canvas).toBe(b.canvas);
      // ...and allocated exactly once.
      expect(creates).toHaveLength(1);
      // A resize hands back a fresh canvas.
      const c = s.acquire(1080, 1920);
      expect(c.canvas).not.toBe(a.canvas);
      expect(creates).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

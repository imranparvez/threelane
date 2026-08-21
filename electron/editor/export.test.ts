import { describe, expect, it } from 'vitest';
import { screenPoseAt } from '@shared/zoom';
import {
  planScreenBlocks,
  screenBlocksGraph,
  splitSceneByTrims,
  type ExportRequest,
  type ExportSourceTransform,
  type ExportZoomClip,
  type ScreenBlock,
} from './export';

const CANVAS = { width: 1080, height: 1920 };

/** The scene's own framing: straight on, no zoom, no pan. */
const BASELINE: ExportSourceTransform = {
  fit: 'cover',
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
};

/**
 * A 2x punch-in, pushed up and to the left, on the default 400ms
 * transitions. Static offsets rather than `followCursor` on purpose: the
 * follow path still runs through this file's own hand-duplicated copies
 * of `followOffset` and `cursorAtMs`, so pointing the parity assertion at
 * it would be testing that duplication instead of the shared curve.
 */
const CLIP: ExportZoomClip = {
  start: 5000,
  end: 7000,
  zoom: 2,
  offsetX: 0.2,
  offsetY: -0.1,
  followCursor: false,
  transitionInMs: 400,
  transitionOutMs: 400,
};

/**
 * A scene starting somewhere other than zero, so a planner that confused
 * the scene's clock with the output's would fail rather than pass by
 * coincidence.
 */
function scene(
  overrides: Partial<ExportRequest['scenes'][number]> = {},
): ExportRequest['scenes'][number] {
  return {
    id: 'scene-1',
    start: 4000,
    end: 9000,
    layout: 'screen-only',
    bubbleCorner: 'br',
    secondarySource: 'cam',
    audioSource: null,
    screenTransform: BASELINE,
    camTransform: BASELINE,
    followCursor: false,
    zoomClips: [CLIP],
    trimClips: [],
    ...overrides,
  };
}

/** The blocks one scene's single surviving range plans down to. */
function planOnly(
  overrides: Partial<ExportRequest['scenes'][number]> = {},
  cursorTrack?: ExportRequest['cursorTrack'],
) {
  const subScenes = splitSceneByTrims(scene(overrides), []);
  expect(subScenes).toHaveLength(1);
  const sub = subScenes[0];
  return {
    sub,
    blocks: planScreenBlocks(
      sub,
      CANVAS,
      cursorTrack,
      0,
      CANVAS.width,
      CANVAS.height,
    ),
  };
}

/** Every block's range, for reading a plan at a glance. */
function ranges(blocks: { startMs: number; endMs: number }[]) {
  return blocks.map((b) => [b.startMs, b.endMs]);
}

describe('planScreenBlocks', () => {
  it('gives a zoom clip a scale-in, a hold and a scale-out', () => {
    const { blocks } = planOnly();
    // Scene-relative: the clip sits at 1000-3000 of a 5000ms scene, and
    // both its transitions live inside that.
    expect(ranges(blocks)).toEqual([
      [0, 1000],
      [1000, 1400],
      [1400, 2600],
      [2600, 3000],
      [3000, 5000],
    ]);
    expect(blocks.map((b) => b.motion?.scales ?? false)).toEqual([
      false,
      true,
      false,
      true,
      false,
    ]);
  });

  it('leaves the screen still through a clip that was asked to cut', () => {
    // Zero on both ends is the instant cut the old behaviour was, and it
    // has no movement to spend a block on. An empty block would be a
    // concat seam with nothing between it and the next.
    const { blocks } = planOnly({
      zoomClips: [{ ...CLIP, transitionInMs: 0, transitionOutMs: 0 }],
    });
    expect(ranges(blocks)).toEqual([
      [0, 1000],
      [1000, 3000],
      [3000, 5000],
    ]);
    expect(blocks.some((b) => b.motion?.scales)).toBe(false);
  });

  it('drops only the transition the creator zeroed', () => {
    const { blocks } = planOnly({
      zoomClips: [{ ...CLIP, transitionInMs: 0 }],
    });
    expect(ranges(blocks)).toEqual([
      [0, 1000],
      [1000, 2600],
      [2600, 3000],
      [3000, 5000],
    ]);
  });

  it('samples a transition at the cadence the panning already uses', () => {
    // One sample per output frame. A coarser stream would step the zoom
    // in visible jumps, and the zoom amplifies a step the way it already
    // amplifies a pan's.
    const { blocks } = planOnly();
    const scaleIn = blocks[1].motion!.samples;
    expect(scaleIn[0].tMs).toBe(blocks[1].startMs);
    for (let i = 1; i < scaleIn.length; i++) {
      expect(scaleIn[i].tMs - scaleIn[i - 1].tMs).toBe(33);
    }
    expect(scaleIn.at(-1)!.tMs).toBeLessThan(blocks[1].endMs);
  });

  it('covers the scene exactly, whatever the clips do to it', () => {
    // Blocks are concatenated back into one stream, so a gap or an
    // overlap is a scene that comes out the wrong length.
    for (const clips of [
      [CLIP],
      [{ ...CLIP, transitionInMs: 0, transitionOutMs: 0 }],
      [{ ...CLIP, transitionInMs: 1000, transitionOutMs: 1000 }],
      [CLIP, { ...CLIP, start: 7500, end: 8500, transitionOutMs: 200 }],
      // Back to back: the first clip's scale-out is immediately followed
      // by the second's scale-in, with no baseline block between them.
      [CLIP, { ...CLIP, start: 7000, end: 8000 }],
    ]) {
      const { sub, blocks } = planOnly({ zoomClips: clips });
      const total = blocks.reduce((sum, b) => sum + (b.endMs - b.startMs), 0);
      expect(total).toBe(sub.end - sub.start);
      expect(blocks.every((b) => b.endMs > b.startMs)).toBe(true);
      for (let i = 1; i < blocks.length; i++) {
        expect(blocks[i].startMs).toBe(blocks[i - 1].endMs);
      }
    }
  });
});

/**
 * What `Preview.tsx` puts on the canvas at one output moment: the scene's
 * framing, the pose the clip is heading for, and — always — the range the
 * creator drew.
 */
function previewPoseAt(clip: ExportZoomClip, outputMs: number) {
  return screenPoseAt(
    BASELINE,
    {
      zoom: clip.zoom,
      offsetX: clip.offsetX,
      offsetY: clip.offsetY,
      transitionInMs: clip.transitionInMs,
      transitionOutMs: clip.transitionOutMs,
    },
    { start: clip.start, end: clip.end },
    outputMs,
  );
}

describe('the export and the preview agree about where the screen is', () => {
  /**
   * The assertion that makes `@shared/zoom` structural rather than
   * aspirational. Both sides call the same curve, so what this pins is
   * everything around it: that the planner samples the authored range and
   * not one a trim produced, that it travels from the scene's framing and
   * not the clip's, and that its sample timestamps land where it says
   * they do. The duplicated cursor-follow code has no equivalent, which
   * is why its comments have to keep asserting parity instead.
   */
  const expectParity = (
    blocks: ScreenBlock[],
    sceneStart: number,
    clip: ExportZoomClip,
  ) => {
    const moving = blocks.filter((b) => b.motion?.scales);
    expect(moving.length).toBeGreaterThan(0);
    for (const block of moving) {
      const samples = block.motion!.samples;
      expect(samples.length).toBeGreaterThan(5);
      for (const sample of samples) {
        const want = previewPoseAt(clip, sceneStart + sample.tMs);
        expect(sample.zoom).toBeCloseTo(want.zoom, 10);
        expect(sample.offsetX).toBeCloseTo(want.offsetX, 10);
        expect(sample.offsetY).toBeCloseTo(want.offsetY, 10);
      }
      // A planner that emitted the clip's framing on every sample would
      // satisfy the loop above on a hold and fail the creator on a
      // transition. The stream has to actually move, and only ever one
      // way within a block.
      expect(new Set(samples.map((s) => s.zoom)).size).toBe(samples.length);
    }
  };

  it('samples the same pose the preview draws', () => {
    const { sub, blocks } = planOnly();
    expectParity(blocks, sub.start, CLIP);
  });

  it('still does when a cut lands in the middle of a transition', () => {
    // The cut takes the first 200ms of the scale-in with it. What
    // survives is a *slice* of the curve the clip would have had — the
    // export opens mid-movement, at the zoom the creator's cut chose.
    const subScenes = splitSceneByTrims(
      scene({ trimClips: [{ start: 4000, end: 5200 }] }),
      [],
    );
    expect(subScenes).toHaveLength(1);
    const sub = subScenes[0];
    const blocks = planScreenBlocks(
      sub,
      CANVAS,
      undefined,
      0,
      CANVAS.width,
      CANVAS.height,
    );
    expectParity(blocks, sub.start, CLIP);
    // Re-fitting the transitions into what survived would have started
    // the scale-in over at the scene's zoom. Anchoring to the authored
    // range opens halfway up the curve instead.
    const scaleIn = blocks.find((b) => b.motion?.scales)!;
    expect(scaleIn.motion!.samples[0].zoom).toBeCloseTo(
      previewPoseAt(CLIP, 5200).zoom,
      10,
    );
    expect(scaleIn.motion!.samples[0].zoom).toBeGreaterThan(1.4);
  });

  it('plans a clip a cut left shorter than its own transitions', () => {
    // 300ms of an 800ms clip carrying 400/400. Nothing input-side can
    // defend this — the cut happens downstream of the drag floor, the
    // slider caps and the loader — so the planner has to hand back a
    // usable plan rather than a clip whose movement doesn't fit it.
    const clip: ExportZoomClip = {
      ...CLIP,
      start: 5000,
      end: 5800,
    };
    const subScenes = splitSceneByTrims(
      scene({
        zoomClips: [clip],
        trimClips: [
          { start: 4000, end: 5100 },
          { start: 5400, end: 9000 },
        ],
      }),
      [],
    );
    expect(subScenes).toHaveLength(1);
    const sub = subScenes[0];
    const blocks = planScreenBlocks(
      sub,
      CANVAS,
      undefined,
      0,
      CANVAS.width,
      CANVAS.height,
    );
    expect(blocks).toHaveLength(1);
    expect(ranges(blocks)).toEqual([[0, 300]]);
    expect(blocks[0].motion!.scales).toBe(true);
    expectParity(blocks, sub.start, clip);
  });

  it('does not re-time a zoom when a cut is added somewhere else', () => {
    const before = planOnly().blocks;
    // A cut through the clip's hold. Everything before it is footage the
    // creator did not touch, and the movement over it must come out
    // frame for frame the same.
    const cut = splitSceneByTrims(
      scene({ trimClips: [{ start: 6000, end: 6200 }] }),
      [],
    );
    const after = planScreenBlocks(
      cut[0],
      CANVAS,
      undefined,
      0,
      CANVAS.width,
      CANVAS.height,
    );
    expect(before[1].motion).toEqual(after[1].motion);
  });
});

describe('follow-cursor through a transition', () => {
  /** A cursor walking steadily across the display. */
  const cursorTrack = {
    samples: Array.from({ length: 200 }, (_, i) => ({
      t: i * 50,
      x: 200 + i * 8,
      y: 400 + i * 4,
    })),
    display: { width: 2560, height: 1440 },
  };

  it('keeps panning while the screen is scaling', () => {
    const { blocks } = planOnly(
      { zoomClips: [{ ...CLIP, followCursor: true }] },
      cursorTrack,
    );
    const scaleIn = blocks.find((b) => b.motion?.scales)!.motion!.samples;
    const offsets = new Set(scaleIn.map((s) => s.offsetX));
    expect(offsets.size).toBeGreaterThan(5);
    // And scaling at the same time, on the shared curve.
    expect(scaleIn[0].zoom).toBeLessThan(1.1);
    expect(scaleIn.at(-1)!.zoom).toBeGreaterThan(1.9);
  });

  it('does not snap the cursor back at a transition boundary', () => {
    // The three blocks are one clip and pan as one path. Seeding the
    // smoothing buffer per block instead of per clip would jerk the
    // framing at both internal seams — the thing `Preview.tsx` keys its
    // buffer on the clip to avoid.
    const { blocks } = planOnly(
      { zoomClips: [{ ...CLIP, followCursor: true }] },
      cursorTrack,
    );
    // The clip's own three blocks; the scene's baseline does not follow.
    const [scaleIn, hold, scaleOut] = blocks
      .slice(1, 4)
      .map((b) => b.motion!.samples);
    const worstWithin = Math.max(
      ...hold.slice(1).map((s, i) => Math.abs(s.offsetX - hold[i].offsetX)),
    );
    for (const [before, after] of [
      [scaleIn, hold],
      [hold, scaleOut],
    ]) {
      const seam = Math.abs(after[0].offsetX - before.at(-1)!.offsetX);
      expect(seam).toBeLessThanOrEqual(worstWithin * 2);
    }
  });
});

describe('screenBlocksGraph', () => {
  const graphFor = (
    overrides: Partial<ExportRequest['scenes'][number]> = {},
  ) => {
    const { blocks } = planOnly(overrides);
    return screenBlocksGraph(blocks, 0, CANVAS.width, CANVAS.height, 'screen')!
      .chain;
  };

  /**
   * The graph's filter chains, split on the `;` that separate them and not
   * on the ones a sendcmd's own quoted command string is full of.
   */
  const chainsOf = (graph: string): string[] => {
    const out: string[] = [];
    let quoted = false;
    let current = '';
    for (const ch of graph) {
      if (ch === "'") quoted = !quoted;
      if (ch === ';' && !quoted) {
        out.push(current);
        current = '';
        continue;
      }
      current += ch;
    }
    out.push(current);
    return out;
  };

  /** Every block's quoted command string. */
  const commandStreams = (graph: string) =>
    chainsOf(graph)
      .map((c) => c.match(/sendcmd=c='([^']*)'/)?.[1])
      .filter((c): c is string => c !== undefined);

  it('drives the scale and the overlay from one command stream', () => {
    // One sendcmd interval carrying the whole pose. Splitting the zoom
    // and the pan across two streams would let a frame arrive framed
    // somewhere the creator never asked for.
    const interval = graphFor().match(
      /(\d+\.\d{3}) (zo\w+) x [^,]+,\2 y [^,]+,(zs\w+) w \d+,\3 h \d+/,
    );
    expect(interval).not.toBeNull();
  });

  it('rides the command stream on the video, not the background', () => {
    // The colour source defaults to 25fps while the video is pinned to
    // 30. Commands fire per frame passing through, so on the slower
    // stream they queue up permanently behind the frames.
    const carriers = chainsOf(graphFor()).filter((c) => c.includes('sendcmd'));
    expect(carriers.length).toBeGreaterThan(0);
    for (const carrier of carriers) {
      expect(carrier).toContain('scale@');
      expect(carrier.startsWith('color=')).toBe(false);
    }
  });

  it('names the filters a block’s commands are aimed at', () => {
    // sendcmd resolves a bare target to the first matching filter in the
    // whole graph and stops there, so two blocks sharing the target
    // `overlay` would both drive block 0's — and `scale w` would resize
    // the cam bubble.
    const chain = graphFor();
    const scaleNames = [...chain.matchAll(/scale@(\w+)/g)].map((m) => m[1]);
    const overlayNames = [...chain.matchAll(/overlay@(\w+)/g)].map((m) => m[1]);
    expect(scaleNames.length).toBeGreaterThan(1);
    expect(new Set(scaleNames).size).toBe(scaleNames.length);
    expect(new Set(overlayNames).size).toBe(overlayNames.length);
    // No command may aim at a bare filter type — that is the form that
    // resolves graph-wide.
    const streams = commandStreams(chain);
    expect(streams.length).toBeGreaterThan(0);
    for (const stream of streams) {
      expect(stream).not.toMatch(/(^|[ ,;])(overlay|scale) [wxyh] /);
    }
  });

  it('opens a transition block already at the size it starts on', () => {
    // The scale's initial w/h is the first sample's, not the clip's
    // nominal zoom: commands take effect on the frame after their
    // timestamp, so a block opening at 2x would show one wrong frame.
    const scaleIn = chainsOf(graphFor()).find(
      (c) => c.includes('sendcmd') && c.includes('scale@'),
    )!;
    const initial = scaleIn.match(/scale@\w+=(\d+):(\d+)/)!;
    expect(Number(initial[1])).toBe(CANVAS.width);
    expect(Number(initial[2])).toBe(CANVAS.height);
  });

  it('leaves a scene without transitions on the graph it always had', () => {
    const chain = graphFor({
      zoomClips: [{ ...CLIP, transitionInMs: 0, transitionOutMs: 0 }],
    });
    expect(chain).not.toContain('sendcmd');
    expect(chain).not.toContain('scale@');
  });
});

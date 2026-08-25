import { describe, expect, it } from 'vitest';
import { MOTION_BLUR_SAMPLES, OUTPUT_FPS, screenPoseAt } from '@shared/zoom';
import {
  BLUR_INPUT_FPS,
  frameAt,
  planScreenBlocks,
  sceneFilterGraph,
  screenBlocksGraph,
  splitSceneByTrims,
  type ExportRequest,
  type ExportSourceTransform,
  type ExportZoomClip,
  type PlannedScene,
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

/** A cursor walking steadily across the display. */
const CURSOR_TRACK = {
  samples: Array.from({ length: 200 }, (_, i) => ({
    t: i * 50,
    x: 200 + i * 8,
    y: 400 + i * 4,
  })),
  display: { width: 2560, height: 1440 },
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

  it('samples a transition once per frame of its blurred rate', () => {
    // A transition block is encoded at BLUR_INPUT_FPS so that `tmix` has
    // six distinct frames to average. Six copies of one scale average to
    // that scale, so a stream sampled any coarser than the rate it is
    // encoded at would come out sharp for part of every frame and
    // smeared for the rest.
    const { blocks } = planOnly();
    const scaleIn = blocks[1].motion!.samples;
    const step = 1000 / BLUR_INPUT_FPS;
    expect(scaleIn[0].tMs).toBe(blocks[1].startMs);
    for (let i = 1; i < scaleIn.length; i++) {
      expect(scaleIn[i].tMs - scaleIn[i - 1].tMs).toBeCloseTo(step, 9);
    }
    expect(scaleIn.at(-1)!.tMs).toBeLessThan(blocks[1].endMs);
  });

  it('leaves a block that only pans on the follow cadence', () => {
    // The fine cadence buys smear, and only a moving zoom has any. A
    // block that only pans would pay six times the commands for a
    // picture nothing downstream would blend.
    const { blocks } = planOnly(
      { followCursor: true, zoomClips: [] },
      CURSOR_TRACK,
    );
    const samples = blocks[0].motion!.samples;
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i].tMs - samples[i - 1].tMs).toBe(33);
    }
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
  it('keeps panning while the screen is scaling', () => {
    const { blocks } = planOnly(
      { zoomClips: [{ ...CLIP, followCursor: true }] },
      CURSOR_TRACK,
    );
    const scaleIn = blocks.find((b) => b.motion?.scales)!.motion!.samples;
    const offsets = new Set(scaleIn.map((s) => s.offsetX));
    expect(offsets.size).toBeGreaterThan(5);
    // And scaling at the same time, on the shared curve.
    expect(scaleIn[0].zoom).toBeLessThan(1.1);
    expect(scaleIn.at(-1)!.zoom).toBeGreaterThan(1.9);
  });

  it('pans a transition exactly as it panned before the blur', () => {
    // The scale steps six times per output frame; the pan must not. The
    // smoother is a per-step exponential, so advancing it once per blur
    // frame would make the framing chase the cursor six times as hard
    // inside a transition as over the hold either side of it — a change
    // of pan character arriving at both seams alongside the smear.
    //
    // 396ms rather than the default 400 so the comparison can be exact:
    // every block starts its own tick grid at its own start, the way
    // they always have, so only a transition that is a whole number of
    // ticks long hands the hold after it a grid the same clip without a
    // transition also lands on. Both smoothers have then taken the same
    // steps from the same seed, and the pan they arrive at is the same
    // number rather than merely a close one.
    const clip = { ...CLIP, followCursor: true, transitionInMs: 396 };
    const { blocks } = planOnly({ zoomClips: [clip] }, CURSOR_TRACK);
    const { blocks: reference } = planOnly(
      { zoomClips: [{ ...clip, transitionInMs: 0 }] },
      CURSOR_TRACK,
    );
    const scaleIn = blocks[1].motion!.samples;
    const hold = blocks[2].motion!.samples;
    const held = reference[1].motion!.samples.find(
      (sample) => sample.tMs === hold[0].tMs,
    );
    expect(held).toBeDefined();
    expect(hold[0].offsetX).toBe(held!.offsetX);
    expect(hold[0].offsetY).toBe(held!.offsetY);
    // And the transition really was sampled finely — otherwise the
    // assertion above would pass on a stream that never got the blur
    // cadence in the first place.
    expect(scaleIn.length).toBeGreaterThan(70);
  });

  it('does not snap the cursor back at a transition boundary', () => {
    // The three blocks are one clip and pan as one path. Seeding the
    // smoothing buffer per block instead of per clip would jerk the
    // framing at both internal seams — the thing `Preview.tsx` keys its
    // buffer on the clip to avoid.
    const { blocks } = planOnly(
      { zoomClips: [{ ...CLIP, followCursor: true }] },
      CURSOR_TRACK,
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

const graphFor = (overrides: Partial<ExportRequest['scenes'][number]> = {}) => {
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

describe('screenBlocksGraph', () => {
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

describe('motion blur in the export', () => {
  /**
   * How many frames of the CFR-30 screen stream a block's trim keeps.
   * Frames sit on a 1/OUTPUT_FPS grid and a block covers [start, end), so
   * this is what the block's `trim` hands the rest of the chain — and,
   * because consecutive blocks tile the scene, what they sum to is the
   * scene's own frame count.
   *
   * Measured against the bundled ffmpeg rather than derived on paper: a
   * 400ms block of a 30fps source trims to 12 frames and a 183ms one to
   * 5, and every scene below comes out of the real graph at exactly the
   * count this gives.
   */
  const sourceFrames = (b: { startMs: number; endMs: number }) =>
    frameAt(b.endMs) - frameAt(b.startMs);

  /**
   * What `fps=BLUR_INPUT_FPS` turns those into. The block it upsamples is
   * exact CFR at OUTPUT_FPS, so every source frame becomes the same whole
   * number of frames — 12 became 72 and 7 became 42 on the bundled
   * ffmpeg. This is the arithmetic that has to land: `tmix` emits one
   * frame per input frame and the `fps` after it decimates, so a rate
   * that is not exactly MOTION_BLUR_SAMPLES times the output's leaves a
   * part-frame at a concat seam.
   */
  const blurFrames = (b: { startMs: number; endMs: number }) =>
    sourceFrames(b) * (BLUR_INPUT_FPS / OUTPUT_FPS);

  const scalingBlocks = (blocks: ScreenBlock[]) =>
    blocks.filter((b) => b.motion?.scales);

  it('folds every transition block back onto a whole output frame', () => {
    // The named risk of the whole change: three blocks per clip is two
    // more concat seams, and a transition block whose blurred frames do
    // not divide by six leaves a part-frame at each of them — a hitch
    // introduced by the change that exists to remove one.
    const { blocks } = planOnly();
    const moving = scalingBlocks(blocks);
    expect(moving.map(sourceFrames)).toEqual([12, 12]);
    expect(moving.map(blurFrames)).toEqual([72, 72]);
    for (const block of moving) {
      expect(blurFrames(block) % MOTION_BLUR_SAMPLES).toBe(0);
      expect(blurFrames(block) / MOTION_BLUR_SAMPLES).toBe(sourceFrames(block));
    }
  });

  it('still folds one a cut left at some length nobody chose', () => {
    // A clean 400ms divides by anything. The lengths that actually
    // stress the arithmetic are the ones a trim produced, to the
    // millisecond — and the frame counts below are what the bundled
    // ffmpeg trims each of them to.
    for (const [cut, want] of [
      [{ start: 4000, end: 5217 }, [5, 12]],
      [{ start: 4000, end: 5333 }, [2, 12]],
      [{ start: 4000, end: 5111 }, [9, 12]],
      [{ start: 6883, end: 9000 }, [12, 8]],
    ] as const) {
      const subScenes = splitSceneByTrims(scene({ trimClips: [cut] }), []);
      const blocks = planScreenBlocks(
        subScenes[0],
        CANVAS,
        undefined,
        0,
        CANVAS.width,
        CANVAS.height,
      );
      const moving = scalingBlocks(blocks);
      expect(moving.map(sourceFrames)).toEqual(want);
      for (const block of moving) {
        expect(blurFrames(block) % MOTION_BLUR_SAMPLES).toBe(0);
        expect(blurFrames(block) / MOTION_BLUR_SAMPLES).toBe(
          sourceFrames(block),
        );
      }
    }
  });

  it('drops a transition a cut left shorter than one frame', () => {
    // The planner's guard against an empty block is in milliseconds, and
    // ten of them is not a frame. Rendered anyway, the block contributes
    // no frames of its own but still pushes one background frame through
    // its overlay — a frame the scene did not come in with, at a concat
    // seam, which is the hitch this ticket is here to avoid.
    const sub = splitSceneByTrims(
      scene({ trimClips: [{ start: 4000, end: 5390 }] }),
      [],
    )[0];
    const blocks = planScreenBlocks(
      sub,
      CANVAS,
      undefined,
      0,
      CANVAS.width,
      CANVAS.height,
    );
    const scaleIn = scalingBlocks(blocks)[0];
    expect(scaleIn.endMs - scaleIn.startMs).toBe(10);
    expect(sourceFrames(scaleIn)).toBe(0);
    const chain = screenBlocksGraph(
      blocks,
      0,
      CANVAS.width,
      CANVAS.height,
      'screen',
    )!.chain;
    expect(chainsOf(chain).filter((c) => c.includes('tmix'))).toHaveLength(1);
    expect(chain).toContain(`concat=n=${blocks.length - 1}`);
  });

  it('still hands the scene back the frames it came in with', () => {
    // The durations already have to sum to the scene's; so do the frame
    // counts, which is the same statement in the units a concat seam
    // actually shows a hitch in.
    for (const clips of [
      [CLIP],
      [{ ...CLIP, transitionInMs: 1000, transitionOutMs: 1000 }],
      [CLIP, { ...CLIP, start: 7000, end: 8000 }],
    ]) {
      const { sub, blocks } = planOnly({ zoomClips: clips });
      const total = blocks.reduce((sum, b) => sum + sourceFrames(b), 0);
      expect(total).toBe(sourceFrames({ startMs: 0, endMs: sub.end - sub.start }));
    }
  });

  it('runs a transition block up to the rate its six-frame mix needs', () => {
    // `tmix` is a sliding average that emits one frame per input frame,
    // so the decimation back to OUTPUT_FPS is what sets the input rate:
    // six frames per output frame means six times the rate. Six is the
    // preview's draw count, and matching it is the point.
    expect(BLUR_INPUT_FPS).toBe(OUTPUT_FPS * MOTION_BLUR_SAMPLES);
    const chain = graphFor();
    const smeared = chainsOf(chain).filter((c) => c.includes('tmix'));
    expect(smeared).toHaveLength(2);
    for (const c of smeared) {
      expect(c).toContain(`tmix=frames=${MOTION_BLUR_SAMPLES}`);
      expect(c).toContain(`fps=${OUTPUT_FPS}`);
    }
    // And the stream it mixes was encoded at that rate, commands and
    // background alike — six copies of one frame average to that frame.
    const upsampled = chainsOf(chain).filter((c) =>
      c.includes(`fps=${BLUR_INPUT_FPS}`),
    );
    expect(upsampled).toHaveLength(2);
    for (const c of upsampled) expect(c).toContain('sendcmd');
    const fastBg = chainsOf(chain).filter((c) =>
      c.includes(`r=${BLUR_INPUT_FPS}`),
    );
    expect(fastBg).toHaveLength(2);
  });

  it('leaves the hold and the scene’s own footage sharp', () => {
    // Blur is a chain the transition blocks carry and nothing else does.
    // A smear on the hold would be movement invented where there is
    // none, and the cam bubble, the captions and the cursor overlay are
    // all composited downstream of this graph entirely.
    const chain = graphFor();
    const still = chainsOf(chain).filter(
      (c) => c.includes('color=') && !c.includes(`r=${BLUR_INPUT_FPS}`),
    );
    expect(still).toHaveLength(3);
    expect(chainsOf(chain).filter((c) => c.includes('tmix'))).toHaveLength(2);
    const sharp = graphFor({
      zoomClips: [{ ...CLIP, transitionInMs: 0, transitionOutMs: 0 }],
    });
    expect(sharp).not.toContain('tmix');
    expect(sharp).not.toContain(`fps=${BLUR_INPUT_FPS}`);
  });

  it('lets the video decide how long a block is', () => {
    // The background is generated a frame longer than the block, so the
    // trim is always the shorter of the overlay's two inputs and the
    // block is exactly as long as the frames it kept. Left the other way
    // round every block comes out a frame long — and with three blocks
    // per clip, a scene drifts further from its own length at every
    // seam.
    for (const c of chainsOf(graphFor()).filter((c) => c.includes('overlay'))) {
      expect(c).toContain('shortest=1');
    }
  });

  it('pins every block’s background to the rate that block runs at', () => {
    // `overlay` emits one frame per frame of its main input, and that is
    // the background. Unpinned it defaults to 25fps, which used to make
    // every block a 25fps stream that the encoder then duplicated frames
    // out of to reach 30 — and would now make a transition block's
    // six-frame mix average frames the screen never passed through.
    for (const c of chainsOf(graphFor()).filter((c) => c.startsWith('color='))) {
      expect(c).toMatch(
        new RegExp(`:r=(${OUTPUT_FPS}|${BLUR_INPUT_FPS}):`),
      );
    }
  });

  it('aims each command at the frame it describes', () => {
    // sendcmd fires a command on the first frame at or past its
    // timestamp. At the blur rate a command written on its own frame's
    // timestamp lands a rounding error either side of it, so commands
    // pair up on one frame and leave the next unchanged — the scale then
    // steps every second frame and `tmix` averages three doubled samples
    // instead of six. Half a step early is unambiguous.
    const stream = commandStreams(graphFor()).find((c) => c.startsWith('0.000'));
    expect(stream).toBeDefined();
    const times = stream!
      .split(';')
      .map((interval) => Number(interval.split(' ')[0]));
    const step = 1 / BLUR_INPUT_FPS;
    expect(times[0]).toBe(0);
    for (let i = 1; i < times.length; i++) {
      // The frame this command is for sits at i * step; the command
      // itself sits half a step in front of it.
      expect(times[i]).toBeCloseTo(i * step - step / 2, 3);
    }
  });
});

/** A `PlannedScene` with no unresolved fields, for `sceneFilterGraph`. */
function planned(
  overrides: Partial<ExportRequest['scenes'][number]> = {},
): PlannedScene {
  const s = scene(overrides);
  return {
    ...s,
    zoomClips: s.zoomClips.map((c) => ({
      ...c,
      authoredStart: c.start,
      authoredEnd: c.end,
    })),
  } as unknown as PlannedScene;
}

describe('sceneFilterGraph ground', () => {
  it('cover-crops a wallpaper to the canvas when a background is set', () => {
    const g = sceneFilterGraph(
      planned({ layout: 'screen-only' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      // screen input 0, wallpaper input 3.
      0,
      null,
      undefined,
      0,
      3,
      'outv',
      { width: 0, height: 0 },
      false,
    );
    // The ground opens on the image input, scaled to cover and cropped to
    // the canvas — the exact crop `backgroundCoverRect` gives the preview.
    expect(g).toContain(
      '[3:v]scale=1080:1920:force_original_aspect_ratio=increase,' +
        'crop=1080:1920,format=yuv420p,setsar=1[ground]',
    );
    // The screen composites onto that ground, not onto black.
    expect(g).toContain('[ground][scscreen0]overlay');
    expect(g).not.toContain('color=c=black');
  });

  it('renders on black and is unchanged when no background resolves', () => {
    const g = sceneFilterGraph(
      planned({ layout: 'screen-only' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      null,
      undefined,
      0,
      null,
      'outv',
      { width: 0, height: 0 },
      false,
    );
    // Identical to the graph shipped before this feature.
    expect(g).toContain('color=c=black:s=1080x1920');
    expect(g).not.toContain('[ground]');
  });

  it('paints every layout with the ground, including cam-only', () => {
    const g = sceneFilterGraph(
      planned({ layout: 'cam-only' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      null,
      // cam input 0, wallpaper input 2.
      0,
      undefined,
      0,
      2,
      'outv',
      { width: 0, height: 0 },
      false,
    );
    expect(g).toContain(
      '[2:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920',
    );
    expect(g).toContain('[ground][sc_cam]overlay');
  });

  it('slices the ground per region in a split layout', () => {
    const g = sceneFilterGraph(
      planned({ layout: 'split-horizontal' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      1,
      undefined,
      0,
      2,
      'outv',
      { width: 0, height: 0 },
      false,
    );
    // Portrait split: screen on the top half, cam on the bottom half —
    // the ground is cropped to each so the wallpaper stays continuous.
    expect(g).toContain('[ground]crop=1080:960:0:0[gnd_0_0_1080_960]');
    expect(g).toContain('[ground]crop=1080:960:0:960[gnd_0_960_1080_960]');
  });

  it('composites zoom blocks onto the ground too', () => {
    const g = sceneFilterGraph(
      planned({ zoomClips: [CLIP] }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      null,
      undefined,
      0,
      3,
      'outv',
      { width: 0, height: 0 },
      false,
    );
    // Segmented screens still draw over the wallpaper, not black.
    expect(g).toContain('[ground][scscreen');
    expect(g).not.toContain('color=c=black');
  });
});

/**
 * The filter graph the export renders the card through — the same
 * rounded-box `geq` mask and the same blurred, 30%-black shadow the
 * preview draws, built once and shared between the card and its shadow.
 */
describe('sceneFilterGraph draws the card', () => {
  const SOURCE = { width: 2560, height: 1440 };

  /** A screen-only graph with a chosen background and a known wallpaper. */
  function cardGraph(overrides: Partial<ExportRequest['scenes'][number]> = {}) {
    return sceneFilterGraph(
      planned({ layout: 'screen-only', ...overrides }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      null,
      undefined,
      0,
      3, // wallpaper input present
      'outv',
      SOURCE,
      true,
    );
  }

  it('rounds the card with the shared box distance field', () => {
    const g = cardGraph();
    // The card's corners are cut by `alphamerge` of the rounded-box mask —
    // the exact technique the bubble uses, with the box distance field in
    // place of the circle's plain `hypot`.
    expect(g).toContain('alphamerge');
    // The radius is the card style's `cornerRadiusRatio` (32/1080) of the
    // canvas min dimension (1080) → 32px.
    expect(g).toContain(
      "geq=lum='if(lte(hypot(max(0,abs(X-W/2)-(W/2-32.0000))," +
        "max(0,abs(Y-H/2)-(H/2-32.0000))),32.0000),255,0)'",
    );
  });

  it('lays a blurred 30%-black shadow down before the card', () => {
    const g = cardGraph();
    // The shadow is the card's mask blurred and dropped to the card
    // style's 0.3 opacity. The blur radius is the card style's
    // `shadowBlurRatio` (0.04) of the canvas min dimension (1080) → 43.2px.
    expect(g).toContain('gblur=sigma=43.20');
    expect(g).toContain('colorchannelmixer=aa=0.300');
  });

  it('composites the card onto its ground, not the screen onto the ground', () => {
    const g = cardGraph();
    // The screen no longer composites straight onto the wallpaper; it is
    // wrapped in the card (and the shadow) first.
    expect(g).not.toContain('[ground][scscreen0]overlay');
    expect(g).toContain('[ground][sf_screen]overlay');
  });

  it('draws the card in split and bubble layouts too', () => {
    // Split and bubble need a cam input present, or the branch falls back
    // to the bare ground. Provide one so the screen still renders as a card.
    const split = sceneFilterGraph(
      planned({ layout: 'split-horizontal' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      1,
      undefined,
      0,
      3,
      'outv',
      SOURCE,
      true,
    );
    const bubble = sceneFilterGraph(
      planned({ layout: 'screen-with-bubble' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      1,
      undefined,
      0,
      3,
      'outv',
      SOURCE,
      true,
    );
    expect(split).toContain('colorchannelmixer=aa=0.300');
    expect(bubble).toContain('colorchannelmixer=aa=0.300');
  });

  it('leaves None (hasBackground false) rendering the screen edge to edge', () => {
    // A project with no background must export exactly as it did before
    // this feature — the screen composites straight onto the wallpaper or
    // black, and no card mask or shadow appears.
    const g = sceneFilterGraph(
      planned({ layout: 'screen-only' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      null,
      undefined,
      0,
      3,
      'outv',
      SOURCE,
      false,
    );
    expect(g).toContain('[ground][scscreen0]overlay');
    expect(g).not.toContain('colorchannelmixer=aa=0.300');
    expect(g).not.toContain('gblur=sigma');
  });

  it('draws no card while the source dimensions are still zero', () => {
    // The preview holds off the card until the video reports its size, and
    // the export must too — no guessed card over a buffering frame.
    const g = sceneFilterGraph(
      planned({ layout: 'screen-only' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      null,
      undefined,
      0,
      3,
      'outv',
      { width: 0, height: 0 },
      true,
    );
    expect(g).toContain('[ground][scscreen0]overlay');
    expect(g).not.toContain('colorchannelmixer=aa=0.300');
  });

  it('leaves split and bubble None exports card-free too', () => {
    // The "no card in None" guarantee has to hold for every layout the
    // card draws in, not just screen-only — a project with no background
    // exports exactly as it did before this feature everywhere.
    const split = sceneFilterGraph(
      planned({ layout: 'split-horizontal' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      1,
      undefined,
      0,
      3,
      'outv',
      SOURCE,
      false,
    );
    const bubble = sceneFilterGraph(
      planned({ layout: 'screen-with-bubble' }),
      CANVAS.width,
      CANVAS.height,
      'portrait',
      0,
      1,
      undefined,
      0,
      3,
      'outv',
      SOURCE,
      false,
    );
    for (const g of [split, bubble]) {
      expect(g).not.toContain('colorchannelmixer=aa=0.300');
      expect(g).not.toContain('gblur=sigma');
    }
    // The screen still composites straight onto its region ground.
    expect(split).toContain('[gnd_0_0_1080_960][scscreen0]overlay');
    expect(bubble).toContain('[ground][scscreen0]overlay');
  });
});

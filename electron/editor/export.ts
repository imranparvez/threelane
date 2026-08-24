import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ffmpegBinary } from '../ffmpeg';
import {
  CAPTION_STYLE,
  readCaptionFontMetrics,
  splitCuesBySubScene,
  survivingRanges,
  toSubtitleFile,
  type CaptionFontMetrics,
  type Cue,
} from '@shared/captions';
import {
  MOTION_BLUR_SAMPLES,
  OUTPUT_FPS,
  screenPoseAt,
  type ZoomPose,
} from '@shared/zoom';
import { captionFontsDir, backgroundsDir } from '../captions/binary';
import {
  cardShadow,
  screenCardRect,
  type CardRect,
  type CardShadow,
  type Rect,
  type Size,
} from '@shared/background';

/**
 * Scene-by-scene MP4 export.
 *
 * Strategy: render each scene to its own temp MP4 via a single ffmpeg
 * invocation (one complex filter graph), then concat all the scene MP4s
 * with the concat demuxer. This keeps each filter graph small and avoids
 * one-giant-graph debugging hell.
 *
 * Tradeoff: we transcode twice for long projects (once per scene, once for
 * concat). For v1 correctness > speed. We can switch to a single pass
 * later if exports feel slow.
 */

export interface ExportSourceTransform {
  fit: 'contain' | 'cover';
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export interface ExportZoomClip {
  start: number;
  end: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
  followCursor: boolean;
  /** How long the screen takes to scale into this clip's framing, and to
   *  scale back out of it. Both live inside `[start, end]`, so a clip's
   *  effect footprint is exactly the rectangle the creator drew. */
  transitionInMs: number;
  transitionOutMs: number;
}

export interface ExportTrimClip {
  start: number;
  end: number;
}

export interface ExportRequest {
  projectId: string;
  projectName?: string;
  /** Absolute path chosen by the user via a save dialog. The IPC layer
   *  resolves this before calling exportProject — export never prompts. */
  outputPath: string;
  /**
   * The project's chosen wallpaper, the bare filename persisted in the
   * manifest — or `null`/`undefined` for None. The exporter resolves it
   * against `backgroundsDir()`; a name with no matching file on disk falls
   * back to black and the export still succeeds. A missing wallpaper is a
   * cosmetic loss, never a failed render.
   */
  background?: string | null;
  canvas: { width: number; height: number };
  scenes: {
    id: string;
    start: number;
    end: number;
    layout:
      | 'screen-only'
      | 'cam-only'
      | 'mobile-only'
      | 'split-horizontal'
      | 'screen-with-bubble';
    bubbleCorner: 'tl' | 'tr' | 'bl' | 'br';
    /** Which track fills the cam slot in split/bubble layouts. */
    secondarySource: 'cam' | 'mobile';
    audioSource: string | null;
    screenTransform: ExportSourceTransform;
    camTransform: ExportSourceTransform;
    /** Baseline cursor-follow for the scene (applied outside zoom clips). */
    followCursor: boolean;
    /** Ordered non-overlapping zoom effect clips. Non-intersecting gaps
     *  fall back to the scene baseline. */
    zoomClips: ExportZoomClip[];
    /** Cut ranges the exporter must omit from the output. Applied by
     *  splitting the scene into surviving sub-scenes before rendering —
     *  see `splitSceneByTrims`. */
    trimClips: ExportTrimClip[];
  }[];
  tracks: {
    id: string;
    offsetMs: number;
    durationMs: number;
    filePath?: string;
    /**
     * The recording's intrinsic pixel dimensions, populated by the
     * renderer from the loaded `<video>` element. The export planner needs
     * them to compute the screen's card, and it has no honest way to guess
     * them. Absent (or zero) on a track that isn't the screen, and on the
     * screen until its metadata has loaded; zero makes both renderers fall
     * back to the edge-to-edge rect, so they stay in step while the video
     * is still buffering.
     */
    width?: number;
    height?: number;
  }[];
  orientation: 'portrait' | 'landscape' | 'square';
  /** Recorded cursor samples (ms are screen-track local, not output). The
   *  exporter uses these for follow-cursor segmentation. Absent → follow
   *  falls back to the static offset on the clip/scene. */
  cursorTrack?: {
    samples: { t: number; x: number; y: number }[];
    display: { width: number; height: number };
  };
  /**
   * Cues per scene, on each scene's own post-cut clock. Absent when
   * captions are off.
   *
   * Resolved by the editor, not here. The preview drew these exact cues;
   * re-deriving them at export time would give the two renderers a second
   * chance to disagree, which is the one failure this feature is shaped to
   * avoid.
   */
  captions?: { sceneId: string; cues: Cue[] }[];
}

/**
 * A zoom clip as the planner sees it: the range it now occupies, plus the
 * range the creator drew.
 *
 * The two differ only when a trim cut through the clip. The transition
 * curve is always measured against the authored pair and the blocks are
 * always placed against the other, so a truncated clip renders a *slice*
 * of the curve it would have had rather than a re-fitted one. That is
 * what keeps the invalid pair — transitions longer than the clip holding
 * them — from ever being constructed here, and so what lets both
 * renderers stay free of render-time clamping.
 */
interface PlannedZoomClip extends ExportZoomClip {
  authoredStart: number;
  authoredEnd: number;
}

/** A scene whose zoom clips remember the range they were drawn over. */
export type PlannedScene = Omit<ExportRequest['scenes'][number], 'zoomClips'> & {
  zoomClips: PlannedZoomClip[];
};

/** A scene ready to render: no cuts left, and the cues for its own range. */
type SubScene = PlannedScene & { cues: Cue[] };

/**
 * Filter sub-graph that frames a single source at target W×H, applying the
 * (fit, zoom, offsetX, offsetY) transform — equivalent to the canvas
 * compositor's `drawWithTransform` logic.
 *
 * 1. Build a black W×H background of the scene's duration.
 * 2. Scale source with fit flag at (W*zoom, H*zoom) — produces an image
 *    at least/at most covering the zoomed target.
 * 3. Overlay the scaled source on the background, centering it and
 *    shifting by offset * target dimensions.
 *
 * The overlay filter clips automatically to the background, so we don't
 * need an explicit crop step.
 */
function transformedSource(
  inputLabel: string,
  targetW: number,
  targetH: number,
  t: ExportSourceTransform,
  durationSec: number,
  suffix: string,
  /** Background the source composites onto. When omitted the helper
   *  generates its own solid-black background, so a project with no
   *  wallpaper produces the exact graph it did before this feature. When
   *  present it is a `targetW`×`targetH` crop of the scene's ground
   *  (wallpaper or black) the caller resolved — the source draws the same
   *  way whether the ground behind it is a still image or black. */
  bgLabel?: string,
): { chain: string; outLabel: string } {
  const fitFlag =
    t.fit === 'cover'
      ? 'force_original_aspect_ratio=increase'
      : 'force_original_aspect_ratio=decrease';
  const zoom = Math.max(0.1, t.zoom);
  const zW = Math.max(1, Math.round(targetW * zoom));
  const zH = Math.max(1, Math.round(targetH * zoom));
  const offX = t.offsetX.toFixed(4);
  const offY = t.offsetY.toFixed(4);
  const sc = `sc_${suffix}`;
  const fr = `fr_${suffix}`;
  // Overlay clips to the background bounds so anything panned off-frame
  // just disappears — same visual as the canvas compositor's target-rect
  // clipping. The expression is identical whether the ground behind the
  // screen is a wallpaper crop or solid black, so build it once.
  const overlayOpts =
    `x=(${targetW}-w)/2+(${offX})*${targetW}:` +
    `y=(${targetH}-h)/2+(${offY})*${targetH}`;
  const scaleChain = `[${inputLabel}]scale=${zW}:${zH}:${fitFlag}[${sc}]`;
  if (bgLabel) {
    const chain = `${scaleChain};[${bgLabel}][${sc}]overlay=${overlayOpts}[${fr}]`;
    return { chain, outLabel: `[${fr}]` };
  }
  const bg = `bg_${suffix}`;
  const chain =
    `color=c=black:s=${targetW}x${targetH}:d=${durationSec.toFixed(3)}[${bg}];` +
    `${scaleChain};[${bg}][${sc}]overlay=${overlayOpts}[${fr}]`;
  return { chain, outLabel: `[${fr}]` };
}

/**
 * Cursor-follow math ported from `src/editor/cursorFollow.ts` — kept in
 * sync manually so the exporter doesn't have to import renderer code.
 * Computes the `offsetX`/`offsetY` that centers the zoomed view on the
 * cursor, clamped so the viewport stays inside the source.
 */
function followOffset(
  cursor: { x: number; y: number },
  source: { width: number; height: number },
  target: { width: number; height: number },
  transform: ExportSourceTransform,
): { offsetX: number; offsetY: number } {
  if (source.width === 0 || source.height === 0) {
    return { offsetX: 0, offsetY: 0 };
  }
  const fitScale =
    transform.fit === 'cover'
      ? Math.max(target.width / source.width, target.height / source.height)
      : Math.min(target.width / source.width, target.height / source.height);
  const scale = fitScale * transform.zoom;
  const scaledW = source.width * scale;
  const scaledH = source.height * scale;
  const desiredX = (scale * (source.width / 2 - cursor.x)) / target.width;
  const desiredY = (scale * (source.height / 2 - cursor.y)) / target.height;
  const maxX = Math.max(0, (scaledW - target.width) / (2 * target.width));
  const maxY = Math.max(0, (scaledH - target.height) / (2 * target.height));
  return {
    offsetX: Math.max(-maxX, Math.min(maxX, desiredX)),
    offsetY: Math.max(-maxY, Math.min(maxY, desiredY)),
  };
}

/**
 * Binary-search a cursor sample list for time `ms` and linearly interpolate.
 * Mirrors `cursorAt` in the renderer.
 */
function cursorAtMs(
  samples: { t: number; x: number; y: number }[],
  ms: number,
): { x: number; y: number } | null {
  if (samples.length === 0) return null;
  if (ms <= samples[0].t) return { x: samples[0].x, y: samples[0].y };
  const last = samples[samples.length - 1];
  if (ms >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (samples[mid].t <= ms) lo = mid;
    else hi = mid - 1;
  }
  const a = samples[lo];
  const b = samples[Math.min(lo + 1, samples.length - 1)];
  if (b.t === a.t) return { x: a.x, y: a.y };
  const f = (ms - a.t) / (b.t - a.t);
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/**
 * Cursor sampling interval for follow-cursor, in ms. Each tick emits
 * one (offsetX, offsetY) waypoint that drives the block's overlay
 * position via `sendcmd` at export time.
 *
 * Must match the output frame interval (1000/fps) or finer. `sendcmd`
 * applies each command instantly and holds the new x/y until the next
 * command fires — so at a sampling interval of 200 ms and an output
 * rate of 30 fps, 6 consecutive frames render at the same overlay
 * position before snapping to the next sample. In zoom-clip regions
 * the zoom factor amplifies the visible step, making the panning look
 * chunky. Sampling once per output frame (≈33 ms at 30 fps) gives
 * every frame its own position and the motion reads as continuous.
 *
 * Prior to v0.2.1 each sample became its own split+trim+scale+overlay
 * sub-chain, so a 230 s follow scene built 1149 segments × 5 filters
 * plus a 1149-way split; ffmpeg's filter allocator died mid-graph with
 * "Failed to configure output pad on Parsed_scale_N / Error
 * reinitializing filters". The current block-level graph keeps filter
 * count linear in the number of zoom clips (typically ≤10), not in
 * sample count — sample count only grows the `sendcmd` command
 * string, which scales cheaply: a 230 s scene at 33 ms produces ~7k
 * commands totalling ~500 KB of argv, well under the 1 MB macOS
 * ARG_MAX limit.
 *
 * Transition blocks step faster than this — see BLUR_SAMPLE_MS — but
 * only for as long as a transition lasts, which is a fixed few hundred
 * milliseconds per clip rather than a share of the scene.
 */
const FOLLOW_SAMPLE_MS = 33;

/** Temporal smoothing factor — matches the preview's 0.25 exponential
 *  smoothing so previewed and exported follow paths look the same. */
const FOLLOW_SMOOTH_ALPHA = 0.25;

/**
 * What a transition block is encoded at while it is being smeared.
 *
 * `tmix` is a sliding average that emits one frame per input frame, so
 * the decimation back to `OUTPUT_FPS` is what sets this: an output frame
 * has to be the mean of the `MOTION_BLUR_SAMPLES` frames that make it
 * up, and it is only their mean if the rate is exactly that multiple.
 * At any other rate the mixing windows overlap or leave gaps, and the
 * decimation stops landing on whole frames — a part-frame at a concat
 * seam, which is a hitch at a transition boundary.
 *
 * Six is the number of alpha draws the preview smears with, so the two
 * renderers average the same six slices of the same step. Measured on
 * the bundled ffmpeg: a 400ms transition block trims to 12 frames,
 * upsamples to 72, and comes back out of `tmix=frames=6,fps=30` at 12.
 */
export const BLUR_INPUT_FPS = OUTPUT_FPS * MOTION_BLUR_SAMPLES;

/**
 * How often a transition block's `sendcmd` stream steps, in ms — once per
 * frame of the rate the block is encoded at, because six copies of one
 * scale average to that scale and a coarser stream would come out sharp
 * for part of every output frame and smeared for the rest.
 *
 * Paid for only over a transition: a 400ms one on a 30 second clip buys
 * 72 samples, not 900.
 */
const BLUR_SAMPLE_MS = 1000 / BLUR_INPUT_FPS;

/**
 * Which frame of the scene's screen stream a scene-relative moment falls
 * on. The stream is exact CFR, so a moment's frame is the only thing a
 * block boundary can honestly mean, and rounding every boundary the same
 * way is what makes consecutive blocks tile: each frame lands in exactly
 * one block and the concat gives the scene back the length it came in
 * with.
 */
export function frameAt(ms: number): number {
  return Math.round((ms / 1000) * OUTPUT_FPS);
}

/**
 * Where the screen is framed at one sampled moment: the pose that moment's
 * `sendcmd` interval writes into the block's filters.
 *
 * `tMs` is scene-relative, like every other time in the planner.
 */
export interface PoseSample {
  tMs: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
}

/**
 * One contiguous run of the scene's screen stream.
 *
 * `motion` is null on a block whose framing never moves, which renders as
 * a plain scale + overlay. Otherwise each sample becomes one `sendcmd`
 * interval: the overlay's `x`/`y` always, and — when `scales` is set,
 * which is to say on a zoom clip's two transition blocks — the scale's
 * `w`/`h` alongside them. The two travel in one slot because they are one
 * fact: there is no such thing as a block that scales without a sample
 * stream to scale from.
 *
 * `scales` is also what decides whether the block is smeared, for the
 * same reason: the blur is the block's own scaling averaged over an
 * output frame, so a block without a moving scale has nothing to smear
 * and carries none of the chain.
 *
 * Times are scene-relative (ms from scene.start). Sample `tMs` values are
 * too, and always fall within [startMs, endMs).
 */
export interface ScreenBlock {
  startMs: number;
  endMs: number;
  base: ExportSourceTransform;
  motion: { samples: PoseSample[]; scales: boolean } | null;
}

/**
 * The three stretches a zoom clip's curve is made of, scene-relative and
 * measured against the range the creator drew: scale in, hold, scale out.
 *
 * They tile the authored range by construction even when the two
 * transitions overlap — which a manifest from an older or hand-edited
 * source can still ask for — because the boundaries are ordered rather
 * than the durations shortened. The in transition winning the overlap is
 * the same precedence `transitionPhaseAt` applies inside `@shared/zoom`,
 * so the blocks and the curve never disagree about which phase a moment
 * belongs to. Nothing here rewrites a duration: the curve each block
 * samples is still the full authored one.
 */
function clipPhases(
  clip: PlannedZoomClip,
  sceneStart: number,
): { phase: 'in' | 'hold' | 'out'; startMs: number; endMs: number }[] {
  const start = clip.authoredStart - sceneStart;
  const end = clip.authoredEnd - sceneStart;
  const inEnd = Math.min(start + clip.transitionInMs, end);
  const outStart = Math.max(end - clip.transitionOutMs, inEnd);
  return [
    { phase: 'in', startMs: start, endMs: inEnd },
    { phase: 'hold', startMs: inEnd, endMs: outStart },
    { phase: 'out', startMs: outStart, endMs: end },
  ];
}

/**
 * Break a scene up into screen-transform blocks honoring zoom clips and
 * cursor-follow. Algorithm:
 *
 *   1. Walk the scene's timeline inserting zoom-clip boundaries as cuts
 *      (everything outside clips uses scene.screenTransform). Each zoom
 *      clip becomes *three* blocks — scale in, hold, scale out — because
 *      only the two transitions have a moving zoom to pay for. A block
 *      whose stretch a trim ate entirely is not emitted: an empty block
 *      is a concat seam with nothing between it and the next.
 *   2. Attach a `samples` array to every block whose framing moves. On a
 *      follow block that is the cursor path, sampled at
 *      FOLLOW_SAMPLE_MS, with the same exponential smoothing the preview
 *      uses (alpha = FOLLOW_SMOOTH_ALPHA). On a transition block it is
 *      the pose `@shared/zoom` puts the screen at — the same function
 *      the preview canvas asks, which is what makes the two agree by
 *      construction rather than by a comment claiming they do — sampled
 *      at BLUR_SAMPLE_MS, because a transition block is encoded fast and
 *      averaged back down and the averaging needs a distinct frame to
 *      work with each time.
 *
 * The two cadences are independent. A transition's pan still walks the
 * follow waypoints, six blur samples at a time, so a clip pans the same
 * way through its transitions as it does over its hold — the smoother is
 * a per-step exponential and stepping it six times as often inside a
 * transition would visibly tighten the framing's grip on the cursor for
 * as long as the transition lasted.
 *
 * The smoothing buffer is seeded once per *run* rather than once per
 * block, so a clip's three blocks pan as one continuous path. Seeding per
 * block would snap the cursor back at both transition boundaries, which
 * is exactly what `Preview.tsx` avoids by keying its buffer on the clip
 * rather than on the frame.
 *
 * The preview reads the video element's natural size for source dims;
 * we don't have that at export time without an ffprobe pass. Assume the
 * cursor track's display.width/height are a good proxy — screens
 * recorded via desktopCapturer match the display's backing resolution
 * up to rounding.
 */
export function planScreenBlocks(
  scene: PlannedScene,
  canvas: { width: number; height: number },
  cursorTrack: ExportRequest['cursorTrack'] | undefined,
  screenOffsetMs: number,
  /** W/H of the screen-transform's target rect — canvas-sized in
   *  screen-only layouts, half-canvas in split, etc. Clamp math differs
   *  per layout, so the caller supplies it. */
  targetW: number,
  targetH: number,
): ScreenBlock[] {
  const durMs = scene.end - scene.start;
  const clipsSorted = [...scene.zoomClips].sort((a, b) => a.start - b.start);

  // Build a "blocks" list — contiguous runs with a single base transform
  // plus a flag for whether cursor-follow is on.
  interface Block {
    startMs: number; // scene-relative
    endMs: number;
    base: ExportSourceTransform;
    follow: boolean;
    /** The clip this block belongs to and which part of its curve it
     *  covers — both null on the scene's own baseline. */
    clip: PlannedZoomClip | null;
    phase: 'in' | 'hold' | 'out' | null;
    /** Blocks sharing a pan share one cursor-smoothing pass. A clip's
     *  three blocks are one pan; every baseline stretch is its own. */
    panId: number;
  }
  const blocks: Block[] = [];
  let cursor = 0;
  let nextPanId = 0;
  for (const clip of clipsSorted) {
    const clipStart = Math.max(0, clip.start - scene.start);
    const clipEnd = Math.min(durMs, clip.end - scene.start);
    if (clipEnd <= cursor) continue;
    if (clipStart > cursor) {
      // Scene baseline block before this clip.
      blocks.push({
        startMs: cursor,
        endMs: clipStart,
        base: scene.screenTransform,
        follow: scene.followCursor,
        clip: null,
        phase: null,
        panId: nextPanId++,
      });
    }
    const base: ExportSourceTransform = {
      ...scene.screenTransform,
      zoom: clip.zoom,
      offsetX: clip.offsetX,
      offsetY: clip.offsetY,
    };
    const placedStart = Math.max(cursor, clipStart);
    const clipPanId = nextPanId++;
    for (const { phase, startMs, endMs } of clipPhases(clip, scene.start)) {
      // Placed against the range the trim left, not the authored one.
      const blockStart = Math.max(placedStart, startMs);
      const blockEnd = Math.min(clipEnd, endMs);
      if (blockEnd <= blockStart) continue;
      blocks.push({
        startMs: blockStart,
        endMs: blockEnd,
        base,
        follow: clip.followCursor,
        clip,
        phase,
        panId: clipPanId,
      });
    }
    cursor = clipEnd;
  }
  if (cursor < durMs) {
    blocks.push({
      startMs: cursor,
      endMs: durMs,
      base: scene.screenTransform,
      follow: scene.followCursor,
      clip: null,
      phase: null,
      panId: nextPanId++,
    });
  }

  // Attach samples to every block whose framing moves. Follow blocks
  // reuse the preview's exponential smoothing so preview and export pan
  // identically; transition blocks reuse the preview's curve, from
  // `@shared/zoom`, so they scale identically too.
  const out: ScreenBlock[] = [];
  const srcDim = cursorTrack?.display ?? { width: canvas.width, height: canvas.height };
  // The pose a clip's transitions travel from and return to.
  const scenePose: ZoomPose = {
    zoom: scene.screenTransform.zoom,
    offsetX: scene.screenTransform.offsetX,
    offsetY: scene.screenTransform.offsetY,
  };
  let smoothedX = 0;
  let smoothedY = 0;
  let seededPanId: number | null = null;
  for (const block of blocks) {
    const wantsFollow =
      block.follow && !!cursorTrack && cursorTrack.samples.length > 0;
    const scaling = block.phase === 'in' || block.phase === 'out';
    if (!wantsFollow && !scaling) {
      out.push({
        startMs: block.startMs,
        endMs: block.endMs,
        base: { ...block.base },
        motion: null,
      });
      continue;
    }
    const samples: PoseSample[] = [];
    // A scaling block steps once per frame of the rate it is encoded at,
    // because `tmix` needs six distinct frames to average. Everything
    // else steps once per output frame, which is all a pan can show.
    const stepMs = scaling ? BLUR_SAMPLE_MS : FOLLOW_SAMPLE_MS;
    // The pan keeps its own cadence whatever the block's is — see this
    // function's own note on the two cadences.
    let nextFollowMs = block.startMs;
    for (let t = block.startMs; t < block.endMs; t += stepMs) {
      // Where the screen is *heading* this sample: the clip's own
      // framing, or the cursor's if the clip follows it.
      let offsetX = block.base.offsetX;
      let offsetY = block.base.offsetY;
      if (wantsFollow) {
        // A waypoint is read at the waypoint's own time rather than at
        // the sample that noticed one was due, so a block produces the
        // same pan whatever cadence it is sampled at: a transition and
        // the hold beside it walk the same path at the same moments.
        // Between waypoints the lookup still happens, because whether
        // there is any cursor at this moment is a per-sample question —
        // a sample with none is framed by the clip, not by a stale pan.
        const due = t >= nextFollowMs;
        const trackMs = scene.start + (due ? nextFollowMs : t) - screenOffsetMs;
        const raw = cursorAtMs(cursorTrack.samples, trackMs);
        if (raw) {
          if (due) {
            nextFollowMs += FOLLOW_SAMPLE_MS;
            const target = followOffset(
              raw,
              srcDim,
              { width: targetW, height: targetH },
              block.base,
            );
            if (seededPanId !== block.panId) {
              smoothedX = target.offsetX;
              smoothedY = target.offsetY;
              seededPanId = block.panId;
            } else {
              smoothedX += FOLLOW_SMOOTH_ALPHA * (target.offsetX - smoothedX);
              smoothedY += FOLLOW_SMOOTH_ALPHA * (target.offsetY - smoothedY);
            }
          }
          offsetX = smoothedX;
          offsetY = smoothedY;
        }
      }
      if (block.clip && scaling) {
        // And how far along the way it is. The curve is measured against
        // the authored range, so a block a trim shortened samples a slice
        // of the movement rather than a movement re-fitted to the cut.
        //
        // The pose handed in is the live heading, which on a follow clip
        // is the smoothed cursor target for this very sample — the same
        // thing `Preview.tsx` passes, so the transition lands exactly on
        // what the smoother would have produced on its own.
        const pose = screenPoseAt(
          scenePose,
          {
            zoom: block.base.zoom,
            offsetX,
            offsetY,
            transitionInMs: block.clip.transitionInMs,
            transitionOutMs: block.clip.transitionOutMs,
          },
          {
            start: block.clip.authoredStart - scene.start,
            end: block.clip.authoredEnd - scene.start,
          },
          t,
        );
        samples.push({ tMs: t, ...pose });
      } else {
        samples.push({ tMs: t, zoom: block.base.zoom, offsetX, offsetY });
      }
    }
    out.push({
      startMs: block.startMs,
      endMs: block.endMs,
      base: { ...block.base },
      // Samples might be empty if a follow block happens to be shorter
      // than one sample tick and the cursor lookup returned null — treat
      // that as "static" so the block doesn't pay the sendcmd overhead
      // for no benefit.
      motion: samples.length > 0 ? { samples, scales: scaling } : null,
    });
  }
  return out;
}

/**
 * Build a filter-graph fragment that produces a single concatenated
 * `[screenOut]` stream at (targetW, targetH), one block-sized piece
 * per `ScreenBlock`. Uses `split` (N-way, where N = # blocks, not
 * # cursor samples) + per-block trim/scale/overlay + `concat`.
 *
 * A transition block carries one thing the others don't: the smear. It
 * is run up to BLUR_INPUT_FPS, stepped there, composited there, and
 * folded back down by `tmix` — so each delivered frame is the mean of
 * the frames the screen passed through while that frame was being
 * exposed. Nothing else in the graph is blurred: the hold has no
 * movement to smear, and the cam bubble, the captions and the ring
 * around the bubble are all composited downstream of the label this
 * returns.
 *
 * Follow blocks keep a single scale + single overlay for the whole
 * block duration; the overlay's `x`/`y` options are updated at each
 * cursor sample via a `sendcmd` chained in front of the overlay. This
 * keeps the filter count linear in the number of zoom clips (typically
 * ≤10 per scene), not in the number of cursor samples (hundreds to
 * thousands), which avoids the filter-graph allocator blow-up we hit
 * at v0.2.0 on long follow-cursor scenes.
 *
 * Returns null if there are no blocks (empty scene).
 */
export function screenBlocksGraph(
  blocks: ScreenBlock[],
  screenIdx: number,
  targetW: number,
  targetH: number,
  suffix: string,
  /** Background each block composites onto, a `targetW`×`targetH` crop of
   *  the scene's ground (wallpaper or black). When omitted each block
   *  generates its own solid-black background, so a project with no
   *  wallpaper produces the exact graph it did before this feature. A
   *  shared ground label is used for every block of the scene so the
   *  wallpaper shows through a letterboxed screen exactly where the
   *  preview shows it. */
  bgLabel?: string,
): { chain: string; outLabel: string } | null {
  // Blocks are cut on frame indices, not on seconds — see `frameAt`.
  // Anything that rounds onto a single frame has no frames of its own to
  // contribute and is dropped here rather than rendered: a block whose
  // trim keeps nothing still emits a background frame through the
  // overlay, which is a frame the scene did not come in with. A
  // transition a trim left shorter than one frame is where that happens.
  const framed = blocks
    .map((b) => ({ b, from: frameAt(b.startMs), to: frameAt(b.endMs) }))
    .filter(({ from, to }) => to > from);
  if (framed.length === 0) return null;
  const n = framed.length;
  const splitLabels = Array.from({ length: n }, (_, i) => `sp${suffix}${i}`);
  // Normalize the screen input to CFR before splitting. macOS
  // ScreenCaptureKit (and Windows equivalents) record VFR — frames are
  // only emitted when pixels change. Forcing 30 fps here guarantees
  // every trim window downstream has frames to work with, even across
  // idle periods. 30 fps matches the Reels/Shorts delivery target.
  // format=yuv420p and setsar=1 pin the pixel format and sample aspect
  // ratio so scale's output-pad negotiation doesn't trip on mid-stream
  // drift (e.g. macOS VideoToolbox occasionally alternates nv12/yuv420p).
  const cfrLabel = `cfr_${suffix}`;
  const cfrChain =
    `[${screenIdx}:v]fps=${OUTPUT_FPS},format=yuv420p,setsar=1[${cfrLabel}]`;
  const splitChain =
    n === 1
      ? `[${cfrLabel}]null[${splitLabels[0]}]`
      : `[${cfrLabel}]split=${n}${splitLabels.map((l) => `[${l}]`).join('')}`;

  const blockChains: string[] = [];
  const blockOuts: string[] = [];
  for (let i = 0; i < n; i++) {
    const { b, from: startFrame, to: endFrame } = framed[i];
    // Naming the cut in frames rather than in seconds is what keeps the
    // seams honest. Measured against the bundled ffmpeg rather than
    // assumed: `trim`'s `start`/`duration` are rescaled into the
    // stream's timebase and truncated there, so a 167ms block asked for
    // in seconds keeps five frames where the 30fps grid has six — and
    // the sixth is not picked up by the block after it either. It is
    // simply gone. Three blocks per zoom clip is two more chances at
    // that per clip.
    //
    // What the background is generated for is a frame longer than the
    // block, so the video is always the shorter of the two inputs and
    // `shortest=1` below has the trim decide the block's length.
    const durSec = (endFrame - startFrame + 1) / OUTPUT_FPS;
    const trimLabel = `trm${suffix}${i}`;
    const scaleLabel = `sc${suffix}${i}`;
    // A wallpaper ground is shared across blocks; otherwise each block
    // generates its own black background so a project with no wallpaper
    // is unchanged. The only difference between the block shapes is the
    // background frame rate, so build the push in one place.
    const blkBg = bgLabel ?? `bg${suffix}${i}`;
    const frLabel = `fr${suffix}${i}`;
    const pushBlackBg = (rate: number) => {
      if (bgLabel === undefined) {
        blockChains.push(
          `color=c=black:s=${targetW}x${targetH}:r=${rate}:` +
            `d=${durSec.toFixed(3)}[${blkBg}]`,
        );
      }
    };

    // Trim + PTS reset — one trim per block, not per sample.
    blockChains.push(
      `[${splitLabels[i]}]trim=start_frame=${startFrame}:` +
        `end_frame=${endFrame},setpts=PTS-STARTPTS[${trimLabel}]`,
    );

    const fitFlag =
      b.base.fit === 'cover'
        ? 'force_original_aspect_ratio=increase'
        : 'force_original_aspect_ratio=decrease';
    // The pixel size the source is scaled to at a given zoom. Constant
    // for a hold or baseline block; re-derived per sample on a
    // transition block, where it is what makes the screen move.
    const scaleDims = (zoom: number) => ({
      w: Math.max(1, Math.round(targetW * Math.max(0.1, zoom))),
      h: Math.max(1, Math.round(targetH * Math.max(0.1, zoom))),
    });

    // Build the overlay position expression. For static blocks this is
    // a constant. For a block that moves, the initial value is the first
    // sample's position and subsequent samples update x/y via sendcmd.
    const xFromOffset = (offX: number) =>
      `(${targetW}-w)/2+(${offX.toFixed(4)})*${targetW}`;
    const yFromOffset = (offY: number) =>
      `(${targetH}-h)/2+(${offY.toFixed(4)})*${targetH}`;

    if (b.motion) {
      // Re-base sample times to block-local seconds. sendcmd timestamps
      // are stream-time from the start of the filter's input, and after
      // setpts=PTS-STARTPTS that's 0 at the trim's first frame.
      const { samples, scales } = b.motion;
      const baseMs = b.startMs;
      const first = samples[0];
      // Every command names the block's own filter *instance*.
      //
      // Measured against the bundled ffmpeg rather than assumed: sendcmd
      // dispatches with AVFILTER_CMD_FLAG_ONE, so a bare target like
      // `overlay` resolves to the first matching filter in the whole
      // graph and stops there. Every block's commands would land on
      // block 0's overlay, and `scale w` would resize whichever scale
      // ffmpeg parsed first — the cam bubble, in a bubble layout. The
      // `filter@name` form gives each block a target of its own.
      const scaleName = `zs${suffix}${i}`;
      const overlayName = `zo${suffix}${i}`;
      // A transition block is run up to the blur rate and folded back
      // down; everything else stays at the delivery rate. One choice,
      // and the stream, the background and the command timing below all
      // read it from here.
      const blockFps = scales ? BLUR_INPUT_FPS : OUTPUT_FPS;
      // Each sample emits one sendcmd interval combining every value
      // that moves this frame. The sendcmd grammar is
      // `INTERVAL CMD[,CMD,...]` with intervals separated by `;`.
      // Command args are plain numeric expressions (no spaces, no
      // semicolons), so no escaping is needed.
      //
      // Each command is written half a frame in front of the frame it
      // describes. sendcmd fires a command on the first frame at or past
      // its timestamp, so a command written *on* its own frame's
      // timestamp lands a rounding error either side of it and some pair
      // up on one frame, leaving the next unchanged. At the follow
      // cadence that is invisible; at the blur rate the sample step and
      // the frame interval are the same 5.6ms, and the measured result
      // was a scale that moved every second frame — `tmix` averaging
      // three doubled samples instead of six.
      const leadMs = 1000 / blockFps / 2;
      const cmdParts: string[] = [];
      for (const s of samples) {
        const tSec = Math.max(0, (s.tMs - baseMs - leadMs) / 1000).toFixed(3);
        const cmds = [
          `${overlayName} x ${xFromOffset(s.offsetX)}`,
          `${overlayName} y ${yFromOffset(s.offsetY)}`,
        ];
        if (scales) {
          // The zoom rides the same interval as the pan. They are one
          // pose and a frame that got one without the other would be
          // framed somewhere the creator never asked for.
          const d = scaleDims(s.zoom);
          cmds.push(`${scaleName} w ${d.w}`, `${scaleName} h ${d.h}`);
        }
        cmdParts.push(`${tSec} ${cmds.join(',')}`);
      }
      const cmdStr = cmdParts.join(';');
      // Plain background — no sendcmd here. Pinned to the block's own
      // rate, because `overlay` emits one frame per frame of its main
      // input and that is this. Skipped when a wallpaper ground was
      // passed in, which already carries the block's duration.
      pushBlackBg(blockFps);
      // sendcmd rides on the SCALED VIDEO stream, not the background.
      // Commands fire when frames pass through the filter carrying them,
      // so they have to ride the stream whose frames they describe — one
      // command per frame, which is what makes the panning smooth and,
      // on a transition block, the scaling too. The background used to
      // be the slower of the two by default (25 fps against the video's
      // 30), and at a 33 ms sample interval that left more commands
      // queued than frames could flush over a scene's runtime: the
      // overlay's x/y ended up permanently stuck a few hundred samples
      // behind. It is pinned to the block's own rate now, but the
      // command stream still belongs on the video, which is the stream
      // that is actually being commanded.
      //
      // The scale starts at the first sample's size rather than at the
      // block's nominal zoom, so the frames before the first command
      // fires are already the right size. Commands take effect on the
      // frame after their timestamp, the same one-frame lag the overlay
      // x/y stream has always had.
      const initial = scaleDims(scales ? first.zoom : b.base.zoom);
      // A transition block is smeared by being run fast and averaged
      // back down, so the stream the commands ride is upsampled first:
      // every source frame becomes MOTION_BLUR_SAMPLES copies of itself,
      // and the scale steps between them. Blending those copies is the
      // same box average the preview builds out of alpha draws, arrived
      // at by the medium's own means.
      const upsample = scales ? `fps=${blockFps},` : '';
      blockChains.push(
        `[${trimLabel}]${upsample}` +
          `scale@${scaleName}=${initial.w}:${initial.h}:${fitFlag},` +
          `sendcmd=c='${cmdStr}'[${scaleLabel}]`,
      );
      // eval=frame lets the overlay re-compile x/y every frame so
      // sendcmd updates take effect — and so the `w`/`h` those
      // expressions read follow the scale as it changes under them. The
      // initial x/y is the first sample's position so frames before the
      // first sendcmd tick are already correctly placed.
      const mixLabel = scales ? `mx${suffix}${i}` : frLabel;
      blockChains.push(
        `[${blkBg}][${scaleLabel}]overlay@${overlayName}=eval=frame:` +
          `x=${xFromOffset(first.offsetX)}:` +
          `y=${yFromOffset(first.offsetY)}:shortest=1[${mixLabel}]`,
      );
      if (scales) {
        // The smear goes on after the composite, not before it: the
        // frames `tmix` averages have to be the same size as each other,
        // and upstream of the overlay the scaled screen is a different
        // size on every frame — that being the whole point. Averaging
        // the composited frames is also exactly what the preview does,
        // whose alpha draws land on the same black fill.
        //
        // The `fps` after it is what takes the block back to delivery
        // rate; why that pair lands on whole frames is BLUR_INPUT_FPS's
        // to explain.
        blockChains.push(
          `[${mixLabel}]tmix=frames=${MOTION_BLUR_SAMPLES},` +
            `fps=${OUTPUT_FPS}[${frLabel}]`,
        );
      }
    } else {
      // Static block — plain scale + plain overlay, no sendcmd.
      const { w: zW, h: zH } = scaleDims(b.base.zoom);
      blockChains.push(
        `[${trimLabel}]scale=${zW}:${zH}:${fitFlag}[${scaleLabel}]`,
      );
      pushBlackBg(OUTPUT_FPS);
      blockChains.push(
        `[${blkBg}][${scaleLabel}]overlay=` +
          `x=${xFromOffset(b.base.offsetX)}:` +
          `y=${yFromOffset(b.base.offsetY)}:shortest=1[${frLabel}]`,
      );
    }

    blockOuts.push(`[${frLabel}]`);
  }

  const outLabel = `segout_${suffix}`;
  const concatChain =
    n === 1
      ? `${blockOuts[0]}null[${outLabel}]`
      : `${blockOuts.join('')}concat=n=${n}:v=1:a=0[${outLabel}]`;
  const chain = [cfrChain, splitChain, ...blockChains, concatChain].join(';');
  return { chain, outLabel: `[${outLabel}]` };
}

function run(args: string[], logTag: string, cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBinary(), args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd,
    });
    let stderr = '';
    p.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve();
      else {
        // Log the full command + full stderr so we can reproduce the
        // exact ffmpeg invocation outside Electron when a filter-graph
        // negotiation fails. The thrown Error still trims to the last
        // 400 chars for the UI toast.
        // eslint-disable-next-line no-console
        console.error(
          `[export] ffmpeg ${logTag} failed (code ${code})\n` +
            `  bin: ${ffmpegBinary()}\n` +
            `  args: ${JSON.stringify(args)}\n` +
            `  stderr:\n${stderr}`,
        );
        reject(new Error(`ffmpeg ${logTag} failed (code ${code}): ${stderr.slice(-400)}`));
      }
    });
  });
}

/**
 * The screen's slot within the canvas, per layout — the rect
 * `roleTargetRect('screen', …)` returns in the preview. Kept here as a
 * second, independent copy so the parity test can compare it against the
 * preview's without either side importing the other; both call
 * `screenCardRect` from `@shared/background`, and the only thing this file
 * is allowed to disagree with the preview about is this rectangle.
 *
 * Only the three layouts that draw a screen have a slot; the cam-only and
 * mobile-only layouts never reach here with a screen, so they are absent.
 */
export function screenSlotRect(
  layout: 'screen-only' | 'split-horizontal' | 'screen-with-bubble',
  canvas: { width: number; height: number },
  orientation: 'portrait' | 'landscape' | 'square',
): Rect {
  const W = canvas.width;
  const H = canvas.height;
  // Mirror `roleTargetRect` in the preview exactly: square splits
  // side-by-side like landscape, not top/bottom. The card's slot has to
  // match the preview's or the parity test fails by construction.
  const isPortrait = orientation === 'portrait';
  if (layout === 'screen-only' || layout === 'screen-with-bubble') {
    return { x: 0, y: 0, w: W, h: H };
  }
  // split-horizontal
  return isPortrait ? { x: 0, y: 0, w: W, h: Math.floor(H / 2) } : { x: 0, y: 0, w: Math.floor(W / 2), h: H };
}

/**
 * Where the screen recording is drawn and how rounded its corners are, for
 * one scene — the export planner's answer to `screenCard` in the preview.
 *
 * Both sides end at `screenCardRect` from `@shared/background`; this is the
 * export's path to it, and the parity test pins the two together by asking
 * for this and for the preview's `screenCard` over the same scene and
 * source and asserting they agree within an epsilon. Deriving the rect
 * twice from different inputs is exactly the drift the shared module was
 * built to prevent.
 */
export function sceneCardRect(
  layout: 'screen-only' | 'split-horizontal' | 'screen-with-bubble',
  canvas: { width: number; height: number },
  source: Size,
  hasBackground: boolean,
  orientation: 'portrait' | 'landscape' | 'square',
): CardRect {
  return screenCardRect(
    screenSlotRect(layout, canvas, orientation),
    source,
    canvas,
    hasBackground,
  );
}

/**
 * The rounded-box mask, the decision-carrying part of the card.
 *
 * Built as a grayscale mask on a solid-colour source via `geq`, exactly
 * the technique the circular bubble already established — white inside the
 * rounded rect, black outside — then `alphamerge`d onto the card. The
 * expression is the rounded-box distance field rather than the circle's
 * plain `hypot`: a point is inside when its distance to the rect's nearest
 * edge is within the corner radius. Both the card's corners and its shadow
 * are cut from this one mask, which is what keeps the shadow's shape from
 * drifting away from the card's as either changes.
 *
 * `W`/`H` are ffmpeg's own frame-width/height variables, so the mask is
 * sized by the source it is built on (the card's own pixels) and the
 * radius is the only thing threaded through from the card metrics.
 */
function roundedBoxMask(
  cardW: number,
  cardH: number,
  radius: number,
  durSec: number,
  label: string,
): string {
  const r = radius.toFixed(4);
  return (
    `color=c=black:s=${cardW}x${cardH}:d=${durSec.toFixed(3)},` +
    `geq=lum='if(lte(hypot(max(0,abs(X-W/2)-(W/2-${r})),` +
    `max(0,abs(Y-H/2)-(H/2-${r}))),${r}),255,0)'[${label}]`
  );
}

/**
 * Build a region stream that draws the screen as an inset, rounded,
 * shadowed card over its ground — matching the preview's card one filter
 * step at a time.
 *
 * The card is the screen stream rendered at the card's own size (black
 * behind it, so its corners are transparent once the mask lands), rounded
 * by `alphamerge`, then overlaid onto the ground at the card's position.
 * The shadow is that same mask, blurred at the shadow blur radius,
 * tinted black at the shadow's opacity and dropped at the shadow offset —
 * built first and laid down before the card so the card floats on top of
 * it exactly as the preview's `drawCardShadow` does.
 *
 * `cardX`/`cardY` are the card's top-left within the region (the screen's
 * slot), not within the canvas; the caller subtracts the slot's origin so
 * the overlay lands where the card actually sits.
 */
function cardOverGround(
  innerScreen: { chain: string; outLabel: string },
  cardW: number,
  cardH: number,
  radius: number,
  shadow: CardShadow,
  regionW: number,
  regionH: number,
  cardX: number,
  cardY: number,
  /** The region's ground — a wallpaper crop, or undefined for black. When
   *  undefined the card still draws, over black, so a chosen background
   *  whose file is missing exports the same picture the preview shows. */
  groundLabel: string | undefined,
  suffix: string,
  durSec: number,
): { chain: string; outLabel: string } {
  const parts: string[] = [];
  // The ground behind the card. Reused from the scene's wallpaper crop when
  // there is one; black otherwise (no dead ground chain in the no-file
  // case, so a project whose wallpaper didn't load is unchanged minus its
  // wallpaper).
  let ground = groundLabel;
  if (!ground) {
    ground = `gnd_${suffix}`;
    parts.push(
      `color=c=black:s=${regionW}x${regionH}:d=${durSec.toFixed(3)},` +
        `format=yuv420p[${ground}]`,
    );
  }
  // The rounded screen, cut from one mask shared with the shadow.
  const mask = `m_${suffix}`;
  parts.push(roundedBoxMask(cardW, cardH, radius, durSec, mask));
  const rounded = `cr_${suffix}`;
  parts.push(`[${innerScreen.outLabel}][${mask}]alphamerge[${rounded}]`);
  // The shadow: that same mask placed at the shadow offset on a white
  // field, then composited as the alpha of a black field, blurred, and
  // dropped to the shadow's opacity. Building both from one mask is what
  // keeps the shadow's shape and the card's shape from drifting apart.
  const shadowWhite = `sw_${suffix}`;
  const shadowBlack = `sb_${suffix}`;
  const shadowSil = `sil_${suffix}`;
  const shadowA = `sa_${suffix}`;
  const shadowBlur = `sblur_${suffix}`;
  const shadowFinal = `sf_${suffix}`;
  const sOffY = (cardY + shadow.offsetYPx).toFixed(1);
  const blurSigma = Math.max(0.5, shadow.blurPx).toFixed(2);
  parts.push(
    `color=c=white:s=${regionW}x${regionH}:d=${durSec.toFixed(3)}[${shadowWhite}];` +
      `[${shadowWhite}][${mask}]overlay=${cardX}:${sOffY}[${shadowSil}];` +
      `color=c=black:s=${regionW}x${regionH}:d=${durSec.toFixed(3)}[${shadowBlack}];` +
      `[${shadowBlack}][${shadowSil}]alphamerge[${shadowA}];` +
      `[${shadowA}]gblur=sigma=${blurSigma}[${shadowBlur}];` +
      `[${shadowBlur}]colorchannelmixer=aa=${shadow.opacity.toFixed(3)}[${shadowFinal}]`,
  );
  // Card over ground, shadow beneath it.
  const afterShadow = `ash_${suffix}`;
  parts.push(`[${ground}][${shadowFinal}]overlay=0:0[${afterShadow}]`);
  const outLabel = `card_${suffix}`;
  parts.push(`[${afterShadow}][${rounded}]overlay=${cardX}:${cardY}[${outLabel}]`);
  return { chain: parts.join(';'), outLabel: `[${outLabel}]` };
}

/**
 * Build the filter graph for one scene using the transform helper.
 * Video input indices (set by the caller) and which sources are present
 * are passed in. Produces a single `[outv]` labeled stream at canvas WxH.
 */
export function sceneFilterGraph(
  scene: PlannedScene,
  canvasW: number,
  canvasH: number,
  orientation: ExportRequest['orientation'],
  screenIdx: number | null,
  camIdx: number | null,
  cursorTrack: ExportRequest['cursorTrack'] | undefined,
  screenOffsetMs: number,
  /** Input index of the scene's wallpaper image, or null for None. When
   *  null every ground is solid black and the graph is identical to what
   *  it was before this feature — a project with no background exports
   *  unchanged. The image is opened upstream as a looped still of the
   *  scene's duration; here it is cover-cropped to the canvas exactly as
   *  `backgroundCoverRect` does for the preview, so the two agree on
   *  where the wallpaper sits. */
  bgIdx: number | null,
  /** Label the composed video stream is published under. Captions, when
   *  present, consume it and republish as `[${out}]`. */
  out: string,
  /** The screen recording's intrinsic pixel dimensions, from the export
   *  request's screen track. Carries the card's shape, so the export draws
   *  the same card the preview did. Zero (or absent) until the renderer's
   *  `<video>` metadata loads — both renderers then fall back to the
   *  edge-to-edge rect, so the export is never caught guessing. */
  screenSource: { width: number; height: number },
  /**
   * Whether a background was chosen, from the project's `background` field.
   * Decides the card independently of whether the wallpaper file resolved:
   * a chosen background draws the card even over black, matching the
   * preview. Untouched (false) for None, so a project with no background
   * exports exactly as it did before this feature.
   */
  hasBackground: boolean,
): string {
  const layout = scene.layout;
  const durSec = (scene.end - scene.start) / 1000;

  // The project's ground: the wallpaper cover-cropped to the canvas, or
  // black. Built once per scene and cropped into regions as the layouts
  // need them, so every layout gets the same continuous ground the
  // preview paints — including `cam-only` and `mobile-only` where there
  // is no screen at all. A missing wallpaper resolves to null upstream and
  // lands here as black, so it is one code path, never a branch.
  let groundChain = '';
  let groundLabel = 'canvas_bg';
  if (bgIdx === null) {
    groundChain =
      `color=c=black:s=${canvasW}x${canvasH}:d=${durSec.toFixed(3)},` +
      `format=yuv420p[canvas_bg]`;
  } else {
    groundLabel = 'ground';
    groundChain =
      `[${bgIdx}:v]scale=${canvasW}:${canvasH}:` +
      `force_original_aspect_ratio=increase,crop=${canvasW}:${canvasH},` +
      `format=yuv420p,setsar=1[ground]`;
  }
  // A crop of the ground at a canvas rect. The full canvas is the ground
  // itself; any smaller region is sliced once and reused by every block
  // and source that draws there, so the wallpaper is one continuous image
  // behind the whole frame. Returns undefined when there is no
  // wallpaper, which tells the source helpers to generate their own black
  // — keeping the no-background graph untouched.
  const regionGround = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
  ): string | undefined => {
    if (bgIdx === null) return undefined;
    if (rx === 0 && ry === 0 && rw === canvasW && rh === canvasH) return groundLabel;
    const lbl = `gnd_${rx}_${ry}_${rw}_${rh}`.replace(/[^a-zA-Z0-9_]/g, '_');
    groundChain += `;[${groundLabel}]crop=${rw}:${rh}:${rx}:${ry}[${lbl}]`;
    return lbl;
  };
  // The fallback (a null scene) publishes the ground as the whole frame.
  // With no wallpaper `groundChain` is empty, so omit the leading `;` to
  // keep the graph byte-identical to what a pre-feature project produced.
  const finalGround = () =>
    groundChain ? `${groundChain};[${groundLabel}]copy[${out}]` : `[${groundLabel}]copy[${out}]`;
  // When there is no wallpaper the helpers generate their own black and
  // the `ground` chain is only used by the fallback. Prefixing it onto
  // the other branches would add a dead `[canvas_bg]` chain and change
  // the graph a project with no background produces — so leave it out
  // there, keeping a pre-feature project byte-identical in structure.
  const prefix = () => (bgIdx === null ? '' : `${groundChain};`);

  // Does this scene need segmentation (zoom clips or follow-cursor)? If
  // not, we take the cheap single-transform path that v0.1 shipped with.
  const hasEffects =
    scene.zoomClips.length > 0 ||
    (scene.followCursor && !!cursorTrack && cursorTrack.samples.length > 0);

  /**
   * Build the screen stream for this scene at (targetW, targetH), either
   * as a single transformedSource or as a segmented chain. Returns null
   * if `screenIdx` is null (layouts that don't render the screen).
   */
  const buildScreenStream = (
    targetW: number,
    targetH: number,
    suffix: string,
    bgLabel: string | undefined,
  ): { chain: string; outLabel: string } | null => {
    if (screenIdx === null) return null;
    if (!hasEffects) {
      return transformedSource(
        `${screenIdx}:v`,
        targetW,
        targetH,
        scene.screenTransform,
        durSec,
        suffix,
        bgLabel,
      );
    }
    const blocks = planScreenBlocks(
      scene,
      { width: canvasW, height: canvasH },
      cursorTrack,
      screenOffsetMs,
      targetW,
      targetH,
    );
    return (
      screenBlocksGraph(blocks, screenIdx, targetW, targetH, suffix, bgLabel) ??
      transformedSource(
        `${screenIdx}:v`,
        targetW,
        targetH,
        scene.screenTransform,
        durSec,
        suffix,
        bgLabel,
      )
    );
  };

  /**
   * The screen region for this layout: the card when a background was
   * chosen (and the recording's dimensions are known), or the unchanged
   * edge-to-edge screen over its ground otherwise. `(slotX, slotY)` is the
   * screen's slot top-left within the canvas, so the card can be placed in
   * region coordinates by subtracting it before the overlay.
   */
  const screenRegion = (
    slotX: number,
    slotY: number,
    targetW: number,
    targetH: number,
    suffix: string,
  ): { chain: string; outLabel: string } | null => {
    if (screenIdx === null) return null;
    const source: Size = {
      width: screenSource.width,
      height: screenSource.height,
    };
    const card = screenCardRect(
      { x: slotX, y: slotY, w: targetW, h: targetH },
      source,
      { width: canvasW, height: canvasH },
      hasBackground,
    );
    // The preview only rounds and shadows the card when it has a radius,
    // which is exactly the case `screenCardRect` returns for a real card.
    // With no radius — no source yet, or a slot with no room to inset — the
    // preview draws the screen edge to edge, so we take the same
    // unchanged path and never introduce a card the preview wouldn't.
    if (hasBackground && card.radius > 0) {
      // ffmpeg wants integer frame sizes; the preview draws the same rect
      // at sub-pixel precision, so round only the canvas dimensions and
      // keep the position and radius as the exact floats `screenCardRect`
      // returned. A sub-pixel shrink is what the parity assertion's epsilon
      // is for, and rounding the position would visibly nudge the card.
      const cw = Math.max(1, Math.round(card.w));
      const ch = Math.max(1, Math.round(card.h));
      const inner = buildScreenStream(cw, ch, `${suffix}_card`, undefined);
      if (!inner) return null;
      return cardOverGround(
        inner,
        cw,
        ch,
        card.radius,
        cardShadow({ width: canvasW, height: canvasH }),
        targetW,
        targetH,
        card.x - slotX,
        card.y - slotY,
        regionGround(slotX, slotY, targetW, targetH),
        suffix,
        durSec,
      );
    }
    return buildScreenStream(
      targetW,
      targetH,
      suffix,
      regionGround(slotX, slotY, targetW, targetH),
    );
  };

  if (layout === 'screen-only' && screenIdx !== null) {
    const stream = screenRegion(0, 0, canvasW, canvasH, 'screen');
    if (!stream) return finalGround();
    return `${prefix()}${stream.chain};${stream.outLabel}copy[${out}]`;
  }
  if ((layout === 'cam-only' || layout === 'mobile-only') && camIdx !== null) {
    const { chain, outLabel } = transformedSource(
      `${camIdx}:v`,
      canvasW,
      canvasH,
      scene.camTransform,
      durSec,
      'cam',
      regionGround(0, 0, canvasW, canvasH),
    );
    return `${prefix()}${chain};${outLabel}copy[${out}]`;
  }
  if (layout === 'split-horizontal' && screenIdx !== null && camIdx !== null) {
    // Square splits side-by-side, matching `roleTargetRect` in the preview
    // (and `screenSlotRect` above) so the card lands where the creator saw
    // it. Portrait-only, not portrait-or-square: square is landscape-like.
    const isPortrait = orientation === 'portrait';
    const halfW = isPortrait ? canvasW : Math.floor(canvasW / 2);
    const halfH = isPortrait ? Math.floor(canvasH / 2) : canvasH;
    const s = screenRegion(0, 0, halfW, halfH, 'screen');
    if (!s) return finalGround();
    const cRx = isPortrait ? 0 : halfW;
    const cRy = isPortrait ? halfH : 0;
    const c = transformedSource(
      `${camIdx}:v`,
      halfW,
      halfH,
      scene.camTransform,
      durSec,
      'cam',
      regionGround(cRx, cRy, halfW, halfH),
    );
    const layoutFilter = isPortrait
      ? `${s.outLabel}${c.outLabel}vstack=inputs=2[${out}]`
      : `${s.outLabel}${c.outLabel}hstack=inputs=2[${out}]`;
    return `${prefix()}${s.chain};${c.chain};${layoutFilter}`;
  }
  if (layout === 'screen-with-bubble' && screenIdx !== null && camIdx !== null) {
    const bubble = Math.floor(Math.min(canvasW, canvasH) * 0.25);
    const margin = Math.floor(Math.min(canvasW, canvasH) * 0.04);
    const x =
      scene.bubbleCorner === 'tr' || scene.bubbleCorner === 'br'
        ? canvasW - bubble - margin
        : margin;
    const y =
      scene.bubbleCorner === 'bl' || scene.bubbleCorner === 'br'
        ? canvasH - bubble - margin
        : margin;
    const s = screenRegion(0, 0, canvasW, canvasH, 'screen');
    if (!s) return finalGround();
    const c = transformedSource(
      `${camIdx}:v`,
      bubble,
      bubble,
      scene.camTransform,
      durSec,
      'cam',
      regionGround(x, y, bubble, bubble),
    );
    // Circular bubble. Build a separate grayscale mask (white inside the
    // inscribed circle, black outside) via geq on a solid color source,
    // then alphamerge it onto the bubble composite. This is more robust
    // than feeding geq a yuva420p input and overriding only alpha —
    // ffmpeg's option parser has surprising behavior around quoted
    // expressions, and geq always needs one of lum/cb/cr/r/g/b set
    // anyway. alphamerge takes input #2's luma as input #1's alpha.
    // Final overlay uses format=auto so the transparent corners let
    // the screen layer show through, matching the editor's circular
    // preview. libx264 flattens the alpha at encode time via -pix_fmt.
    const maskChain =
      `color=c=black:s=${bubble}x${bubble}:d=${durSec.toFixed(3)},` +
      `geq=lum='if(lte(hypot(X-W/2,Y-H/2),W/2),255,0)'[circle_mask];` +
      `${c.outLabel}[circle_mask]alphamerge[cam_circle]`;
    // White ring around the bubble, matching the preview's
    // rgba(255,255,255,0.9) + lineWidth = max(2, bubble*0.02) stroke.
    // Canvas strokes are centered on the path (half inside, half
    // outside the radius). We place the ring fully inside the bubble
    // box (band: r ∈ [W/2 - LW, W/2]) so we don't need to enlarge the
    // overlay rect — within 1 px of preview for realistic bubble sizes.
    // Alpha ≈ 230 = 255 * 0.9 to match the 90% opacity.
    const lineWidth = Math.max(2, Math.round(bubble * 0.02));
    const innerR = bubble / 2 - lineWidth;
    const outerR = bubble / 2;
    const ringAlpha = 230;
    const ringChain =
      `color=c=black:s=${bubble}x${bubble}:d=${durSec.toFixed(3)},` +
      `geq=lum='if(between(hypot(X-W/2,Y-H/2),${innerR.toFixed(1)},${outerR.toFixed(1)}),${ringAlpha},0)'[ring_mask];` +
      `color=c=white:s=${bubble}x${bubble}:d=${durSec.toFixed(3)}[ring_src];` +
      `[ring_src][ring_mask]alphamerge[ring];` +
      `[cam_circle][ring]overlay=0:0:format=auto[bubble_final]`;
    return (
      `${prefix()}${s.chain};${c.chain};${maskChain};${ringChain};` +
      `${s.outLabel}[bubble_final]overlay=${x}:${y}:format=auto[${out}]`
    );
  }
  // Fallback — solid black (or the wallpaper, if one was resolved).
  return finalGround();
}

async function renderScene(
  scene: SubScene,
  req: ExportRequest,
  workDir: string,
  captionFont: CaptionFontMetrics | null,
): Promise<string> {
  const canvasW = req.canvas.width;
  const canvasH = req.canvas.height;
  const durS = (scene.end - scene.start) / 1000;
  const screenTrack = req.tracks.find((t) => t.id === 'screen');
  const camTrack = req.tracks.find((t) => t.id === 'laptop-cam');
  const audioTrack = req.tracks.find((t) => t.id === scene.audioSource);

  const outFile = path.join(workDir, `${scene.id}.mp4`);
  const args: string[] = ['-y'];

  // Video inputs — trimmed at input with -ss / -t.
  const inputTrim = (track: { offsetMs: number; filePath?: string }) => {
    // Map scene-output time to track-local time.
    const localStart = Math.max(0, (scene.start - track.offsetMs) / 1000);
    return ['-ss', String(localStart), '-t', String(durS), '-i', track.filePath ?? ''];
  };

  // mobile-only always uses the mobile-cam track. Split and bubble let the
  // user pick between cam (laptop) and mobile via scene.secondarySource;
  // fall back to whichever exists if the pick's track is absent.
  const mobileTrack = req.tracks.find((t) => t.id === 'mobile-cam');
  const camSourceTrack = (() => {
    if (scene.layout === 'mobile-only') return mobileTrack ?? camTrack;
    if (
      scene.layout === 'split-horizontal' ||
      scene.layout === 'screen-with-bubble'
    ) {
      return scene.secondarySource === 'mobile'
        ? mobileTrack ?? camTrack
        : camTrack ?? mobileTrack;
    }
    return camTrack;
  })();

  let screenIdx: number | null = null;
  let camIdx: number | null = null;
  let nextIdx = 0;
  if (
    screenTrack?.filePath &&
    scene.layout !== 'cam-only' &&
    scene.layout !== 'mobile-only'
  ) {
    args.push(...inputTrim(screenTrack));
    screenIdx = nextIdx++;
  }
  if (camSourceTrack?.filePath && scene.layout !== 'screen-only') {
    args.push(...inputTrim(camSourceTrack));
    camIdx = nextIdx++;
  }

  let audioFilter = '';
  if (audioTrack?.filePath) {
    args.push(...inputTrim(audioTrack));
    audioFilter = `[${nextIdx}:a]aresample=44100,aformat=channel_layouts=stereo[outa]`;
  }

  // The wallpaper, if the project has one that actually exists on disk.
  // A missing file (or None) is a cosmetic loss, never a failed render:
  // we leave `bgIdx` null and the graph is identical to a project with no
  // background at all. The image is decoded once per scene — a single
  // still ffmpeg reads one time — so the cost does not grow with the
  // scene's length.
  let bgIdx: number | null = null;
  const bgFile = req.background ?? null;
  if (bgFile) {
    const bgPath = path.join(backgroundsDir(), bgFile);
    if (fsSync.existsSync(bgPath)) {
      // Loop the still and limit it to the scene's duration so the
      // rendered output is finite.
      args.push('-loop', '1', '-t', String(durS), '-i', bgPath);
      bgIdx = nextIdx++;
    }
  }

  // Captions are one extra node on the end of this scene's existing graph
  // — not a second pass over the finished video. The concat step below is
  // a stream copy, so burning after it would force a full re-encode of the
  // whole export: roughly double the time, and a generation of quality lost
  // on every captioned render.
  const subtitleFile = await writeSubtitleFile(
    scene,
    req.canvas,
    workDir,
    captionFont,
  );
  const videoFilter = sceneFilterGraph(
    scene,
    canvasW,
    canvasH,
    req.orientation,
    screenIdx,
    camIdx,
    req.cursorTrack,
    screenTrack?.offsetMs ?? 0,
    bgIdx,
    subtitleFile ? 'vcomp' : 'outv',
    {
      width: screenTrack?.width ?? 0,
      height: screenTrack?.height ?? 0,
    },
    // A chosen background draws the card, whether or not its wallpaper
    // file resolved — matching the preview, which draws the card over
    // black when the image is missing. `req.background` is exactly the
    // manifest decision the preview keys `hasCard` off of.
    req.background != null,
  );
  const captionFilter = subtitleFile
    ? `[vcomp]subtitles=filename=${subtitleFile}:fontsdir=${FONTS_SUBDIR}[outv]`
    : '';
  const filter = [videoFilter, captionFilter, audioFilter]
    .filter(Boolean)
    .join(';');

  args.push('-filter_complex', filter, '-map', '[outv]');
  if (audioFilter) args.push('-map', '[outa]');

  args.push(
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p',
    '-r', String(OUTPUT_FPS),
  );
  if (audioFilter) args.push('-c:a', 'aac', '-b:a', '192k');
  else args.push('-an');
  args.push('-movflags', '+faststart', outFile);

  // cwd is the work directory so the subtitle filter can name its file and
  // its font directory relatively. Every input and output above is an
  // absolute path, so nothing else is affected.
  await run(args, `scene ${scene.id}`, workDir);
  return outFile;
}

/**
 * Expand a scene into a list of cut-free sub-scenes that together cover
 * everything except the cut ranges, each carrying the cues that play over
 * it. Each sub-scene inherits the parent's layout/transforms/zoom clips,
 * with clips clamped or dropped if they fall outside the surviving range.
 *
 * Why pre-split rather than teach the filter graph about cuts? The
 * per-scene graph already does enough work. Treating each surviving range
 * as an independent "scene" reuses the entire render pipeline — the concat
 * demuxer then stitches the sub-files just like it already does for scene
 * boundaries.
 *
 * The surviving ranges come from the shared captions module rather than
 * being computed here. The video offsets and the cue offsets have to agree
 * to the millisecond, and two implementations of "the scene minus its
 * cuts" is precisely how they would stop agreeing.
 */
export function splitSceneByTrims(
  scene: ExportRequest['scenes'][number],
  cues: Cue[],
): SubScene[] {
  const asCaptionScene = {
    id: scene.id,
    start: scene.start,
    end: scene.end,
    audioSource: scene.audioSource,
    cuts: scene.trimClips ?? [],
  };
  const ranges = survivingRanges(asCaptionScene);
  const cuesPerRange = splitCuesBySubScene(asCaptionScene, cues);

  return ranges.map((range, i) => ({
    ...scene,
    id: ranges.length === 1 ? scene.id : `${scene.id}__trim${i}`,
    start: range.start,
    end: range.end,
    // Clip zoom clips to the surviving range. A zoom overlapping the
    // boundary keeps the overlapping portion; a zoom fully inside a
    // cut is dropped.
    //
    // The range the creator drew rides along untouched. Without it a
    // 900ms clip with 400/400 transitions, cut to 300ms here, would
    // reach the block planner with transitions three times its own
    // duration — an invalid clip manufactured downstream of every
    // input-side constraint. Measuring the curve against the authored
    // pair instead means a cut lands mid-transition and shows the zoom
    // jump, which is what cutting there asked for; re-fitting the
    // transitions into what survived would instead let a cut somewhere
    // else on the timeline silently re-time a zoom already tuned.
    zoomClips: scene.zoomClips
      .map((c) => ({
        ...c,
        start: Math.max(c.start, range.start),
        end: Math.min(c.end, range.end),
        authoredStart: c.start,
        authoredEnd: c.end,
      }))
      .filter((c) => c.end > c.start),
    // trimClips are consumed by the split — no need to pass them
    // downstream to the renderer.
    trimClips: [],
    cues: cuesPerRange[i] ?? [],
  }));
}

/**
 * Write one sub-scene's cues as a subtitle file inside the work directory.
 * Returns the bare filename: it is passed to ffmpeg with the work
 * directory as the process's cwd, so no path ever reaches the filter
 * graph's option parser — where a Windows drive letter's colon, or a
 * backslash, would need escaping that is famously easy to get wrong.
 */
async function writeSubtitleFile(
  scene: SubScene,
  canvas: { width: number; height: number },
  workDir: string,
  font: CaptionFontMetrics | null,
): Promise<string | null> {
  if (scene.cues.length === 0) return null;
  if (!font) {
    // Unreachable unless the caller stopped loading the font for a
    // captioned export. Failing here is the point: the alternative is an
    // unmeasured caption box burned into the delivered video.
    throw new Error('caption font metrics are required to write subtitles');
  }
  const name = `${scene.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.ass`;
  await fs.writeFile(
    path.join(workDir, name),
    toSubtitleFile(scene.cues, canvas, font),
    'utf8',
  );
  return name;
}

/**
 * Read the bundled face's advance widths.
 *
 * The subtitle writer sizes the caption box from these, and the preview
 * canvas sizes its box from the very same parse of the very same file.
 * That shared number is the only thing keeping the two boxes identical,
 * so a failure here has to stop the export rather than fall back.
 */
async function loadCaptionFontMetrics(): Promise<CaptionFontMetrics> {
  const file = path.join(captionFontsDir(), CAPTION_STYLE.fontFile);
  return readCaptionFontMetrics(await fs.readFile(file));
}

/** Subdirectory of the work directory holding the caption font. */
const FONTS_SUBDIR = 'fonts';

/**
 * Copy the bundled caption font into the work directory.
 *
 * libass finds fonts through a directory, and that directory is passed as a
 * filter option — the same escaping problem as the subtitle path, so it
 * gets the same fix: a path relative to the ffmpeg process's cwd.
 *
 * It goes in its own subdirectory rather than beside the subtitle files
 * because libass tries to load *every* file in `fontsdir` as a font. Point
 * it at the work directory and it will read each rendered scene MP4 looking
 * for glyph tables.
 */
async function stageCaptionFont(workDir: string): Promise<void> {
  const dir = path.join(workDir, FONTS_SUBDIR);
  await fs.mkdir(dir, { recursive: true });
  await fs.copyFile(
    path.join(captionFontsDir(), CAPTION_STYLE.fontFile),
    path.join(dir, CAPTION_STYLE.fontFile),
  );
}

export async function exportProject(req: ExportRequest): Promise<{ outputPath: string }> {
  if (req.scenes.length === 0) throw new Error('no scenes to export');
  if (!req.outputPath) throw new Error('outputPath required');

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'threelane-export-'));
  const sceneFiles: string[] = [];
  try {
    const cuesByScene = new Map(
      (req.captions ?? []).map((entry) => [entry.sceneId, entry.cues]),
    );
    const captioned = [...cuesByScene.values()].some((cues) => cues.length > 0);
    if (captioned) await stageCaptionFont(workDir);
    // Parsed once for the whole export: every sub-scene's subtitle file
    // measures against the same metrics.
    const captionFont = captioned ? await loadCaptionFontMetrics() : null;

    // Expand each scene into cut-free sub-scenes, each carrying the cues
    // that play over it. The renderer only ever sees scenes with zero
    // trimClips after this.
    const expanded = req.scenes.flatMap((scene) =>
      splitSceneByTrims(scene, cuesByScene.get(scene.id) ?? []),
    );
    if (expanded.length === 0) {
      throw new Error('every scene is fully trimmed — nothing to export');
    }
    for (const scene of expanded) {
      sceneFiles.push(await renderScene(scene, req, workDir, captionFont));
    }

    // Concat via demuxer — write a list file, pass to ffmpeg.
    const listFile = path.join(workDir, 'concat.txt');
    await fs.writeFile(
      listFile,
      sceneFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'),
      'utf8',
    );

    await fs.mkdir(path.dirname(req.outputPath), { recursive: true });
    await run(
      ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', req.outputPath],
      'concat',
    );

    return { outputPath: req.outputPath };
  } finally {
    // Best-effort cleanup.
    try {
      await fs.rm(workDir, { recursive: true, force: true });
    } catch {}
  }
}

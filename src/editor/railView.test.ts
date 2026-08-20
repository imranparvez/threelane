import { describe, expect, it } from 'vitest';
import { nextRailDetail, resolveRailView, transcriptSummary } from './railView';
import type { TrackTranscript } from '@shared/captions';
import type { TranscriptWord } from '@shared/captions';

/** Words paced so every four of them land in one cue. */
function speak(texts: string[], stepMs = 250): TranscriptWord[] {
  return texts.map((text, i) => ({
    text,
    startMs: i * stepMs,
    endMs: i * stepMs + stepMs - 50,
  }));
}

function transcript(words: string[], edits: Record<string, string> = {}): TrackTranscript {
  return { words: speak(words), edits };
}

describe('resolveRailView', () => {
  it('shows the clip’s controls when a zoom clip is the open detail', () => {
    expect(resolveRailView({ kind: 'zoom-clip', clipId: 'zc_1' }, true)).toBe(
      'zoom-clip',
    );
  });

  it('shows the transcript when the transcript is the open detail', () => {
    expect(resolveRailView({ kind: 'transcript' }, true)).toBe('transcript');
  });

  it('shows the scene settings when no detail is open', () => {
    expect(resolveRailView(null, true)).toBe('scene');
  });

  it('asks the user to pick a scene when no detail is open and none is selected', () => {
    expect(resolveRailView(null, false)).toBe('empty');
  });

  it('still shows the transcript when no scene is selected', () => {
    expect(resolveRailView({ kind: 'transcript' }, false)).toBe('transcript');
  });

  it('still shows the clip when no scene is selected', () => {
    expect(resolveRailView({ kind: 'zoom-clip', clipId: 'zc_1' }, false)).toBe(
      'zoom-clip',
    );
  });
});

describe('nextRailDetail', () => {
  // Named apart from the module-level `transcript` helper above, which
  // builds a track's words rather than the rail's slot.
  const transcriptOpen = { kind: 'transcript' } as const;
  const clip = { kind: 'zoom-clip', clipId: 'zc_1' } as const;

  it('takes the user to a clip they clicked while reading the transcript', () => {
    expect(
      nextRailDetail(transcriptOpen, { kind: 'select-zoom-clip', clipId: 'zc_1' }),
    ).toEqual(clip);
  });

  it('takes the user to a different clip from the one they were editing', () => {
    expect(
      nextRailDetail(clip, { kind: 'select-zoom-clip', clipId: 'zc_2' }),
    ).toEqual({ kind: 'zoom-clip', clipId: 'zc_2' });
  });

  it('takes the user to the transcript from a clip they had selected', () => {
    expect(nextRailDetail(clip, { kind: 'open-transcript' })).toEqual(transcriptOpen);
  });

  it('takes the user to the transcript from the scene settings', () => {
    expect(nextRailDetail(null, { kind: 'open-transcript' })).toEqual(transcriptOpen);
  });

  it('lands the user on the scene settings when they leave a clip', () => {
    expect(nextRailDetail(clip, { kind: 'back' })).toBeNull();
  });

  it('lands the user on the scene settings when they leave the transcript', () => {
    expect(nextRailDetail(transcriptOpen, { kind: 'back' })).toBeNull();
  });

  it('leaves the user on the scene settings when there is nothing to go back from', () => {
    expect(nextRailDetail(null, { kind: 'back' })).toBeNull();
  });

  it('drops a selected clip when the user deselects', () => {
    expect(nextRailDetail(clip, { kind: 'deselect-clip' })).toBeNull();
  });

  it('leaves an open transcript alone when the user deselects', () => {
    expect(nextRailDetail(transcriptOpen, { kind: 'deselect-clip' })).toEqual(transcriptOpen);
  });

  it('returns the user to the scene settings when the clip they were editing is removed', () => {
    expect(nextRailDetail(clip, { kind: 'clip-removed', clipId: 'zc_1' })).toBeNull();
  });

  it('leaves the user where they were when some other clip is removed', () => {
    expect(nextRailDetail(clip, { kind: 'clip-removed', clipId: 'zc_2' })).toEqual(
      clip,
    );
  });

  it('leaves an open transcript alone when a clip is removed', () => {
    expect(
      nextRailDetail(transcriptOpen, { kind: 'clip-removed', clipId: 'zc_1' }),
    ).toEqual(transcriptOpen);
  });
});

describe('transcriptSummary', () => {
  it('counts the caption lines on every ready track, not just the first', () => {
    const transcripts = {
      'laptop-mic': transcript(['one', 'two', 'six', 'ten', 'two', 'six', 'ten', 'one']),
      'mobile-cam': transcript(['alpha', 'bravo', 'charlie', 'delta']),
    };
    expect(
      transcriptSummary(transcripts, ['laptop-mic', 'mobile-cam']).cueCount,
    ).toBe(3);
  });

  it('counts the corrections made on every track', () => {
    const transcripts = {
      'laptop-mic': transcript(['alpha', 'bravo', 'charlie', 'delta'], {
        '0': 'Alpha Bravo Charlie Delta',
      }),
      'mobile-cam': transcript(['one', 'two', 'six', 'ten', 'two', 'six', 'ten', 'one'], {
        '0': 'won too six ten',
        '1': 'two six ten one',
      }),
    };
    expect(
      transcriptSummary(transcripts, ['laptop-mic', 'mobile-cam']).correctionCount,
    ).toBe(3);
  });

  it('reports no corrections on an untouched transcript, so the caller can say nothing about them', () => {
    const transcripts = { 'laptop-mic': transcript(['alpha', 'bravo', 'charlie']) };
    expect(transcriptSummary(transcripts, ['laptop-mic']).correctionCount).toBe(0);
  });

  it('reports nothing transcribed rather than throwing when no track is ready', () => {
    expect(transcriptSummary({}, [])).toEqual({ cueCount: 0, correctionCount: 0 });
  });

  it('ignores a ready track whose transcript hasn’t landed yet', () => {
    const transcripts = { 'laptop-mic': transcript(['alpha', 'bravo', 'charlie']) };
    expect(transcriptSummary(transcripts, ['laptop-mic', 'mobile-cam'])).toEqual({
      cueCount: 1,
      correctionCount: 0,
    });
  });

  it('leaves out the lines of a track no scene plays any more', () => {
    const transcripts = {
      'laptop-mic': transcript(['alpha', 'bravo', 'charlie']),
      'mobile-cam': transcript(['one', 'two', 'six', 'ten']),
    };
    expect(transcriptSummary(transcripts, ['laptop-mic']).cueCount).toBe(1);
  });

  it('still counts a correction on a track no scene plays, because regenerating loses it', () => {
    // The summary and the discard warning describe the same decision, so
    // they must not report different numbers of corrections.
    const transcripts = {
      'laptop-mic': transcript(['alpha', 'bravo', 'charlie'], { '0': 'Alpha Bravo Charlie' }),
      'mobile-cam': transcript(['one', 'two', 'six', 'ten'], { '0': 'won too six ten' }),
    };
    expect(transcriptSummary(transcripts, ['laptop-mic']).correctionCount).toBe(2);
  });
});

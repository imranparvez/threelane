import { ArrowLeft, Trash2, ZoomIn } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Slider } from './Slider';
import type { ZoomClip } from './types';

interface Props {
  clip: ZoomClip;
  hasCursorTrack: boolean;
  onBack: () => void;
  onUpdate: (patch: Partial<ZoomClip>) => void;
  onRemove: () => void;
}

/**
 * A zoom clip, given the whole right rail.
 *
 * Clicking a clip on the timeline is an unambiguous instruction — show me
 * this clip — so the rail answers with the clip and nothing else. The
 * canvas controls, the scene's sections and the Captions section all
 * unmount while this is open, exactly as they do for the transcript. The
 * cost is that project-wide captions settings are one Escape away rather
 * than a scroll away; the alternative is the partial takeover this
 * replaced, where three unrelated groups of controls shared the column and
 * the creator had to find the one they asked for.
 *
 * A plain scrolling column, deliberately without the transcript panel's
 * flex/min-height treatment: that exists so the cue list can measure the
 * rail and fill it, and nothing here needs measuring. It still scrolls, so
 * the remove button stays reachable on a short window.
 */
export function ZoomClipPanel({ clip, hasCursorTrack, onBack, onUpdate, onRemove }: Props) {
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
        Back to scene
      </button>
      <div className="flex items-center gap-1.5 text-xs uppercase tracking-wider text-muted-foreground">
        <ZoomIn className="size-3.5" />
        Zoom clip
      </div>

      <ZoomClipRow clip={clip} hasCursorTrack={hasCursorTrack} onUpdate={onUpdate} />

      <p className="text-[11px] text-muted-foreground">
        Drag the clip on the timeline to move it, or drag its edges to change
        duration. <kbd className="font-mono">Delete</kbd> to remove.
      </p>

      {/* Bottom of the panel is where the rail's destructive actions live,
          which also puts the button next to the hint naming the key that
          does the same thing. Labelled rather than a trash icon: removing
          a clip shouldn't depend on recognising a glyph. */}
      <button
        type="button"
        onClick={onRemove}
        className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 w-full rounded-md border border-destructive/60 text-xs text-red-400 hover:border-destructive"
      >
        <Trash2 className="size-3.5" />
        Remove clip
      </button>
    </div>
  );
}

/**
 * What the clip is: when it runs, how far it zooms, and whether it tracks
 * the cursor. No bordered card around it — that earned its keep when the
 * clip was one item among sections in a shared rail, but a border around
 * everything in a panel that owns the rail is a box drawn around the
 * whole view.
 */
function ZoomClipRow({
  clip,
  hasCursorTrack,
  onUpdate,
}: {
  clip: ZoomClip;
  hasCursorTrack: boolean;
  onUpdate: (patch: Partial<ZoomClip>) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="text-xs font-mono text-muted-foreground">
        {msLabel(clip.start)} → {msLabel(clip.end)}
      </div>
      <Slider
        label="Zoom"
        value={clip.zoom}
        min={1}
        max={4}
        step={0.05}
        format={(v) => `${v.toFixed(2)}×`}
        onChange={(v) => onUpdate({ zoom: v })}
      />
      {/* Keeps its own border: a bordered checkbox is the rail's idiom
          everywhere else, and it's the one control here that is a choice
          rather than a value. */}
      <label
        className={cn(
          'flex items-start gap-2 px-3 py-2 rounded-md border cursor-pointer text-xs',
          clip.followCursor
            ? 'border-foreground/70 bg-foreground/10'
            : 'border-border hover:border-foreground/40',
          !hasCursorTrack && 'cursor-not-allowed opacity-60',
        )}
        title={
          hasCursorTrack
            ? 'Track the recorded cursor while the clip is active.'
            : 'No cursor track — re-record in the desktop app to enable.'
        }
      >
        <input
          type="checkbox"
          className="mt-0.5"
          checked={clip.followCursor}
          disabled={!hasCursorTrack}
          onChange={(e) => onUpdate({ followCursor: e.target.checked })}
        />
        <span className="font-medium text-foreground">Follow cursor</span>
      </label>
    </div>
  );
}

function msLabel(ms: number): string {
  const totalSec = ms / 1000;
  const m = Math.floor(totalSec / 60);
  const s = totalSec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

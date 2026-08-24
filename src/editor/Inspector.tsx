import type { TrackKind } from '@/platform';
import { cn } from '@/lib/utils';
import { Section } from './InspectorSection';
import { BackgroundSection } from './BackgroundSection';
import { CaptionsSection } from './CaptionsSection';
import { TranscriptPanel } from './TranscriptPanel';
import { ZoomClipPanel } from './ZoomClipPanel';
import { Slider } from './Slider';
import type { RailView } from './railView';
import type { CaptionsController } from './useCaptions';
import {
  Camera,
  Image as ImageIcon,
  Monitor,
  RotateCcw,
  Smartphone,
  SplitSquareHorizontal,
} from 'lucide-react';
import type {
  BubbleCorner,
  EditorProject,
  Layout,
  Orientation,
  Scene,
  SecondarySource,
  SourceRole,
  SourceTransform,
  ZoomClip,
} from './types';

/** Shared by every rail view, so moving between the rail's levels doesn't
 *  resize the column under the user. */
const RAIL = 'w-80 shrink-0 border-l border-border/60 p-5';

interface Props {
  project: EditorProject;
  scene: Scene | null;
  /** The clip behind a `zoom-clip` view, resolved against the current
   *  scene. Null on every other view. */
  selectedZoomClip: ZoomClip | null;
  onLayoutChange: (l: Layout) => void;
  onAudioSourceChange: (t: TrackKind | null) => void;
  onBubbleChange: (c: BubbleCorner) => void;
  onSecondarySourceChange: (s: SecondarySource) => void;
  onCanvasChange: (o: Orientation) => void;
  onTransformChange: (role: SourceRole, patch: Partial<SourceTransform>) => void;
  onTransformReset: (role: SourceRole) => void;
  onShowCursorOverlayChange: (show: boolean) => void;
  /** Pick a bundled wallpaper by filename, or null for None. */
  onBackgroundChange: (file: string | null) => void;
  onSceneFollowCursorChange: (follow: boolean) => void;
  onUpdateZoomClip: (clipId: string, patch: Partial<ZoomClip>) => void;
  onRemoveZoomClip: (clipId: string) => void;
  /** Whether this build can transcribe and burn captions. */
  captionsSupported: boolean;
  onCaptionsEnabledChange: (enabled: boolean) => void;
  captions: CaptionsController;
  captionTrackOrder: TrackKind[];
  /**
   * Which of the rail's two levels the user is on, resolved from the slot
   * upstream. A level-2 view — the transcript or a zoom clip — owns the
   * whole rail and unmounts every level-1 control.
   */
  view: RailView;
  /** Leave whatever level 2 is open. Always lands on level 1. */
  onBack: () => void;
  onOpenTranscript: () => void;
}

/**
 * Right rail — project-level and scene-level settings.
 */
export function Inspector({
  project,
  scene,
  selectedZoomClip,
  onLayoutChange,
  onAudioSourceChange,
  onBubbleChange,
  onSecondarySourceChange,
  onCanvasChange,
  onTransformChange,
  onTransformReset,
  onShowCursorOverlayChange,
  onBackgroundChange,
  onSceneFollowCursorChange,
  onUpdateZoomClip,
  onRemoveZoomClip,
  captionsSupported,
  onCaptionsEnabledChange,
  captions,
  captionTrackOrder,
  view,
  onBack,
  onOpenTranscript,
}: Props) {
  const hasScreen = project.tracks.some((t) => t.kind === 'screen');
  const hasCam = project.tracks.some((t) => t.kind === 'laptop-cam');
  const hasMobile = project.tracks.some((t) => t.kind === 'mobile-cam');
  // Split/bubble need screen + something else in the cam slot — the
  // something can be either the laptop webcam or the phone.
  const hasSecondary = hasCam || hasMobile;
  const audioTracks = project.tracks.filter((t) => t.hasAudio);

  // Which source roles are visible in the current layout — used to decide
  // which transform sections to show.
  const visibleRoles = (l: Layout): SourceRole[] => {
    switch (l) {
      case 'screen-only':
        return ['screen'];
      case 'cam-only':
      case 'mobile-only':
        return ['cam'];
      case 'split-horizontal':
      case 'screen-with-bubble':
        return ['screen', 'cam'];
    }
  };

  // The rail's two level-2 views. Each owns the whole column — every
  // level-1 control below unmounts while one is open — and each returns
  // inside the shared width/border/padding wrapper, so a takeover never
  // resizes the column. They differ only in how they use the height: the
  // transcript's cue list measures the rail and fills it, and a clip's
  // controls just stack and scroll.
  if (view === 'transcript') {
    return (
      <aside className={cn(RAIL, 'flex flex-col min-h-0 overflow-hidden')}>
        <TranscriptPanel
          readyTracks={captions.readyTracksIn(captionTrackOrder)}
          audioSourceCount={captionTrackOrder.length}
          captions={captions}
          onBack={onBack}
        />
      </aside>
    );
  }

  if (view === 'zoom-clip' && selectedZoomClip) {
    return (
      <aside className={cn(RAIL, 'overflow-y-auto')}>
        <ZoomClipPanel
          clip={selectedZoomClip}
          hasCursorTrack={!!project.cursorTrack}
          onBack={onBack}
          onUpdate={(patch) => onUpdateZoomClip(selectedZoomClip.id, patch)}
          onRemove={() => onRemoveZoomClip(selectedZoomClip.id)}
        />
      </aside>
    );
  }

  return (
    <aside className={cn(RAIL, 'space-y-6 overflow-y-auto')}>
      <Section title="Canvas">
        <div className="grid grid-cols-3 gap-2">
          {(['portrait', 'landscape', 'square'] as const).map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => onCanvasChange(o)}
              className={cn(
                'px-2 py-2 text-xs rounded-md border capitalize',
                project.canvas.orientation === o
                  ? 'border-foreground/70 bg-foreground/10'
                  : 'border-border hover:border-foreground/40',
              )}
            >
              {o}
              <div className="text-[10px] text-muted-foreground font-mono mt-1">
                {aspectLabel(o)}
              </div>
            </button>
          ))}
        </div>
        <label
          className={cn(
            'mt-3 flex items-start gap-2 px-3 py-2 rounded-md border cursor-pointer text-xs',
            project.showCursorOverlay
              ? 'border-foreground/70 bg-foreground/10'
              : 'border-border hover:border-foreground/40',
            !project.cursorTrack && 'cursor-not-allowed opacity-60',
          )}
          title={
            project.cursorTrack
              ? 'Draw a bold synthetic cursor on top of the frame — easier to see than the tiny OS cursor once the canvas is downscaled.'
              : 'No cursor track — re-record in the desktop app to enable.'
          }
        >
          <input
            type="checkbox"
            className="mt-0.5"
            checked={project.showCursorOverlay}
            disabled={!project.cursorTrack}
            onChange={(e) => onShowCursorOverlayChange(e.target.checked)}
          />
          <span>
            <div className="font-medium text-foreground">Big cursor</div>
            <div className="text-muted-foreground">
              {project.cursorTrack
                ? 'High-contrast cursor drawn over the whole recording.'
                : 'Desktop app only — web recordings can’t capture the cursor.'}
            </div>
          </span>
        </label>
      </Section>

      {/* Project-wide, so it sits above the scene block rather than
          inside it — same rule as Captions at the bottom of the rail,
          and directly under Canvas because it is the most visible
          decision in the edit. */}
      <BackgroundSection
        selected={project.background}
        onSelect={onBackgroundChange}
      />

      {view === 'scene' && scene ? (
        <>
          <Section title="Scene layout">
            <div className="grid grid-cols-2 gap-2">
              <LayoutCard
                icon={<Monitor className="size-4" />}
                label="Screen"
                active={scene.layout === 'screen-only'}
                disabled={!hasScreen}
                onClick={() => onLayoutChange('screen-only')}
              />
              <LayoutCard
                icon={<Camera className="size-4" />}
                label="Camera"
                active={scene.layout === 'cam-only'}
                disabled={!hasCam}
                onClick={() => onLayoutChange('cam-only')}
              />
              <LayoutCard
                icon={<Smartphone className="size-4" />}
                label="Phone"
                active={scene.layout === 'mobile-only'}
                disabled={!hasMobile}
                onClick={() => onLayoutChange('mobile-only')}
              />
              <LayoutCard
                icon={<SplitSquareHorizontal className="size-4" />}
                label="Split"
                active={scene.layout === 'split-horizontal'}
                disabled={!hasScreen || !hasSecondary}
                onClick={() => onLayoutChange('split-horizontal')}
              />
              <LayoutCard
                icon={<ImageIcon className="size-4" />}
                label="Screen + bubble"
                active={scene.layout === 'screen-with-bubble'}
                disabled={!hasScreen || !hasSecondary}
                onClick={() => onLayoutChange('screen-with-bubble')}
              />
            </div>
          </Section>

          {(scene.layout === 'split-horizontal' ||
            scene.layout === 'screen-with-bubble') && (
            <Section title="Second source">
              <div className="grid grid-cols-2 gap-2">
                <SecondarySourceCard
                  icon={<Camera className="size-4" />}
                  label="Camera"
                  active={scene.secondarySource === 'cam'}
                  disabled={!hasCam}
                  onClick={() => onSecondarySourceChange('cam')}
                />
                <SecondarySourceCard
                  icon={<Smartphone className="size-4" />}
                  label="Phone"
                  active={scene.secondarySource === 'mobile'}
                  disabled={!hasMobile}
                  onClick={() => onSecondarySourceChange('mobile')}
                />
              </div>
            </Section>
          )}

          {scene.layout === 'screen-with-bubble' && (
            <Section title="Bubble corner">
              <div className="grid grid-cols-2 gap-2">
                {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => onBubbleChange(c)}
                    className={cn(
                      'px-2 py-2 text-xs rounded-md border uppercase font-mono',
                      scene.bubbleCorner === c
                        ? 'border-foreground/70 bg-foreground/10'
                        : 'border-border hover:border-foreground/40',
                    )}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </Section>
          )}

          {visibleRoles(scene.layout).map((role) => (
            <TransformSection
              key={role}
              role={role}
              transform={role === 'screen' ? scene.screenTransform : scene.camTransform}
              disabled={role === 'screen' ? !hasScreen : !hasCam}
              onChange={(patch) => onTransformChange(role, patch)}
              onReset={() => onTransformReset(role)}
              followCursor={role === 'screen' ? scene.followCursor : undefined}
              hasCursorTrack={role === 'screen' ? !!project.cursorTrack : undefined}
              onFollowCursorChange={
                role === 'screen' ? onSceneFollowCursorChange : undefined
              }
            />
          ))}

          <Section title="Audio source">
            <div className="space-y-1.5">
              {audioTracks.length === 0 && (
                <div className="text-xs text-muted-foreground">
                  No audio tracks in this project.
                </div>
              )}
              {audioTracks.map((t) => (
                <label
                  key={t.id}
                  className={cn(
                    'flex items-center gap-2 px-3 py-2 rounded-md border cursor-pointer text-sm',
                    scene.audioSource === t.kind
                      ? 'border-foreground/70 bg-foreground/10'
                      : 'border-border hover:border-foreground/40',
                  )}
                >
                  <input
                    type="radio"
                    name="audio"
                    className="sr-only"
                    checked={scene.audioSource === t.kind}
                    onChange={() => onAudioSourceChange(t.kind)}
                  />
                  {t.kind}
                </label>
              ))}
            </div>
          </Section>
        </>
      ) : (
        <div className="text-sm text-muted-foreground">
          Select a scene to edit its layout and audio.
        </div>
      )}

      {/* Project-wide, so it sits outside every branch above: findable
          whatever the current scene's layout is, and whether or not a
          scene is selected at all. */}
      <CaptionsSection
        enabled={project.captionsEnabled}
        supported={captionsSupported}
        onToggle={onCaptionsEnabledChange}
        captions={captions}
        trackOrder={captionTrackOrder}
        onOpenTranscript={onOpenTranscript}
      />
    </aside>
  );
}

function LayoutCard({
  icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex flex-col items-start gap-1.5 px-3 py-3 rounded-md border text-xs text-left transition',
        active
          ? 'border-foreground/70 bg-foreground/10'
          : 'border-border hover:border-foreground/40',
        'disabled:opacity-40 disabled:cursor-not-allowed',
      )}
    >
      {icon}
      {label}
    </button>
  );
}

/**
 * Compact toggle for the secondary-source picker. Same visual idiom as
 * LayoutCard but centered / horizontal — we only ever have two options so
 * a full card grid would feel heavy.
 */
function SecondarySourceCard({
  icon,
  label,
  active,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex items-center justify-center gap-2 px-3 py-2 rounded-md border text-xs transition',
        active
          ? 'border-foreground/70 bg-foreground/10'
          : 'border-border hover:border-foreground/40',
        'disabled:opacity-40 disabled:cursor-not-allowed',
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function aspectLabel(o: Orientation): string {
  switch (o) {
    case 'portrait':
      return '9:16';
    case 'landscape':
      return '16:9';
    case 'square':
      return '1:1';
  }
}

function TransformSection({
  role,
  transform,
  disabled,
  onChange,
  onReset,
  followCursor,
  hasCursorTrack,
  onFollowCursorChange,
}: {
  role: SourceRole;
  transform: SourceTransform;
  disabled?: boolean;
  onChange: (patch: Partial<SourceTransform>) => void;
  onReset: () => void;
  /** Scene-wide cursor-follow toggle — only shown for the screen role.
   *  undefined = hide the checkbox entirely. */
  followCursor?: boolean;
  hasCursorTrack?: boolean;
  onFollowCursorChange?: (follow: boolean) => void;
}) {
  const label = role === 'screen' ? 'Screen framing' : 'Camera framing';
  if (disabled) return null;
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs uppercase tracking-wider text-muted-foreground">
          {label}
        </div>
        <button
          type="button"
          onClick={onReset}
          title="Reset to defaults"
          className="text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="size-3.5" />
        </button>
      </div>
      <div className="space-y-3">
        {/* Fit */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-secondary/60 border border-border">
          {(['contain', 'cover'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onChange({ fit: mode })}
              className={cn(
                'px-2 py-1.5 text-xs rounded capitalize transition',
                transform.fit === mode
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {mode === 'contain' ? 'Fit' : 'Fill'}
            </button>
          ))}
        </div>

        <Slider
          label="X offset"
          value={transform.offsetX}
          min={-1}
          max={1}
          step={0.01}
          format={(v) => `${(v * 100).toFixed(0)}%`}
          onChange={(v) => onChange({ offsetX: v })}
        />
        <Slider
          label="Y offset"
          value={transform.offsetY}
          min={-1}
          max={1}
          step={0.01}
          format={(v) => `${(v * 100).toFixed(0)}%`}
          onChange={(v) => onChange({ offsetY: v })}
        />
        {followCursor !== undefined && onFollowCursorChange && (
          <label
            className={cn(
              'flex items-start gap-2 px-3 py-2 rounded-md border cursor-pointer text-xs',
              followCursor
                ? 'border-foreground/70 bg-foreground/10'
                : 'border-border hover:border-foreground/40',
              !hasCursorTrack && 'cursor-not-allowed opacity-60',
            )}
            title={
              hasCursorTrack
                ? 'Pan with the recorded cursor while this scene is playing (outside any zoom clip). Useful when the framing crops the screen.'
                : 'No cursor track — re-record in the desktop app to enable.'
            }
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={followCursor}
              disabled={!hasCursorTrack}
              onChange={(e) => onFollowCursorChange(e.target.checked)}
            />
            <span>
              <div className="font-medium text-foreground">Follow cursor</div>
              <div className="text-muted-foreground">
                Keeps the cursor in frame when the scene is zoomed or
                cropped. New zoom clips inherit this setting.
              </div>
            </span>
          </label>
        )}
        <p className="text-[11px] text-muted-foreground">
          {role === 'screen'
            ? 'Static framing for the whole scene. Zoom-in moments go on the timeline as Zoom clips.'
            : 'Drag on the preview to pan this source.'}
        </p>
      </div>
    </div>
  );
}

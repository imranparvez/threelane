import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clapperboard,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import { placeCallout } from './placement';
import type { AnchorRect, CalloutPlacement } from './placement';

interface Props {
  /** Show the macOS-only Screen Recording advice in the Record cue. */
  isMac: boolean;
  /** Browser build: phone pairing, captions and MP4 export need the app. */
  isWeb: boolean;
  /** The "New recording" control the Record / phone cues point at. */
  recordAnchorRef: React.RefObject<HTMLElement>;
  /** The "Open project" control the Edit & export cue points at. */
  openAnchorRef: React.RefObject<HTMLElement>;
  /** Skip / dismiss / finish-and-stay — all remember the guide as done. */
  onSkip: () => void;
  /** Primary action on the last cue: open the Studio (recorder view). */
  onOpenStudio: () => void;
}

interface CoachStep {
  anchorRef: React.RefObject<HTMLElement>;
  icon: React.ReactNode;
  title: string;
  body: string;
  notes: string[];
}

/**
 * Contextual onboarding, delivered as coach-marks anchored to the real home
 * controls rather than a full-screen modal: each cue highlights the actual
 * button it describes and floats a small callout beside it. One cue at a time,
 * forward/back, skippable (the X, the skip control, or Escape) and reopenable
 * from the home header. Non-modal — the highlighted control stays clickable.
 */
export function OnboardingCoachMarks({
  isMac,
  isWeb,
  recordAnchorRef,
  openAnchorRef,
  onSkip,
  onOpenStudio,
}: Props) {
  const steps = buildSteps({ isMac, isWeb, recordAnchorRef, openAnchorRef });
  const [step, setStep] = useState(0);
  const [pos, setPos] = useState<CalloutPlacement | null>(null);
  const [ring, setRing] = useState<AnchorRect | null>(null);
  const calloutRef = useRef<HTMLDivElement>(null);

  const current = steps[step];
  const isFirst = step === 0;
  const isLast = step === steps.length - 1;

  // Measure the anchored control and the callout, then position the callout
  // beside it. Runs after layout so the callout's real size is known, and
  // again on resize/scroll so the cue tracks the control it points at.
  const measure = useCallback(() => {
    const anchor = current.anchorRef.current;
    const callout = calloutRef.current;
    if (!anchor || !callout) return;
    const a = anchor.getBoundingClientRect();
    const c = callout.getBoundingClientRect();
    const rect: AnchorRect = {
      top: a.top,
      left: a.left,
      width: a.width,
      height: a.height,
    };
    setRing(rect);
    setPos(
      placeCallout(
        rect,
        { width: c.width, height: c.height },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [current.anchorRef]);

  useLayoutEffect(() => {
    measure();
  }, [measure, step]);

  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);

  // Escape skips, mirroring the app's other overlays.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSkip();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSkip]);

  // Return focus to whatever opened the guide (the header help button, or the
  // document body for an auto-show) when the cues close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus?.();
  }, []);

  // Move focus into the callout once it's positioned and visible — including
  // the first cue — so keyboard and screen-reader users land inside it rather
  // than having to Tab past the whole home screen. Guarded so re-measuring on
  // resize/scroll doesn't keep stealing focus mid-cue.
  const focusedStepRef = useRef<number | null>(null);
  useEffect(() => {
    if (pos && focusedStepRef.current !== step) {
      focusedStepRef.current = step;
      calloutRef.current?.focus();
    }
  }, [pos, step]);

  return (
    <>
      {ring && (
        <div
          aria-hidden
          className="fixed z-40 rounded-xl ring-2 ring-primary ring-offset-2 ring-offset-background pointer-events-none transition-all"
          style={{
            top: ring.top,
            left: ring.left,
            width: ring.width,
            height: ring.height,
          }}
        />
      )}

      <div
        ref={calloutRef}
        role="dialog"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        className="fixed z-50 w-80 max-w-[calc(100vw-1rem)] max-h-[calc(100vh-1rem)] overflow-y-auto rounded-xl bg-card border border-border shadow-xl outline-none [-webkit-app-region:no-drag]"
        style={{
          top: pos?.top ?? 0,
          left: pos?.left ?? 0,
          visibility: pos ? 'visible' : 'hidden',
        }}
      >
        <div className="flex items-center gap-3 px-5 py-3 border-b border-border/60">
          <div className="size-8 rounded-lg bg-secondary flex items-center justify-center">
            {current.icon}
          </div>
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-mono">
            Step {step + 1} of {steps.length}
          </div>
          <button
            type="button"
            onClick={onSkip}
            aria-label="Skip onboarding"
            className="ml-auto inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors [-webkit-app-region:no-drag]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-5 py-4">
          <h2 id="onboarding-title" className="font-semibold mb-1.5">
            {current.title}
          </h2>
          <p className="text-sm text-muted-foreground">{current.body}</p>
          {current.notes.map((note, i) => (
            <p
              key={i}
              className="mt-3 text-xs text-muted-foreground border-l-2 border-border pl-3"
            >
              {note}
            </p>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 py-3 border-t border-border/60">
          {!isFirst && (
            <button
              key="back"
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground whitespace-nowrap"
            >
              <ArrowLeft className="size-4" />
              Back
            </button>
          )}

          <div className="ml-auto flex items-center gap-2">
            {isLast ? (
              <>
                <button
                  key="done"
                  type="button"
                  onClick={onSkip}
                  className="px-3 py-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground whitespace-nowrap"
                >
                  Done
                </button>
                <button
                  key="studio"
                  type="button"
                  onClick={onOpenStudio}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 transition whitespace-nowrap"
                >
                  Open the Studio
                  <ArrowRight className="size-4" />
                </button>
              </>
            ) : (
              <button
                key="next"
                type="button"
                onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 transition whitespace-nowrap"
              >
                Next
                <ArrowRight className="size-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function buildSteps({
  isMac,
  isWeb,
  recordAnchorRef,
  openAnchorRef,
}: {
  isMac: boolean;
  isWeb: boolean;
  recordAnchorRef: React.RefObject<HTMLElement>;
  openAnchorRef: React.RefObject<HTMLElement>;
}): CoachStep[] {
  const recordNotes: string[] = [];
  if (isMac) {
    // Mirror the canonical wording from ScreenPickerDialog's empty state.
    recordNotes.push(
      'On macOS, screen capture needs Screen Recording enabled in System ' +
        'Settings → Privacy & Security → Screen Recording. Turn it on, then ' +
        'fully quit and relaunch Threelane.',
    );
  }

  const phoneNotes: string[] = [];
  if (isWeb) {
    phoneNotes.push('Phone pairing needs the desktop app.');
  }

  const editNotes: string[] = [];
  if (isWeb) {
    editNotes.push('In the browser, captions and MP4 export need the desktop app.');
  }

  return [
    {
      anchorRef: recordAnchorRef,
      icon: <Video className="size-4" />,
      title: 'Record what you want',
      body:
        'Start here to capture any mix of your screen, camera, and ' +
        'microphone. No single source is required — pick just one or all three.',
      notes: recordNotes,
    },
    {
      anchorRef: recordAnchorRef,
      icon: <Smartphone className="size-4" />,
      title: 'Add a phone (optional)',
      body:
        'In the Studio, press Add phone to show a QR code. Scan it with a ' +
        'phone on the same WiFi to use it as an extra camera.',
      notes: phoneNotes,
    },
    {
      anchorRef: openAnchorRef,
      icon: <Clapperboard className="size-4" />,
      title: 'Edit & export',
      body:
        'Recordings open in the editor, where you can trim, add zooms and ' +
        'captions, and export an MP4. Your recordings stay on your machine.',
      notes: editNotes,
    },
  ];
}

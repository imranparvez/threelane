import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clapperboard,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface Props {
  /** Show the macOS-only Screen Recording advice in the Record step. */
  isMac: boolean;
  /** Browser build: phone pairing, captions and MP4 export need the app. */
  isWeb: boolean;
  /** Skip / dismiss / finish-and-stay — all remember the guide as done. */
  onClose: () => void;
  /** Primary action on the last step: open the Studio (recorder view). */
  onOpenStudio: () => void;
}

/**
 * First-launch welcome guide, rendered as a modal overlay over the home
 * screen. Follows the `ScreenPickerDialog` pattern: a `fixed inset-0 z-50`
 * backdrop, Escape-to-dismiss via a `window` keydown listener, and a
 * body-scroll lock while open. Three short, skippable steps.
 */
export function OnboardingGuide({ isMac, isWeb, onClose, onOpenStudio }: Props) {
  const [step, setStep] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);

  // Escape dismisses and body scroll is locked while open (like
  // ScreenPickerDialog). Tab is also trapped inside the panel so keyboard
  // focus can't wander onto the home controls hidden behind the backdrop.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>('button:not([disabled])'),
      );
      const active = document.activeElement as HTMLElement | null;
      if (focusables.length === 0 || !panel.contains(active)) {
        e.preventDefault();
        (focusables[0] ?? panel).focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      // The panel itself counts as the start of the cycle: it holds focus on
      // open and after a step change, so Shift+Tab from it must wrap to the
      // last button rather than fall through to the page behind the backdrop.
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  // Move focus into the guide when it opens, and return it to whatever opened
  // the guide (the home-screen help button, say) when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  // When changing steps unmounts the button that had focus (Back vanishing on
  // step 1, Next becoming the last-step actions), pull focus back to the panel
  // rather than letting it drop onto the hidden page behind the backdrop.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      panel.focus();
    }
  }, [step]);

  const steps = buildSteps({ isMac, isWeb });
  const current = steps[step];
  const isFirst = step === 0;
  const isLast = step === steps.length - 1;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        className="w-full max-w-lg rounded-xl bg-card border border-border shadow-xl outline-none"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border/60">
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-mono">
            Step {step + 1} of {steps.length}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Skip onboarding"
            className="ml-auto text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="px-6 py-6">
          <div className="size-10 rounded-lg bg-secondary flex items-center justify-center mb-4">
            {current.icon}
          </div>
          <h2 id="onboarding-title" className="text-xl font-semibold mb-2">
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

        <div className="flex flex-wrap items-center gap-2 px-6 py-4 border-t border-border/60">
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
                  key="stay"
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground whitespace-nowrap"
                >
                  Stay on home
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
    </div>
  );
}

interface Step {
  icon: React.ReactNode;
  title: string;
  body: string;
  notes: string[];
}

function buildSteps({
  isMac,
  isWeb,
}: {
  isMac: boolean;
  isWeb: boolean;
}): Step[] {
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
      icon: <Video className="size-6" />,
      title: 'Record what you want',
      body:
        'Capture any mix of your screen, camera, and microphone. No single ' +
        'source is required — pick just one or all three.',
      notes: recordNotes,
    },
    {
      icon: <Smartphone className="size-6" />,
      title: 'Add a phone (optional)',
      body:
        'Scan the QR code shown in the Studio to use a phone on the same ' +
        'WiFi as an extra camera.',
      notes: phoneNotes,
    },
    {
      icon: <Clapperboard className="size-6" />,
      title: 'Edit & export',
      body:
        'Recordings open in the editor, where you can trim, add zooms and ' +
        'captions, and export an MP4. Your recordings stay on your machine.',
      notes: editNotes,
    },
  ];
}

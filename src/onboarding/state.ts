/**
 * Pure decision logic for the first-launch onboarding guide, kept free of
 * React and the DOM so it can be unit-tested in the node Vitest run. The
 * thin wrappers that touch `localStorage`/`navigator` live at the bottom and
 * delegate every decision to the pure functions above them.
 */

// Namespaced like the rest of the app's persisted UI state (see
// `usePlayback.ts`); a single flag covers both "finished" and "skipped".
export const ONBOARDING_DISMISSED_KEY = 'threelane:onboardingDismissed';

/**
 * Parse the raw stored dismissed flag. Only an explicit `'1'` counts as
 * dismissed; a missing or malformed value means "not dismissed" so a garbled
 * entry never hides the guide from a genuinely new user.
 */
export function parseDismissed(raw: string | null): boolean {
  return raw === '1';
}

/**
 * Whether the guide should auto-show: only for a brand-new user who has
 * neither finished/skipped it before nor got any saved projects.
 */
export function shouldAutoShow({
  dismissed,
  hasProjects,
}: {
  dismissed: boolean;
  hasProjects: boolean;
}): boolean {
  return !dismissed && !hasProjects;
}

/**
 * Detect macOS from a renderer-supplied `navigator.userAgent` /
 * `navigator.platform` pair. Kept string-in so it needs no `navigator` and
 * stays testable; the macOS-only screen-permission copy gates on this.
 */
export function isMacOS(userAgent: string, platformStr = ''): boolean {
  const haystack = `${userAgent} ${platformStr}`;
  // iPhone/iPad/iPod UAs carry "like Mac OS X" but are not macOS; exclude
  // them before the macOS test so iOS browsers skip the Screen Recording copy.
  if (/iphone|ipad|ipod/i.test(haystack)) return false;
  return /(macintosh|mac os x|macintel)/i.test(haystack);
}

/** Result of reading the stored flag, distinguishing a read failure. */
export interface DismissedRead {
  /** True only when `localStorage` was read without throwing. */
  ok: boolean;
  /** Whether the user previously finished or skipped the guide. */
  dismissed: boolean;
}

/**
 * Read the stored dismissed flag. Wrapped in try/catch like `usePlayback.ts`:
 * a storage failure resolves to `{ ok: false }` so the caller can keep the
 * home screen working and simply decline to auto-show the guide.
 */
export function readDismissed(): DismissedRead {
  try {
    return {
      ok: true,
      dismissed: parseDismissed(localStorage.getItem(ONBOARDING_DISMISSED_KEY)),
    };
  } catch {
    return { ok: false, dismissed: false };
  }
}

/** Persist that the guide was finished or skipped. Failures are swallowed. */
export function writeDismissed(): void {
  try {
    localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1');
  } catch {
    // A storage failure is harmless here — the guide just re-auto-shows next
    // launch, which beats throwing out of a click handler.
  }
}

/** Detect macOS from the live renderer `navigator`, if there is one. */
export function detectMacOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isMacOS(navigator.userAgent ?? '', navigator.platform ?? '');
}

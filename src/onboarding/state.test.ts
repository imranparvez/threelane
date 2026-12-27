import { describe, expect, it } from 'vitest';
import { isMacOS, parseDismissed, shouldAutoShow } from './state';

describe('shouldAutoShow', () => {
  it('is true only for a new user with no projects', () => {
    expect(shouldAutoShow({ dismissed: false, hasProjects: false })).toBe(true);
  });

  it('is false for every other combination', () => {
    expect(shouldAutoShow({ dismissed: true, hasProjects: false })).toBe(false);
    expect(shouldAutoShow({ dismissed: false, hasProjects: true })).toBe(false);
    expect(shouldAutoShow({ dismissed: true, hasProjects: true })).toBe(false);
  });
});

describe('isMacOS', () => {
  it('is true for a macOS user-agent / platform', () => {
    expect(
      isMacOS(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'MacIntel',
      ),
    ).toBe(true);
  });

  it('is false for Windows and Linux user-agents', () => {
    expect(
      isMacOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32'),
    ).toBe(false);
    expect(
      isMacOS('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64'),
    ).toBe(false);
  });

  it('is false for iOS user-agents that carry "like Mac OS X"', () => {
    expect(
      isMacOS(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'iPhone',
      ),
    ).toBe(false);
    expect(
      isMacOS(
        'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'iPad',
      ),
    ).toBe(false);
  });

  it('is false when nothing is known', () => {
    expect(isMacOS('')).toBe(false);
  });
});

describe('parseDismissed', () => {
  it('reports dismissed only for the explicit flag', () => {
    expect(parseDismissed('1')).toBe(true);
  });

  it('defaults to not-dismissed for missing or malformed values', () => {
    expect(parseDismissed(null)).toBe(false);
    expect(parseDismissed('')).toBe(false);
    expect(parseDismissed('true')).toBe(false);
    expect(parseDismissed('{"dismissed":true}')).toBe(false);
  });
});

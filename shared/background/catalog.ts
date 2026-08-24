/**
 * Which wallpapers exist, what they are called, and what a manifest's
 * `background` string is allowed to mean.
 *
 * The filename is the identifier on both sides of the app: the renderer
 * globs `assets/backgrounds/` for the picker, the exporter will resolve
 * the same name against the shipped directory, and the manifest carries
 * nothing but the bare string between them. Everything here is that
 * string's arithmetic, kept away from the two places that find the files
 * so both agree on what a name means.
 */

import type { BackgroundChoice } from './types';

/**
 * The display name for a file, derived rather than stored.
 *
 * `warm-dusk.jpg` shows as "Warm Dusk", so dropping a file in the
 * directory names itself and the only ordering control is how it sorts.
 * Purely decorative: the identifier is always the filename, and nothing
 * ever reads a name back to find a file.
 */
export function backgroundName(file: string): string {
  // Only the last extension goes — a name like `grain-2.0-soft.jpg` keeps
  // its middle, which a greedy strip would eat.
  const stem = file.replace(/\.[^.]+$/, '');
  return stem
    .split(/[-_\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * The grid, in the order it is drawn: filename order, so naming is the
 * only arrangement control there is and that is sufficient. An empty
 * directory gives an empty grid — a valid build, in which the picker
 * shows None alone.
 */
export function backgroundCatalog(files: readonly string[]): BackgroundChoice[] {
  return [...files]
    .sort((a, b) => a.localeCompare(b))
    .map((file) => ({ file, name: backgroundName(file) }));
}

/**
 * What a stored `background` resolves to against the wallpapers this
 * build actually ships.
 *
 * `stored` is typed as unknown because that is what it is: a value parsed
 * out of a hand-editable JSON file. Absent, null, a name that is not in
 * the directory, and anything that is not a string at all all land on
 * None — a missing wallpaper is a cosmetic loss and never a reason a
 * project fails to open, and a manifest written before this feature is
 * already valid.
 */
export function resolveBackground(
  stored: unknown,
  available: readonly string[],
): string | null {
  if (typeof stored !== 'string' || stored === '') return null;
  return available.includes(stored) ? stored : null;
}

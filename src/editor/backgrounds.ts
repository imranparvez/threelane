import { backgroundCatalog, type BackgroundChoice } from '@shared/background';

/**
 * The wallpapers this build ships, found rather than listed.
 *
 * Globbed at build time so dropping a file in `assets/backgrounds/` puts
 * it in the picker on the next build with no code change — the workflow
 * this feature was designed around, and the reason the images are a
 * committed asset directory instead of a hand-maintained array. An empty
 * directory is a valid build: the glob is empty and the picker shows None
 * alone.
 *
 * `assets/` rather than `public/` because the exporter will need a real
 * filesystem path to hand ffmpeg, and only a committed directory shipped
 * through `extraResources` gives the renderer and the main process the
 * identical bytes. This half is the renderer's, and it goes through Vite,
 * which is why this ticket needs no packaging change.
 */
// `jpg` and `png` and nothing else, matching the README's format rule and
// the pattern the exporter's own resolver is to mirror: a shape only one
// side accepted would put an image in the picker that the export could
// not find.
const files = import.meta.glob<string>('../../assets/backgrounds/*.{jpg,png}', {
  eager: true,
  query: '?url',
  import: 'default',
});

/** Glob keys are paths from this file; the identifier is the bare name. */
const urlsByFile = new Map<string, string>(
  Object.entries(files).map(([path, url]) => [path.split('/').pop()!, url]),
);

/** The picker's grid, in filename order. */
export const BACKGROUNDS: BackgroundChoice[] = backgroundCatalog([...urlsByFile.keys()]);

/** What a manifest's `background` is checked against on open. */
export const BACKGROUND_FILES: string[] = BACKGROUNDS.map((b) => b.file);

/**
 * Where the renderer loads a wallpaper from, or null for None and for a
 * name this build does not have. Callers get the same fallback the
 * manifest resolution does, so a stale name can only ever mean "no
 * wallpaper" and never a broken image.
 */
export function backgroundUrl(file: string | null): string | null {
  if (!file) return null;
  return urlsByFile.get(file) ?? null;
}

import { describe, expect, it } from 'vitest';
import { backgroundCatalog, backgroundName, resolveBackground } from './catalog';

/** What the renderer's glob over `assets/backgrounds/` currently finds. */
const SHIPPED = [
  'chalk-lilac.jpg',
  'dawn-petal.jpg',
  'glass-tide.jpg',
  'meadow-drift.jpg',
  'twilight-grain.jpg',
  'velvet-curve.jpg',
];

describe('resolveBackground', () => {
  it('keeps a filename the build actually ships', () => {
    expect(resolveBackground('glass-tide.jpg', SHIPPED)).toBe('glass-tide.jpg');
  });

  it('falls back to None when the manifest names a file that is gone', () => {
    // A manifest carried over from another machine, or an image dropped
    // from the directory since. A missing wallpaper is a cosmetic loss,
    // never a load failure.
    expect(resolveBackground('warm-dusk.jpg', SHIPPED)).toBeNull();
  });

  it('reads an absent key and an explicit null as the same None', () => {
    // Every manifest written before this feature has no key at all, which
    // is what lets those projects open looking untouched.
    expect(resolveBackground(undefined, SHIPPED)).toBeNull();
    expect(resolveBackground(null, SHIPPED)).toBeNull();
  });

  it('reads anything that is not a filename as None', () => {
    // The manifest is hand-editable JSON, so the value is whatever
    // somebody typed. None of these is a load failure either.
    expect(resolveBackground('', SHIPPED)).toBeNull();
    expect(resolveBackground(7, SHIPPED)).toBeNull();
    expect(resolveBackground({ file: 'glass-tide.jpg' }, SHIPPED)).toBeNull();
  });

  it('resolves everything to None when nothing is bundled', () => {
    // An empty `assets/backgrounds/` is a valid build — the picker shows
    // None alone.
    expect(resolveBackground('glass-tide.jpg', [])).toBeNull();
  });
});

describe('backgroundName', () => {
  it('title-cases the filename, which is the only naming control there is', () => {
    expect(backgroundName('chalk-lilac.jpg')).toBe('Chalk Lilac');
    expect(backgroundName('twilight-grain.jpg')).toBe('Twilight Grain');
  });

  it('reads underscores and spaces as word breaks too', () => {
    expect(backgroundName('warm_dusk.png')).toBe('Warm Dusk');
    expect(backgroundName('warm dusk.jpg')).toBe('Warm Dusk');
  });

  it('drops only the extension, so a dotted name keeps its middle', () => {
    expect(backgroundName('grain-2.0-soft.jpg')).toBe('Grain 2.0 Soft');
  });

  it('leaves a single word and an extensionless file alone', () => {
    expect(backgroundName('mist.jpg')).toBe('Mist');
    expect(backgroundName('mist')).toBe('Mist');
  });
});

describe('backgroundCatalog', () => {
  it('orders the grid by filename, so naming is how the set is arranged', () => {
    expect(
      backgroundCatalog(['velvet-curve.jpg', 'chalk-lilac.jpg', 'glass-tide.jpg']).map(
        (b) => b.file,
      ),
    ).toEqual(['chalk-lilac.jpg', 'glass-tide.jpg', 'velvet-curve.jpg']);
  });

  it('keeps the filename as the identifier and the pretty name as decoration', () => {
    // The round trip, in the only direction it runs: a filename derives
    // to a display name, and the identifier that survives to the manifest
    // is still that filename. There is deliberately no inverse — nothing
    // reads a display name back to find a file, so a rename in the grid
    // could never become the thing that is persisted.
    for (const entry of backgroundCatalog(SHIPPED)) {
      expect(entry.name).toBe(backgroundName(entry.file));
      expect(resolveBackground(entry.file, SHIPPED)).toBe(entry.file);
    }
  });

  it('is empty for an empty directory rather than inventing a tile', () => {
    expect(backgroundCatalog([])).toEqual([]);
  });
});

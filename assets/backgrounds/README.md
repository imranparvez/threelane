# Backgrounds

Wallpapers drawn behind the inset screen card in the editor preview and in
the exported MP4.

Drop image files in this directory. Same treatment as `assets/fonts` and for
the same reason: the renderer imports them through Vite, the exporter hands a
real filesystem path to ffmpeg, and `electron-builder.yml` ships the directory
via `extraResources` so both resolve to the identical bytes on macOS, Windows,
and Linux. A background that lived in `public/` would have no stable disk path
for ffmpeg to open.

## Adding one

- **Format:** JPEG. PNG only if the image genuinely needs transparency.
- **Size:** at least 1920x1920. The image is cover-cropped to the project
  canvas, so a square-ish source crops cleanly to portrait, landscape, and
  square without a per-orientation variant.
- **Licence:** record where each file came from and under what licence, below.
  Everything here ships inside the application binary.

## Files

Grid order is filename order, and the filename is also the display name
(`chalk-lilac.jpg` shows as "Chalk Lilac"). The starting set is named to sort
lightest to darkest, so the grid reads as a ramp rather than a pile.

| File                 | Shown as       | Source                                                          | Licence          |
| -------------------- | -------------- | --------------------------------------------------------------- | ---------------- |
| `chalk-lilac.jpg`    | Chalk Lilac    | Paweł Czerwiński — https://unsplash.com/photos/hOYHAdgbTr0      | Unsplash License |
| `dawn-petal.jpg`     | Dawn Petal     | Danielle Suijkerbuijk — https://unsplash.com/photos/lAirgGYIZCo | Unsplash License |
| `glass-tide.jpg`     | Glass Tide     | Milad Fakurian — https://unsplash.com/photos/oU-qoEjNnHM        | Unsplash License |
| `meadow-drift.jpg`   | Meadow Drift   | Sydney Moore — https://unsplash.com/photos/FyanpC87kZs          | Unsplash License |
| `twilight-grain.jpg` | Twilight Grain | MagicPattern — https://unsplash.com/photos/8h_tctpq4h0          | Unsplash License |
| `velvet-curve.jpg`   | Velvet Curve   | Paweł Czerwiński — https://unsplash.com/photos/yIbz_ts9-tQ      | Unsplash License |

The [Unsplash License](https://unsplash.com/license) grants free commercial and
non-commercial use with no permission required, which is what lets these ship
inside the binary. Attribution is not required; the table records it anyway so
that a file's provenance survives the rename.

Each was downscaled from its Unsplash original to a 1920px short edge — the
size rule above, and the largest dimension any canvas preset asks for — which
took the directory from 17MB to 8MB. Note what that buys and what it costs:
the shipped files sit exactly on the floor, so they cover-crop to today's
presets without upscaling and to nothing larger. A preset above 1920px would
need these re-fetched at full resolution from the URLs above.

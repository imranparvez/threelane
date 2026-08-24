import { cn } from '@/lib/utils';
import { Section } from './InspectorSection';
import { BACKGROUNDS, backgroundUrl } from './backgrounds';

interface Props {
  /** The bundled image's filename, or null for None. */
  selected: string | null;
  onSelect: (file: string | null) => void;
}

/**
 * The wallpaper picker, in rail level 1 directly under Canvas.
 *
 * Outside the scene-conditional block for the reason the Captions section
 * already gives: the background is project-wide, so hiding it behind a
 * scene selection would make the most visible decision in the edit
 * findable only by accident.
 *
 * A grid of thumbnails rather than a list of names, because the choice is
 * made by looking. None is the first tile and is a black swatch — the
 * literal picture it produces — so it reads as a choice in the set rather
 * than an escape from it.
 *
 * The grid costs the scene controls below it roughly two rows of column.
 * That is the trade: a visual decision gets made where the eye lands
 * first.
 */
export function BackgroundSection({ selected, onSelect }: Props) {
  return (
    <Section title="Background">
      <div className="grid grid-cols-3 gap-2">
        <Tile
          label="None"
          url={null}
          active={selected === null}
          onClick={() => onSelect(null)}
        />
        {BACKGROUNDS.map((bg) => (
          <Tile
            key={bg.file}
            label={bg.name}
            url={backgroundUrl(bg.file)}
            active={selected === bg.file}
            onClick={() => onSelect(bg.file)}
          />
        ))}
      </div>
    </Section>
  );
}

/**
 * One swatch and its name. The name is truncated rather than wrapped —
 * three columns in this rail is about eighty pixels a tile — with the
 * full one on hover, which is enough because the picture is what is being
 * picked and the name only disambiguates two that look alike.
 */
function Tile({
  label,
  url,
  active,
  onClick,
}: {
  label: string;
  /** null draws the black swatch, which is what None looks like. */
  url: string | null;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} title={label} className="text-left">
      <div
        className={cn(
          'aspect-video w-full rounded-md border overflow-hidden bg-black',
          // The same active pair as the orientation buttons directly
          // above, plus a ring: over a photograph a one-pixel border is
          // most of the way to invisible, and a ring thickens the same
          // edge without moving the tile.
          active
            ? 'border-foreground/70 ring-1 ring-foreground/70'
            : 'border-border hover:border-foreground/40',
        )}
      >
        {url && (
          <img
            src={url}
            alt=""
            // Cover-cropped, the same way it lands on the canvas, so the
            // tile is a small version of the frame rather than a squashed
            // one.
            className="size-full object-cover"
            draggable={false}
            // Full-size wallpapers standing in for thumbnails: async so
            // six multi-megabyte JPEGs decoding at project open can't
            // hitch the rail.
            decoding="async"
          />
        )}
      </div>
      <div
        className={cn(
          'mt-1 text-[10px] truncate',
          active ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {label}
      </div>
    </button>
  );
}

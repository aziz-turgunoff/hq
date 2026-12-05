// The HQ360 mark: geometric "HQ" in warm ink on an amber tile. Single source for the in-app Logo
// and for tools/make-icons.mjs (Node imports this file directly), so every icon matches.
// Glyph units: H is 50 tall; the round Q overshoots by 1 and its tail drops below the baseline.

export const MARK_INK = '#1a1400';
export const MARK_TOP = '#ffc935';
export const MARK_BOTTOM = '#f5ad00';

const GLYPH_W = 97.25;
/** Vertical point placed at the tile centre (between the letters' middle and the tail's end). */
const GLYPH_CY = 26.75;
const GLYPH_PATHS = [
  // H
  { d: 'M0 0H12V19H26V0H38V50H26V31H12V50H0Z' },
  // Q ring (even-odd: outer r 26, inner r 14, centre 69,25)
  { d: 'M43 25a26 26 0 1 0 52 0a26 26 0 1 0-52 0ZM55 25a14 14 0 1 0 28 0a14 14 0 1 0-28 0Z', evenodd: true },
  // Q tail at 45°, starting inside the counter
  { d: 'M68.76 37.24L88.76 57.24L97.25 48.76L77.25 28.76Z' },
];

export interface MarkOptions {
  /** Output size in px (square). */
  size: number;
  /** Glyph width as a fraction of the tile. */
  glyph: number;
  /** 'rounded': app tile with transparent corners. 'square': full bleed (maskable, apple-touch). */
  shape: 'rounded' | 'square';
}

/** A complete standalone SVG document of the mark. */
export function markSvg({ size, glyph, shape }: MarkOptions): string {
  const s = glyph * size / GLYPH_W;
  const tx = (size - GLYPH_W * s) / 2;
  const ty = size / 2 - GLYPH_CY * s;
  const r = shape === 'rounded' ? size * 0.225 : 0;
  const paths = GLYPH_PATHS.map(
    (p) => `<path d="${p.d}"${p.evenodd ? ' fill-rule="evenodd"' : ''}/>`,
  ).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<defs><linearGradient id="hq-g" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="${MARK_TOP}"/><stop offset="1" stop-color="${MARK_BOTTOM}"/></linearGradient></defs>` +
    `<rect width="${size}" height="${size}" rx="${r}" fill="url(#hq-g)"/>` +
    `<g fill="${MARK_INK}" transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(5)})">${paths}</g>` +
    `</svg>`
  );
}

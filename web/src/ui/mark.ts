// The HQ360 mark: four petals on a near-black tile, one lit amber. The petals are the four areas
// HQ360 holds (tasks, projects, money, people); the amber one is today's focus, and the gaps
// between them meet in a "+" at the centre. Single source for the in-app Logo and for
// tools/make-icons.mjs (Node imports this file directly), so every icon matches.

export const MARK_TILE = '#111111';
export const MARK_PETAL = '#f3f1ec';
export const MARK_ACCENT = '#f9bb1a';

/** Petal side, gap between petals, outer corner radius, inner (centre-facing) corner radius. */
const S = 23;
const G = 5;
const R = 11.5;
const r = 3;
const GLYPH_W = 2 * S + G;

/** A rounded square at (x, y) with its own radius per corner: top-left, top-right, bottom-right, bottom-left. */
function petal(x: number, y: number, tl: number, tr: number, br: number, bl: number): string {
  return (
    `M${x + tl} ${y}H${x + S - tr}A${tr} ${tr} 0 0 1 ${x + S} ${y + tr}` +
    `V${y + S - br}A${br} ${br} 0 0 1 ${x + S - br} ${y + S}` +
    `H${x + bl}A${bl} ${bl} 0 0 1 ${x} ${y + S - bl}` +
    `V${y + tl}A${tl} ${tl} 0 0 1 ${x + tl} ${y}Z`
  );
}

const B = S + G;
const PETALS = [
  { d: petal(0, 0, R, R, r, R), fill: MARK_PETAL }, // top left: inner corner bottom right
  { d: petal(B, 0, R, R, R, r), fill: MARK_ACCENT }, // top right: today's focus
  { d: petal(B, B, r, R, R, R), fill: MARK_PETAL }, // bottom right
  { d: petal(0, B, R, r, R, R), fill: MARK_PETAL }, // bottom left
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
  const s = (glyph * size) / GLYPH_W;
  const t = (size - GLYPH_W * s) / 2;
  const rx = shape === 'rounded' ? size * 0.225 : 0;
  const paths = PETALS.map((p) => `<path d="${p.d}" fill="${p.fill}"/>`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${rx}" fill="${MARK_TILE}"/>` +
    `<g transform="translate(${t.toFixed(3)} ${t.toFixed(3)}) scale(${s.toFixed(5)})">${paths}</g>` +
    `</svg>`
  );
}

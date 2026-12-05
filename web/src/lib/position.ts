// Card order within a board column (projects.position, double precision).
// A moved card gets a number between its new neighbours, so a move writes one row. When no
// number fits (tied imported positions, or precision exhausted) the column is renumbered in
// steps of STEP and those rows are written too.

const STEP = 1000;

/**
 * A position between two neighbours: `null, null` → 1000 (empty column), `null, n` → n − 1000
 * (new first card), `p, null` → p + 1000 (new last card), otherwise the midpoint.
 */
export function between(prev: number | null, next: number | null): number {
  if (prev === null && next === null) return STEP;
  if (prev === null) return (next as number) - STEP;
  if (next === null) return prev + STEP;
  return prev + (next - prev) / 2;
}

interface Ordered {
  position: number;
  created_at?: string;
  name?: string;
}

/** Board order: position, then created_at, then name, so tied or default positions stay stable. */
export function byPosition(a: Ordered, b: Ordered): number {
  if (a.position !== b.position) return a.position - b.position;
  const c = (a.created_at ?? '').localeCompare(b.created_at ?? '');
  if (c !== 0) return c;
  return (a.name ?? '').localeCompare(b.name ?? '');
}

export interface Placement {
  /** The moved card's new position. */
  position: number;
  /** Other cards in the column whose position must change (empty unless renumbering). */
  renumber: { id: string; position: number }[];
}

/**
 * Where a card dropped at `index` goes. `column` is the target column in board order, without
 * the moved card.
 */
export function placeAt(column: { id: string; position: number }[], index: number): Placement {
  const i = Math.max(0, Math.min(index, column.length));
  const prev = i > 0 ? column[i - 1].position : null;
  const next = i < column.length ? column[i].position : null;
  const position = between(prev, next);
  const fits = (prev === null || position > prev) && (next === null || position < next) && Number.isFinite(position);
  if (fits) return { position, renumber: [] };

  const renumber: Placement['renumber'] = [];
  column.forEach((c, k) => {
    const p = (k < i ? k + 1 : k + 2) * STEP;
    if (p !== c.position) renumber.push({ id: c.id, position: p });
  });
  return { position: (i + 1) * STEP, renumber };
}

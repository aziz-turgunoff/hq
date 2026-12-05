import { describe, expect, it } from 'vitest';
import { between, byPosition, placeAt } from './position';

describe('between', () => {
  it('between_empty_column_gives_1000', () => {
    expect(between(null, null)).toBe(1000);
  });

  it('between_before_first_gives_next_minus_1000', () => {
    expect(between(null, 5000)).toBe(4000);
    expect(between(null, 1)).toBe(-999);
  });

  it('between_after_last_gives_prev_plus_1000', () => {
    expect(between(3000, null)).toBe(4000);
    expect(between(27, null)).toBe(1027);
  });

  it('between_two_neighbours_gives_midpoint', () => {
    expect(between(1000, 2000)).toBe(1500);
    expect(between(1, 2)).toBe(1.5);
  });

  it('between_keeps_order_after_many_inserts', () => {
    // 30 inserts between the same two neighbours: each new card goes right after `a`,
    // i.e. between a and the card inserted just before it.
    for (const [a, b] of [
      [1000, 2000],
      [1, 2],
    ]) {
      const column = [a, b];
      for (let i = 0; i < 30; i++) column.splice(1, 0, between(column[0], column[1]));
      expect(column).toHaveLength(32);
      for (let i = 1; i < column.length; i++) expect(column[i]).toBeGreaterThan(column[i - 1]);
    }
  });
});

describe('byPosition', () => {
  it('byPosition_falls_back_to_created_at_then_name', () => {
    const rows = [
      { id: 'c', name: 'Cherry', position: 0, created_at: '2026-12-02T00:00:00Z' },
      { id: 'b', name: 'Banana', position: 0, created_at: '2026-12-01T00:00:00Z' },
      { id: 'a', name: 'Apple', position: 0, created_at: '2026-12-01T00:00:00Z' },
      { id: 'z', name: 'Zed', position: -5, created_at: '2026-12-09T00:00:00Z' },
    ];
    expect([...rows].sort(byPosition).map((r) => r.id)).toEqual(['z', 'a', 'b', 'c']);
  });
});

describe('placeAt', () => {
  const col = (...ps: number[]) => ps.map((position, i) => ({ id: `p${i}`, position }));

  it('placeAt_uses_between_without_renumbering', () => {
    expect(placeAt([], 0)).toEqual({ position: 1000, renumber: [] });
    expect(placeAt(col(1000, 2000), 0)).toEqual({ position: 0, renumber: [] });
    expect(placeAt(col(1000, 2000), 1)).toEqual({ position: 1500, renumber: [] });
    expect(placeAt(col(1000, 2000), 2)).toEqual({ position: 3000, renumber: [] });
  });

  it('placeAt_renumbers_a_column_with_tied_neighbours', () => {
    // Imported rows with equal positions: no number fits between them, so the column is
    // renumbered 1000, 2000, ... with the moved card at the drop index.
    const r = placeAt(col(0, 0, 0), 1);
    expect(r.position).toBe(2000);
    expect(r.renumber).toEqual([
      { id: 'p0', position: 1000 },
      { id: 'p1', position: 3000 },
      { id: 'p2', position: 4000 },
    ]);
  });

  it('placeAt_renumbers_when_precision_runs_out', () => {
    const a = 1;
    const b = a + Number.EPSILON; // adjacent doubles: no midpoint strictly between them
    const r = placeAt(col(a, b), 1);
    expect(r.position).toBe(2000);
    expect(r.renumber.map((x) => x.position)).toEqual([1000, 3000]);
  });
});

import type { Currency, MoneyEntry } from './types';

/** amount and usd_rate may arrive as numeric strings from Postgres via supabase-js. */
export type MoneyRow = Pick<MoneyEntry, 'kind' | 'currency' | 'paid_by'> & {
  amount: number | string;
  usd_rate: number | string | null;
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function num(v: number | string | null): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Amount of the entry in `target`, 2 decimals; null when a conversion needs a missing/invalid rate. */
export function toCurrency(e: MoneyRow, target: Currency): number | null {
  const amount = num(e.amount);
  if (amount === null) return null;
  if (e.currency === target) return round2(amount);
  const rate = num(e.usd_rate);
  if (rate === null || rate <= 0) return null;
  return round2(e.currency === 'UZS' ? amount / rate : amount * rate);
}

export function totals(rows: MoneyRow[], target: Currency): { spent: number; earned: number; net: number; skipped: number } {
  let spent = 0;
  let earned = 0;
  let skipped = 0;
  for (const r of rows) {
    const v = toCurrency(r, target);
    if (v === null) {
      skipped += 1;
      continue;
    }
    if (r.kind === 'spend') spent += v;
    else earned += v;
  }
  spent = round2(spent);
  earned = round2(earned);
  return { spent, earned, net: round2(earned - spent), skipped };
}

/** Per paid_by person totals; rows without paid_by or without a usable rate are left out. */
export function byPerson(rows: MoneyRow[], target: Currency): Record<string, { spent: number; earned: number }> {
  const out: Record<string, { spent: number; earned: number }> = {};
  for (const r of rows) {
    if (!r.paid_by) continue;
    const v = toCurrency(r, target);
    if (v === null) continue;
    const p = (out[r.paid_by] ??= { spent: 0, earned: 0 });
    if (r.kind === 'spend') p.spent = round2(p.spent + v);
    else p.earned = round2(p.earned + v);
  }
  return out;
}

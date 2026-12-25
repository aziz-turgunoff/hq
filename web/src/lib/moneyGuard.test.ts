// A new place that formats money must go through lib/money.ts (which obeys the eye button). This reads the sources and
// fails when a screen builds a currency or amount string by hand. Exchange rates are public, not amounts: allowed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

// where a number format is allowed, and why
const ALLOWED: Record<string, string> = {
  'lib/money.ts': 'the formatters themselves (they return the mask first)',
  'components/FinanceView.tsx': 'the CBU exchange rate note, not an amount',
  'components/MoneySheet.tsx': 'the CBU exchange rate hint, not an amount',
};

describe('money is formatted in one place', () => {
  it('no screen builds a number or currency string by hand', () => {
    const offenders: string[] = [];
    for (const f of files(SRC)) {
      const rel = f.slice(SRC.length).replaceAll('\\', '/');
      if (rel in ALLOWED) continue;
      const text = readFileSync(f, 'utf8');
      if (/Intl\.NumberFormat|style:\s*['"]currency['"]|\.toLocaleString\(/.test(text)) offenders.push(rel);
    }
    expect(offenders, 'use formatMoney / formatMoneyExact / formatGoalAmount from lib/money.ts').toEqual([]);
  });

  it('the screens that show amounts import the formatters, not their own', () => {
    for (const rel of ['components/MoneyParts.tsx', 'components/FinanceView.tsx', 'components/FinanceSheets.tsx', 'screens/Money.tsx', 'components/plan/GoalLine.tsx']) {
      expect(readFileSync(join(SRC, rel), 'utf8'), rel).toMatch(/from '\.\.\/(\.\.\/)?lib\/money'/);
    }
  });
});

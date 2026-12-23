// Guards a property of migration 009 that the database tests cannot see: the one-off backfill turns the
// task triggers off, so it must sit inside a single DO block (one statement, atomic). If the update
// failed outside a block, DISABLE TRIGGER would already have run and could stay in force.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(new URL('../supabase/migrations/009_due_time_source.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = sql.replace(/--[^\n]*/g, ''); // comments (the rollback notes) do not run
const blocks = [...code.matchAll(/\bdo \$\$([\s\S]*?)\bend \$\$;/g)].map((m) => m[1]);

describe('migration 009 backfill', () => {
  it('disables and re-enables the task triggers only inside one DO block', () => {
    const outside = code.replace(/\bdo \$\$[\s\S]*?\bend \$\$;/g, '');
    expect(outside).not.toMatch(/disable trigger/i);
    expect(outside).not.toMatch(/enable trigger/i);
    const withToggle = blocks.filter((b) => /disable trigger/i.test(b));
    expect(withToggle).toHaveLength(1);
    expect(withToggle[0]).toMatch(/enable trigger user/i);
    expect(withToggle[0].search(/disable trigger/i)).toBeLessThan(withToggle[0].search(/enable trigger/i));
  });

  it('says what source means and what it must not be used for', () => {
    expect(sql).toMatch(/does NOT mean "Aziz SI's own idea"/);
    expect(sql).toMatch(/Nothing may auto-close/);
  });
});

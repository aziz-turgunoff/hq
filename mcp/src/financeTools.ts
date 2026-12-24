// The local connector's tools for Azizbek's own cards (migration 015; shape: docs/design/finance-connector-tools.md).
// Local only, like questionTools.ts: NOT in TOOLS or HOSTED_TOOL_NAMES, index.ts registers them after the shared
// tools, and hq.ts never imports this file, so the hosted bundle does not contain them. They act through the service
// role (the database functions refuse any other caller) and a person-viewer context is refused here as a second lock.
// Aziz SI reads the bank mails and decides what is a payment, a balance, a transfer or an exchange: HQ stores what it
// is told, is idempotent by external_id, fills only empty values and never searches for a match.
import { z } from 'zod';
import type { MoneyAccount, MoneyBalance, MoneyEntry, MoneyTransfer } from '../../shared/types';
import { balanceOf, groupAccounts } from '../../web/src/lib/finance';
import { moneyFromRow } from '../../web/src/lib/money';
import { HqError, NOT_AVAILABLE, fail, type HqContext, type ToolDef } from './hq';

function requireAgent(ctx: HqContext): void {
  if (ctx.viewer.kind !== 'service-owner') throw new HqError(NOT_AVAILABLE, 'forbidden');
}

const when = z.string().datetime({ offset: true }).describe('ISO 8601 with an offset, for example 2026-12-23T13:42:00+05:00');
const money = z.number().positive().finite();
/** Any three-letter code is accepted here on purpose: the database refuses an untracked one with a reason (bad_currency) instead of a vague schema error. */
const ccy = z.string().regex(/^[A-Z]{3}$/, 'three capital letters such as UZS or USD');

/** A card: bank is a fixed lower-case id ("kapitalbank"), bank_name the display name. Either bank or last4 is needed. */
const card = z.object({
  bank: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'lower-case id such as kapitalbank').optional(),
  bank_name: z.string().min(1).max(80).optional(),
  last4: z.string().regex(/^[0-9]{4}$/, 'four digits').optional(),
  currency: ccy.describe('the currency of this account, as the bank calls it ("Dostupno" balance); only UZS and USD are tracked, another one is refused (bad_currency). A card with two currencies has two accounts.'),
});
const cardNoCurrency = card.omit({ currency: true });
const externalId = z.string().min(1).max(200).describe('opaque id of the bank mail; unique per mail, the same on a retry');

/** The same key the database builds for a shop (hq_shop_key). */
export function shopKey(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

async function rpc(ctx: HqContext, fn: string, args: Record<string, unknown>, what: string) {
  const { data, error } = await ctx.db.rpc(fn, args);
  if (error) fail(error, what);
  return data;
}

export async function recordPayment(ctx: HqContext, input: Record<string, unknown>) {
  requireAgent(ctx);
  return rpc(ctx, 'hq_fin_record_payment', { p: input }, 'record payment');
}

export async function setBalance(ctx: HqContext, input: { account: Record<string, unknown>; amount: number; as_of: string; source?: 'bank' }) {
  requireAgent(ctx);
  return rpc(ctx, 'hq_fin_set_balance', { p_account: input.account, p_amount: input.amount, p_as_of: input.as_of, p_source: input.source ?? 'bank' }, 'set balance');
}

export async function recordTransfer(ctx: HqContext, input: Record<string, unknown>) {
  requireAgent(ctx);
  return rpc(ctx, 'hq_fin_record_transfer', { p: input, p_tracking: 'none' }, 'record transfer');
}

export async function recordExchange(ctx: HqContext, input: Record<string, unknown>) {
  requireAgent(ctx);
  return rpc(ctx, 'hq_fin_exchange', { p: input }, 'record exchange');
}

export async function shopCategory(ctx: HqContext, input: { shop: string }) {
  requireAgent(ctx);
  const key = shopKey(input.shop);
  if (!key) return { category: null };
  const { data, error } = await ctx.db.from('money_shop_categories').select('category').eq('shop_key', key).limit(1);
  if (error) fail(error, 'shop category');
  return { category: (data as { category: string }[] | null)?.[0]?.category ?? null };
}

export async function setCategory(ctx: HqContext, input: { entry_id?: string; shop?: string; category: string }) {
  requireAgent(ctx);
  if (!input.entry_id === !input.shop) throw new HqError('set category: give exactly one of entry_id or shop', 'bad_input');
  const n = await rpc(ctx, 'hq_fin_set_category', { p_entry: input.entry_id ?? null, p_shop: input.shop ?? null, p_category: input.category }, 'set category');
  return { changed: Number(n ?? 0) };
}

/** Accounts with the balance the app would show: amount, as_of and kind bank / hand / estimate. Archived ones are left out. */
export async function listAccounts(ctx: HqContext) {
  requireAgent(ctx);
  const [acc, bal, tr, ent] = await Promise.all([
    ctx.db.from('money_accounts').select('*').order('created_at'),
    ctx.db.from('money_balances').select('*').order('as_of', { ascending: false }).limit(3000),
    ctx.db.from('money_transfers').select('*').order('occurred_at', { ascending: false }).limit(3000),
    ctx.db.from('money_entries').select('*').not('account_id', 'is', null).order('occurred_at', { ascending: false }).limit(3000),
  ]);
  for (const r of [acc, bal, tr, ent]) if (r.error) fail(r.error, 'list accounts');
  const accounts = (acc.data ?? []) as MoneyAccount[];
  const balances = ((bal.data ?? []) as Record<string, unknown>[]).map((b) => ({ ...(b as unknown as MoneyBalance), amount: Number(b.amount) }));
  const transfers = ((tr.data ?? []) as Record<string, unknown>[]).map((t) => ({
    ...(t as unknown as MoneyTransfer),
    from_amount: t.from_amount === null ? null : Number(t.from_amount),
    to_amount: t.to_amount === null ? null : Number(t.to_amount),
  }));
  const entries = ((ent.data ?? []) as Record<string, unknown>[]).map(moneyFromRow) as MoneyEntry[];
  return accounts
    .filter((a) => !a.archived_at)
    .map((a) => ({
      id: a.id,
      name: a.name,
      bank: a.bank,
      bank_name: a.bank_name ?? null,
      last4: a.last4,
      kind: a.kind,
      currency: a.currency,
      tracking: a.tracking,
      balance: balanceOf(a, balances, entries, transfers),
    }));
}

export const FINANCE_TOOLS: ToolDef[] = [
  {
    name: 'hq_record_payment',
    description:
      "Save one card payment (kind spend) or incoming money (kind income) from a bank mail. Idempotent by external_id: an exact repeat returns already_existed:true and changes nothing; the same external_id with other values is refused (conflict). If Azizbek turned this payment into a transfer, the repeat answers already_existed:true, changed_by_owner:true (entry null, transfer_id set): his decision, change nothing and stop sending it. The card is found by bank + last4 + currency, or created on first sight (created_account:true). The category comes from what Azizbek set for that shop before (null = it waits in his \"To sort\" list). `account.currency` is the currency of the account (the one the \"Dostupno\" balance is in); `amount`/`currency` are the payment exactly as the mail shows it, and may be the other tracked currency (a so'm payment taken from a dollar account). Then the answer's entry carries account_amount (what the account lost), account_basis (bank_delta = learned from the change of the balance, only when `balance_after` is sent and it is clearly consistent; rate_estimate = converted at the CBU rate, an estimate) and account_gap. Send `balance_after` (the balance the same mail shows) in the same call: it is always saved as the bank's figure, even when the entry is an estimate; every answer to a call with balance_after (a repeat too) says balance_applied and, when false, balance_reason (older_than_current: a newer balance exists; same_minute_kept_first / same_minute_kept_current: the stored figure of that minute stays; same_minute_unsettled: spend and income share the minute, the first is kept and flagged). Several payments in one bank minute need no special order: only spends keep the lower balance (the later one), only incomes the higher, and a later balance of the same minute replaces it (balance_applied true, same_minute_replaced). An older mail never replaces a newer balance and never produces a bank_delta. A currency other than UZS/USD is refused (bad_currency) with the reason; so is a missing CBU rate (rate_unavailable). Without balance_after, send the balance separately with hq_set_balance.",
    schema: {
      external_id: externalId,
      account: card,
      kind: z.enum(['spend', 'income']),
      amount: money.describe('positive; HQ decides the sign from kind'),
      currency: ccy.optional().describe('currency of the amount exactly as the mail shows it; default: the account currency. May differ from the account currency (UZS <-> USD only)'),
      balance_after: z.object({ amount: z.number().finite(), as_of: when.optional(), currency: ccy.optional() }).optional().describe('the balance the SAME mail shows after the payment, in the ACCOUNT currency (as_of default: occurred_at). Always saved as the bank\'s figure. Send it in the same call whenever the mail has it: it lets HQ learn the exact amount taken from the account'),
      occurred_at: when,
      shop: z.string().min(1).max(200).optional().describe('the shop or sender text from the mail'),
    },
    readOnly: false,
    run: async (ctx, input) => recordPayment(ctx, input),
  },
  {
    name: 'hq_set_balance',
    description:
      "Set a card's balance as the bank reported it, at the bank's time. The newest time wins: a balance older than the newest stored one for that account is not applied ({applied:false, reason:'older_than_current'}); at the same time the later call wins. A card first seen here is created (created_account:true). A card we only knew as a transfer end becomes tracked.",
    schema: {
      account: card,
      amount: z.number().finite().describe('the balance after the operation, in the account currency'),
      as_of: when,
      source: z.literal('bank').optional(),
    },
    readOnly: false,
    run: async (ctx, input) => setBalance(ctx, input),
  },
  {
    name: 'hq_record_transfer',
    description:
      "Save a transfer between Azizbek's own cards: neither spending nor income. One bank mail shows one side or both. Send whatever side(s) you know; the second side comes later with the SAME external_id and the SAME occurred_at, and only the empty values are filled (HQ never looks for a match; a different value is refused with conflict). from_amount = everything that left the card including the fee; to_amount = what arrived. Inside one currency from_amount - fee must equal to_amount, otherwise it is refused (amounts_dont_add_up). The fee (in the sending account's currency) becomes one spending entry linked to the transfer and needs the sending side. A card you cannot track (only digits, or only a bank) is fine: it is stored as a transfer end with no balance. Idempotent: an exact repeat returns already_existed:true. If Azizbek turned the transfer into a payment, any repeat or late second side answers already_existed:true, changed_by_owner:true and saves nothing (stop sending it).",
    schema: {
      external_id: externalId,
      from: card.optional(),
      to: card.optional(),
      from_amount: money.optional(),
      to_amount: money.optional(),
      occurred_at: when,
      fee: z.object({ amount: money, currency: ccy.optional() }).optional(),
      note: z.string().max(200).optional(),
    },
    readOnly: false,
    run: async (ctx, input) => recordTransfer(ctx, input),
  },
  {
    name: 'hq_exchange',
    description:
      'Save a currency exchange inside one card (for example 1 215 000 UZS to 100 USD): a transfer between the card\'s two currency accounts, not spending. Same idempotency, fee and refusal rules as hq_record_transfer.',
    schema: {
      external_id: externalId,
      account: cardNoCurrency,
      from: z.object({ amount: money, currency: ccy }),
      to: z.object({ amount: money, currency: ccy }),
      occurred_at: when,
      fee: z.object({ amount: money, currency: ccy.optional() }).optional(),
      note: z.string().max(200).optional(),
    },
    readOnly: false,
    run: async (ctx, input) => recordExchange(ctx, input),
  },
  {
    name: 'hq_shop_category',
    description: 'The category Azizbek set for a shop before, or null. Read only. hq_record_payment already looks it up, so you rarely need this.',
    schema: { shop: z.string().min(1).max(200) },
    readOnly: true,
    run: async (ctx, input) => shopCategory(ctx, input),
  },
  {
    name: 'hq_set_category',
    description: 'Set a category: for one entry (entry_id), or for a shop (shop: remembered for later payments and applied to that shop\'s entries that have no category yet). Give exactly one of entry_id or shop. Returns { changed }.',
    schema: {
      entry_id: z.string().uuid().optional(),
      shop: z.string().min(1).max(200).optional(),
      category: z.string().min(1).max(60),
    },
    readOnly: false,
    run: async (ctx, input) => setCategory(ctx, input),
  },
  {
    name: 'hq_list_accounts',
    description: "Azizbek's cards, cash and savings (archived left out), each with the balance the app shows: { amount, as_of, kind: bank | hand | estimate, movedSince } or null when none is known. An estimate is the last balance plus operations recorded after it.",
    schema: {},
    readOnly: true,
    run: async (ctx) => listAccounts(ctx),
  },
];

// Keeps the grouping helper in the bundle for callers that want one row per card (not used by the tools above).
export { groupAccounts };

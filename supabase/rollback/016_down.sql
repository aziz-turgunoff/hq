-- Way back for migration 016. NOT a migration (kept outside supabase/migrations on purpose); run by hand, only on the
-- owner's go, as two steps:
--   1. node tools/sql.mjs --file supabase/rollback/016_down.sql
--   2. node tools/sql.mjs --file supabase/migrations/015_money_accounts.sql     (re-runnable; puts 015's functions back)
-- Tested in tools/test-016-live-shape.mjs (down, 015 again, 016 again, with foreign entries present).
--
-- What step 1 does to DATA
--   * An entry in another currency than its account (a so'm payment taken from the dollar account) breaks 015's rule
--     "entry currency = account currency", and 015's balance code would subtract the so'm figure from the dollar
--     balance. So each such entry is turned into what 015 can hold: amount = account_amount, currency = the account's
--     currency (the amount the account really lost: the bank's own delta, or the CBU-rate estimate), and the bank's
--     own figure is kept as text in the note ("paid 96000.25 UZS"). The entry is the same row (same id, external_id,
--     category, time), only its figure changed; a repeat of its mail would now be refused as 'conflict' by 015.
--   * Every other entry, balance, account and transfer is untouched. The values of account_basis and account_gap
--     (how each figure was known, and the gap to the CBU rate) are lost with their columns, as is money_balances.settled.
-- What step 1 removes: the movement triggers, the to-sort functions (hq_money_to_sort, hq_money_sort_as_entry,
--   hq_money_sort_as_exchange, hq_money_downgrade_deltas, hq_money_after_movement), the rate helpers (hq_fin_rate,
--   hq_fin_rate_band), the three entry columns and the balance column.
-- What step 2 restores (015's versions, replacing 016's): hq_fin_account, hq_fin_record_payment, hq_fin_set_balance,
--   hq_entry_to_transfer, hq_money_account_check and the money_entries_account_check trigger. After it a payment in
--   another currency than the account's is refused again (currency_mismatch), exactly as before 016.
-- Going forward again later: apply 016 again; it is safe to run twice and the converted entries stay as they are.
drop trigger if exists money_entries_account_check on public.money_entries;
drop trigger if exists money_entries_after_movement on public.money_entries;
drop trigger if exists money_transfers_after_movement on public.money_transfers;

update public.money_entries e
   set note = concat_ws(' · ', nullif(e.note, ''), 'paid ' || e.amount::text || ' ' || e.currency),
       amount = e.account_amount,
       currency = a.currency,
       account_amount = null, account_basis = null, account_gap = null
  from public.money_accounts a
 where a.id = e.account_id and e.account_amount is not null;

drop function if exists public.hq_money_after_movement();
drop function if exists public.hq_money_downgrade_deltas(uuid, timestamptz, uuid);
drop function if exists public.hq_money_to_sort();
drop function if exists public.hq_money_sort_as_entry(uuid, timestamptz, text, text);
drop function if exists public.hq_money_sort_as_exchange(uuid, timestamptz, uuid, timestamptz);
drop function if exists public.hq_fin_rate(text, date);
drop function if exists public.hq_fin_rate_band();
alter table public.money_entries drop constraint if exists money_entries_account_pair_chk;
alter table public.money_entries drop constraint if exists money_entries_account_basis_chk;
alter table public.money_entries drop constraint if exists money_entries_account_amount_chk;
alter table public.money_entries drop column if exists account_amount;
alter table public.money_entries drop column if exists account_basis;
alter table public.money_entries drop column if exists account_gap;
alter table public.money_balances drop column if exists settled;

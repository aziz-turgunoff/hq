-- Way back for migration 016. NOT a migration (kept outside supabase/migrations on purpose); run by hand, only on the
-- owner's go, as the first of two steps:
--   1. node tools/sql.mjs --file supabase/rollback/016_down.sql
--   2. node tools/sql.mjs --file supabase/migrations/015_money_accounts.sql     (puts 015's function bodies back; re-runnable)
-- What it removes: the movement triggers, the to-sort functions, the rate helpers, and the columns money_entries.
-- account_amount / account_basis / account_gap and money_balances.settled. The VALUES of those columns are lost; every
-- account, balance, transfer and entry stays. After step 2 a payment in another currency is refused again
-- (currency_mismatch), exactly as before 016. Tested in tools/test-016-live-shape.mjs (down, 015 again, 016 again).
-- 016's entry check trigger names the new columns; step 2 (015) creates the old one again
drop trigger if exists money_entries_account_check on public.money_entries;
drop trigger if exists money_entries_after_movement on public.money_entries;
drop trigger if exists money_transfers_after_movement on public.money_transfers;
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

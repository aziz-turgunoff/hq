-- HQ360 money, version 1 of "my cards": accounts, balances, transfers between own accounts, a category that
-- is remembered per shop. Owner only. Test version: NOT applied live until Azizbek gives the go.
-- Design: docs/design/finance-v1.md. Re-runnable (IF NOT EXISTS / CREATE OR REPLACE / policies dropped and
-- recreated). No transaction statements on purpose (see 007, 009, 011, 014): the dry run sends this file and
-- the tests as one query. Tests: supabase/tests/rls.sql (finance_*).
--
-- Rollback (comment only, by hand; it drops every account, balance and transfer, so only while they are test data):
--   drop function if exists public.hq_money_set_balance(uuid, numeric, timestamptz, text);
--   drop function if exists public.hq_money_set_category(uuid, text);
--   drop function if exists public.hq_entry_to_transfer(uuid, uuid, numeric);
--   drop function if exists public.hq_transfer_to_entry(uuid, text, text, text);
--   drop trigger if exists money_entries_account_check on public.money_entries;
--   drop trigger if exists money_entries_remember_shop on public.money_entries;
--   drop function if exists public.hq_money_account_check();
--   drop function if exists public.hq_money_remember_shop();
--   drop function if exists public.hq_shop_key(text);
--   alter table public.money_entries drop constraint if exists money_entries_account_personal;
--   alter table public.money_entries drop column if exists transfer_id, drop column if exists occurred_at,
--     drop column if exists payee, drop column if exists account_id;
--   drop table if exists public.money_shop_categories, public.money_transfers, public.money_balances, public.money_accounts;
--
-- Who may do what
--   * The four new tables are owner only: one policy each, hq_is_owner(). A co-founder, a friend, anon: nothing.
--     service_role (the connector) can do everything on them, because it is Azizbek's agent.
--   * An entry that belongs to an account must have no project (money_entries_account_personal), so the
--     existing policy keeps it owner only, and project totals never see it.
--   * No activity_log triggers on the new tables (balances and transfers would only repeat what the rows say).

-- ---------------------------------------------------------------- accounts
create table if not exists public.money_accounts (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(btrim(name)) between 1 and 80),
  bank        text null check (bank is null or length(btrim(bank)) between 1 and 80),
  kind        text not null check (kind in ('card', 'cash', 'savings')),
  currency    text not null check (currency in ('UZS', 'USD')),
  last4       text null check (last4 is null or last4 ~ '^[0-9]{4}$'),
  -- 'auto' = an agent reads the bank and sets balances; 'hand' = Azizbek keeps it.
  tracking    text not null default 'hand' check (tracking in ('auto', 'hand')),
  archived_at timestamptz null,
  created_by  uuid not null references public.people,
  created_at  timestamptz not null default now()
);

-- One account per card and currency: a card with two currencies is two accounts, shown together in the app.
create unique index if not exists money_accounts_card_currency_uq
  on public.money_accounts (created_by, lower(coalesce(bank, '')), last4, currency)
  where last4 is not null;

-- ---------------------------------------------------------------- balances (append only snapshots)
create table if not exists public.money_balances (
  id         uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.money_accounts on delete cascade,
  amount     numeric(18,2) not null,
  -- When the figure was true: the bank's own time, or the moment Azizbek typed it.
  as_of      timestamptz not null,
  source     text not null check (source in ('bank', 'hand')),
  created_by uuid null references public.people,
  created_at timestamptz not null default now()
);
create unique index if not exists money_balances_account_as_of_uq on public.money_balances (account_id, as_of, source);
create index if not exists money_balances_account_idx on public.money_balances (account_id, as_of desc);

-- ---------------------------------------------------------------- transfers between own accounts
-- One row links both halves. Not spending, not income: only the balances move. A fee is a normal spending
-- entry whose transfer_id points here.
create table if not exists public.money_transfers (
  id              uuid primary key default gen_random_uuid(),
  from_account_id uuid not null references public.money_accounts on delete restrict,
  to_account_id   uuid not null references public.money_accounts on delete restrict,
  from_amount     numeric(18,2) not null check (from_amount > 0),
  to_amount       numeric(18,2) not null check (to_amount > 0),
  occurred_at     timestamptz not null default now(),
  entry_date      date not null,
  note            text null,
  external_id     text null check (external_id is null or (external_id = btrim(external_id) and length(external_id) between 1 and 200)),
  created_by      uuid not null references public.people,
  created_at      timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);
create unique index if not exists money_transfers_creator_external_id_uq
  on public.money_transfers (created_by, external_id) where external_id is not null;
create index if not exists money_transfers_from_idx on public.money_transfers (from_account_id, occurred_at desc);
create index if not exists money_transfers_to_idx on public.money_transfers (to_account_id, occurred_at desc);

-- ---------------------------------------------------------------- remembered category per shop
create table if not exists public.money_shop_categories (
  created_by uuid not null references public.people,
  shop_key   text not null,
  category   text not null,
  updated_at timestamptz not null default now(),
  primary key (created_by, shop_key)
);

-- ---------------------------------------------------------------- money_entries: what an account entry needs
alter table public.money_entries add column if not exists account_id  uuid null references public.money_accounts on delete restrict;
alter table public.money_entries add column if not exists payee       text null;
alter table public.money_entries add column if not exists occurred_at timestamptz null;
alter table public.money_entries add column if not exists transfer_id uuid null references public.money_transfers on delete set null;

alter table public.money_entries drop constraint if exists money_entries_account_personal;
alter table public.money_entries add constraint money_entries_account_personal
  check (account_id is null or project_id is null);

create index if not exists money_entries_account_idx on public.money_entries (account_id, occurred_at desc) where account_id is not null;
create index if not exists money_entries_transfer_idx on public.money_entries (transfer_id) where transfer_id is not null;

-- ---------------------------------------------------------------- helpers and triggers
create or replace function public.hq_shop_key(p text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select lower(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')))
$$;

-- An entry on an account: same currency as the account, and the account must be visible to the writer.
create or replace function public.hq_money_account_check() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_cur text;
begin
  if new.account_id is null then return new; end if;
  select currency into v_cur from public.money_accounts where id = new.account_id;
  if v_cur is null then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if v_cur <> new.currency then
    raise exception 'the entry currency (%) must be the account currency (%)', new.currency, v_cur using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.hq_money_account_check() from public, anon, authenticated;

create or replace trigger money_entries_account_check
  before insert or update of account_id, currency on public.money_entries
  for each row execute function public.hq_money_account_check();

-- A category set once for a shop is used for the next entries from that shop.
create or replace function public.hq_money_remember_shop() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_key text; v_cat text;
begin
  if new.account_id is null or new.payee is null or new.created_by is null then return new; end if;
  v_key := public.hq_shop_key(new.payee);
  if v_key = '' then return new; end if;
  if tg_op = 'INSERT' and new.category is null then
    select category into v_cat from public.money_shop_categories where created_by = new.created_by and shop_key = v_key;
    if v_cat is not null then new.category := v_cat; end if;
  end if;
  if new.category is not null and (tg_op = 'INSERT' or new.category is distinct from old.category) then
    insert into public.money_shop_categories (created_by, shop_key, category)
    values (new.created_by, v_key, new.category)
    on conflict (created_by, shop_key) do update set category = excluded.category, updated_at = now();
  end if;
  return new;
end;
$$;
revoke all on function public.hq_money_remember_shop() from public, anon, authenticated;

create or replace trigger money_entries_remember_shop
  before insert or update of category on public.money_entries
  for each row execute function public.hq_money_remember_shop();

-- Transfers: the two accounts are the owner's, and in one currency the two amounts are equal.
create or replace function public.hq_money_transfer_check() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_from text; v_to text;
begin
  select currency into v_from from public.money_accounts where id = new.from_account_id;
  select currency into v_to from public.money_accounts where id = new.to_account_id;
  if v_from is null or v_to is null then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if v_from = v_to and new.from_amount <> new.to_amount then
    raise exception 'a transfer inside one currency moves the same amount (use a fee entry for the fee)' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.hq_money_transfer_check() from public, anon, authenticated;

create or replace trigger money_transfers_check
  before insert or update on public.money_transfers
  for each row execute function public.hq_money_transfer_check();

create or replace trigger money_accounts_authorship
  before insert or update on public.money_accounts
  for each row execute function public.hq_set_created_by();
create or replace trigger money_transfers_authorship
  before insert or update on public.money_transfers
  for each row execute function public.hq_set_created_by();
create or replace trigger money_balances_authorship
  before insert or update on public.money_balances
  for each row execute function public.hq_set_created_by();

-- ---------------------------------------------------------------- functions (security invoker: RLS decides)
-- Set (or repeat) a balance. Idempotent per (account, time, source).
create or replace function public.hq_money_set_balance(p_account uuid, p_amount numeric, p_as_of timestamptz, p_source text)
returns public.money_balances
language plpgsql set search_path = public, pg_temp as $$
declare v_row public.money_balances;
begin
  if p_source not in ('bank', 'hand') then raise exception 'bad_source' using errcode = '22023'; end if;
  if not exists (select 1 from public.money_accounts where id = p_account) then
    raise exception 'account_not_found' using errcode = 'P0002';
  end if;
  insert into public.money_balances (account_id, amount, as_of, source)
  values (p_account, round(p_amount, 2), p_as_of, p_source)
  on conflict (account_id, as_of, source) do update set amount = excluded.amount
  returning * into v_row;
  return v_row;
end;
$$;

-- Set the category of one entry and of every other entry of the same shop on the same owner that has none yet.
-- Returns how many entries were changed in all. Also remembers the shop for the future (trigger).
create or replace function public.hq_money_set_category(p_entry uuid, p_category text) returns integer
language plpgsql set search_path = public, pg_temp as $$
declare v_row public.money_entries; v_cat text := nullif(btrim(p_category), ''); v_n integer;
begin
  select * into v_row from public.money_entries where id = p_entry and account_id is not null;
  if not found then raise exception 'entry_not_found' using errcode = 'P0002'; end if;
  update public.money_entries set category = v_cat where id = p_entry;
  get diagnostics v_n = row_count;
  if v_cat is not null and v_row.payee is not null and public.hq_shop_key(v_row.payee) <> '' then
    update public.money_entries e set category = v_cat
     where e.id <> p_entry and e.account_id is not null and e.category is null
       and e.created_by is not distinct from v_row.created_by
       and public.hq_shop_key(e.payee) = public.hq_shop_key(v_row.payee);
    get diagnostics v_n = row_count;
    v_n := v_n + 1;
  end if;
  return v_n;
end;
$$;

-- An entry saved as spending (or income) that was really a move between own accounts becomes a transfer.
-- p_other_amount is needed when the currencies differ. The entry's outside id moves to the transfer, so a
-- retry of the agent cannot add the entry again. Returns the transfer id.
create or replace function public.hq_entry_to_transfer(p_entry uuid, p_other uuid, p_other_amount numeric default null) returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare e public.money_entries; v_cur text; v_other numeric; v_id uuid;
begin
  select * into e from public.money_entries where id = p_entry and account_id is not null and transfer_id is null;
  if not found then raise exception 'entry_not_found' using errcode = 'P0002'; end if;
  select currency into v_cur from public.money_accounts where id = p_other;
  if v_cur is null then raise exception 'account_not_found' using errcode = 'P0002'; end if;
  if p_other = e.account_id then raise exception 'same_account' using errcode = '22023'; end if;
  v_other := coalesce(p_other_amount, case when v_cur = e.currency then e.amount end);
  if v_other is null or v_other <= 0 then raise exception 'amount_needed' using errcode = '22023'; end if;
  delete from public.money_entries where id = e.id;
  insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, occurred_at, entry_date, note, external_id, created_by)
  values (
    case when e.kind = 'spend' then e.account_id else p_other end,
    case when e.kind = 'spend' then p_other else e.account_id end,
    case when e.kind = 'spend' then e.amount else v_other end,
    case when e.kind = 'spend' then v_other else e.amount end,
    coalesce(e.occurred_at, e.created_at), e.entry_date, e.note, e.external_id, e.created_by)
  returning id into v_id;
  return v_id;
end;
$$;

-- The opposite: a "transfer" that was really a payment to (or from) somebody else. p_side 'from' = the money
-- left the from-account (spending), 'to' = it arrived in the to-account (income). The other half is dropped.
create or replace function public.hq_transfer_to_entry(p_transfer uuid, p_side text, p_category text default null, p_payee text default null) returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare t public.money_transfers; v_acc uuid; v_amt numeric; v_cur text; v_id uuid := gen_random_uuid();
begin
  if p_side not in ('from', 'to') then raise exception 'bad_side' using errcode = '22023'; end if;
  select * into t from public.money_transfers where id = p_transfer;
  if not found then raise exception 'transfer_not_found' using errcode = 'P0002'; end if;
  v_acc := case when p_side = 'from' then t.from_account_id else t.to_account_id end;
  v_amt := case when p_side = 'from' then t.from_amount else t.to_amount end;
  select currency into v_cur from public.money_accounts where id = v_acc;
  delete from public.money_transfers where id = t.id;
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, category, note, account_id, payee, occurred_at, external_id, created_by)
  values (v_id, null, case when p_side = 'from' then 'spend' else 'income' end, v_amt, v_cur, t.entry_date,
          nullif(btrim(p_category), ''), t.note, v_acc, nullif(btrim(p_payee), ''), t.occurred_at, t.external_id, t.created_by);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- RLS and grants
alter table public.money_accounts        enable row level security;
alter table public.money_balances        enable row level security;
alter table public.money_transfers       enable row level security;
alter table public.money_shop_categories enable row level security;

revoke all on public.money_accounts, public.money_balances, public.money_transfers, public.money_shop_categories
  from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.money_accounts, public.money_balances, public.money_transfers to authenticated, service_role;
grant select, insert, update, delete on public.money_shop_categories to service_role;
grant select on public.money_shop_categories to authenticated;

drop policy if exists money_accounts_owner on public.money_accounts;
create policy money_accounts_owner on public.money_accounts for all to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());
drop policy if exists money_balances_owner on public.money_balances;
create policy money_balances_owner on public.money_balances for all to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());
drop policy if exists money_transfers_owner on public.money_transfers;
create policy money_transfers_owner on public.money_transfers for all to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());
drop policy if exists money_shop_categories_owner on public.money_shop_categories;
create policy money_shop_categories_owner on public.money_shop_categories for select to authenticated
  using (public.hq_is_owner());

revoke all on function public.hq_money_set_balance(uuid, numeric, timestamptz, text) from public, anon;
revoke all on function public.hq_money_set_category(uuid, text) from public, anon;
revoke all on function public.hq_entry_to_transfer(uuid, uuid, numeric) from public, anon;
revoke all on function public.hq_transfer_to_entry(uuid, text, text, text) from public, anon;
grant execute on function public.hq_money_set_balance(uuid, numeric, timestamptz, text) to authenticated, service_role;
grant execute on function public.hq_money_set_category(uuid, text) to authenticated, service_role;
grant execute on function public.hq_entry_to_transfer(uuid, uuid, numeric) to authenticated, service_role;
grant execute on function public.hq_transfer_to_entry(uuid, text, text, text) to authenticated, service_role;

-- HQ360 money, version 1 of "my cards": accounts, balances, transfers between own accounts, a category that
-- is remembered per shop. Owner only. Test version: NOT applied live until Azizbek gives the go.
-- Design: docs/design/finance-v1.md. Re-runnable (IF NOT EXISTS / CREATE OR REPLACE / policies dropped and
-- recreated). No transaction statements on purpose (see 007, 009, 011, 014): the dry run sends this file and
-- the tests as one query. Tests: supabase/tests/rls.sql (finance_*).
--
-- Rollback (comment only, by hand; it drops every account, balance and transfer, so only while they are test data):
--   drop function if exists public.hq_fin_set_category(uuid, text, text);
--   drop function if exists public.hq_fin_exchange(jsonb);
--   drop function if exists public.hq_fin_record_transfer(jsonb, text);
--   drop function if exists public.hq_fin_set_balance(jsonb, numeric, timestamptz, text);
--   drop function if exists public.hq_fin_record_payment(jsonb);
--   drop function if exists public.hq_fin_account(jsonb, text, boolean);
--   drop function if exists public.hq_fin_caller_check();
--   drop function if exists public.hq_fin_owner();
--   drop trigger if exists money_transfers_check on public.money_transfers;
--   drop function if exists public.hq_money_transfer_check();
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
  -- A fixed lower-case id ("kapitalbank", "uzum"); the display name is bank_name. The bank may be filled in later
  -- (a card first seen by its digits only), never by a second account.
  bank        text null check (bank is null or bank ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  bank_name   text null check (bank_name is null or length(btrim(bank_name)) between 1 and 80),
  kind        text not null check (kind in ('card', 'cash', 'savings')),
  currency    text not null check (currency in ('UZS', 'USD')),
  last4       text null check (last4 is null or last4 ~ '^[0-9]{4}$'),
  -- 'auto' = an agent reads the bank and sets balances; 'hand' = Azizbek keeps it; 'none' = a card we only meet as
  -- the end of a transfer (no balance, not on the cards list, not in the totals).
  tracking    text not null default 'hand' check (tracking in ('auto', 'hand', 'none')),
  archived_at timestamptz null,
  created_by  uuid not null references public.people,
  created_at  timestamptz not null default now()
);

-- One account per card and currency: a card with two currencies is two accounts, shown together in the app.
create unique index if not exists money_accounts_card_currency_uq
  on public.money_accounts (created_by, coalesce(bank, ''), last4, currency)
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
  -- A side may be empty while only one bank mail has been seen; the other arrives later with the same external_id.
  from_account_id uuid null references public.money_accounts on delete restrict,
  to_account_id   uuid null references public.money_accounts on delete restrict,
  -- The amount that moved, fee NOT included (the fee is its own spending entry with transfer_id).
  from_amount     numeric(18,2) null check (from_amount > 0),
  to_amount       numeric(18,2) null check (to_amount > 0),
  occurred_at     timestamptz not null default now(),
  entry_date      date not null,
  note            text null,
  external_id     text null check (external_id is null or (external_id = btrim(external_id) and length(external_id) between 1 and 200)),
  created_by      uuid not null references public.people,
  created_at      timestamptz not null default now(),
  check ((from_account_id is null) = (from_amount is null)),
  check ((to_account_id is null) = (to_amount is null)),
  check (from_account_id is not null or to_account_id is not null),
  check (from_account_id is distinct from to_account_id or from_account_id is null)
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

-- Transfers: the accounts exist, and inside one currency the two amounts are equal (a fee is a separate entry).
create or replace function public.hq_money_transfer_check() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_from text; v_to text;
begin
  if new.from_account_id is not null then
    select currency into v_from from public.money_accounts where id = new.from_account_id;
    if v_from is null then raise exception 'account not found' using errcode = 'P0002'; end if;
  end if;
  if new.to_account_id is not null then
    select currency into v_to from public.money_accounts where id = new.to_account_id;
    if v_to is null then raise exception 'account not found' using errcode = 'P0002'; end if;
  end if;
  if v_from is not null and v_to is not null and v_from = v_to and new.from_amount <> new.to_amount then
    raise exception 'amounts_dont_add_up' using errcode = '23514',
      detail = 'a transfer inside one currency moves the same amount on both sides (a fee is a separate entry)';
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
  -- the signed-in owner types balances by hand; only the agent (service_role) reports the bank's own figure
  if current_user in ('authenticated', 'anon') and p_source <> 'hand' then raise exception 'bad_source' using errcode = '42501'; end if;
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
  if v_acc is null then raise exception 'side_empty' using errcode = '22023'; end if;
  select currency into v_cur from public.money_accounts where id = v_acc;
  delete from public.money_transfers where id = t.id;
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, category, note, account_id, payee, occurred_at, external_id, created_by)
  values (v_id, null, case when p_side = 'from' then 'spend' else 'income' end, v_amt, v_cur, t.entry_date,
          nullif(btrim(p_category), ''), t.note, v_acc, nullif(btrim(p_payee), ''), t.occurred_at, t.external_id, t.created_by);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- agent functions (service_role only)
-- Aziz SI reads bank mails and calls these through the local connector. Shape: docs/design/finance-connector-tools.md.
-- Every write is idempotent by external_id; an exact repeat changes nothing; a different value is refused ('conflict').
-- HQ never guesses: unknown or ambiguous input is refused with a named error.
create or replace function public.hq_fin_caller_check() returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.hq_fin_owner() returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  select id into v from public.people where is_owner order by created_at limit 1;
  if v is null then raise exception 'owner_not_found' using errcode = 'P0002'; end if;
  return v;
end;
$$;

-- Finds the account for a card { bank, bank_name?, last4?, currency }, or creates it.
--   digits + bank : the account with that bank; else the one with the digits and no bank yet (bank is filled in,
--                   no second account); else a new one (the same digits at another bank is another card).
--   digits only   : exactly one match is used; none creates; two or more are refused ('ambiguous_card').
--   bank only     : the account without digits at that bank, or a new one.
-- p_upgrade: a 'none' account that now gets payments or balances becomes 'auto'.
create or replace function public.hq_fin_account(p_card jsonb, p_tracking text, p_upgrade boolean default false)
returns table (account_id uuid, created boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner uuid := public.hq_fin_owner();
  v_bank  text := nullif(btrim(lower(p_card->>'bank')), '');
  v_name  text := nullif(btrim(p_card->>'bank_name'), '');
  v_last4 text := nullif(btrim(p_card->>'last4'), '');
  v_cur   text := upper(nullif(btrim(p_card->>'currency'), ''));
  v_row   public.money_accounts;
  v_n     integer;
begin
  if p_card is null or jsonb_typeof(p_card) <> 'object' then raise exception 'bad_card' using errcode = '22023'; end if;
  if v_cur is null or v_cur not in ('UZS', 'USD') then raise exception 'bad_currency' using errcode = '22023'; end if;
  if v_last4 is not null and v_last4 !~ '^[0-9]{4}$' then raise exception 'bad_last4' using errcode = '22023'; end if;
  if v_bank is not null and v_bank !~ '^[a-z0-9][a-z0-9_-]{0,39}$' then raise exception 'bad_bank' using errcode = '22023'; end if;
  if v_bank is null and v_last4 is null then raise exception 'card_unknown' using errcode = '22023'; end if;

  if v_last4 is not null and v_bank is not null then
    select * into v_row from public.money_accounts where created_by = v_owner and last4 = v_last4 and currency = v_cur and bank = v_bank;
    if not found then
      select * into v_row from public.money_accounts where created_by = v_owner and last4 = v_last4 and currency = v_cur and bank is null;
      if found then
        update public.money_accounts set bank = v_bank, bank_name = coalesce(bank_name, v_name),
               name = case when name = 'Card' then coalesce(v_name, v_bank) else name end
         where id = v_row.id returning * into v_row;
      end if;
    end if;
  elsif v_last4 is not null then
    select count(*) into v_n from public.money_accounts where created_by = v_owner and last4 = v_last4 and currency = v_cur;
    if v_n > 1 then raise exception 'ambiguous_card' using errcode = '22023'; end if;
    select * into v_row from public.money_accounts where created_by = v_owner and last4 = v_last4 and currency = v_cur;
  else
    select * into v_row from public.money_accounts where created_by = v_owner and last4 is null and bank = v_bank and currency = v_cur and kind = 'card';
  end if;

  if v_row.id is not null then
    if v_name is not null and v_row.bank_name is null then
      update public.money_accounts set bank_name = v_name, name = case when name = 'Card' then v_name else name end where id = v_row.id;
    end if;
    if p_upgrade and v_row.tracking = 'none' then
      update public.money_accounts set tracking = 'auto' where id = v_row.id;
    end if;
    return query select v_row.id, false;
    return;
  end if;

  insert into public.money_accounts (name, bank, bank_name, kind, currency, last4, tracking, created_by)
  -- the screen adds the last four digits itself, so the name stays plain; a card seen by digits only is "Card" until its bank is known
  values (coalesce(v_name, v_bank, 'Card'),
          v_bank, v_name, 'card', v_cur, v_last4, p_tracking, v_owner)
  returning * into v_row;
  return query select v_row.id, true;
end;
$$;

create or replace function public.hq_fin_record_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner  uuid;
  v_ext    text := nullif(btrim(p->>'external_id'), '');
  v_kind   text := p->>'kind';
  v_amount numeric;
  v_cur    text;
  v_at     timestamptz;
  v_shop   text := nullif(btrim(p->>'shop'), '');
  v_acc    uuid;
  v_new    boolean;
  v_acc_cur text;
  v_tr     uuid;
  e        public.money_entries;
begin
  perform public.hq_fin_caller_check();
  v_owner := public.hq_fin_owner();
  if v_ext is null or length(v_ext) > 200 then raise exception 'bad_input' using detail = 'external_id', errcode = '22023'; end if;
  if v_kind not in ('spend', 'income') then raise exception 'bad_input' using detail = 'kind', errcode = '22023'; end if;
  begin
    v_amount := (p->>'amount')::numeric;
    v_at := (p->>'occurred_at')::timestamptz;
  exception when others then raise exception 'bad_input' using detail = 'amount or occurred_at', errcode = '22023';
  end;
  if v_amount is null or v_amount <= 0 or v_at is null then raise exception 'bad_input' using errcode = '22023'; end if;

  select * into e from public.money_entries where created_by = v_owner and external_id = v_ext;
  if found then
    -- an exact repeat changes nothing; anything else is refused
    if e.account_id is null or e.kind <> v_kind or e.amount <> round(v_amount, 2)
       or e.occurred_at is distinct from v_at then
      raise exception 'conflict' using errcode = '23505', detail = 'an entry with this external_id exists with other values';
    end if;
    return jsonb_build_object('entry', to_jsonb(e), 'category', e.category, 'created_account', false, 'already_existed', true);
  end if;
  -- the owner may have turned this payment into a transfer: that is his decision, so nothing is saved again, no
  -- account is created, and the answer is a success (an error would make the agent retry for ever)
  select id into v_tr from public.money_transfers where created_by = v_owner and external_id = v_ext;
  if found then
    return jsonb_build_object('entry', null, 'transfer_id', v_tr, 'category', null, 'created_account', false,
                              'already_existed', true, 'changed_by_owner', true);
  end if;

  select a.account_id, a.created into v_acc, v_new from public.hq_fin_account(p->'account', 'auto', true) a;
  select currency into v_acc_cur from public.money_accounts where id = v_acc;
  v_cur := upper(coalesce(nullif(btrim(p->>'currency'), ''), v_acc_cur));
  if v_cur <> v_acc_cur then
    raise exception 'currency_mismatch' using errcode = '22023',
      detail = 'the payment currency must equal the account currency until a real mail shows how the bank reports it';
  end if;

  insert into public.money_entries (project_id, kind, amount, currency, entry_date, account_id, payee, occurred_at, external_id, created_by)
  values (null, v_kind, round(v_amount, 2), v_cur, (v_at at time zone 'Asia/Tashkent')::date, v_acc, v_shop, v_at, v_ext, v_owner)
  returning * into e;
  return jsonb_build_object('entry', to_jsonb(e), 'category', e.category, 'created_account', v_new, 'already_existed', false);
end;
$$;

create or replace function public.hq_fin_set_balance(p_account jsonb, p_amount numeric, p_as_of timestamptz, p_source text default 'bank')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner  uuid;
  v_acc    uuid;
  v_new    boolean;
  v_newest timestamptz;
begin
  perform public.hq_fin_caller_check();
  v_owner := public.hq_fin_owner();
  if p_source <> 'bank' then raise exception 'bad_source' using errcode = '22023'; end if;
  if p_amount is null or p_as_of is null then raise exception 'bad_input' using errcode = '22023'; end if;
  select a.account_id, a.created into v_acc, v_new from public.hq_fin_account(p_account, 'auto', true) a;
  select max(as_of) into v_newest from public.money_balances where account_id = v_acc and source = 'bank';
  if v_newest is not null and p_as_of < v_newest then
    return jsonb_build_object('applied', false, 'reason', 'older_than_current', 'created_account', v_new);
  end if;
  -- at equal time the later call wins (the bank gives no seconds)
  insert into public.money_balances (account_id, amount, as_of, source, created_by)
  values (v_acc, round(p_amount, 2), p_as_of, 'bank', v_owner)
  on conflict (account_id, as_of, source) do update set amount = excluded.amount;
  return jsonb_build_object('applied', true, 'created_account', v_new);
end;
$$;

-- One bank mail = one side of a transfer, or both sides at once. The second side comes later with the same
-- external_id (and the same occurred_at): only empty values are filled, a different value is refused. HQ never
-- looks for a match. from_amount = everything that left the card (fee included); to_amount = what arrived.
-- The fee must be in the sending account's currency (v1); it becomes a spending entry linked to the transfer.
create or replace function public.hq_fin_record_transfer(p jsonb, p_tracking text default 'none') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner  uuid;
  v_ext    text := nullif(btrim(p->>'external_id'), '');
  v_at     timestamptz;
  v_fa     numeric;
  v_ta     numeric;
  v_fee    numeric;
  v_fee_cur text;
  v_from   uuid;
  v_to     uuid;
  v_tmp    boolean;
  t        public.money_transfers;
  fe       public.money_entries;
  v_existing boolean;
  v_gross  numeric;
  v_net    numeric;
  v_from_cur text;
  v_to_cur text;
  v_filled text[] := '{}';
  v_now_fee boolean := false;
  oe       public.money_entries;
begin
  perform public.hq_fin_caller_check();
  v_owner := public.hq_fin_owner();
  if v_ext is null or length(v_ext) > 200 then raise exception 'bad_input' using detail = 'external_id', errcode = '22023'; end if;
  begin
    v_at := (p->>'occurred_at')::timestamptz;
    v_fa := (p->>'from_amount')::numeric;
    v_ta := (p->>'to_amount')::numeric;
    v_fee := (p->'fee'->>'amount')::numeric;
  exception when others then raise exception 'bad_input' using detail = 'amount or time', errcode = '22023';
  end;
  v_fee_cur := upper(nullif(btrim(p->'fee'->>'currency'), ''));
  if v_at is null then raise exception 'bad_input' using detail = 'occurred_at', errcode = '22023'; end if;
  if (v_fa is not null and v_fa <= 0) or (v_ta is not null and v_ta <= 0) or (v_fee is not null and v_fee <= 0) then
    raise exception 'bad_input' using detail = 'amounts must be above zero', errcode = '22023';
  end if;
  -- the owner may have turned this transfer into a payment (hq_transfer_to_entry keeps the external id): that is his
  -- decision, so nothing is saved or filled in, no account is created (a late second side included), and the answer is
  -- a success. Checked before any account is touched.
  if not exists (select 1 from public.money_transfers where created_by = v_owner and external_id = v_ext) then
    select * into oe from public.money_entries where created_by = v_owner and external_id = v_ext and account_id is not null;
    if found then
      return jsonb_build_object('transfer_id', null, 'entry_id', oe.id, 'complete', false, 'already_existed', true,
                                'changed_by_owner', true, 'filled', '[]'::jsonb);
    end if;
  end if;
  if (p ? 'from') and p->'from' is not null and jsonb_typeof(p->'from') = 'object' then
    if v_fa is null then raise exception 'bad_input' using detail = 'from needs from_amount', errcode = '22023'; end if;
    select a.account_id into v_from from public.hq_fin_account(p->'from', p_tracking, p_tracking = 'auto') a;
  end if;
  if (p ? 'to') and p->'to' is not null and jsonb_typeof(p->'to') = 'object' then
    if v_ta is null then raise exception 'bad_input' using detail = 'to needs to_amount', errcode = '22023'; end if;
    select a.account_id into v_to from public.hq_fin_account(p->'to', p_tracking, p_tracking = 'auto') a;
  end if;

  select * into t from public.money_transfers where created_by = v_owner and external_id = v_ext;
  v_existing := found;

  if not v_existing then
    if v_from is null and v_to is null then raise exception 'bad_input' using detail = 'a transfer needs at least one side', errcode = '22023'; end if;
    if v_fee is not null and v_from is null then raise exception 'from_needed' using errcode = '22023', detail = 'a fee needs the sending side'; end if;
    v_net := v_fa;
    if v_from is not null then
      select currency into v_from_cur from public.money_accounts where id = v_from;
      if v_fee is not null then
        if coalesce(v_fee_cur, v_from_cur) <> v_from_cur then raise exception 'fee_currency' using errcode = '22023'; end if;
        v_net := v_fa - v_fee;
        if v_net <= 0 then raise exception 'bad_input' using detail = 'fee is not below the amount', errcode = '22023'; end if;
      end if;
    end if;
    if v_to is not null then select currency into v_to_cur from public.money_accounts where id = v_to; end if;
    if v_from is not null and v_to is not null and v_from = v_to then raise exception 'same_account' using errcode = '22023'; end if;
    if v_from_cur is not null and v_to_cur is not null and v_from_cur = v_to_cur and v_net <> v_ta then
      raise exception 'amounts_dont_add_up' using errcode = '23514';
    end if;
    insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, occurred_at, entry_date, note, external_id, created_by)
    values (v_from, v_to, case when v_from is not null then v_net end, case when v_to is not null then v_ta end,
            v_at, (v_at at time zone 'Asia/Tashkent')::date, nullif(btrim(p->>'note'), ''), v_ext, v_owner)
    returning * into t;
    v_now_fee := v_fee is not null;
  else
    if t.occurred_at is distinct from v_at then raise exception 'conflict' using errcode = '23505', detail = 'occurred_at differs'; end if;
    select * into fe from public.money_entries where transfer_id = t.id and created_by = v_owner order by created_at limit 1;
    v_gross := t.from_amount + coalesce(fe.amount, 0);
    -- from side
    if v_from is not null then
      if t.from_account_id is null then
        if v_to is not null and v_to = v_from then raise exception 'same_account' using errcode = '22023'; end if;
        -- a fee that arrives together with the sending side is taken off the amount right away
        update public.money_transfers
           set from_account_id = v_from,
               from_amount = v_fa - case when v_fee is not null and fe.id is null then v_fee else 0 end
         where id = t.id returning * into t;
        v_gross := v_fa;
        v_filled := v_filled || 'from'::text;
        if v_fee is not null and fe.id is null then
          v_now_fee := true;
          v_filled := v_filled || 'fee'::text;
        end if;
      elsif t.from_account_id <> v_from or v_fa <> v_gross then
        raise exception 'conflict' using errcode = '23505', detail = 'the sending side differs';
      end if;
    end if;
    -- fee
    if v_fee is not null then
      if t.from_account_id is null then raise exception 'from_needed' using errcode = '22023', detail = 'a fee needs the sending side'; end if;
      select currency into v_from_cur from public.money_accounts where id = t.from_account_id;
      if coalesce(v_fee_cur, v_from_cur) <> v_from_cur then raise exception 'fee_currency' using errcode = '22023'; end if;
      if fe.id is not null then
        if fe.amount <> v_fee then raise exception 'conflict' using errcode = '23505', detail = 'the fee differs'; end if;
      elsif not v_now_fee then
        if v_gross - v_fee <= 0 then raise exception 'bad_input' using detail = 'fee is not below the amount', errcode = '22023'; end if;
        update public.money_transfers set from_amount = v_gross - v_fee where id = t.id returning * into t;
        v_now_fee := true;
        v_filled := v_filled || 'fee'::text;
      end if;
    end if;
    -- to side
    if v_to is not null then
      if t.to_account_id is null then
        if t.from_account_id is not null and t.from_account_id = v_to then raise exception 'same_account' using errcode = '22023'; end if;
        update public.money_transfers set to_account_id = v_to, to_amount = v_ta where id = t.id returning * into t;
        v_filled := v_filled || 'to'::text;
      elsif t.to_account_id <> v_to or v_ta <> t.to_amount then
        raise exception 'conflict' using errcode = '23505', detail = 'the receiving side differs';
      end if;
    end if;
    -- both sides now: inside one currency the amounts must agree
    if t.from_account_id is not null and t.to_account_id is not null then
      select currency into v_from_cur from public.money_accounts where id = t.from_account_id;
      select currency into v_to_cur from public.money_accounts where id = t.to_account_id;
      if v_from_cur = v_to_cur and t.from_amount <> t.to_amount then
        raise exception 'amounts_dont_add_up' using errcode = '23514';
      end if;
    end if;
  end if;

  if v_now_fee then
    insert into public.money_entries (project_id, kind, amount, currency, entry_date, category, account_id, payee, occurred_at, external_id, transfer_id, created_by)
    select null, 'spend', v_fee, a.currency, t.entry_date, 'Fees', a.id, 'Fee', t.occurred_at, v_ext || ':fee', t.id, v_owner
      from public.money_accounts a where a.id = t.from_account_id;
  end if;

  return jsonb_build_object('transfer_id', t.id, 'complete', t.from_account_id is not null and t.to_account_id is not null,
                            'already_existed', v_existing and cardinality(v_filled) = 0, 'filled', to_jsonb(v_filled));
end;
$$;

-- An exchange inside one card: a transfer between the card's two currency accounts. Not spending.
create or replace function public.hq_fin_exchange(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_card jsonb := p->'account'; v_from jsonb := p->'from'; v_to jsonb := p->'to';
begin
  perform public.hq_fin_caller_check();
  if v_card is null or v_from is null or v_to is null then raise exception 'bad_input' using errcode = '22023'; end if;
  if upper(v_from->>'currency') = upper(v_to->>'currency') then raise exception 'bad_input' using detail = 'an exchange changes currency', errcode = '22023'; end if;
  return public.hq_fin_record_transfer(jsonb_build_object(
    'external_id', p->'external_id', 'occurred_at', p->'occurred_at', 'fee', p->'fee', 'note', p->'note',
    'from', v_card || jsonb_build_object('currency', v_from->'currency'), 'from_amount', v_from->'amount',
    'to', v_card || jsonb_build_object('currency', v_to->'currency'), 'to_amount', v_to->'amount'), 'auto');
end;
$$;

-- Set a category by entry, or for a shop (remembered, and applied to that shop's entries that have none).
create or replace function public.hq_fin_set_category(p_entry uuid, p_shop text, p_category text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_owner uuid; v_cat text := nullif(btrim(p_category), ''); v_key text; v_n integer;
begin
  perform public.hq_fin_caller_check();
  v_owner := public.hq_fin_owner();
  if p_entry is not null then
    return public.hq_money_set_category(p_entry, p_category);
  end if;
  v_key := public.hq_shop_key(p_shop);
  if v_key = '' or v_cat is null then raise exception 'bad_input' using errcode = '22023'; end if;
  insert into public.money_shop_categories (created_by, shop_key, category) values (v_owner, v_key, v_cat)
  on conflict (created_by, shop_key) do update set category = excluded.category, updated_at = now();
  update public.money_entries set category = v_cat
   where account_id is not null and category is null and created_by = v_owner and public.hq_shop_key(payee) = v_key;
  get diagnostics v_n = row_count;
  return v_n;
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

revoke all on function public.hq_fin_caller_check() from public, anon, authenticated, service_role;
revoke all on function public.hq_fin_owner() from public, anon, authenticated, service_role;
revoke all on function public.hq_fin_account(jsonb, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.hq_fin_record_payment(jsonb) from public, anon, authenticated;
revoke all on function public.hq_fin_set_balance(jsonb, numeric, timestamptz, text) from public, anon, authenticated;
revoke all on function public.hq_fin_record_transfer(jsonb, text) from public, anon, authenticated;
revoke all on function public.hq_fin_exchange(jsonb) from public, anon, authenticated;
revoke all on function public.hq_fin_set_category(uuid, text, text) from public, anon, authenticated;
grant execute on function public.hq_fin_record_payment(jsonb) to service_role;
grant execute on function public.hq_fin_set_balance(jsonb, numeric, timestamptz, text) to service_role;
grant execute on function public.hq_fin_record_transfer(jsonb, text) to service_role;
grant execute on function public.hq_fin_exchange(jsonb) to service_role;
grant execute on function public.hq_fin_set_category(uuid, text, text) to service_role;

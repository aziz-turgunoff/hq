-- 016: a payment taken from an account of another currency, balances that explain themselves.
-- A card has up to two currency accounts (UZS, USD; no more are tracked). The bank mails a payment in so'm and the
-- balance of the dollar side: the entry keeps the bank's own figure (amount, currency) AND the amount in the
-- account's currency (account_amount) with HOW it is known (account_basis):
--   bank_delta    = previous bank balance minus the balance in the mail, only when nothing else moved between
--                   and the result agrees with the CBU rate within hq_fin_rate_band();
--   rate_estimate = the payment converted at the CBU rate: an estimate, never shown as a bank figure.
-- account_gap keeps the relative difference between the two so the band can be corrected from real payments.
-- The balance in the same mail is always the bank's figure, whatever the entry's basis. Spending totals count the
-- original amount once. An unexplained change between two bank balances is shown as one "to sort" line
-- (hq_money_to_sort), never as spending; the owner can turn it into income / spending or pair two of them as an
-- exchange. Safe to run twice.
-- Order of publishing: this migration, then the new local connector, then the page (a 015-era connector would show a
-- wrong dollar balance for a so'm payment taken from the dollar account). Way back: supabase/rollback/016_down.sql.

-- ---------------------------------------------------------------- balances
-- settled = false: two or more movements of MIXED direction (or a transfer) share one bank minute and the bank
-- time has no seconds, so which balance is the later one cannot be known. The first is kept and flagged, and
-- hq_money_to_sort() draws no line on either side of it (a guess would show a false line).
alter table public.money_balances add column if not exists settled boolean not null default true;

-- A balance reported by hq_set_balance is the agent's explicit figure: it settles the minute.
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
  -- the same per-account lock as hq_fin_record_payment: a balance and a payment for one account and one bank minute at
  -- the same moment must not meet at the unique key (that would refuse the whole payment)
  perform pg_advisory_xact_lock(hashtextextended('money_account:' || v_acc::text, 0));
  select max(as_of) into v_newest from public.money_balances where account_id = v_acc and source = 'bank';
  if v_newest is not null and p_as_of < v_newest then
    return jsonb_build_object('applied', false, 'reason', 'older_than_current', 'created_account', v_new);
  end if;
  -- at equal time the later call wins (the bank gives no seconds)
  insert into public.money_balances (account_id, amount, as_of, source, created_by)
  values (v_acc, round(p_amount, 2), p_as_of, 'bank', v_owner)
  on conflict (account_id, as_of, source) do update set amount = excluded.amount, settled = true;
  return jsonb_build_object('applied', true, 'created_account', v_new);
end;
$$;
revoke all on function public.hq_fin_set_balance(jsonb, numeric, timestamptz, text) from public, anon, authenticated;
grant execute on function public.hq_fin_set_balance(jsonb, numeric, timestamptz, text) to service_role;

-- ---------------------------------------------------------------- entries
alter table public.money_entries add column if not exists account_amount numeric(18,2) null;
alter table public.money_entries add column if not exists account_basis  text          null;
alter table public.money_entries add column if not exists account_gap    numeric(8,4)  null;

alter table public.money_entries drop constraint if exists money_entries_account_amount_chk;
alter table public.money_entries add constraint money_entries_account_amount_chk
  check (account_amount is null or account_amount > 0);
alter table public.money_entries drop constraint if exists money_entries_account_basis_chk;
alter table public.money_entries add constraint money_entries_account_basis_chk
  check (account_basis is null or account_basis in ('bank_delta', 'rate_estimate'));
alter table public.money_entries drop constraint if exists money_entries_account_pair_chk;
alter table public.money_entries add constraint money_entries_account_pair_chk
  check ((account_amount is null) = (account_basis is null));

-- Same currency as the account: no account_amount. Another currency: account_amount is required.
create or replace function public.hq_money_account_check() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_cur text;
begin
  if new.account_id is null then
    if new.account_amount is not null then
      raise exception 'account_amount needs an account' using errcode = '23514';
    end if;
    return new;
  end if;
  select currency into v_cur from public.money_accounts where id = new.account_id;
  if v_cur is null then
    raise exception 'account not found' using errcode = 'P0002';
  end if;
  if v_cur = new.currency then
    if new.account_amount is not null then
      raise exception 'account_amount is only for an entry in another currency than its account' using errcode = '23514';
    end if;
  elsif new.account_amount is null then
    raise exception 'the entry currency (%) must be the account currency (%) unless account_amount is given', new.currency, v_cur using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.hq_money_account_check() from public, anon, authenticated;

drop trigger if exists money_entries_account_check on public.money_entries;
create trigger money_entries_account_check
  before insert or update of account_id, currency, account_amount on public.money_entries
  for each row execute function public.hq_money_account_check();

-- ---------------------------------------------------------------- the one constant and the rate
-- How far the amount implied by the balance change may differ from the amount at the CBU rate (relative).
-- ONE place; to be corrected from the account_gap values of real payments.
create or replace function public.hq_fin_rate_band() returns numeric
language sql immutable set search_path = public, pg_temp as $$ select 0.05::numeric $$;
revoke all on function public.hq_fin_rate_band() from public, anon;
grant execute on function public.hq_fin_rate_band() to authenticated, service_role;

-- so'm per 1 unit of a foreign currency on a day (the newest stored rate up to that day, else the newest of all).
-- Only USD has a source (usd_rates, the CBU rate); another currency has none: null.
create or replace function public.hq_fin_rate(p_ccy text, p_day date) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select case when upper(p_ccy) = 'USD' then
    coalesce((select rate from public.usd_rates where rate_date <= p_day order by rate_date desc limit 1),
             (select rate from public.usd_rates order by rate_date desc limit 1))
  end
$$;
revoke all on function public.hq_fin_rate(text, date) from public, anon, authenticated, service_role;


-- ---------------------------------------------------------------- a card is found or created (another currency: a reason)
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
  if v_cur is null or v_cur not in ('UZS', 'USD') then
    raise exception 'bad_currency' using errcode = '22023', detail = 'currency ' || coalesce(v_cur, '(none)') || ' is not tracked; only UZS and USD accounts exist';
  end if;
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

-- ---------------------------------------------------------------- the owner turns a payment into a transfer
create or replace function public.hq_entry_to_transfer(p_entry uuid, p_other uuid, p_other_amount numeric default null) returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare e public.money_entries; v_cur text; v_other numeric; v_id uuid; v_this numeric;
begin
  select * into e from public.money_entries where id = p_entry and account_id is not null and transfer_id is null;
  if not found then raise exception 'entry_not_found' using errcode = 'P0002'; end if;
  select currency into v_cur from public.money_accounts where id = p_other;
  if v_cur is null then raise exception 'account_not_found' using errcode = 'P0002'; end if;
  if p_other = e.account_id then raise exception 'same_account' using errcode = '22023'; end if;
  -- this side moves what left or arrived in THIS account's own currency (a so'm payment taken from a dollar account
  -- has account_amount in dollars); the other side defaults to the entry amount only when its currency matches
  v_this := coalesce(e.account_amount, e.amount);
  v_other := coalesce(p_other_amount, case when v_cur = e.currency then e.amount end);
  if v_other is null or v_other <= 0 then raise exception 'amount_needed' using errcode = '22023'; end if;
  delete from public.money_entries where id = e.id;
  insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, occurred_at, entry_date, note, external_id, created_by)
  values (
    case when e.kind = 'spend' then e.account_id else p_other end,
    case when e.kind = 'spend' then p_other else e.account_id end,
    case when e.kind = 'spend' then v_this else v_other end,
    case when e.kind = 'spend' then v_other else v_this end,
    coalesce(e.occurred_at, e.created_at), e.entry_date, e.note, e.external_id, e.created_by)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- a payment (agent, service_role only)
-- New optional input balance_after { amount, as_of?, currency? }: the balance in the same mail, in the ACCOUNT's
-- currency; saved atomically with the entry as the bank's balance. Order rules (mails may come in any order, the
-- bank time has minutes only): an older mail never replaces a newer balance and never gets a bank_delta; a payment
-- in the same minute as another bank balance gets the estimate (balance: see the same-minute rule below);
-- payments or transfers between the previous balance and this one also force the estimate. Two different balances
-- for one minute: spends only keep the lower, incomes only the higher, mixed directions keep the first and flag it
-- settled=false (balance_reason: same_minute_replaced | same_minute_kept_current | same_minute_unsettled). A movement that lands
-- inside the window of an earlier bank_delta turns that entry into an estimate too (trigger below).
create or replace function public.hq_fin_record_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner   uuid;
  v_ext     text := nullif(btrim(p->>'external_id'), '');
  v_kind    text := p->>'kind';
  v_amount  numeric;
  v_cur     text;
  v_at      timestamptz;
  v_shop    text := nullif(btrim(p->>'shop'), '');
  v_acc     uuid;
  v_new     boolean;
  v_acc_cur text;
  v_tr      uuid;
  v_bal     jsonb := p->'balance_after';
  v_bal_amt numeric;
  v_bal_at  timestamptz;
  v_foreign boolean;
  v_rate    numeric;
  v_acc_amt numeric;
  v_basis   text;
  v_gap     numeric;
  v_newest  timestamptz;
  v_newest_amt numeric;
  v_prev_at timestamptz;
  v_prev_amt numeric;
  v_delta   numeric;
  v_implied numeric;
  v_n       integer;
  v_applied boolean;
  v_reason  text;
  v_spends  integer;
  v_incomes integer;
  v_trs     integer;
  v_target  numeric;
  e         public.money_entries;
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
  if v_bal = 'null'::jsonb then v_bal := null; end if;
  if v_bal is not null then
    if jsonb_typeof(v_bal) <> 'object' then raise exception 'bad_input' using detail = 'balance_after', errcode = '22023'; end if;
    begin
      v_bal_amt := (v_bal->>'amount')::numeric;
      v_bal_at := coalesce(nullif(btrim(v_bal->>'as_of'), '')::timestamptz, v_at);
    exception when others then raise exception 'bad_input' using detail = 'balance_after', errcode = '22023';
    end;
    if v_bal_amt is null then raise exception 'bad_input' using detail = 'balance_after.amount', errcode = '22023'; end if;
  end if;

  select * into e from public.money_entries where created_by = v_owner and external_id = v_ext;
  if found then
    -- an exact repeat changes nothing; anything else is refused
    if e.account_id is null or e.kind <> v_kind or e.amount <> round(v_amount, 2)
       or e.occurred_at is distinct from v_at then
      raise exception 'conflict' using errcode = '23505', detail = 'an entry with this external_id exists with other values';
    end if;
    -- a repeat never touches the balance, but the answer still says where it stands (the agent relies on the field)
    if v_bal is not null then
      v_applied := exists (select 1 from public.money_balances b
                            where b.account_id = e.account_id and b.source = 'bank' and b.as_of = v_bal_at and b.amount = round(v_bal_amt, 2));
      v_reason := case when v_applied then null else 'repeat_balance_unchanged' end;
    end if;
    return jsonb_build_object('entry', to_jsonb(e), 'category', e.category, 'created_account', false, 'already_existed', true)
           || case when v_bal is not null then jsonb_build_object('balance_applied', v_applied, 'balance_reason', v_reason) else '{}'::jsonb end;
  end if;
  -- the owner may have turned this payment into a transfer: that is his decision, so nothing is saved again, no
  -- account is created, and the answer is a success (an error would make the agent retry for ever)
  select id into v_tr from public.money_transfers where created_by = v_owner and external_id = v_ext;
  if found then
    return jsonb_build_object('entry', null, 'transfer_id', v_tr, 'category', null, 'created_account', false,
                              'already_existed', true, 'changed_by_owner', true)
           || case when v_bal is not null then jsonb_build_object('balance_applied', false, 'balance_reason', 'changed_by_owner') else '{}'::jsonb end;
  end if;

  select a.account_id, a.created into v_acc, v_new from public.hq_fin_account(p->'account', 'auto', true) a;
  -- one writer at a time per account: the order rules below read the account's state
  perform pg_advisory_xact_lock(hashtextextended('money_account:' || v_acc::text, 0));
  select * into e from public.money_entries where created_by = v_owner and external_id = v_ext;
  if found then
    if e.account_id is null or e.kind <> v_kind or e.amount <> round(v_amount, 2) or e.occurred_at is distinct from v_at then
      raise exception 'conflict' using errcode = '23505', detail = 'an entry with this external_id exists with other values';
    end if;
    -- a repeat never touches the balance, but the answer still says where it stands (the agent relies on the field)
    if v_bal is not null then
      v_applied := exists (select 1 from public.money_balances b
                            where b.account_id = e.account_id and b.source = 'bank' and b.as_of = v_bal_at and b.amount = round(v_bal_amt, 2));
      v_reason := case when v_applied then null else 'repeat_balance_unchanged' end;
    end if;
    return jsonb_build_object('entry', to_jsonb(e), 'category', e.category, 'created_account', false, 'already_existed', true)
           || case when v_bal is not null then jsonb_build_object('balance_applied', v_applied, 'balance_reason', v_reason) else '{}'::jsonb end;
  end if;

  select currency into v_acc_cur from public.money_accounts where id = v_acc;
  v_cur := upper(coalesce(nullif(btrim(p->>'currency'), ''), v_acc_cur));
  if v_cur not in ('UZS', 'USD') then
    raise exception 'bad_currency' using errcode = '22023', detail = 'currency ' || v_cur || ' is not tracked; only UZS and USD accounts exist';
  end if;
  if v_bal is not null and nullif(btrim(v_bal->>'currency'), '') is not null and upper(btrim(v_bal->>'currency')) <> v_acc_cur then
    raise exception 'bad_input' using errcode = '22023', detail = 'balance_after is in the currency of the account (' || v_acc_cur || ')';
  end if;
  v_foreign := v_cur <> v_acc_cur;
  select max(as_of) into v_newest from public.money_balances where account_id = v_acc and source = 'bank';

  if v_foreign then
    -- one side must be so'm: the other side is the rate's currency
    v_rate := public.hq_fin_rate(case when v_cur = 'UZS' then v_acc_cur else v_cur end, (v_at at time zone 'Asia/Tashkent')::date);
    if v_rate is null or v_rate <= 0 then
      raise exception 'rate_unavailable' using errcode = '22023', detail = 'no exchange rate is stored for this day';
    end if;
    -- the estimate: what the payment is worth in the account's currency
    v_acc_amt := greatest(0.01, round(case when v_cur = 'UZS' then v_amount / v_rate else v_amount * v_rate end, 2));
    v_basis := 'rate_estimate';
    -- the bank's own figure: only from a mail that is the newest for this account, with a previous bank balance
    -- and nothing else (entry or transfer) in between
    if v_bal is not null and (v_newest is null or v_newest < v_bal_at) then
      select as_of, amount into v_prev_at, v_prev_amt from public.money_balances
       where account_id = v_acc and source = 'bank' and as_of < v_bal_at order by as_of desc limit 1;
      if v_prev_at is not null then
        select (select count(*) from public.money_entries x
                 where x.account_id = v_acc and coalesce(x.occurred_at, x.created_at) > v_prev_at and coalesce(x.occurred_at, x.created_at) <= v_bal_at)
             + (select count(*) from public.money_transfers t
                 where (t.from_account_id = v_acc or t.to_account_id = v_acc) and t.occurred_at > v_prev_at and t.occurred_at <= v_bal_at)
          into v_n;
        if v_n = 0 then
          v_delta := case when v_kind = 'spend' then v_prev_amt - v_bal_amt else v_bal_amt - v_prev_amt end;
          if v_delta > 0 then
            v_implied := case when v_cur = 'UZS' then v_delta * v_rate else v_delta / v_rate end; -- in the payment's currency
            v_gap := round((v_implied - v_amount) / v_amount, 4);
            if abs(v_gap) <= public.hq_fin_rate_band() then
              v_acc_amt := v_delta;
              v_basis := 'bank_delta';
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  insert into public.money_entries (project_id, kind, amount, currency, entry_date, account_id, payee, occurred_at, external_id, created_by,
                                    account_amount, account_basis, account_gap)
  values (null, v_kind, round(v_amount, 2), v_cur, (v_at at time zone 'Asia/Tashkent')::date, v_acc, v_shop, v_at, v_ext, v_owner,
          case when v_foreign then v_acc_amt end, case when v_foreign then v_basis end, case when v_foreign then v_gap end)
  returning * into e;

  -- the balance of the same mail: the bank's figure, saved with the entry
  if v_bal is not null then
    if v_newest is not null and v_bal_at < v_newest then
      v_applied := false; v_reason := 'older_than_current';
    elsif v_newest is not null and v_bal_at = v_newest then
      select amount into v_newest_amt from public.money_balances where account_id = v_acc and source = 'bank' and as_of = v_bal_at;
      if v_newest_amt = round(v_bal_amt, 2) then v_applied := true;
      else
        -- two different balances for one bank minute. The mails may come in either order and the minute has no
        -- seconds, so decide by what moved the account in that minute: only spends -> the LOWER balance is the later
        -- one, only incomes -> the HIGHER one. Mixed directions (or a transfer) cannot be told: keep the first and
        -- flag it unsettled, so no false line is drawn around it.
        select count(*) filter (where x.kind = 'spend'), count(*) filter (where x.kind = 'income')
          into v_spends, v_incomes
          from public.money_entries x
         where x.account_id = v_acc and x.id <> e.id
           and date_trunc('minute', coalesce(x.occurred_at, x.created_at)) = date_trunc('minute', v_bal_at);
        select count(*) into v_trs from public.money_transfers t
         where (t.from_account_id = v_acc or t.to_account_id = v_acc) and date_trunc('minute', t.occurred_at) = date_trunc('minute', v_bal_at);
        if v_spends + v_incomes + v_trs = 0 then
          -- nothing else moved this minute: the stored figure was typed by the agent itself, keep it
          v_applied := false; v_reason := 'same_minute_kept_first';
        else
          if v_kind = 'spend' then v_spends := v_spends + 1; else v_incomes := v_incomes + 1; end if;
          if v_trs > 0 or (v_spends > 0 and v_incomes > 0) then
            update public.money_balances set settled = false
             where account_id = v_acc and source = 'bank' and as_of = v_bal_at;
            v_applied := false; v_reason := 'same_minute_unsettled';
          else
            v_target := case when v_incomes = 0 then least(v_newest_amt, round(v_bal_amt, 2)) else greatest(v_newest_amt, round(v_bal_amt, 2)) end;
            if v_target <> v_newest_amt then
              update public.money_balances set amount = v_target
               where account_id = v_acc and source = 'bank' and as_of = v_bal_at;
              v_applied := true; v_reason := 'same_minute_replaced';
            else
              v_applied := false; v_reason := 'same_minute_kept_current';
            end if;
          end if;
        end if;
      end if;
    else
      insert into public.money_balances (account_id, amount, as_of, source, created_by)
      values (v_acc, round(v_bal_amt, 2), v_bal_at, 'bank', v_owner);
      v_applied := true;
    end if;
  end if;
  return jsonb_build_object('entry', to_jsonb(e), 'category', e.category, 'created_account', v_new, 'already_existed', false,
                            'balance_applied', v_applied, 'balance_reason', v_reason);
end;
$$;

-- ---------------------------------------------------------------- a movement lands inside an earlier bank_delta
-- A bank_delta assumed nothing else moved between the two balances. When an entry or a transfer arrives later (an
-- older mail, a hand entry, an exchange) whose time lies in that window, the bank figure is no longer safe: the
-- entry becomes an estimate again (account_gap stays as recorded).
create or replace function public.hq_money_downgrade_deltas(p_acc uuid, p_at timestamptz, p_skip uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare x public.money_entries; v_prev timestamptz; v_acc_cur text; v_rate numeric; v_est numeric; v_n integer := 0;
begin
  select currency into v_acc_cur from public.money_accounts where id = p_acc;
  for x in select * from public.money_entries
            where account_id = p_acc and account_basis = 'bank_delta' and id is distinct from p_skip
              and coalesce(occurred_at, created_at) >= p_at loop
    select max(as_of) into v_prev from public.money_balances
     where account_id = p_acc and source = 'bank' and as_of < coalesce(x.occurred_at, x.created_at);
    if v_prev is null or v_prev < p_at then
      v_rate := public.hq_fin_rate(case when x.currency = 'UZS' then v_acc_cur else x.currency end, x.entry_date);
      if v_rate is not null and v_rate > 0 then
        v_est := greatest(0.01, round(case when x.currency = 'UZS' then x.amount / v_rate else x.amount * v_rate end, 2));
        update public.money_entries set account_amount = v_est, account_basis = 'rate_estimate' where id = x.id;
        v_n := v_n + 1;
      end if;
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.hq_money_downgrade_deltas(uuid, timestamptz, uuid) from public, anon, authenticated, service_role;

create or replace function public.hq_money_after_movement() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'money_entries' then
    if new.account_id is not null then
      perform public.hq_money_downgrade_deltas(new.account_id, coalesce(new.occurred_at, new.created_at), new.id);
    end if;
  else
    if new.from_account_id is not null then perform public.hq_money_downgrade_deltas(new.from_account_id, new.occurred_at, null); end if;
    if new.to_account_id is not null then perform public.hq_money_downgrade_deltas(new.to_account_id, new.occurred_at, null); end if;
  end if;
  return new;
end;
$$;
revoke all on function public.hq_money_after_movement() from public, anon, authenticated, service_role;

drop trigger if exists money_entries_after_movement on public.money_entries;
create trigger money_entries_after_movement
  after insert on public.money_entries
  for each row execute function public.hq_money_after_movement();
drop trigger if exists money_transfers_after_movement on public.money_transfers;
create trigger money_transfers_after_movement
  after insert or update of occurred_at, from_account_id, to_account_id on public.money_transfers
  for each row execute function public.hq_money_after_movement();


-- ---------------------------------------------------------------- "to sort": what the bank balances do not explain
-- Between two consecutive BANK balances of an account: expected = earlier balance + entries (account_amount where
-- there is one) + transfers in the window; a difference beyond the tolerance is one line, never spending. The
-- tolerance is one cent, or hq_fin_rate_band() of the estimated amounts inside the window (their rounding).
-- Security invoker: RLS shows the owner his own accounts, nobody else anything.
create or replace function public.hq_money_to_sort()
returns table (account_id uuid, currency text, from_as_of timestamptz, to_as_of timestamptz, expected numeric, actual numeric, diff numeric)
language sql stable set search_path = public, pg_temp as $$
  with pairs as (
    select b.account_id, a.currency,
           lag(b.as_of) over w as p_at, lag(b.amount) over w as p_amt, lag(b.settled) over w as p_ok, b.as_of as n_at, b.amount as n_amt, b.settled as n_ok
      from public.money_balances b
      join public.money_accounts a on a.id = b.account_id
     where b.source = 'bank' and a.archived_at is null
    window w as (partition by b.account_id order by b.as_of)
  ), mv as (
    select p.*,
      coalesce((select sum(case when e.kind = 'income' then 1 else -1 end * coalesce(e.account_amount, e.amount))
                  from public.money_entries e
                 where e.account_id = p.account_id
                   and coalesce(e.occurred_at, e.created_at) > p.p_at and coalesce(e.occurred_at, e.created_at) <= p.n_at), 0)
      + coalesce((select sum(case when t.to_account_id = p.account_id then t.to_amount else -t.from_amount end)
                    from public.money_transfers t
                   where (t.to_account_id = p.account_id or t.from_account_id = p.account_id)
                     and t.occurred_at > p.p_at and t.occurred_at <= p.n_at), 0) as moved,
      coalesce((select sum(e.account_amount)
                  from public.money_entries e
                 where e.account_id = p.account_id and e.account_basis = 'rate_estimate'
                   and coalesce(e.occurred_at, e.created_at) > p.p_at and coalesce(e.occurred_at, e.created_at) <= p.n_at), 0) as est
      from pairs p
     where p.p_at is not null and p.p_ok and p.n_ok
  )
  select m.account_id, m.currency, m.p_at, m.n_at,
         round(m.p_amt + m.moved, 2), m.n_amt, round(m.n_amt - (m.p_amt + m.moved), 2)
    from mv m
   where abs(m.n_amt - (m.p_amt + m.moved)) > greatest(0.01, m.est * public.hq_fin_rate_band())
   order by m.n_at desc, m.account_id
$$;

-- Turn one line into income or spending (a rise can only be income, a fall only spending).
create or replace function public.hq_money_sort_as_entry(p_account uuid, p_to_as_of timestamptz, p_kind text, p_category text default null)
returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare s record; v_id uuid := gen_random_uuid();
begin
  if p_kind not in ('spend', 'income') then raise exception 'bad_kind' using errcode = '22023'; end if;
  select * into s from public.hq_money_to_sort() t where t.account_id = p_account and t.to_as_of = p_to_as_of;
  if not found then raise exception 'nothing_to_sort' using errcode = 'P0002'; end if;
  if (s.diff > 0) <> (p_kind = 'income') then
    raise exception 'kind_mismatch' using errcode = '22023', detail = 'a rise in the balance can only be income, a fall only spending';
  end if;
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, category, account_id, occurred_at, created_by)
  values (v_id, null, p_kind, abs(s.diff), s.currency, (p_to_as_of at time zone 'Asia/Tashkent')::date,
          nullif(btrim(p_category), ''), p_account, p_to_as_of, public.hq_me());
  return v_id;
end;
$$;

-- Pair two lines of two currencies (one falls, one rises) as ONE exchange: a transfer between the two accounts.
create or replace function public.hq_money_sort_as_exchange(p_a uuid, p_a_as_of timestamptz, p_b uuid, p_b_as_of timestamptz)
returns uuid
language plpgsql set search_path = public, pg_temp as $$
declare a record; b record; f record; t record; v_at timestamptz; v_id uuid;
begin
  if p_a = p_b then raise exception 'same_account' using errcode = '22023'; end if;
  select * into a from public.hq_money_to_sort() x where x.account_id = p_a and x.to_as_of = p_a_as_of;
  if not found then raise exception 'nothing_to_sort' using errcode = 'P0002'; end if;
  select * into b from public.hq_money_to_sort() x where x.account_id = p_b and x.to_as_of = p_b_as_of;
  if not found then raise exception 'nothing_to_sort' using errcode = 'P0002'; end if;
  if a.currency = b.currency then raise exception 'same_currency' using errcode = '22023', detail = 'an exchange changes currency'; end if;
  if sign(a.diff) = sign(b.diff) then raise exception 'same_direction' using errcode = '22023', detail = 'one side must fall and the other rise'; end if;
  v_at := least(a.to_as_of, b.to_as_of);
  if v_at <= greatest(a.from_as_of, b.from_as_of) then
    raise exception 'windows_dont_overlap' using errcode = '22023';
  end if;
  if a.diff < 0 then f := a; t := b; else f := b; t := a; end if;
  insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, occurred_at, entry_date, note, created_by)
  values (f.account_id, t.account_id, abs(f.diff), abs(t.diff), v_at, (v_at at time zone 'Asia/Tashkent')::date, 'Exchange between own currencies', public.hq_me())
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.hq_money_to_sort() from public, anon;
revoke all on function public.hq_money_sort_as_entry(uuid, timestamptz, text, text) from public, anon;
revoke all on function public.hq_money_sort_as_exchange(uuid, timestamptz, uuid, timestamptz) from public, anon;
grant execute on function public.hq_money_to_sort() to authenticated, service_role;
grant execute on function public.hq_money_sort_as_entry(uuid, timestamptz, text, text) to authenticated, service_role;
grant execute on function public.hq_money_sort_as_exchange(uuid, timestamptz, uuid, timestamptz) to authenticated, service_role;

-- the agent functions keep their grants (create or replace keeps them); say it again for a fresh database
revoke all on function public.hq_fin_record_payment(jsonb) from public, anon, authenticated;
grant execute on function public.hq_fin_record_payment(jsonb) to service_role;
revoke all on function public.hq_fin_account(jsonb, text, boolean) from public, anon, authenticated, service_role;

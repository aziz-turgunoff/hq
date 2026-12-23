-- HQ360 daily plans: the stored morning plan. Aziz SI writes it at 08:00 Asia/Tashkent; the owner's Today
-- screen shows it. Private to the owner. Contract for the agent side: docs/telegram-questions-contract.md.
-- Re-runnable: IF NOT EXISTS for the table, CREATE OR REPLACE for functions and triggers, the policy is
-- dropped and recreated. No transaction statements here on purpose (see 007 and 009): the dry run sends
-- this file and the tests as one query, so the TESTS_OK exception rolls the migration back too.
-- Tests: supabase/tests/rls.sql (plans_*).
-- NOT applied live until Azizbek gives the go.
--
-- Rollback (comment only, run by hand if this has to be undone; it drops every stored plan):
--   drop function if exists public.hq_save_daily_plan(uuid, date, text, text, text, text[], text);
--   drop table if exists public.daily_plans;
--   drop function if exists public.hq_daily_plans_guard();
--
-- Who may do what:
--   * RLS on. authenticated has SELECT only, and the one policy lets a person read only their own plan
--     and only when they are the owner (person_id = hq_me() and hq_is_owner()). Friends and cofounders
--     see zero rows, and a second owner would not see the first one's plan either. No insert, update or
--     delete for authenticated, not even for the owner.
--   * service_role (the connector, i.e. the agent) has select, insert, update, no delete. It writes
--     through hq_save_daily_plan, which is the only supported path (it keeps a good plan from being
--     replaced by a failed run); the guard trigger holds that rule for a direct write too.
--   * Nothing for anon, nothing for PUBLIC.
--   * No activity_log trigger: the plan is a private summary of the owner's day.

-- ---------------------------------------------------------------- table
create table if not exists public.daily_plans (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.people (id) on delete cascade,
  plan_date  date not null,                                    -- the Asia/Tashkent date the plan is for
  status     text not null default 'ready' check (status in ('ready', 'failed')),
  body       text null check (char_length(body) <= 4000),      -- plain text, paragraphs separated by a blank line
  error_note text null check (char_length(error_note) <= 300), -- short, no secrets; failed plans only
  sources    text[] not null default '{}',                     -- e.g. {tasks,calendar,last-night-check}
  written_by text not null default 'aziz-si' check (char_length(written_by) between 1 and 40),
  written_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint daily_plans_person_date_key unique (person_id, plan_date),
  -- A ready plan has text; a failed one has none (the screen says "Plan failed" and shows error_note).
  constraint daily_plans_status_body check (
    (status = 'ready' and body is not null and btrim(body) <> '')
    or (status = 'failed' and body is null)),
  constraint daily_plans_error_only_failed check (error_note is null or status = 'failed')
);

alter table public.daily_plans enable row level security;

-- ---------------------------------------------------------------- privileges
-- Start from nothing (002), then grant exactly what is used. service_role is revoked too, so the final
-- grants are the ones below whatever default privileges the project has.
revoke all on public.daily_plans from public, anon, authenticated, service_role;
grant select on public.daily_plans to authenticated;
grant select, insert, update on public.daily_plans to service_role;

-- ---------------------------------------------------------------- policy
drop policy if exists daily_plans_select on public.daily_plans;
create policy daily_plans_select on public.daily_plans for select to authenticated
  using (person_id = public.hq_me() and public.hq_is_owner());

-- ---------------------------------------------------------------- triggers
-- A plan belongs to one person and one day for good, and a failed run never replaces a ready plan
-- (also when somebody updates the row directly instead of calling hq_save_daily_plan).
create or replace function public.hq_daily_plans_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.person_id is distinct from old.person_id or new.plan_date is distinct from old.plan_date then
    raise exception 'a plan cannot move to another person or date' using errcode = '55000';
  end if;
  if old.status = 'ready' and new.status = 'failed' then
    raise exception 'a failed run never replaces a ready plan' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function public.hq_daily_plans_guard() from public, anon, authenticated, service_role;

create or replace trigger daily_plans_guard
  before update on public.daily_plans
  for each row execute function public.hq_daily_plans_guard();

create or replace trigger daily_plans_updated_at
  before update on public.daily_plans
  for each row execute function public.hq_set_updated_at();

-- ---------------------------------------------------------------- save (service_role only)
-- Upserts the plan of p_person for p_date and returns the row as it stands afterwards:
--   * no plan yet: inserted;
--   * an earlier 'failed' plan: replaced by whatever comes (ready, or failed again with the newer note);
--   * an earlier 'ready' plan: replaced by a later 'ready' (a re-run), but a 'failed' leaves it untouched
--     and the returned row is the ready plan, which is how the caller sees that it did not overwrite.
-- p_status 'ready' needs a non-blank p_body and no p_error; 'failed' needs p_body null (p_error is the
-- short, secret-free reason). p_sources null becomes {}; p_by blank or null becomes 'aziz-si'.
-- Errors: 42501 "not allowed" for anyone but service_role; person_not_found; person_not_owner (plans
-- exist for owners only, nobody could read one for a friend); a constraint violation (23514) for a
-- status/body mismatch, with the constraint name.
create or replace function public.hq_save_daily_plan(
  p_person  uuid,
  p_date    date,
  p_status  text,
  p_body    text,
  p_error   text,
  p_sources text[],
  p_by      text
) returns public.daily_plans
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.daily_plans%rowtype;
  v_by    text := coalesce(nullif(btrim(p_by), ''), 'aziz-si');
  v_owner boolean;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception 'plan_date must not be null' using errcode = '23502';
  end if;
  select p.is_owner into v_owner from public.people p where p.id = p_person;
  if not found then
    raise exception 'person_not_found';
  end if;
  if not v_owner then
    raise exception 'person_not_owner' using detail = 'daily plans exist for the owner only';
  end if;

  -- The DO UPDATE has a WHERE: it is skipped (no row comes back) when a failed run meets a ready plan.
  insert into public.daily_plans as d (person_id, plan_date, status, body, error_note, sources, written_by, written_at)
  values (p_person, p_date, p_status, p_body, p_error, coalesce(p_sources, '{}'), v_by, now())
  on conflict (person_id, plan_date) do update
     set status = excluded.status, body = excluded.body, error_note = excluded.error_note,
         sources = excluded.sources, written_by = excluded.written_by, written_at = excluded.written_at
   where d.status = 'failed' or excluded.status = 'ready'
  returning d.* into v_row;

  if not found then
    select * into v_row from public.daily_plans where person_id = p_person and plan_date = p_date;
  end if;
  return v_row;
end;
$$;

-- ---------------------------------------------------------------- function privileges
-- Functions default to EXECUTE for PUBLIC (002). Only service_role may call it.
revoke all on function public.hq_save_daily_plan(uuid, date, text, text, text, text[], text)
  from public, anon, authenticated, service_role;
grant execute on function public.hq_save_daily_plan(uuid, date, text, text, text, text[], text) to service_role;

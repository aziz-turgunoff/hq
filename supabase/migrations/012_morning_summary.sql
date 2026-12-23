-- HQ360 morning summary: every person can get their own board in Telegram at 09:00 Asia/Tashkent.
-- The Edge Function morning-summary builds it (docs/morning-summary.md); the schedule is 013.
-- Re-runnable: IF NOT EXISTS for the column and the table, CREATE OR REPLACE for functions. No
-- transaction statements here on purpose (see 007): the dry run sends this file and the tests as one
-- query, so the TESTS_OK exception rolls the migration back too.
-- Tests: supabase/tests/rls.sql (morning_*).
--
-- Rollback (comment only, run by hand if this has to be undone):
--   drop function if exists public.hq_morning_claim(uuid, date);
--   drop function if exists public.hq_morning_board();
--   drop function if exists public.hq_set_my_morning_summary(boolean);
--   drop table if exists public.morning_summary_sends;
--   alter table public.people drop column if exists morning_summary;
--
-- Who may do what:
--   * people.morning_summary: off for everyone until the person turns it on. A person reads it on
--     their own row (people_select) and changes only their own through hq_set_my_morning_summary; the
--     owner may change anyone's (people_update).
--   * hq_morning_board(): SECURITY INVOKER. It runs under the caller's own RLS, so it returns only what
--     that person can already see in HQ: their open tasks, tasks they handed to others, project names
--     and their OWN plans (task_plans RLS). The Edge Function calls it inside a read-only transaction
--     with the person's identity (role authenticated + their JWT claims), never as service_role.
--   * morning_summary_sends: the delivery log (no message text, only status). service_role only.

-- ---------------------------------------------------------------- 1. the switch
alter table public.people add column if not exists morning_summary boolean not null default false;

create or replace function public.hq_set_my_morning_summary(p_on boolean) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n integer;
begin
  if p_on is null then
    raise exception 'hq_set_my_morning_summary: p_on must be true or false' using errcode = '22023';
  end if;
  update public.people set morning_summary = p_on where id = public.hq_me();
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'hq_set_my_morning_summary: no active person for this user' using errcode = 'P0002';
  end if;
  return p_on;
end;
$$;

revoke all on function public.hq_set_my_morning_summary(boolean) from public, anon;
grant execute on function public.hq_set_my_morning_summary(boolean) to authenticated;

-- ---------------------------------------------------------------- 2. the board, as the caller sees it
-- The same rows the Today screen loads (web/src/screens/today/useBoard.ts): open tasks assigned to me,
-- open tasks I created (for "waiting on others"), and for the owner the unassigned project tasks.
-- do_on is the caller's own plan only. Project names come from the projects the caller can see plus
-- hq_my_task_projects() (task-only friends cannot list projects). null when the caller is nobody in HQ.
create or replace function public.hq_morning_board() returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  with me as (
    select p.id, p.name, p.language, p.is_owner
    from public.people p
    where p.id = public.hq_me()
  ),
  t as (
    select t.*
    from public.tasks t, me
    where t.status <> 'done'
      and (t.assignee_id = me.id
           or t.created_by = me.id
           or (me.is_owner and t.assignee_id is null and t.project_id is not null))
    order by t.position, t.id
    limit 500
  ),
  names as (
    -- One row per project; the stage comes from projects when the caller can see the project.
    select distinct on (x.id) x.id, x.name, x.stage
    from (select pr.id, pr.name, pr.stage from public.projects pr
          union all
          select mp.id, mp.name, null from public.hq_my_task_projects() mp) x
    order by x.id, x.stage nulls last
  )
  select case when not exists (select 1 from me) then null else jsonb_build_object(
    'me', (select to_jsonb(me) from me),
    'tasks', coalesce((
      select jsonb_agg((to_jsonb(t) - 'notes') || jsonb_build_object('do_on', (
        select tp.do_on from public.task_plans tp
        where tp.task_id = t.id and tp.person_id = public.hq_me())))
      from t), '[]'::jsonb),
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'name', n.name, 'stage', n.stage))
      from names n where n.id in (select t.project_id from t)), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('id', pb.id, 'name', pb.name))
      from public.people_basic pb where pb.id in (select t.assignee_id from t)), '[]'::jsonb)
  ) end
$$;

revoke all on function public.hq_morning_board() from public, anon;
grant execute on function public.hq_morning_board() to authenticated;

-- ---------------------------------------------------------------- 3. delivery log
create table if not exists public.morning_summary_sends (
  id                  uuid primary key default gen_random_uuid(),
  person_id           uuid not null references public.people (id) on delete cascade,
  send_date           date not null,                     -- the Asia/Tashkent date of the summary
  kind                text not null default 'daily' check (kind in ('daily', 'test')),
  status              text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  error_note          text null check (char_length(error_note) <= 300),
  telegram_message_id bigint null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- One daily summary per person and day; test sends do not count.
create unique index if not exists morning_summary_sends_daily_key
  on public.morning_summary_sends (person_id, send_date) where kind = 'daily';
create index if not exists morning_summary_sends_person_idx on public.morning_summary_sends (person_id);

alter table public.morning_summary_sends enable row level security;
revoke all on public.morning_summary_sends from public, anon, authenticated, service_role;
grant select, insert, update on public.morning_summary_sends to service_role;

drop trigger if exists morning_summary_sends_updated_at on public.morning_summary_sends;
create trigger morning_summary_sends_updated_at
  before update on public.morning_summary_sends
  for each row execute function public.hq_set_updated_at();

-- Claims today's daily send for p_person. Returns the log row id, or null when that day's summary is
-- already sent or another run is sending it right now. A failed send, or one stuck in 'sending' for
-- 15 minutes (a crashed run), is claimed again, so the 09:30 retry picks it up.
create or replace function public.hq_morning_claim(p_person uuid, p_date date) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.morning_summary_sends as s (person_id, send_date, kind, status)
  values (p_person, p_date, 'daily', 'sending')
  on conflict (person_id, send_date) where kind = 'daily' do update
     set status = 'sending', error_note = null
   where s.status = 'failed'
      or (s.status = 'sending' and s.updated_at < now() - interval '15 minutes')
  returning s.id into v_id;
  return v_id;
end;
$$;

revoke all on function public.hq_morning_claim(uuid, date) from public, anon, authenticated, service_role;
grant execute on function public.hq_morning_claim(uuid, date) to service_role;

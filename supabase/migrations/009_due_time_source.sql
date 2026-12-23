-- HQ360: a time of day and a reminder lead on tasks, and where a task came from.
-- (008 is taken by the parked branch feature/person-alt-telegram, so this is 009.)
-- Re-runnable: columns use IF NOT EXISTS, constraints are added only when missing, functions and
-- triggers use CREATE OR REPLACE. No transaction statements here on purpose (see 007): the dry run
-- (node tools/test-rls.mjs --with supabase/migrations/009_due_time_source.sql) sends this file and
-- the tests as one query, so the TESTS_OK exception rolls the migration back too.
-- Tests: supabase/tests/rls.sql (due_time_*, remind_*, repeat_keeps_time, source_*).
--
-- Rollback (comment only, run by hand, in this order; it drops the three columns and their data):
--   1. re-create hq_tasks_plan_before (006, section 5) and hq_repeat_next (006, section 9) with the bodies
--      in 006_private_plans.sql (copy those two CREATE OR REPLACE FUNCTION statements; do not re-run the
--      whole file, it is run-once), so no function names the columns any more;
--   2. drop trigger if exists tasks_source_before on public.tasks;
--      drop function if exists public.hq_tasks_source_before();
--   3. alter table public.tasks drop constraint if exists tasks_remind_needs_time,
--        drop constraint if exists tasks_due_time_needs_date, drop constraint if exists tasks_remind_minutes_check,
--        drop constraint if exists tasks_source_check;
--      alter table public.tasks drop column if exists remind_minutes, drop column if exists due_time,
--        drop column if exists source;
--
-- ---------------------------------------------------------------- due_time, remind_minutes
-- due_time is a wall-clock time in Asia/Tashkent (the zone every HQ day uses), whole minutes, and
-- only means something together with due_date. remind_minutes is how many minutes before due_time
-- a reminder should fire (0 = at that time), and only means something together with due_time.
-- A task with only a date is exactly what it was: both columns stay null.

alter table public.tasks add column if not exists due_time time null;
alter table public.tasks add column if not exists remind_minutes integer null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_remind_minutes_check' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_remind_minutes_check
      check (remind_minutes between 0 and 10080);   -- up to 7 days ahead
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_due_time_needs_date' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_due_time_needs_date
      check (due_time is null or due_date is not null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_remind_needs_time' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_remind_needs_time
      check (remind_minutes is null or due_time is not null);
  end if;
end $$;

-- ---------------------------------------------------------------- source
-- Who WROTE the task: 'owner' (a person, in the web app or any connector acting for them) or
-- 'agent' (Aziz SI wrote the row). 'agent' does NOT mean "Aziz SI's own idea": Aziz SI also writes
-- the tasks Azizbek asks for in Telegram, and those are 'agent' too. So source is provenance for
-- display and filtering only. Nothing may auto-close, auto-delete or otherwise act on a task because
-- of its source alone; closing a task is always the owner's decision (or an accepted Inbox card).
-- Set by the database, never by the client, like created_by (003):
--   * signed-in users (authenticated/anon): 'owner' on insert, never changed on update;
--   * service_role (the local connector): 'agent' when the request says x-hq-actor: aziz-si, else
--     'owner'. Claude sessions (x-hq-actor: claude) act on the owner's own requests, so 'owner'.
--     The list of agent actors is the one array below;
--   * the next occurrence of a repeating task (hq_repeat_next, definer) copies the source of the
--     task just completed, whoever ticked it.
-- Existing rows: every row is 'owner' (the column default), except the tasks whose insert the
-- activity log records under actor 'aziz-si': those become 'agent' (step at the end, one DO block).
alter table public.tasks add column if not exists source text not null default 'owner';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_source_check' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_source_check check (source in ('owner', 'agent'));
  end if;
end $$;

create or replace function public.hq_tasks_source_before() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_agents  constant text[] := array['aziz-si'];
  v_claims  text := nullif(current_setting('request.jwt.claims', true), '');
  v_headers text := nullif(current_setting('request.headers', true), '');
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.source := 'owner';
    else
      new.source := old.source;
    end if;
    return new;
  end if;
  -- Privileged roles keep what they send, except a direct insert from the connector as an agent.
  -- pg_trigger_depth() = 1 keeps the definer insert of hq_repeat_next (depth 2) out of this rule.
  if tg_op = 'INSERT' and pg_trigger_depth() = 1
     and v_claims is not null and v_headers is not null
     and (v_claims::json ->> 'role') = 'service_role'
     and nullif(btrim(v_headers::json ->> 'x-hq-actor'), '') = any (v_agents) then
    new.source := 'agent';
  end if;
  return new;
end;
$$;

revoke all on function public.hq_tasks_source_before() from public, anon, authenticated;

create or replace trigger tasks_source_before
  before insert or update on public.tasks
  for each row execute function public.hq_tasks_source_before();

-- ---------------------------------------------------------------- before insert/update
-- 006's body, plus: whole minutes for due_time, and the two columns follow their parents. A task
-- with no date has no time, a task with no time has no lead (cleared, not refused, so clearing
-- the date in a form never fails). Runs after the repeat fill, so a repeating task that gets its
-- date from the database keeps the time it was given.
create or replace function public.hq_tasks_plan_before() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'Asia/Tashkent')::date;
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.series_id := null;
    else
      new.series_id := old.series_id;
    end if;
  end if;
  if new.repeat_rule is not null then
    if new.series_id is null then
      new.series_id := gen_random_uuid();
    end if;
    if new.due_date is null then
      new.due_date := public.hq_next_due(new.repeat_rule, v_today - 1, v_today);
    end if;
  end if;
  if new.due_date is null then
    new.due_time := null;
  end if;
  if new.due_time is not null then
    new.due_time := make_time(extract(hour from new.due_time)::int, extract(minute from new.due_time)::int, 0);
  else
    new.remind_minutes := null;
  end if;
  return new;
end;
$$;

revoke all on function public.hq_tasks_plan_before() from public, anon, authenticated;

-- ---------------------------------------------------------------- after status -> done
-- 006's body, plus the next occurrence keeps the time of day, the reminder lead and the source.
create or replace function public.hq_repeat_next() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'Asia/Tashkent')::date;
  v_last  date;
begin
  if exists (select 1 from public.tasks t
             where t.series_id = new.series_id and t.id <> new.id and t.status <> 'done') then
    return null;
  end if;
  select max(t.due_date) into v_last from public.tasks t where t.series_id = new.series_id;
  insert into public.tasks (project_id, title, notes, area, status, assignee_id, visibility,
                            due_date, due_time, remind_minutes, source,
                            money_flag, waiting_flag, created_by, repeat_rule, series_id)
  values (new.project_id, new.title, new.notes, new.area, 'todo', new.assignee_id, new.visibility,
          public.hq_next_due(new.repeat_rule, greatest(coalesce(new.due_date, v_today - 1), v_last), v_today),
          new.due_time, new.remind_minutes, new.source,
          new.money_flag, new.waiting_flag, new.created_by, new.repeat_rule, new.series_id)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.hq_repeat_next() from public, anon, authenticated;

-- ---------------------------------------------------------------- existing rows
-- Tasks Aziz SI wrote: the activity log has the insert under actor 'aziz-si'. User triggers are off
-- for this one update so it does not add log rows, move updated_at or touch any plan.
-- One DO block is one statement: if the update fails, the whole block rolls back, including the
-- DISABLE TRIGGER, so a failure can never leave the task triggers off (tests: rls.sql
-- source_backfill_statement and source_backfill_failure_keeps_triggers; tools/migration-009.test.mjs).
do $$
begin
  alter table public.tasks disable trigger user;
  update public.tasks
     set source = 'agent'
   where source <> 'agent'
     and id in (select l.row_id from public.activity_log l
                 where l.table_name = 'tasks' and l.action = 'insert' and l.actor = 'aziz-si');
  alter table public.tasks enable trigger user;
end $$;

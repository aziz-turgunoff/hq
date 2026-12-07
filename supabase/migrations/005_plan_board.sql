-- HQ360 v2 plan board: "do on" day, repeating tasks, assignee allowance in the task guard.
-- Re-runnable: columns/indexes use IF NOT EXISTS, functions and triggers use CREATE OR REPLACE.
-- Tests: supabase/tests/rls.sql (plan_next_due, plan_repeat_rule_check, plan_repeat_fill,
-- plan_repeat_fill_service_role, plan_series_id_db_managed, rls_repeat_no_duplicate,
-- rls_repeat_cross_day_no_duplicate, rls_repeat_by_friend, rls_do_on_rules, and hq_next_due in
-- rls_anon_denied). No transaction statements here on purpose: the dry run
-- (node tools/test-rls.mjs --with supabase/migrations/005_plan_board.sql) sends this file and the
-- tests as one query, so the TESTS_OK exception rolls the migration back too.
--
-- SECURITY DEFINER exception (v1 keeps its triggers non-definer so current_user is the caller):
-- hq_repeat_next() is definer because the person who ticks a repeating task done may be a friend
-- with no insert right on tasks. It runs only as the AFTER UPDATE OF status trigger below, inserts
-- exactly one row (the next task of the same series, copied from the task just completed), and
-- changes nothing else. Because current_user is then the owner role, the authorship trigger,
-- hq_tasks_guard and the series_id rule of hq_tasks_plan_before stand aside, so the copied
-- created_by and series_id are kept; the activity log still records the real actor, since
-- hq_log_activity reads the caller from the JWT claims, not from current_user.
-- It is trigger-only: execute is revoked from public, anon and authenticated.

-- ---------------------------------------------------------------- columns and index
alter table public.tasks add column if not exists do_on date null;
alter table public.tasks add column if not exists repeat_rule text null
  constraint tasks_repeat_rule_check
  check (repeat_rule ~ '^(daily|weekly:[1-7](,[1-7]){0,6}|monthly:([1-9]|[12][0-9]|3[01])|every:[1-9][0-9]{0,2})$');
alter table public.tasks add column if not exists series_id uuid null;

-- One task per (series, due date): a reopened and re-ticked task cannot create a second next task.
create unique index if not exists tasks_series_due_uidx
  on public.tasks (series_id, due_date) where series_id is not null;

-- ---------------------------------------------------------------- hq_next_due
-- Next due date after prev for a repeat rule: one step from prev, repeated until the result is on
-- or after today (so a long-overdue task catches up). Pure date maths, no table access.
--   daily: +1 day.   every:N: +N days.   weekly:list: first date after d whose ISO weekday is in
--   the list.   monthly:N: first date after d whose day is N, clamped to the month's last day.
-- A rule outside the allowed forms raises check_violation; more than 1000 steps raises.
create or replace function public.hq_next_due(rule text, prev date, today date) returns date
language plpgsql immutable strict set search_path = public, pg_temp as $$
declare
  v_kind  text;
  v_arg   text;
  v_days  int[];
  v_n     int;
  d       date := prev;
  v_steps int := 0;
begin
  if rule !~ '^(daily|weekly:[1-7](,[1-7]){0,6}|monthly:([1-9]|[12][0-9]|3[01])|every:[1-9][0-9]{0,2})$' then
    raise exception 'hq_next_due: bad repeat rule %', rule using errcode = '23514';
  end if;
  v_kind := split_part(rule, ':', 1);
  v_arg  := split_part(rule, ':', 2);
  if v_kind = 'weekly' then
    v_days := string_to_array(v_arg, ',')::int[];
  elsif v_kind in ('monthly', 'every') then
    v_n := v_arg::int;
  end if;

  loop
    v_steps := v_steps + 1;
    if v_steps > 1000 then
      raise exception 'hq_next_due: more than 1000 steps for rule % from % to %', rule, prev, today
        using errcode = '54000';
    end if;
    if v_kind = 'daily' then
      d := d + 1;
    elsif v_kind = 'every' then
      d := d + v_n;
    elsif v_kind = 'weekly' then
      loop
        d := d + 1;
        exit when extract(isodow from d)::int = any(v_days);
      end loop;
    else
      loop
        d := d + 1;
        exit when extract(day from d)::int
                = least(v_n, extract(day from (date_trunc('month', d::timestamp) + interval '1 month - 1 day'))::int);
      end loop;
    end if;
    exit when d >= today;
  end loop;
  return d;
end;
$$;

-- service_role too (002 convention): tasks_plan_before is not definer, so it calls this as the
-- caller, and the connector creates repeating tasks without a due date.
revoke execute on function public.hq_next_due(text, date, date) from public, anon;
grant execute on function public.hq_next_due(text, date, date) to authenticated, service_role;

-- ---------------------------------------------------------------- before insert/update
-- A repeating task always has a series_id and a due date (a missing one becomes today, Tashkent).
-- series_id belongs to the database for API end users (authenticated/anon): an insert never
-- brings its own and an update keeps the stored one, so nobody can join, split or end a series by
-- writing it; only the fill below sets a new one. Privileged roles keep what they send: the
-- hq_repeat_next insert runs as the definer's owner role and copies the series_id on purpose.
-- Reassigning a task, or moving it between personal and a project, clears "do on": it was the
-- previous assignee's plan. Name sorts after tasks_guard, so the guard sees the client's change.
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
  if tg_op = 'UPDATE'
     and (new.assignee_id is distinct from old.assignee_id
          or new.project_id is distinct from old.project_id) then
    new.do_on := null;
  end if;
  return new;
end;
$$;

revoke all on function public.hq_tasks_plan_before() from public, anon, authenticated;

create or replace trigger tasks_plan_before
  before insert or update on public.tasks
  for each row execute function public.hq_tasks_plan_before();

-- ---------------------------------------------------------------- after status -> done
-- Creates the next task of a repeating series. See the SECURITY DEFINER note in the header.
-- Copies title, notes, area, project_id, assignee_id, visibility, money_flag, waiting_flag,
-- created_by, repeat_rule, series_id; status todo; no do_on; no comments. A conflict on
-- (series_id, due_date) means the next task already exists, so nothing happens.
create or replace function public.hq_repeat_next() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'Asia/Tashkent')::date;
begin
  -- Re-ticking an older task of the series (reopened, possibly on a later day) must not add a
  -- second open task: if a later occurrence already exists, stop. The unique index and
  -- ON CONFLICT below stay as the race guard.
  if exists (select 1 from public.tasks t
             where t.series_id = new.series_id
               and t.due_date > coalesce(new.due_date, v_today - 1)) then
    return null;
  end if;
  insert into public.tasks (project_id, title, notes, area, status, assignee_id, visibility,
                            due_date, money_flag, waiting_flag, created_by, repeat_rule, series_id)
  values (new.project_id, new.title, new.notes, new.area, 'todo', new.assignee_id, new.visibility,
          public.hq_next_due(new.repeat_rule, coalesce(new.due_date, v_today - 1), v_today),
          new.money_flag, new.waiting_flag, new.created_by, new.repeat_rule, new.series_id)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.hq_repeat_next() from public, anon, authenticated;

create or replace trigger tasks_repeat_after
  after update of status on public.tasks
  for each row
  when (old.status <> 'done' and new.status = 'done' and new.repeat_rule is not null)
  execute function public.hq_repeat_next();

-- ---------------------------------------------------------------- guard: assignee may plan
-- Same as 001, plus: an assignee who is neither owner nor cofounder may also change do_on on a
-- task assigned to them. Owner, cofounders and privileged roles stay unrestricted. CREATE OR
-- REPLACE keeps the existing ACL (execute already revoked in 002).
create or replace function public.hq_tasks_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  v_free text[] := array['status', 'notes', 'position', 'updated_at', 'done_at'];
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if public.hq_is_owner() or public.hq_is_cofounder(old.project_id) then
    return new;
  end if;
  if old.assignee_id = public.hq_me() then
    v_free := array_append(v_free, 'do_on');
  end if;
  if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return new;
end;
$$;

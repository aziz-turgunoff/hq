-- HQ360 v2.1: "do on" becomes a private plan (task_plans), and a repeating series never ends
-- silently. Tests: supabase/tests/rls.sql (plan_column_gone, rls_plans_private,
-- rls_plans_who_may_plan, rls_plans_cleared_on_move, rls_plans_not_logged,
-- rls_repeat_after_moved_back, task_plans in rls_uninvited_sees_nothing and rls_anon_denied; the
-- 005 checks rls_repeat_no_duplicate, rls_repeat_cross_day_no_duplicate and rls_repeat_by_friend
-- still pass). No transaction statements here on purpose: the dry run
-- (node tools/test-rls.mjs --with supabase/migrations/006_private_plans.sql) sends this file and the
-- tests as one query, so the TESTS_OK exception rolls the migration back too.
-- Runs once: step 3 reads tasks.do_on and step 8 drops it, so a second run fails at step 3. The
-- Management API runs the file as one transaction, so that failed run changes nothing.
--
-- A plan belongs to its person. A task_plans row is read and written only where
-- person_id = hq_me(): not by the owner, not by a cofounder, and not through the activity log (no
-- log trigger on task_plans; step 4 scrubs do_on from the old tasks entries). service_role (the
-- connector) bypasses RLS and keeps to the owner's rows by its own rule. Who may plan is unchanged
-- from v2 (canSetDoOn in web/src/lib/tasks.ts): the task's assignee, or the owner on a personal
-- task. Writing a plan never touches tasks, so it never bumps tasks.updated_at.
--
-- SECURITY DEFINER exception: hq_plans_clear() is definer because it deletes other people's rows.
-- When a task's assignee or project changes, every plan on that task goes, including the previous
-- assignee's, which RLS hides from whoever made the change. It runs only as the AFTER UPDATE
-- trigger below, only on a real change of assignee_id or project_id, deletes the plans of that one
-- task and changes nothing else. It is trigger-only: execute is revoked from public, anon and
-- authenticated. hq_repeat_next() stays definer for the reason in 005's header.

-- ---------------------------------------------------------------- 1. task_plans
-- Blocks concurrent v2 writes to tasks.do_on between the copy in step 3 and the column drop in step 8.
lock table public.tasks in share row exclusive mode;

create table if not exists public.task_plans (
  task_id   uuid not null references public.tasks(id) on delete cascade,
  person_id uuid not null default public.hq_me() references public.people(id) on delete cascade,
  do_on     date not null,
  primary key (task_id, person_id)
);

-- RLS filters on person_id, and people deletes cascade through it (001: index FKs used by RLS).
create index if not exists task_plans_person_id_idx on public.task_plans (person_id);

alter table public.task_plans enable row level security;

-- Start from nothing (002), then grant exactly what the policies use. Nothing for anon.
revoke all on public.task_plans from public, anon, authenticated;
grant select, insert, update, delete on public.task_plans to authenticated;
grant all on public.task_plans to service_role;

-- ---------------------------------------------------------------- 2. policies
-- Own rows only. Insert and update also need the right to plan the task: its assignee, or the
-- owner on a personal task. The tasks subquery runs under tasks' own RLS.
drop policy if exists task_plans_select on public.task_plans;
drop policy if exists task_plans_insert on public.task_plans;
drop policy if exists task_plans_update on public.task_plans;
drop policy if exists task_plans_delete on public.task_plans;
create policy task_plans_select on public.task_plans for select to authenticated
  using (person_id = public.hq_me());
create policy task_plans_insert on public.task_plans for insert to authenticated
  with check (person_id = public.hq_me()
              and exists (select 1 from public.tasks t
                          where t.id = task_id
                            and (t.assignee_id = public.hq_me()
                                 or (t.project_id is null and public.hq_is_owner()))));
create policy task_plans_update on public.task_plans for update to authenticated
  using (person_id = public.hq_me())
  with check (person_id = public.hq_me()
              and exists (select 1 from public.tasks t
                          where t.id = task_id
                            and (t.assignee_id = public.hq_me()
                                 or (t.project_id is null and public.hq_is_owner()))));
create policy task_plans_delete on public.task_plans for delete to authenticated
  using (person_id = public.hq_me());

-- ---------------------------------------------------------------- 3. move existing plans
-- A plan was the assignee's; on a task with no assignee it was the owner's.
insert into public.task_plans (task_id, person_id, do_on)
select t.id,
       coalesce(t.assignee_id,
                (select p.id from public.people p where p.is_owner order by p.created_at, p.id limit 1)),
       t.do_on
from public.tasks t
where t.do_on is not null
on conflict do nothing;

-- ---------------------------------------------------------------- 4. scrub the activity log
update public.activity_log
   set before = before - 'do_on',
       after  = after - 'do_on'
 where table_name = 'tasks'
   and (before ? 'do_on' or after ? 'do_on');

-- ---------------------------------------------------------------- 5. before insert/update
-- Same as 005 without the do_on step (plans are cleared by hq_plans_clear, step 7).
-- A repeating task always has a series_id and a due date (a missing one becomes today, Tashkent).
-- series_id belongs to the database for API end users (authenticated/anon): an insert never
-- brings its own and an update keeps the stored one, so nobody can join, split or end a series by
-- writing it; only the fill below sets a new one. Privileged roles keep what they send: the
-- hq_repeat_next insert runs as the definer's owner role and copies the series_id on purpose.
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
  return new;
end;
$$;

revoke all on function public.hq_tasks_plan_before() from public, anon, authenticated;

-- ---------------------------------------------------------------- 6. guard: back to 001
-- Non-owner, non-cofounder callers may change only status, notes and position. The assignee's
-- do_on allowance from 005 is gone with the column. CREATE OR REPLACE keeps the existing ACL
-- (execute already revoked in 002).
create or replace function public.hq_tasks_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  v_free constant text[] := array['status', 'notes', 'position', 'updated_at', 'done_at'];
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if public.hq_is_owner() or public.hq_is_cofounder(old.project_id) then
    return new;
  end if;
  if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- 7. clear plans on a move
-- A plan was made for the task as it was assigned. See the SECURITY DEFINER note in the header.
create or replace function public.hq_plans_clear() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.task_plans where task_id = new.id;
  return null;
end;
$$;

revoke all on function public.hq_plans_clear() from public, anon, authenticated;

create or replace trigger tasks_plans_clear
  after update of assignee_id, project_id on public.tasks
  for each row
  when (old.assignee_id is distinct from new.assignee_id or old.project_id is distinct from new.project_id)
  execute function public.hq_plans_clear();

-- ---------------------------------------------------------------- 8. drop the column
alter table public.tasks drop column do_on;

-- ---------------------------------------------------------------- 9. after status -> done
-- Creates the next task of a repeating series (definer: see 005's header). Ticking an occurrence
-- done creates the next one unless another occurrence of the series is still open. The next due
-- date steps from the latest due date in the series (or this task's, if later), so it never lands
-- on a done occurrence's (series_id, due_date). v2 stopped whenever any later occurrence existed,
-- so ticking an open occurrence moved before a done one ended the series silently.
-- Copies title, notes, area, project_id, assignee_id, visibility, money_flag, waiting_flag,
-- created_by, repeat_rule, series_id; status todo; no plan; no comments. The unique index and
-- ON CONFLICT DO NOTHING stay as the race guard. The tasks_repeat_after trigger (005) is unchanged.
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
                            due_date, money_flag, waiting_flag, created_by, repeat_rule, series_id)
  values (new.project_id, new.title, new.notes, new.area, 'todo', new.assignee_id, new.visibility,
          public.hq_next_due(new.repeat_rule, greatest(coalesce(new.due_date, v_today - 1), v_last), v_today),
          new.money_flag, new.waiting_flag, new.created_by, new.repeat_rule, new.series_id)
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function public.hq_repeat_next() from public, anon, authenticated;

-- HQ360 auto-intake (the Inbox): two owner-only tables of proposed changes, and the one function
-- that applies a card. Design: docs/2026-12-09-hq360-auto-intake-design.md (section 4).
-- Tests: supabase/tests/rls.sql (rls_intake_owner_only, rls_intake_unique_open_fingerprint,
-- rls_intake_constraints, rls_intake_accept_new_task, rls_intake_accept_mark_done,
-- rls_intake_accept_set_status, rls_intake_accept_new_project, rls_intake_accept_non_owner,
-- rls_intake_not_logged). No transaction statements here on purpose: the dry run sends this file and
-- the tests as one query, so the TESTS_OK exception rolls the migration back too. Re-runnable.
-- NOT applied live until Azizbek gives the go.
--
-- Rollback (comment only, run by hand if this has to be undone; it drops every card and run):
--   drop function if exists public.hq_intake_accept(uuid, jsonb, boolean);
--   drop table if exists public.intake_proposals, public.intake_runs;
--
-- The tables hold snippets of private chats, so they are Azizbek's alone:
--   * RLS on, and the only policies are select and update for authenticated where hq_is_owner().
--     No insert or delete policy and no insert or delete grant: rows come from service_role (the
--     local connector), which bypasses RLS. Accept and Dismiss are updates made by the app as the
--     owner. Nothing for anon, nothing for PUBLIC.
--   * No activity_log trigger (the log stays about HQ's own data). What Accept writes to tasks and
--     projects is logged like any other write of the owner, because those tables have their triggers.
--
-- hq_intake_accept is deliberately NOT security definer (unlike hq_repeat_next in 005 and
-- hq_plans_clear in 006, which have no other way to reach rows the caller cannot). It runs as the
-- caller, so every existing rule applies to what it writes: the tasks and projects policies, the
-- tasks_guard, the authorship triggers (created_by is the owner) and the done_at and repeat triggers.
-- The owner test inside it is a second lock, not the only one: a cofounder could insert a task into
-- his own project and a friend could update a task of his, so without it they could run Accept on
-- a card id they would never be able to read.

-- ---------------------------------------------------------------- tables

create table if not exists public.intake_runs (
  id          uuid primary key default gen_random_uuid(),
  trigger     text not null check (trigger in ('schedule', 'catchup', 'manual')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  window_from timestamptz not null,
  window_to   timestamptz not null,
  status      text not null default 'running' check (status in ('running', 'ok', 'failed')),
  counts      jsonb not null default '{}',
  held_back   text,
  error       text,
  actor       text not null
);

create table if not exists public.intake_proposals (
  id             uuid primary key default gen_random_uuid(),
  run_id         uuid references public.intake_runs on delete set null,
  kind           text not null check (kind in ('new_task', 'mark_done', 'set_status', 'new_project')),
  status         text not null default 'open' check (status in ('open', 'accepted', 'dismissed', 'expired')),
  fingerprint    text not null,
  summary        text not null,
  reason         text not null,
  confidence     text not null check (confidence in ('high', 'medium')),
  project_guess  boolean not null default false,
  payload        jsonb not null,
  baseline       timestamptz,
  evidence       jsonb not null check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) >= 1),
  first_seen     timestamptz not null default now(),
  last_seen      timestamptz not null default now(),
  decided_at     timestamptz,
  dismiss_reason text check (dismiss_reason in ('not_a_task', 'already_done', 'not_mine', 'later', 'home_alliance')),
  applied_table  text,
  applied_id     uuid
);

-- One open card per finding; a dismissed or accepted one does not block a new card with the same
-- fingerprint (the 30-day suppression of dismissals is the connector's rule, not the database's).
create unique index if not exists intake_proposals_open_fingerprint_uidx
  on public.intake_proposals (fingerprint) where status = 'open';
create index if not exists intake_proposals_status_first_seen_idx
  on public.intake_proposals (status, first_seen);

alter table public.intake_runs      enable row level security;
alter table public.intake_proposals enable row level security;

-- ---------------------------------------------------------------- privileges
-- Start from nothing (002), then grant exactly what the policies use. service_role is revoked too,
-- so the final grants are the ones below whatever default privileges the project has.
revoke all on public.intake_runs, public.intake_proposals from public, anon, authenticated, service_role;
grant select, update on public.intake_runs, public.intake_proposals to authenticated;
grant select, insert, update, delete on public.intake_runs, public.intake_proposals to service_role;

-- ---------------------------------------------------------------- policies
drop policy if exists intake_runs_select on public.intake_runs;
drop policy if exists intake_runs_update on public.intake_runs;
create policy intake_runs_select on public.intake_runs for select to authenticated
  using (public.hq_is_owner());
create policy intake_runs_update on public.intake_runs for update to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());

drop policy if exists intake_proposals_select on public.intake_proposals;
drop policy if exists intake_proposals_update on public.intake_proposals;
create policy intake_proposals_select on public.intake_proposals for select to authenticated
  using (public.hq_is_owner());
create policy intake_proposals_update on public.intake_proposals for update to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());

-- ---------------------------------------------------------------- Accept
-- Applies one open card as one atomic step and returns {"table": "tasks"|"projects", "id": uuid}.
-- Errors (P0001 unless noted): already_decided (the card is not open), not_found (no such card, or
-- its task or project no longer exists), already_done (the target task is done), changed_since (the
-- target task's updated_at differs from the card's baseline and p_confirm_changed is not true),
-- bad_override; 42501 "not allowed" for anyone who is not the owner.
--
-- Only these keys of payload || p_overrides are ever read, by kind:
--   new_task    title, notes, project_id, area, due_date, assignee_id, waiting_flag
--   mark_done   task_id
--   set_status  task_id, status (todo, doing or blocked)
--   new_project name, description, next_step (stage is forced to review)
-- Anything else in the payload is ignored. A p_overrides key outside the list is refused as
-- bad_override. task_id is read from the payload only: it is the task the card's proof and baseline
-- are about, so an override cannot point the card at another task.
-- new_task: the task is created with visibility 'task' (the design's "assigned to him, or
-- unassigned with the waiting flag"). With no assignee_id key it goes to the owner (hq_me()), and
-- when waiting_flag is true it stays unassigned; an assignee_id key, even null, is taken as given.
-- A baseline that is null counts as "changed": a card with nothing to compare cannot show that the
-- task is untouched, so the owner has to confirm. An already-done task is reported as already_done
-- before the baseline is looked at, and confirmation does not change that.
create or replace function public.hq_intake_accept(
  p_id              uuid,
  p_overrides       jsonb   default '{}'::jsonb,
  p_confirm_changed boolean default false
) returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_card     public.intake_proposals%rowtype;
  v_task     public.tasks%rowtype;
  v_over     jsonb := coalesce(p_overrides, '{}'::jsonb);
  v_in       jsonb;
  v_allowed  text[];
  v_bad      text;
  v_flag     boolean;
  v_assignee uuid;
  v_status   text;
  v_table    text;
  v_id       uuid;
begin
  -- Owner first: a non-owner gets the same answer for a card that exists and one that does not.
  if not public.hq_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  -- Lock the card for the rest of the transaction, so two Accepts of one card queue up and the
  -- second one finds it decided.
  select * into v_card from public.intake_proposals where id = p_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if v_card.status <> 'open' then
    raise exception 'already_decided';
  end if;

  if jsonb_typeof(v_over) <> 'object' then
    raise exception 'bad_override' using detail = 'p_overrides must be a JSON object';
  end if;
  v_allowed := case v_card.kind
    when 'new_task'    then array['title', 'notes', 'project_id', 'area', 'due_date', 'assignee_id', 'waiting_flag']
    when 'mark_done'   then array[]::text[]
    when 'set_status'  then array['status']
    when 'new_project' then array['name', 'description', 'next_step']
  end;
  select k into v_bad from jsonb_object_keys(v_over) as k where k <> all (v_allowed) limit 1;
  if found then
    raise exception 'bad_override' using detail = format('key "%s" is not allowed for %s', v_bad, v_card.kind);
  end if;

  v_in := case when jsonb_typeof(v_card.payload) = 'object' then v_card.payload else '{}'::jsonb end || v_over;

  if v_card.kind = 'new_task' then
    if nullif(btrim(v_in ->> 'title'), '') is null then
      raise exception 'bad_override' using detail = 'title must not be empty';
    end if;
    v_flag := coalesce((v_in ->> 'waiting_flag')::boolean, false);
    if v_in ? 'assignee_id' then
      v_assignee := (v_in ->> 'assignee_id')::uuid;
    elsif v_flag then
      v_assignee := null;
    else
      v_assignee := public.hq_me();
    end if;
    begin
      insert into public.tasks (title, notes, project_id, area, due_date, assignee_id, waiting_flag, visibility)
      values (v_in ->> 'title', v_in ->> 'notes', (v_in ->> 'project_id')::uuid,
              coalesce(v_in ->> 'area', 'other'), (v_in ->> 'due_date')::date, v_assignee, v_flag, 'task')
      returning id into v_id;
    exception when foreign_key_violation then
      raise exception 'not_found' using detail = 'the project or the assignee of this card no longer exists';
    end;
    v_table := 'tasks';

  elsif v_card.kind in ('mark_done', 'set_status') then
    if v_card.kind = 'set_status' then
      v_status := v_in ->> 'status';
      if v_status is null or v_status not in ('todo', 'doing', 'blocked') then
        raise exception 'bad_override' using detail = 'status must be todo, doing or blocked';
      end if;
    end if;
    -- Lock the task too, so nothing changes it between the baseline check and the update.
    select * into v_task from public.tasks where id = (v_in ->> 'task_id')::uuid for update;
    if not found then
      raise exception 'not_found';
    end if;
    if v_task.status = 'done' then
      raise exception 'already_done';
    end if;
    if v_task.updated_at is distinct from v_card.baseline and not coalesce(p_confirm_changed, false) then
      raise exception 'changed_since';
    end if;
    update public.tasks
       set status = case v_card.kind when 'mark_done' then 'done' else v_status end
     where id = v_task.id;
    if not found then
      raise exception 'not_found';
    end if;
    v_table := 'tasks';
    v_id := v_task.id;

  elsif v_card.kind = 'new_project' then
    if nullif(btrim(v_in ->> 'name'), '') is null then
      raise exception 'bad_override' using detail = 'name must not be empty';
    end if;
    insert into public.projects (name, stage, description, next_step)
    values (v_in ->> 'name', 'review', v_in ->> 'description', v_in ->> 'next_step')
    returning id into v_id;
    v_table := 'projects';

  else
    raise exception 'unknown card kind %', v_card.kind;
  end if;

  update public.intake_proposals
     set status = 'accepted', decided_at = now(), applied_table = v_table, applied_id = v_id
   where id = v_card.id;
  if not found then
    raise exception 'not_found' using detail = 'the card could not be marked accepted';
  end if;
  return jsonb_build_object('table', v_table, 'id', v_id);
end;
$$;

-- Functions default to EXECUTE for PUBLIC (002). Only signed-in users may call it; service_role
-- (the connector) has no use for it and is not given it.
revoke all on function public.hq_intake_accept(uuid, jsonb, boolean) from public, anon, service_role;
grant execute on function public.hq_intake_accept(uuid, jsonb, boolean) to authenticated;

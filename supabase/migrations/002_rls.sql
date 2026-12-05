-- HQ360 access rules: grants, RLS policies, the people_basic view and hq_my_task_projects().
-- Follows spec §4 (docs/2026-12-06-hq-360-design.md). The browser talks to Postgres directly with
-- the anon key + user JWT, so these grants and policies are the security boundary.
-- Re-runnable: policies are dropped and recreated, functions/views use CREATE OR REPLACE.
-- Tests: supabase/tests/rls.sql, run with node tools/test-rls.mjs.

begin;

-- ---------------------------------------------------------------- policy helpers

-- True if the caller may create projects (owner, or a person flagged can_create_projects).
create or replace function public.hq_can_create_projects() returns boolean
language sql stable security definer set search_path = public as $$
  select public.hq_is_owner()
      or exists (select 1 from public.people p
                 where p.id = public.hq_me() and p.can_create_projects)
$$;

-- True if task p_task is assigned to the caller and currently (before the update) sits in
-- project p_project. Used by the tasks UPDATE policy so an assignee cannot move a task to
-- another project. Only answers about the caller's own tasks.
create or replace function public.hq_is_my_task_in(p_task uuid, p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.tasks t
    where t.id = p_task
      and t.project_id is not distinct from p_project
      and t.assignee_id = public.hq_me())
$$;

-- Projects of tasks assigned to me. Task-only friends get project names this way and nothing else.
create or replace function public.hq_my_task_projects() returns table (id uuid, name text)
language sql stable security definer set search_path = public as $$
  select distinct p.id, p.name
  from public.tasks t
  join public.projects p on p.id = t.project_id
  where t.assignee_id = public.hq_me()
$$;

-- ---------------------------------------------------------------- function privileges
-- Functions default to EXECUTE for PUBLIC. Helpers: authenticated + service_role only.
-- Trigger functions: nobody calls them directly (triggers fire without an EXECUTE check).

revoke all on function public.hq_me()                         from public, anon;
revoke all on function public.hq_is_owner()                   from public, anon;
revoke all on function public.hq_is_cofounder(uuid)           from public, anon;
revoke all on function public.hq_can_see_board(uuid)          from public, anon;
revoke all on function public.hq_can_create_projects()        from public, anon;
revoke all on function public.hq_is_my_task_in(uuid, uuid)    from public, anon;
revoke all on function public.hq_my_task_projects()           from public, anon;

grant execute on function public.hq_me()                      to authenticated, service_role;
grant execute on function public.hq_is_owner()                to authenticated, service_role;
grant execute on function public.hq_is_cofounder(uuid)        to authenticated, service_role;
grant execute on function public.hq_can_see_board(uuid)       to authenticated, service_role;
grant execute on function public.hq_can_create_projects()     to authenticated, service_role;
grant execute on function public.hq_is_my_task_in(uuid, uuid) to authenticated, service_role;
grant execute on function public.hq_my_task_projects()        to authenticated, service_role;

revoke all on function public.hq_set_updated_at()        from public, anon, authenticated;
revoke all on function public.hq_set_done_at()           from public, anon, authenticated;
revoke all on function public.hq_add_creator_cofounder() from public, anon, authenticated;
revoke all on function public.hq_tasks_guard()           from public, anon, authenticated;
revoke all on function public.hq_log_activity()          from public, anon, authenticated;

-- ---------------------------------------------------------------- table privileges
-- Start from nothing: Supabase's defaults gave anon/authenticated TRUNCATE (which ignores RLS),
-- REFERENCES and TRIGGER. Then grant exactly what each table's policies use.

revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

grant select, insert, update, delete on public.people        to authenticated;
grant select, insert, update, delete on public.projects      to authenticated;
grant select, insert, delete         on public.project_members to authenticated;
grant select, insert, update, delete on public.tasks         to authenticated;
grant select, insert, delete         on public.task_comments to authenticated;
grant select, insert, update, delete on public.money_entries to authenticated;
grant select, insert, update, delete on public.goals         to authenticated;
grant select                         on public.usd_rates     to authenticated;
grant select                         on public.activity_log  to authenticated;

-- service_role (the MCP connector, edge functions) bypasses RLS; it needs plain DML.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Future tables created by postgres in public get nothing for anon/authenticated by default;
-- each migration grants explicitly. (Function EXECUTE for PUBLIC is a global default that a
-- per-schema rule cannot remove, so new functions must still revoke it themselves.)
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

-- ---------------------------------------------------------------- policies

-- people: own row, or all rows for the owner. Writes are owner only.
drop policy if exists people_select on public.people;
drop policy if exists people_insert on public.people;
drop policy if exists people_update on public.people;
drop policy if exists people_delete on public.people;
create policy people_select on public.people for select to authenticated
  using (id = public.hq_me() or public.hq_is_owner());
create policy people_insert on public.people for insert to authenticated
  with check (public.hq_is_owner());
create policy people_update on public.people for update to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());
create policy people_delete on public.people for delete to authenticated
  using (public.hq_is_owner());

-- projects
-- Constraint for clients: a non-owner creator cannot use INSERT ... RETURNING (supabase-js
-- .insert().select()). Postgres checks the SELECT policy on the new row before the AFTER
-- trigger adds the creator as cofounder, so the RETURNING check fails. The front end inserts
-- with a client-generated uuid and no RETURNING, then selects the row (controller ruling).
drop policy if exists projects_select on public.projects;
drop policy if exists projects_insert on public.projects;
drop policy if exists projects_update on public.projects;
drop policy if exists projects_delete on public.projects;
create policy projects_select on public.projects for select to authenticated
  using (public.hq_can_see_board(id));
create policy projects_insert on public.projects for insert to authenticated
  with check (public.hq_can_create_projects());
create policy projects_update on public.projects for update to authenticated
  using (public.hq_is_owner() or public.hq_is_cofounder(id))
  with check (public.hq_is_owner() or public.hq_is_cofounder(id));
create policy projects_delete on public.projects for delete to authenticated
  using (public.hq_is_owner() or public.hq_is_cofounder(id));

-- project_members: visible with the board. The owner manages any membership; a cofounder adds
-- and removes plain members of their project (cofounders are set by the owner, spec §4).
drop policy if exists project_members_select on public.project_members;
drop policy if exists project_members_insert on public.project_members;
drop policy if exists project_members_delete on public.project_members;
create policy project_members_select on public.project_members for select to authenticated
  using (public.hq_can_see_board(project_id));
create policy project_members_insert on public.project_members for insert to authenticated
  with check (public.hq_is_owner()
              or (role = 'member' and public.hq_is_cofounder(project_id)));
create policy project_members_delete on public.project_members for delete to authenticated
  using (public.hq_is_owner()
         or (role = 'member' and public.hq_is_cofounder(project_id)));

-- tasks. project_id null = personal = owner only. Column limits for assignees: tasks_guard.
-- UPDATE WITH CHECK validates the NEW project_id: a cofounder may only land a task in a project
-- they cofound; an assignee's branch only holds while the task stays in its current project.
drop policy if exists tasks_select on public.tasks;
drop policy if exists tasks_insert on public.tasks;
drop policy if exists tasks_update on public.tasks;
drop policy if exists tasks_delete on public.tasks;
create policy tasks_select on public.tasks for select to authenticated
  using (public.hq_is_owner()
         or (project_id is not null
             and (assignee_id = public.hq_me() or public.hq_can_see_board(project_id))));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (public.hq_is_owner()
              or (project_id is not null and public.hq_is_cofounder(project_id)));
create policy tasks_update on public.tasks for update to authenticated
  using (public.hq_is_owner()
         or (project_id is not null
             and (public.hq_is_cofounder(project_id) or assignee_id = public.hq_me())))
  with check (public.hq_is_owner()
              or (project_id is not null
                  and (public.hq_is_cofounder(project_id)
                       or (assignee_id = public.hq_me() and public.hq_is_my_task_in(id, project_id)))));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.hq_is_owner()
         or (project_id is not null and public.hq_is_cofounder(project_id)));

-- task_comments: on tasks the caller can see (the subquery runs under tasks' own RLS).
drop policy if exists task_comments_select on public.task_comments;
drop policy if exists task_comments_insert on public.task_comments;
drop policy if exists task_comments_delete on public.task_comments;
create policy task_comments_select on public.task_comments for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));
-- Insert: friends only on their own tasks (spec §4); owner and cofounders on any task of their
-- projects. Updated in place to match 003_authorship.sql, which applied this change live.
create policy task_comments_insert on public.task_comments for insert to authenticated
  with check (author_id = public.hq_me()
              and exists (select 1 from public.tasks t
                          where t.id = task_id
                            and (public.hq_is_owner()
                                 or public.hq_is_cofounder(t.project_id)
                                 or t.assignee_id = public.hq_me())));
create policy task_comments_delete on public.task_comments for delete to authenticated
  using (author_id = public.hq_me());

-- money_entries: owner, or cofounder of the entry's project. Friends have no path at all.
drop policy if exists money_entries_all on public.money_entries;
create policy money_entries_all on public.money_entries for all to authenticated
  using (public.hq_is_owner()
         or (project_id is not null and public.hq_is_cofounder(project_id)))
  with check (public.hq_is_owner()
              or (project_id is not null and public.hq_is_cofounder(project_id)));

-- goals: owner only.
drop policy if exists goals_all on public.goals;
create policy goals_all on public.goals for all to authenticated
  using (public.hq_is_owner()) with check (public.hq_is_owner());

-- activity_log: owner reads (it holds full money rows). No write policy: the logging trigger
-- is security definer.
drop policy if exists activity_log_select on public.activity_log;
create policy activity_log_select on public.activity_log for select to authenticated
  using (public.hq_is_owner());

-- usd_rates: readable by any signed-in person who is in HQ. Written by service_role.
drop policy if exists usd_rates_select on public.usd_rates;
create policy usd_rates_select on public.usd_rates for select to authenticated
  using (public.hq_me() is not null);

-- ---------------------------------------------------------------- people_basic
-- Names and language of everyone in HQ, for assignee pickers and names on tasks. Owned by
-- postgres and not security_invoker, so it reads people past RLS; it never exposes telegram
-- columns, and returns nothing to a caller who is not an active person in HQ.
create or replace view public.people_basic as
  select p.id, p.name, p.language
  from public.people p
  where public.hq_me() is not null;

alter view public.people_basic owner to postgres;
revoke all on public.people_basic from public, anon, authenticated;
grant select on public.people_basic to authenticated, service_role;

commit;

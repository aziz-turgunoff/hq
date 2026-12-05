-- HQ360: authorship is set by the database, and friends comment only on their own tasks.
-- Re-runnable. Tests: supabase/tests/rls.sql (rls_authorship, rls_friend_comments_own_task_only).

begin;

-- ---------------------------------------------------------------- created_by
-- For signed-in API users (authenticated/anon), created_by is the caller on insert and never
-- changes on update, so nobody can claim or rewrite authorship. Privileged roles (service_role
-- for the MCP connector, postgres for imports) set it freely.
-- Not security definer, so current_user is the caller's role.
create or replace function public.hq_set_created_by() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.created_by := public.hq_me();
  else
    new.created_by := old.created_by;
  end if;
  return new;
end;
$$;

revoke all on function public.hq_set_created_by() from public, anon, authenticated;

create or replace trigger projects_authorship
  before insert or update on public.projects
  for each row execute function public.hq_set_created_by();

create or replace trigger tasks_authorship
  before insert or update on public.tasks
  for each row execute function public.hq_set_created_by();

create or replace trigger money_entries_authorship
  before insert or update on public.money_entries
  for each row execute function public.hq_set_created_by();

-- task_comments.author_id needs no trigger: the insert policy requires author_id = hq_me(),
-- and there is no UPDATE grant on task_comments.

-- ---------------------------------------------------------------- task_comments insert
-- Spec §4: friends comment only on their own tasks. Owner and cofounders comment on any task of
-- their projects. (Same text as 002_rls.sql, which was updated to match.)
drop policy if exists task_comments_insert on public.task_comments;
create policy task_comments_insert on public.task_comments for insert to authenticated
  with check (author_id = public.hq_me()
              and exists (select 1 from public.tasks t
                          where t.id = task_id
                            and (public.hq_is_owner()
                                 or public.hq_is_cofounder(t.project_id)
                                 or t.assignee_id = public.hq_me())));

commit;

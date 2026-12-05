-- HQ360 schema: tables, helper functions, triggers.
-- Re-runnable: tables/indexes use IF NOT EXISTS, functions and triggers use CREATE OR REPLACE.
-- Grants and RLS policies live in 002_rls.sql. RLS is enabled here on every table, so until
-- 002 runs only privileged roles (postgres, service_role) can read or write.

begin;

-- ---------------------------------------------------------------- tables

create table if not exists public.people (
  id                  uuid primary key default gen_random_uuid(),
  auth_user_id        uuid unique null references auth.users on delete set null,
  name                text not null,
  telegram_username   text unique not null
                      check (telegram_username <> ''
                             and telegram_username = lower(telegram_username)
                             and left(telegram_username, 1) <> '@'),
  telegram_user_id    bigint unique null,
  language            text not null default 'ru' check (language in ('ru', 'en')),
  is_owner            boolean not null default false,
  can_create_projects boolean not null default false,
  active              boolean not null default true,
  created_at          timestamptz not null default now()
);

create table if not exists public.projects (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  stage           text not null default 'review'
                  check (stage in ('review', 'idea', 'building', 'pilot', 'paying', 'scaling', 'paused', 'done')),
  description     text,
  next_step       text,
  position        double precision not null default 0,
  brain_entity_id text,
  created_by      uuid references public.people,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id uuid references public.projects on delete cascade,
  person_id  uuid references public.people on delete cascade,
  role       text not null check (role in ('cofounder', 'member')),
  primary key (project_id, person_id)
);

create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid null references public.projects on delete cascade,
  title        text not null,
  notes        text,
  area         text not null default 'other'
               check (area in ('tech', 'marketing', 'sales', 'design', 'ops', 'other')),
  status       text not null default 'todo'
               check (status in ('todo', 'doing', 'blocked', 'done')),
  assignee_id  uuid null references public.people on delete set null,
  visibility   text not null default 'task' check (visibility in ('board', 'task')),
  due_date     date,
  money_flag   boolean not null default false,
  waiting_flag boolean not null default false,
  position     double precision not null default 0,
  created_by   uuid references public.people,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  done_at      timestamptz
);

create table if not exists public.task_comments (
  id         uuid primary key default gen_random_uuid(),
  task_id    uuid not null references public.tasks on delete cascade,
  author_id  uuid references public.people,
  body       text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.money_entries (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid null references public.projects on delete cascade,
  kind       text not null check (kind in ('spend', 'income')),
  amount     numeric(18,2) not null check (amount > 0),
  currency   text not null check (currency in ('UZS', 'USD')),
  category   text,
  entry_date date not null,
  usd_rate   numeric(14,4) null,
  paid_by    uuid references public.people,
  note       text,
  created_by uuid references public.people,
  created_at timestamptz not null default now()
);

create table if not exists public.goals (
  month    date primary key check (month = date_trunc('month', month)::date),
  text     text not null,
  amount   numeric(18,2),
  currency text check (currency in ('UZS', 'USD'))
);

create table if not exists public.usd_rates (
  rate_date  date primary key,
  rate       numeric(14,4) not null,
  fetched_at timestamptz not null default now()
);

create table if not exists public.activity_log (
  id         bigserial primary key,
  actor      text not null,
  table_name text,
  row_id     uuid,
  action     text not null check (action in ('insert', 'update', 'delete')),
  before     jsonb,
  after      jsonb,
  at         timestamptz not null default now()
);

-- Indexes for foreign keys used by RLS checks and screens.
create index if not exists tasks_project_id_idx          on public.tasks (project_id);
create index if not exists tasks_assignee_id_idx         on public.tasks (assignee_id);
create index if not exists project_members_person_id_idx on public.project_members (person_id);
create index if not exists task_comments_task_id_idx     on public.task_comments (task_id);
create index if not exists money_entries_project_id_idx  on public.money_entries (project_id);
create index if not exists activity_log_row_idx          on public.activity_log (table_name, row_id);

alter table public.people          enable row level security;
alter table public.projects        enable row level security;
alter table public.project_members enable row level security;
alter table public.tasks           enable row level security;
alter table public.task_comments   enable row level security;
alter table public.money_entries   enable row level security;
alter table public.goals           enable row level security;
alter table public.usd_rates       enable row level security;
alter table public.activity_log    enable row level security;

-- ---------------------------------------------------------------- helper functions
-- All return null/false when there is no signed-in user (auth.uid() is null).

create or replace function public.hq_me() returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.people p
  where p.auth_user_id = auth.uid() and p.active
  limit 1
$$;

create or replace function public.hq_is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p.is_owner from public.people p where p.auth_user_id = auth.uid() and p.active limit 1),
    false)
$$;

create or replace function public.hq_is_cofounder(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.project_members m
    where m.project_id = p and m.person_id = public.hq_me() and m.role = 'cofounder')
$$;

create or replace function public.hq_can_see_board(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.hq_is_owner()
      or exists (select 1 from public.project_members m
                 where m.project_id = p and m.person_id = public.hq_me())
      or exists (select 1 from public.tasks t
                 where t.project_id = p and t.assignee_id = public.hq_me() and t.visibility = 'board')
$$;

-- ---------------------------------------------------------------- trigger functions

create or replace function public.hq_set_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- done_at is set when status becomes 'done' and cleared when it leaves 'done'.
-- On update the trigger owns done_at entirely (a client-supplied value is ignored), which is
-- why tasks_guard can exempt the column.
create or replace function public.hq_set_done_at() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'done' then
    if tg_op = 'INSERT' then
      new.done_at := coalesce(new.done_at, now());
    elsif old.status = 'done' then
      new.done_at := old.done_at;
    else
      new.done_at := now();
    end if;
  else
    new.done_at := null;
  end if;
  return new;
end;
$$;

-- A project created by a signed-in non-owner is shared with its creator as cofounder.
create or replace function public.hq_add_creator_cofounder() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := public.hq_me();
begin
  if v_me is not null and not public.hq_is_owner() then
    insert into public.project_members (project_id, person_id, role)
    values (new.id, v_me, 'cofounder')
    on conflict (project_id, person_id) do nothing;
  end if;
  return null;
end;
$$;

-- Non-owner, non-cofounder callers may change only status, notes and position.
-- Applies to API end users (roles authenticated/anon). Privileged roles (service_role used by the
-- MCP connector, postgres) are not end users and are not limited here.
-- Not security definer, so current_user is the caller's role.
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

-- Activity log. The x-hq-actor header is trusted only for service_role requests (ruling R1);
-- otherwise actor is the caller's people.id, else 'system'.
-- insert: after = full row. update: before/after hold only the changed columns (skipped if
-- nothing but updated_at changed). delete: before = full row, so the row can be restored.
create or replace function public.hq_log_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_claims  text := nullif(current_setting('request.jwt.claims', true), '');
  v_headers text := nullif(current_setting('request.headers', true), '');
  v_actor   text;
  v_old     jsonb;
  v_new     jsonb;
  v_before  jsonb;
  v_after   jsonb;
  v_key     text;
begin
  if v_claims is not null and v_headers is not null
     and (v_claims::json ->> 'role') = 'service_role' then
    v_actor := nullif(btrim(v_headers::json ->> 'x-hq-actor'), '');
  end if;
  v_actor := coalesce(v_actor, public.hq_me()::text, 'system');

  if tg_op = 'INSERT' then
    v_after := to_jsonb(new);
  elsif tg_op = 'DELETE' then
    v_before := to_jsonb(old);
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    v_before := '{}'::jsonb;
    v_after := '{}'::jsonb;
    for v_key in select jsonb_object_keys(v_new) loop
      if v_key <> 'updated_at' and (v_new -> v_key) is distinct from (v_old -> v_key) then
        v_before := v_before || jsonb_build_object(v_key, v_old -> v_key);
        v_after := v_after || jsonb_build_object(v_key, v_new -> v_key);
      end if;
    end loop;
    if v_after = '{}'::jsonb then
      return null;
    end if;
  end if;

  insert into public.activity_log (actor, table_name, row_id, action, before, after)
  values (
    v_actor,
    tg_table_name,
    (coalesce(v_new, v_after, v_old, v_before) ->> 'id')::uuid,
    lower(tg_op),
    v_before,
    v_after);
  return null;
end;
$$;

-- ---------------------------------------------------------------- triggers

create or replace trigger projects_updated_at
  before update on public.projects
  for each row execute function public.hq_set_updated_at();

create or replace trigger tasks_updated_at
  before update on public.tasks
  for each row execute function public.hq_set_updated_at();

create or replace trigger tasks_done_at
  before insert or update on public.tasks
  for each row execute function public.hq_set_done_at();

create or replace trigger projects_add_creator_cofounder
  after insert on public.projects
  for each row execute function public.hq_add_creator_cofounder();

create or replace trigger tasks_guard
  before update on public.tasks
  for each row execute function public.hq_tasks_guard();

create or replace trigger projects_log_activity
  after insert or update or delete on public.projects
  for each row execute function public.hq_log_activity();

create or replace trigger tasks_log_activity
  after insert or update or delete on public.tasks
  for each row execute function public.hq_log_activity();

create or replace trigger money_entries_log_activity
  after insert or update or delete on public.money_entries
  for each row execute function public.hq_log_activity();

create or replace trigger project_members_log_activity
  after insert or update or delete on public.project_members
  for each row execute function public.hq_log_activity();

create or replace trigger people_log_activity
  after insert or update or delete on public.people
  for each row execute function public.hq_log_activity();

commit;

-- Local-only stand-in for the parts of Supabase the migrations and rls.sql rely on.
-- Applied by tools/local-db.mjs to a plain postgres:16 container; never applied to the live project.
-- Keep it minimal: add something here only when a local run fails for lack of it.

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'service_role') then
    create role service_role nologin;
  end if;
end $$;

-- As on Supabase, service_role bypasses RLS (the suite expects the MCP connector to).
alter role service_role bypassrls;

create schema if not exists auth;

create table if not exists auth.users (
  id    uuid primary key,
  aud   text,
  role  text,
  email text
);

-- Same contract as Supabase: the signed-in user id from the JWT claims, null when unset.
create or replace function auth.uid() returns uuid
language sql stable
as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

grant usage on schema public to anon, authenticated, service_role;

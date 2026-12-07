-- HQ360: every signed-in person can save their own language.
-- people_update is owner-only (002_rls.sql), so a friend's direct update is filtered to 0 rows
-- with no error and the choice never saved. This function writes only the caller's own row, and
-- only the language column. Re-runnable. Tests: supabase/tests/rls.sql (rls_set_my_language).
-- NOT applied live until Azizbek gives the go; the web app falls back to a direct update
-- while the function is missing.

begin;

create or replace function public.hq_set_my_language(lang text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n integer;
begin
  if lang is null or lang not in ('ru', 'en') then
    raise exception 'hq_set_my_language: language must be ru or en' using errcode = '22023';
  end if;
  update public.people set language = lang where id = public.hq_me();
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'hq_set_my_language: no active person for this user' using errcode = 'P0002';
  end if;
  return n;
end;
$$;

revoke execute on function public.hq_set_my_language(text) from public, anon;
grant execute on function public.hq_set_my_language(text) to authenticated;

commit;

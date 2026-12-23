-- HQ360 money: a stable outside id for money entries, so an agent that saves a payment from a bank mail
-- (Aziz SI, docs: dean-ai second-brain-merge GAP-MAP "Card payments from bank emails") can retry safely:
-- the same outside id again returns the first entry instead of adding a second one.
-- Re-runnable: ADD COLUMN IF NOT EXISTS, the constraint is dropped and recreated, CREATE ... IF NOT EXISTS
-- for the index, CREATE OR REPLACE for the trigger. No transaction statements here on purpose (see 007, 009
-- and 011): the dry run sends this file and the tests as one query.
-- Tests: supabase/tests/rls.sql (money_external_id_*).
-- NOT applied live until Azizbek gives the go.
--
-- Rollback (comment only, run by hand; the first line deletes every stored outside id, so only run it
-- when no entry has one, or when losing them is fine):
--   drop trigger if exists money_entries_external_id_frozen on public.money_entries;
--   drop function if exists public.hq_money_external_id_frozen();
--   drop index if exists public.money_entries_creator_external_id_uq;
--   alter table public.money_entries drop constraint if exists money_entries_external_id_chk;
--   alter table public.money_entries drop column if exists external_id;
--
-- Decisions
--   * Unique PER CREATOR, not global: (created_by, external_id). A global index would let anybody who may
--     write money probe whether somebody else already uses an id (the "duplicate" error is an oracle) or
--     block another person's id; and two sources of two people can legitimately produce the same id. The
--     owner's agent writes with created_by = the owner, so for him it is the same as global.
--   * A check says an entry with an outside id must have a creator, because a NULL created_by is never
--     equal to another NULL, and the unique index would silently stop protecting it.
--   * The id is text, 1 to 200 characters, no leading or trailing spaces. The caller makes it opaque
--     (for example a hash of card, time, amount, shop, balance); it is stored as is, and it is also copied
--     into activity_log with the rest of the row, which only the owner can read.
--   * Frozen after insert (trigger): an edit of an entry in the web app must not move or clear its id.
--   * No RLS change. money_entries_all already lets only the owner, or a cofounder of the entry's project,
--     see or write a row; an entry without a project (project_id is null) is the owner's alone, so
--     Islam, Uba and every other person never see these entries, and hq_morning_board() carries no money.

-- ---------------------------------------------------------------- column, check, index
alter table public.money_entries add column if not exists external_id text null;

alter table public.money_entries drop constraint if exists money_entries_external_id_chk;
alter table public.money_entries add constraint money_entries_external_id_chk
  check (external_id is null
         or (created_by is not null
             and external_id = btrim(external_id)
             and length(external_id) between 1 and 200));

create unique index if not exists money_entries_creator_external_id_uq
  on public.money_entries (created_by, external_id)
  where external_id is not null;

-- ---------------------------------------------------------------- frozen after insert
create or replace function public.hq_money_external_id_frozen() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.external_id is distinct from old.external_id then
    raise exception 'external_id cannot be changed after the entry was added' using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function public.hq_money_external_id_frozen() from public, anon, authenticated;

create or replace trigger money_entries_external_id_frozen
  before update on public.money_entries
  for each row execute function public.hq_money_external_id_frozen();

-- HQ360 agent questions: a question an agent (Aziz SI, or a Claude session) asks the owner. The owner
-- answers it in the HQ Inbox or in Telegram; an answer in one place closes the other. Contract for the
-- agent side: docs/telegram-questions-contract.md.
-- (008 is taken by the parked branch feature/person-alt-telegram, so this is 010.)
-- Re-runnable: IF NOT EXISTS for the table, CREATE OR REPLACE for functions and triggers, policies are
-- dropped and recreated. No transaction statements here on purpose (see 007 and 009): the dry run sends
-- this file and the tests as one query, so the TESTS_OK exception rolls the migration back too.
-- Tests: supabase/tests/rls.sql (questions_*).
-- NOT applied live until Azizbek gives the go.
--
-- Rollback (comment only, run by hand if this has to be undone; it drops every question):
--   drop function if exists public.hq_question_cancel(uuid), public.hq_question_ack(uuid),
--     public.hq_question_mark_nudged(uuid), public.hq_questions_due_nudge(), public.hq_expire_questions(),
--     public.hq_answer_question(uuid, text, text, text), public.hq_question_caller();
--   drop table if exists public.agent_questions;
--   drop function if exists public.hq_agent_questions_validate();
--
-- Who may do what (the browser talks to Postgres with the user's JWT, so this is the security boundary):
--   * The table is Azizbek's alone: RLS on, one policy, select for authenticated where hq_is_owner().
--     Friends and cofounders see zero rows. authenticated has SELECT and nothing else: no insert, update
--     or delete, not even for the owner. Every change a signed-in user makes goes through
--     hq_answer_question (and hq_expire_questions), which are security definer and re-check the caller.
--   * service_role (the local connector, i.e. the agent) has select, insert, update, no delete. It
--     creates a question with a plain INSERT; the validation trigger below enforces the option rules.
--   * Nothing for anon, nothing for PUBLIC.
--   * No activity_log trigger: question and answer text is private, and the log stays about HQ's own data.
--
-- How a function knows who is calling. They are security definer (they must write a table authenticated
-- cannot write), so current_user is the owner of the function inside them. The setting 'role' is not
-- touched by that: it still holds the role PostgREST switched to (authenticated or service_role), and a
-- client cannot change it. hq_question_caller() turns it into 'owner', 'service' or null. EXECUTE grants
-- are the first lock; this check is the second one (a friend has no EXECUTE on the owner-only functions
-- at all, and on hq_answer_question and hq_expire_questions is refused inside).

-- ---------------------------------------------------------------- table
create table if not exists public.agent_questions (
  id                  uuid primary key default gen_random_uuid(),
  agent               text not null check (char_length(agent) between 1 and 40),   -- 'Aziz SI', 'Claude (HQ repo)'
  kind                text not null check (kind in ('choice', 'confirm')),
  question            text not null check (char_length(question) between 1 and 400),
  context             text null check (char_length(context) <= 600),
  -- [{"id": "a", "label": "Yes", "detail": "optional"}, ...], 2 to 6 items; the detail of every item
  -- is checked in hq_agent_questions_validate (a CHECK cannot loop with a readable error).
  options             jsonb not null check (
                        case when jsonb_typeof(options) = 'array'
                             then jsonb_array_length(options) between 2 and 6
                             else false end),
  recommended         text null,                       -- one of the option ids
  allow_text          boolean not null default false,  -- a free-text answer is accepted
  status              text not null default 'waiting' check (status in ('waiting', 'answered', 'expired', 'cancelled')),
  asked_at            timestamptz not null default now(),
  nudge_at            timestamptz not null default now() + interval '24 hours',
  nudged_at           timestamptz null,
  expires_at          timestamptz not null default now() + interval '48 hours',
  answer_option       text null,                       -- an option id
  answer_text         text null check (char_length(answer_text) between 1 and 1000),
  answered_via        text null check (answered_via in ('hq', 'telegram')),
  answered_at         timestamptz null,
  agent_ack_at        timestamptz null,                -- the agent confirms it has read the answer
  telegram_chat_id    bigint null,                     -- set by the agent after it posted the question
  telegram_message_id bigint null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint agent_questions_nudge_before_expiry check (nudge_at <= expires_at),
  constraint agent_questions_telegram_both_or_neither check ((telegram_chat_id is null) = (telegram_message_id is null)),
  -- An answered question says who answered, where and when, and what; every other status has no answer.
  constraint agent_questions_status_consistency check (
    (status = 'answered'
       and answered_at is not null and answered_via is not null
       and (answer_option is not null or answer_text is not null))
    or
    (status <> 'answered'
       and answered_at is null and answered_via is null and answer_option is null and answer_text is null)),
  constraint agent_questions_ack_needs_answer check (agent_ack_at is null or status = 'answered')
);

-- The agent polls these two ("answered and not yet acknowledged", "waiting by expiry").
create index if not exists agent_questions_status_idx on public.agent_questions (status, expires_at);

alter table public.agent_questions enable row level security;

-- ---------------------------------------------------------------- privileges
-- Start from nothing (002), then grant exactly what is used. service_role is revoked too, so the final
-- grants are the ones below whatever default privileges the project has.
revoke all on public.agent_questions from public, anon, authenticated, service_role;
grant select on public.agent_questions to authenticated;
grant select, insert, update on public.agent_questions to service_role;

-- ---------------------------------------------------------------- policy
drop policy if exists agent_questions_select on public.agent_questions;
create policy agent_questions_select on public.agent_questions for select to authenticated
  using (public.hq_is_owner());

-- ---------------------------------------------------------------- triggers
-- Option rules, blank text, and what may change after the question was asked. All errors are check
-- violations (23514) except the two "frozen" ones (55000), with a message that says what to fix.
-- Runs for every writer, the definer functions below included.
create or replace function public.hq_agent_questions_validate() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_opt jsonb;
  v_key text;
  v_id  text;
  v_ids text[] := '{}';
begin
  if tg_op = 'UPDATE' then
    -- What was asked stays what was asked: an answer must always be about the question the owner saw.
    -- To change the wording, cancel the question and ask a new one.
    if (new.id, new.agent, new.kind, new.question, new.context, new.options, new.recommended, new.allow_text, new.asked_at)
       is distinct from
       (old.id, old.agent, old.kind, old.question, old.context, old.options, old.recommended, old.allow_text, old.asked_at) then
      raise exception 'the content of a question cannot be changed after it was asked; cancel it and ask a new one'
        using errcode = '55000';
    end if;
    -- A decided question (answered, expired, cancelled) never reopens and its answer never changes.
    if old.status <> 'waiting'
       and (new.status, new.answer_option, new.answer_text, new.answered_via, new.answered_at)
           is distinct from
           (old.status, old.answer_option, old.answer_text, old.answered_via, old.answered_at) then
      raise exception 'a question that is % cannot change its status or answer', old.status using errcode = '55000';
    end if;
  end if;

  if btrim(new.agent) = '' then
    raise exception 'agent must not be blank' using errcode = '23514';
  end if;
  if btrim(new.question) = '' then
    raise exception 'question must not be blank' using errcode = '23514';
  end if;

  if jsonb_typeof(new.options) is distinct from 'array' or jsonb_array_length(new.options) not between 2 and 6 then
    raise exception 'options must be a JSON array of 2 to 6 items' using errcode = '23514';
  end if;
  if new.kind = 'confirm' and jsonb_array_length(new.options) <> 2 then
    raise exception 'a confirm question needs exactly 2 options (got %)', jsonb_array_length(new.options)
      using errcode = '23514';
  end if;
  for v_opt in select value from jsonb_array_elements(new.options) loop
    if jsonb_typeof(v_opt) is distinct from 'object' then
      raise exception 'every option must be an object with id and label' using errcode = '23514';
    end if;
    for v_key in select jsonb_object_keys(v_opt) loop
      if v_key not in ('id', 'label', 'detail') then
        raise exception 'option has an unknown key "%" (allowed: id, label, detail)', v_key using errcode = '23514';
      end if;
    end loop;
    if jsonb_typeof(v_opt -> 'id') is distinct from 'string' or btrim(v_opt ->> 'id') = '' then
      raise exception 'every option needs a non-empty text id' using errcode = '23514';
    end if;
    v_id := v_opt ->> 'id';
    if v_id <> btrim(v_id) or char_length(v_id) > 40 then
      raise exception 'option id "%" must have no leading or trailing spaces and be at most 40 characters', v_id
        using errcode = '23514';
    end if;
    if v_id = any (v_ids) then
      raise exception 'option ids must be unique ("%" appears twice)', v_id using errcode = '23514';
    end if;
    v_ids := v_ids || v_id;
    if jsonb_typeof(v_opt -> 'label') is distinct from 'string' or btrim(v_opt ->> 'label') = ''
       or char_length(v_opt ->> 'label') > 80 then
      raise exception 'option "%" needs a label of 1 to 80 characters', v_id using errcode = '23514';
    end if;
    if v_opt ? 'detail' and jsonb_typeof(v_opt -> 'detail') <> 'null'
       and (jsonb_typeof(v_opt -> 'detail') <> 'string' or char_length(v_opt ->> 'detail') > 300) then
      raise exception 'option "%" detail must be text of at most 300 characters', v_id using errcode = '23514';
    end if;
  end loop;

  if new.recommended is not null and new.recommended <> all (v_ids) then
    raise exception 'recommended "%" is not one of the option ids', new.recommended using errcode = '23514';
  end if;
  if new.answer_option is not null and new.answer_option <> all (v_ids) then
    raise exception 'answer_option "%" is not one of the option ids', new.answer_option using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function public.hq_agent_questions_validate() from public, anon, authenticated, service_role;

create or replace trigger agent_questions_validate
  before insert or update on public.agent_questions
  for each row execute function public.hq_agent_questions_validate();

create or replace trigger agent_questions_updated_at
  before update on public.agent_questions
  for each row execute function public.hq_set_updated_at();

-- ---------------------------------------------------------------- who is calling
-- 'owner' = the signed-in owner (role authenticated and hq_is_owner()), 'service' = service_role
-- (the connector), null = anybody else (a friend, a cofounder, a user with no people row, postgres run
-- by hand). Internal: no role may call it directly; the definer functions below run as the owner of it.
create or replace function public.hq_question_caller() returns text
language sql stable set search_path = public, pg_temp as $$
  select case
    when current_setting('role', true) = 'service_role' then 'service'
    when current_setting('role', true) = 'authenticated' and public.hq_is_owner() then 'owner'
  end
$$;

revoke all on function public.hq_question_caller() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- answer
-- First answer wins. The owner in HQ answers with p_via 'hq'; the connector relays the owner's reply
-- in Telegram with p_via 'telegram'. Anyone else: 42501 "not allowed". p_via that does not match the
-- caller: bad_via. Unknown id: question_not_found. The answer is an option id (p_option), or, when the
-- question has allow_text, a text (p_text; with or without an option). Refused with their own message:
-- bad_option (id not in this question), text_not_allowed (text on a question without allow_text),
-- empty_answer (neither an option nor a non-blank text), text_too_long (over 1000 characters).
-- A question that is not waiting, or whose expires_at has passed, is not changed; the answer is
--   {"ok": false, "reason": "already_answered" | "cancelled" | "expired", "row": <the row as it is>}
-- and "row" is what the UI shows (for already_answered, the winning answer). Success is
--   {"ok": true, "status": "answered", "row": <the row after the update>}
-- The row is locked first, so two answers at the same moment queue up and the second one finds it
-- answered.
create or replace function public.hq_answer_question(
  p_id     uuid,
  p_option text,
  p_text   text,
  p_via    text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_caller text := public.hq_question_caller();
  v_row    public.agent_questions%rowtype;
  v_opt    text := nullif(p_option, '');
  v_text   text := nullif(btrim(p_text), '');
  v_via    text;
begin
  if v_caller is null or v_caller not in ('owner', 'service') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_via := case v_caller when 'owner' then 'hq' else 'telegram' end;
  if p_via is distinct from v_via then
    raise exception 'bad_via' using detail = format('this caller answers with via "%s"', v_via);
  end if;

  select * into v_row from public.agent_questions where id = p_id for update;
  if not found then
    raise exception 'question_not_found';
  end if;

  if v_row.status <> 'waiting' then
    return jsonb_build_object('ok', false,
      'reason', case v_row.status when 'answered' then 'already_answered' else v_row.status end,
      'row', to_jsonb(v_row));
  end if;
  if v_row.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired', 'row', to_jsonb(v_row));
  end if;

  if v_opt is not null and not exists (select 1 from jsonb_array_elements(v_row.options) o where o ->> 'id' = v_opt) then
    raise exception 'bad_option' using detail = format('"%s" is not an option of this question', v_opt);
  end if;
  if v_text is not null and not v_row.allow_text then
    raise exception 'text_not_allowed' using detail = 'this question takes one of its options only';
  end if;
  if v_opt is null and v_text is null then
    raise exception 'empty_answer' using detail = 'give an option id or, if the question allows text, a text';
  end if;
  if char_length(v_text) > 1000 then
    raise exception 'text_too_long' using detail = 'a text answer is at most 1000 characters';
  end if;

  update public.agent_questions
     set status = 'answered', answer_option = v_opt, answer_text = v_text,
         answered_via = p_via, answered_at = now()
   where id = v_row.id
   returning * into v_row;
  return jsonb_build_object('ok', true, 'status', 'answered', 'row', to_jsonb(v_row));
end;
$$;

-- ---------------------------------------------------------------- expire
-- Marks waiting questions past expires_at as expired; returns how many. The owner's app may call it
-- when it opens, the connector calls it on its schedule. The app also shows a waiting question past
-- expiry as expired, so nothing depends on this running.
create or replace function public.hq_expire_questions() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_n integer;
begin
  if public.hq_question_caller() is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.agent_questions set status = 'expired'
   where status = 'waiting' and expires_at <= now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------- nudge (service_role only)
-- Waiting questions that are due their one reminder: past nudge_at, not nudged yet, not expired.
create or replace function public.hq_questions_due_nudge() returns setof public.agent_questions
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.hq_question_caller() is distinct from 'service' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select * from public.agent_questions q
     where q.status = 'waiting' and q.nudge_at <= now() and q.nudged_at is null and q.expires_at > now()
     order by q.nudge_at, q.id;
end;
$$;

-- Records that the reminder was sent. Only the first call sets the time; later calls change nothing,
-- so a retry can never move it and the question is never nudged twice.
create or replace function public.hq_question_mark_nudged(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.hq_question_caller() is distinct from 'service' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.agent_questions where id = p_id) then
    raise exception 'question_not_found';
  end if;
  update public.agent_questions set nudged_at = now() where id = p_id and nudged_at is null;
end;
$$;

-- ---------------------------------------------------------------- ack (service_role only)
-- The agent has read the answer (and, for an HQ answer, closed the Telegram message). Sets
-- agent_ack_at once; a question that is not answered, or already acknowledged, is left as it is.
create or replace function public.hq_question_ack(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.hq_question_caller() is distinct from 'service' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.agent_questions where id = p_id) then
    raise exception 'question_not_found';
  end if;
  update public.agent_questions set agent_ack_at = now()
   where id = p_id and status = 'answered' and agent_ack_at is null;
end;
$$;

-- ---------------------------------------------------------------- cancel (service_role only)
-- The agent withdraws a question that is still waiting. Same answer shape as hq_answer_question:
--   {"ok": true, "status": "cancelled", "row": ...}  or
--   {"ok": false, "reason": "already_answered" | "cancelled" | "expired", "row": ...} with nothing changed.
create or replace function public.hq_question_cancel(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_row public.agent_questions%rowtype;
begin
  if public.hq_question_caller() is distinct from 'service' then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into v_row from public.agent_questions where id = p_id for update;
  if not found then
    raise exception 'question_not_found';
  end if;
  if v_row.status <> 'waiting' then
    return jsonb_build_object('ok', false,
      'reason', case v_row.status when 'answered' then 'already_answered' else v_row.status end,
      'row', to_jsonb(v_row));
  end if;
  update public.agent_questions set status = 'cancelled' where id = v_row.id returning * into v_row;
  return jsonb_build_object('ok', true, 'status', 'cancelled', 'row', to_jsonb(v_row));
end;
$$;

-- ---------------------------------------------------------------- function privileges
-- Functions default to EXECUTE for PUBLIC (002). Start from nothing, grant exactly what is used.
revoke all on function public.hq_answer_question(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.hq_expire_questions()                      from public, anon, authenticated, service_role;
revoke all on function public.hq_questions_due_nudge()                   from public, anon, authenticated, service_role;
revoke all on function public.hq_question_mark_nudged(uuid)              from public, anon, authenticated, service_role;
revoke all on function public.hq_question_ack(uuid)                      from public, anon, authenticated, service_role;
revoke all on function public.hq_question_cancel(uuid)                   from public, anon, authenticated, service_role;

grant execute on function public.hq_answer_question(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.hq_expire_questions()                      to authenticated, service_role;
grant execute on function public.hq_questions_due_nudge()                   to service_role;
grant execute on function public.hq_question_mark_nudged(uuid)              to service_role;
grant execute on function public.hq_question_ack(uuid)                      to service_role;
grant execute on function public.hq_question_cancel(uuid)                   to service_role;

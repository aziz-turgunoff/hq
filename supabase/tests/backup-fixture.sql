-- Synthetic data for `node tools/backup.mjs selftest` (npm run test:backup:local). Loaded into a
-- scratch database built from the migrations, never into the live project. Every table gets rows, and
-- the rows are chosen to be hard to round-trip: unicode, quotes, backslashes, newlines, a dollar-quote
-- lookalike, a numeric that a JavaScript number cannot hold, a time of day, an agent-made task, a
-- repeating task whose next occurrence is created by the database, and an auth-linked person.
-- Names and text here are invented.

insert into auth.users (id, aud, role, email)
values ('a1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'owner@example.invalid');

insert into public.people (id, auth_user_id, name, telegram_username, telegram_user_id, language, is_owner, can_create_projects)
values
  ('b1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001', 'Test Owner', 'test_owner', 9000000001, 'en', true, true),
  ('b1000000-0000-4000-8000-000000000002', null, 'Тест Друг', 'test_friend', 9000000002, 'ru', false, false);

insert into public.projects (id, name, stage, description, next_step, position, created_by)
values
  ('c1000000-0000-4000-8000-000000000001', 'Fixture project "one"', 'building', E'multi\nline description with a tab\t and a backslash \\', 'ship it', 1000, 'b1000000-0000-4000-8000-000000000001'),
  ('c1000000-0000-4000-8000-000000000002', 'Fixture project two', 'idea', null, null, 2000, 'b1000000-0000-4000-8000-000000000001');

insert into public.project_members (project_id, person_id, role)
values
  ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'cofounder'),
  ('c1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'member');

-- tasks: date only, timed, hard text, repeating with a time (completed below)
insert into public.tasks (id, project_id, title, notes, area, status, assignee_id, visibility, due_date, money_flag, position)
values
  ('d1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'Date-only task', null, 'tech', 'todo', 'b1000000-0000-4000-8000-000000000001', 'board', '2026-12-30', false, 1000),
  ('d1000000-0000-4000-8000-000000000003', null, E'Quotes '' " \\ and emoji 🙂 Привет', E'line1\nline2 \\ back "q" ''s'' $hqdata$ end $hqdata$ \u00e9', 'other', 'doing', 'b1000000-0000-4000-8000-000000000001', 'task', null, true, 3000);

insert into public.tasks (id, project_id, title, due_date, due_time, remind_minutes, assignee_id, position)
values ('d1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'Timed task', '2026-12-31', '14:30:45', 30, 'b1000000-0000-4000-8000-000000000001', 2000);

insert into public.tasks (id, project_id, title, due_date, due_time, remind_minutes, repeat_rule, assignee_id, position)
values ('d1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000002', 'Daily at nine', '2026-12-24', '09:00', 15, 'daily', 'b1000000-0000-4000-8000-000000000001', 4000);

-- completing it makes the database create the next occurrence (time, lead and source copied)
update public.tasks set status = 'done' where id = 'd1000000-0000-4000-8000-000000000004';

-- a task made by Aziz SI on its own: the connector role with the actor header
set local role service_role;
select set_config('request.jwt.claims', '{"role": "service_role"}', true);
select set_config('request.headers', '{"x-hq-actor": "aziz-si"}', true);
insert into public.tasks (id, project_id, title, assignee_id, created_by, position)
values ('d1000000-0000-4000-8000-000000000005', null, 'Made by the agent', 'b1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 5000);
select set_config('request.headers', '', true);
reset role;

insert into public.task_plans (task_id, person_id, do_on)
values ('d1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', '2026-12-29');

insert into public.task_comments (id, task_id, author_id, body)
values
  ('e1000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'First comment'),
  ('e1000000-0000-4000-8000-000000000002', 'd1000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', E'Second, with a newline\nand "quotes"');

insert into public.money_entries (id, project_id, kind, amount, currency, category, entry_date, usd_rate, paid_by, note, created_by)
values
  ('f1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001', 'income', 9007199254740993.01, 'UZS', 'sales', '2026-12-01', null, 'b1000000-0000-4000-8000-000000000001', 'more than a JavaScript number can hold', 'b1000000-0000-4000-8000-000000000001'),
  ('f1000000-0000-4000-8000-000000000002', null, 'spend', 12.50, 'USD', 'tools', '2026-12-02', 12650.1234, 'b1000000-0000-4000-8000-000000000001', null, 'b1000000-0000-4000-8000-000000000001');

insert into public.goals (month, text, amount, currency) values ('2026-12-01', 'December goal', 5000000, 'UZS');
insert into public.usd_rates (rate_date, rate) values ('2026-12-01', 12640.5), ('2026-12-02', 12650.1234);

insert into public.intake_runs (id, trigger, window_from, window_to, status, counts, actor)
values ('a2000000-0000-4000-8000-000000000001', 'manual', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', 'ok', '{"new_task": 1}', 'claude');

insert into public.intake_proposals (id, run_id, kind, fingerprint, summary, reason, confidence, payload, evidence)
values ('a3000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001', 'new_task', 'fixture-fingerprint-1', 'A proposed task',
        'because the fixture says so', 'high', '{"title": "From a card"}', '[{"source": "fixture", "note": "ё"}]');

-- HQ360 RLS tests (spec §4). Run with: node tools/test-rls.mjs
-- One DO block: builds fake users and data, switches identity per check, asserts counts, and
-- ends with raise exception 'TESTS_OK' so every row it wrote is rolled back.
-- A failing check raises 'FAIL <check> ...'. Any unexpected error is reported under the check
-- that was running.
--
-- Fixture:
--   owner  (Azizbek, is_owner)
--   islom  cofounder of P1, can_create_projects
--   f1     friend with a "board" task in P1
--   f2     friend with a "task only" task in P1
--   none   auth user with no people row
--   P1     shared project; P2 not shared with anyone
--   tasks: t_f1 (P1, f1, board), t_f2 (P1, f2, task), t_isl (P1, islom, board),
--          t_p2 (P2, owner), t_own (personal, owner)
--   money: one row each on P1, P2 and personal
--   noise: a person, project, task, money and a 2026-12-01 goal/rate outside the fixture,
--          standing in for real data (the suite must pass on a populated database)

do $$
declare
  v_check text := 'setup';
  n       int;
  ok      boolean;
  v_text  text;
  v_tbl   text;

  u_owner constant uuid := 'a0000000-0000-4000-8000-000000000001';
  u_islom constant uuid := 'a0000000-0000-4000-8000-000000000002';
  u_f1    constant uuid := 'a0000000-0000-4000-8000-000000000003';
  u_f2    constant uuid := 'a0000000-0000-4000-8000-000000000004';
  u_none  constant uuid := 'a0000000-0000-4000-8000-000000000005';

  p_owner constant uuid := 'b0000000-0000-4000-8000-000000000001';
  p_islom constant uuid := 'b0000000-0000-4000-8000-000000000002';
  p_f1    constant uuid := 'b0000000-0000-4000-8000-000000000003';
  p_f2    constant uuid := 'b0000000-0000-4000-8000-000000000004';
  p_noise constant uuid := 'b0000000-0000-4000-8000-0000000000ff';

  pr1     constant uuid := 'c0000000-0000-4000-8000-000000000001';
  pr2     constant uuid := 'c0000000-0000-4000-8000-000000000002';
  pr3     constant uuid := 'c0000000-0000-4000-8000-000000000003';
  pr_noise constant uuid := 'c0000000-0000-4000-8000-0000000000ff';

  m1     constant uuid := 'e0000000-0000-4000-8000-000000000001';
  m2     constant uuid := 'e0000000-0000-4000-8000-000000000002';
  m3     constant uuid := 'e0000000-0000-4000-8000-000000000003';
  m_tmp  constant uuid := 'e0000000-0000-4000-8000-000000000004';
  m_isl  constant uuid := 'e0000000-0000-4000-8000-000000000005';
  m_svc  constant uuid := 'e0000000-0000-4000-8000-000000000006';
  m_auth constant uuid := 'e0000000-0000-4000-8000-000000000007';

  v_uuid uuid;

  t_f1  constant uuid := 'd0000000-0000-4000-8000-000000000001';
  t_f2  constant uuid := 'd0000000-0000-4000-8000-000000000002';
  t_isl constant uuid := 'd0000000-0000-4000-8000-000000000003';
  t_p2  constant uuid := 'd0000000-0000-4000-8000-000000000004';
  t_own constant uuid := 'd0000000-0000-4000-8000-000000000005';
  t_new constant uuid := 'd0000000-0000-4000-8000-000000000006';
  t_auth  constant uuid := 'd0000000-0000-4000-8000-000000000007';
  t_noise constant uuid := 'd0000000-0000-4000-8000-0000000000ff';

  -- plan board (migration 005)
  pr4     constant uuid := 'c0000000-0000-4000-8000-000000000004';
  t_fill  constant uuid := 'd0000000-0000-4000-8000-000000000008';
  t_rep1  constant uuid := 'd0000000-0000-4000-8000-000000000009';
  t_rep2  constant uuid := 'd0000000-0000-4000-8000-00000000000a';
  t_do1   constant uuid := 'd0000000-0000-4000-8000-00000000000b';
  t_do2   constant uuid := 'd0000000-0000-4000-8000-00000000000c';
  t_do3   constant uuid := 'd0000000-0000-4000-8000-00000000000d';
  t_rep3  constant uuid := 'd0000000-0000-4000-8000-00000000000e';
  t_svc   constant uuid := 'd0000000-0000-4000-8000-00000000000f';
  t_ser1  constant uuid := 'd0000000-0000-4000-8000-000000000010';
  t_ser2  constant uuid := 'd0000000-0000-4000-8000-000000000011';
  -- private plans and the series fix (migration 006)
  t_mb1   constant uuid := 'd0000000-0000-4000-8000-000000000012';
  t_mb2   constant uuid := 'd0000000-0000-4000-8000-000000000013';
  t_up    constant uuid := 'd0000000-0000-4000-8000-000000000014';
  t_cas   constant uuid := 'd0000000-0000-4000-8000-000000000015';
  r        record;
  v_date   date;
  v_series uuid;
  v_next   uuid;
  v_want   date;
  v_today  constant date := (now() at time zone 'Asia/Tashkent')::date;
  v_ts     timestamptz;
  v_ts2    timestamptz;

  c_f1  constant uuid := 'f0000000-0000-4000-8000-000000000001';

  -- Fixture rows use far-off dates and fixed ids; owner counts are scoped to them so the suite
  -- also passes on a database holding real data. Non-owner identities are fake and unrelated
  -- to any real row, so their unscoped counts stay exact (and prove they see nothing else).
  fx_people   constant uuid[] := array[p_owner, p_islom, p_f1, p_f2];
  fx_projects constant uuid[] := array[pr1, pr2];
  fx_tasks    constant uuid[] := array[t_f1, t_f2, t_isl, t_p2, t_own];
  fx_money    constant uuid[] := array[m1, m2, m3];
  fx_date     constant date   := '1999-01-01';
begin
  -- ============================================================ setup (as postgres)
  insert into auth.users (id, aud, role, email) values
    (u_owner, 'authenticated', 'authenticated', 'rls-owner@hq360.test'),
    (u_islom, 'authenticated', 'authenticated', 'rls-islom@hq360.test'),
    (u_f1,    'authenticated', 'authenticated', 'rls-f1@hq360.test'),
    (u_f2,    'authenticated', 'authenticated', 'rls-f2@hq360.test'),
    (u_none,  'authenticated', 'authenticated', 'rls-none@hq360.test');

  insert into public.people (id, auth_user_id, name, telegram_username, telegram_user_id, language, is_owner, can_create_projects) values
    (p_owner, u_owner, 'Azizbek', 'rls_owner', 999999990001, 'ru', true,  false),
    (p_islom, u_islom, 'Islom',   'rls_islom', 999999990002, 'ru', false, true),
    (p_f1,    u_f1,    'Friend1', 'rls_f1',    999999990003, 'en', false, false),
    (p_f2,    u_f2,    'Friend2', 'rls_f2',    999999990004, 'ru', false, false);

  insert into public.projects (id, name, stage) values
    (pr1, 'RLS P1', 'building'),
    (pr2, 'RLS P2', 'idea');

  insert into public.project_members (project_id, person_id, role) values
    (pr1, p_islom, 'cofounder');

  insert into public.tasks (id, project_id, title, assignee_id, visibility, created_by) values
    (t_f1,  pr1,  'F1 board task',     p_f1,    'board', p_owner),
    (t_f2,  pr1,  'F2 task-only task', p_f2,    'task',  p_owner),
    (t_isl, pr1,  'Islom task',        p_islom, 'board', p_owner),
    (t_p2,  pr2,  'P2 task',           p_owner, 'board', p_owner),
    (t_own, null, 'Personal task',     p_owner, 'task',  p_owner);

  insert into public.task_comments (id, task_id, author_id, body) values
    (c_f1, t_f1, p_f1, 'F1 comment');

  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by) values
    (m1, pr1,  'spend',  100, 'USD', fx_date, p_owner),
    (m2, pr2,  'income', 200, 'USD', fx_date, p_owner),
    (m3, null, 'spend',  300, 'UZS', fx_date, p_owner);

  insert into public.goals (month, text) values (fx_date, 'RLS goal');
  insert into public.usd_rates (rate_date, rate) values (fx_date, 12000);

  -- Noise: rows outside the fixture, standing in for real data. Nobody but the owner may see
  -- them, and the owner's scoped counts must not change because of them.
  insert into public.people (id, name, telegram_username) values (p_noise, 'Noise person', 'rls_noise_person');
  insert into public.projects (id, name) values (pr_noise, 'Noise project');
  insert into public.project_members (project_id, person_id, role) values (pr_noise, p_noise, 'member');
  insert into public.tasks (id, project_id, title, assignee_id, visibility) values (t_noise, pr_noise, 'Noise task', p_noise, 'board');
  insert into public.money_entries (project_id, kind, amount, currency, entry_date) values
    (pr_noise, 'spend', 1, 'USD', '2026-12-01'),
    (null,     'spend', 1, 'USD', '2026-12-01');
  insert into public.goals (month, text) values ('2026-12-01', 'Noise goal') on conflict do nothing;
  insert into public.usd_rates (rate_date, rate) values ('2026-12-01', 12500) on conflict do nothing;

  -- ============================================================ owner
  v_check := 'rls_owner_sees_all';
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  select count(*) into n from public.projects where id = any(fx_projects);  if n <> 2 then raise exception 'FAIL % projects=%', v_check, n; end if;
  select count(*) into n from public.projects where id = pr_noise;         if n <> 1 then raise exception 'FAIL % noise project hidden', v_check; end if;
  select count(*) into n from public.tasks where id = any(fx_tasks);       if n <> 5 then raise exception 'FAIL % tasks=%', v_check, n; end if;
  select count(*) into n from public.money_entries where id = any(fx_money); if n <> 3 then raise exception 'FAIL % money=%', v_check, n; end if;
  select count(*) into n from public.money_entries where project_id = pr_noise; if n <> 1 then raise exception 'FAIL % noise money hidden', v_check; end if;
  select count(*) into n from public.people where id = any(fx_people);     if n <> 4 then raise exception 'FAIL % people=%', v_check, n; end if;
  select count(*) into n from public.project_members where project_id = any(fx_projects); if n <> 1 then raise exception 'FAIL % members=%', v_check, n; end if;
  select count(*) into n from public.task_comments where id = c_f1;        if n <> 1 then raise exception 'FAIL % comments=%', v_check, n; end if;
  select count(*) into n from public.goals where month = fx_date;          if n <> 1 then raise exception 'FAIL % goals=%', v_check, n; end if;
  select count(*) into n from public.activity_log where row_id = any(fx_tasks); if n < 1 then raise exception 'FAIL % activity_log=%', v_check, n; end if;
  select count(*) into n from public.usd_rates where rate_date = fx_date;  if n <> 1 then raise exception 'FAIL % usd_rates=%', v_check, n; end if;

  v_check := 'rls_owner_can_write';
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date) values (m_tmp, null, 'income', 5, 'USD', fx_date);
  update public.goals set text = 'RLS goal 2' where month = fx_date;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % goal update=%', v_check, n; end if;
  delete from public.money_entries where id = m_tmp;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % money delete=%', v_check, n; end if;

  v_check := 'rls_no_truncate';
  begin
    truncate public.money_entries;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % authenticated could truncate money_entries', v_check; end if;

  -- ============================================================ Islom (cofounder of P1)
  v_check := 'rls_cofounder_shared_only';
  perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
  select count(*) into n from public.projects;                       if n <> 1 then raise exception 'FAIL % projects=%', v_check, n; end if;
  select count(*) into n from public.projects where id = pr2;        if n <> 0 then raise exception 'FAIL % sees P2', v_check; end if;
  select count(*) into n from public.money_entries;                  if n <> 1 then raise exception 'FAIL % money=%', v_check, n; end if;
  select count(*) into n from public.money_entries where project_id is null; if n <> 0 then raise exception 'FAIL % sees personal money', v_check; end if;
  select count(*) into n from public.tasks;                          if n <> 3 then raise exception 'FAIL % tasks=%', v_check, n; end if;
  select count(*) into n from public.tasks where project_id is null; if n <> 0 then raise exception 'FAIL % sees personal tasks', v_check; end if;
  select count(*) into n from public.goals;                          if n <> 0 then raise exception 'FAIL % goals=%', v_check, n; end if;
  select count(*) into n from public.activity_log;                   if n <> 0 then raise exception 'FAIL % activity_log=%', v_check, n; end if;
  select count(*) into n from public.people;                         if n <> 1 then raise exception 'FAIL % people=%', v_check, n; end if;

  v_check := 'rls_people_basic';
  select count(*) into n from public.people_basic where id = any(fx_people); if n <> 4 then raise exception 'FAIL % rows=%', v_check, n; end if;
  select count(*) into n from public.people_basic where id = p_noise;        if n <> 1 then raise exception 'FAIL % noise person missing', v_check; end if;
  select count(*) into n from information_schema.columns
   where table_schema = 'public' and table_name = 'people_basic' and column_name not in ('id', 'name', 'language');
  if n <> 0 then raise exception 'FAIL % view exposes % extra columns', v_check, n; end if;

  v_check := 'rls_cofounder_can_write_money';
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date) values (m_isl, pr1, 'spend', 7, 'USD', fx_date);
  select count(*) into n from public.money_entries; if n <> 2 then raise exception 'FAIL % money after insert=%', v_check, n; end if;
  begin
    insert into public.money_entries (project_id, kind, amount, currency, entry_date) values (pr2, 'spend', 8, 'USD', fx_date);
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % inserted money on P2', v_check; end if;
  begin
    insert into public.money_entries (project_id, kind, amount, currency, entry_date) values (null, 'spend', 9, 'USD', fx_date);
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % inserted personal money', v_check; end if;
  update public.money_entries set note = 'x' where project_id = pr2;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % updated P2 money', v_check; end if;

  v_check := 'rls_cofounder_tasks';
  insert into public.tasks (id, project_id, title, assignee_id, visibility) values (t_new, pr1, 'Islom new', p_owner, 'board');
  update public.tasks set title = 'Islom task renamed', assignee_id = p_owner where id = t_isl;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % edit own-project task=%', v_check, n; end if;
  update public.tasks set assignee_id = p_islom where id = t_isl;
  begin
    insert into public.tasks (project_id, title) values (pr2, 'into P2');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % inserted task into P2', v_check; end if;
  begin
    insert into public.tasks (project_id, title) values (null, 'personal');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % inserted personal task', v_check; end if;
  update public.tasks set title = 'hijack' where id in (t_p2, t_own);
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % updated invisible tasks=%', v_check, n; end if;

  v_check := 'rls_task_move_checked';
  -- t_isl is assigned to Islom: neither cofounder nor assignee may move it into P2 or to personal.
  begin
    update public.tasks set project_id = pr2 where id = t_isl;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % cofounder moved own task into P2', v_check; end if;
  begin
    update public.tasks set project_id = pr2 where id = t_new;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % cofounder moved task into P2', v_check; end if;
  begin
    update public.tasks set project_id = null where id = t_isl;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % cofounder made task personal', v_check; end if;
  delete from public.tasks where id = t_new;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % delete P1 task=%', v_check, n; end if;
  delete from public.tasks where id in (t_p2, t_own);
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % deleted invisible tasks=%', v_check, n; end if;

  v_check := 'rls_cofounder_people_readonly';
  begin
    insert into public.people (name, telegram_username) values ('New', 'rls_new');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % cofounder added a person', v_check; end if;
  update public.people set can_create_projects = true, is_owner = true where id = p_islom;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % cofounder self-escalated', v_check; end if;

  v_check := 'rls_cofounder_creates_project';
  insert into public.projects (id, name, created_by) values (pr3, 'Islom project', p_owner);
  select count(*) into n from public.projects where id = pr3; if n <> 1 then raise exception 'FAIL % cannot see own new project', v_check; end if;
  insert into public.money_entries (project_id, kind, amount, currency, entry_date) values (pr3, 'spend', 1, 'USD', fx_date);
  update public.projects set stage = 'idea' where id = pr1;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % move stage of P1=%', v_check, n; end if;
  update public.projects set stage = 'done' where id = pr2;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % edited P2', v_check; end if;

  v_check := 'rls_authorship';
  -- created_by is set by the database for signed-in users: spoofed on insert, rewritten on update.
  select created_by into v_uuid from public.projects where id = pr3;
  if v_uuid is distinct from p_islom then raise exception 'FAIL % project created_by=% (spoofed)', v_check, v_uuid; end if;
  insert into public.tasks (id, project_id, title, created_by) values (t_auth, pr1, 'Authorship', p_owner);
  select created_by into v_uuid from public.tasks where id = t_auth;
  if v_uuid is distinct from p_islom then raise exception 'FAIL % task created_by=% (spoofed)', v_check, v_uuid; end if;
  delete from public.tasks where id = t_auth;
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by)
    values (m_auth, pr1, 'spend', 2, 'USD', fx_date, p_owner);
  select created_by into v_uuid from public.money_entries where id = m_auth;
  if v_uuid is distinct from p_islom then raise exception 'FAIL % money created_by=% (spoofed)', v_check, v_uuid; end if;
  update public.tasks set created_by = p_islom where id = t_f1;
  select created_by into v_uuid from public.tasks where id = t_f1;
  if v_uuid is distinct from p_owner then raise exception 'FAIL % task created_by rewritten to %', v_check, v_uuid; end if;
  update public.money_entries set created_by = p_islom where id = m1;
  select created_by into v_uuid from public.money_entries where id = m1;
  if v_uuid is distinct from p_owner then raise exception 'FAIL % money created_by rewritten to %', v_check, v_uuid; end if;
  update public.projects set created_by = p_owner where id = pr3;
  select created_by into v_uuid from public.projects where id = pr3;
  if v_uuid is distinct from p_islom then raise exception 'FAIL % project created_by rewritten to %', v_check, v_uuid; end if;
  -- service_role (MCP connector) stays free to set created_by.
  set local role service_role;
  insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by)
    values (m_svc, pr1, 'spend', 3, 'USD', fx_date, p_owner);
  update public.money_entries set created_by = p_f1 where id = m_svc;
  select created_by into v_uuid from public.money_entries where id = m_svc;
  if v_uuid is distinct from p_f1 then raise exception 'FAIL % service_role created_by=%', v_check, v_uuid; end if;
  delete from public.money_entries where id = m_svc;
  set local role authenticated;

  v_check := 'rls_cofounder_comments';
  insert into public.task_comments (task_id, author_id, body) values (t_f1, p_islom, 'Islom on F1 task');

  -- ============================================================ F1 (board friend)
  v_check := 'rls_friend_board';
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.projects;        if n <> 1 then raise exception 'FAIL % projects=%', v_check, n; end if;
  select count(*) into n from public.projects where id = pr1; if n <> 1 then raise exception 'FAIL % cannot see P1', v_check; end if;
  select count(*) into n from public.tasks;           if n <> 3 then raise exception 'FAIL % tasks=%', v_check, n; end if;
  select count(*) into n from public.money_entries;   if n <> 0 then raise exception 'FAIL % money=%', v_check, n; end if;
  select count(*) into n from public.project_members; if n <> 1 then raise exception 'FAIL % members=%', v_check, n; end if;
  select count(*) into n from public.people;          if n <> 1 then raise exception 'FAIL % people=%', v_check, n; end if;
  select count(*) into n from public.goals;           if n <> 0 then raise exception 'FAIL % goals=%', v_check, n; end if;
  select count(*) into n from public.activity_log;    if n <> 0 then raise exception 'FAIL % activity_log=%', v_check, n; end if;
  select count(*) into n from public.usd_rates where rate_date = fx_date; if n <> 1 then raise exception 'FAIL % usd_rates=%', v_check, n; end if;
  select count(*) into n from public.task_comments;   if n <> 2 then raise exception 'FAIL % comments=%', v_check, n; end if;

  v_check := 'rls_friend_comments_own_task_only';
  insert into public.task_comments (task_id, author_id, body) values (t_f1, p_f1, 'F1 on own task');
  begin
    insert into public.task_comments (task_id, author_id, body) values (t_isl, p_f1, 'F1 on Islom task');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 commented on a board task that is not theirs', v_check; end if;

  v_check := 'rls_friend_never_money';
  begin
    insert into public.money_entries (project_id, kind, amount, currency, entry_date) values (pr1, 'spend', 10, 'USD', fx_date);
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 inserted money', v_check; end if;
  select count(*) into n from public.money_entries; if n <> 0 then raise exception 'FAIL % F1 money=%', v_check, n; end if;

  v_check := 'rls_friend_cannot_insert_tasks';
  begin
    insert into public.tasks (project_id, title, assignee_id, visibility) values (pr1, 'F1 sneaky', p_f1, 'board');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 inserted a task', v_check; end if;
  delete from public.tasks where id = t_f1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % F1 deleted own task', v_check; end if;

  v_check := 'rls_friend_cannot_edit_title';
  begin
    update public.tasks set title = 'F1 renamed' where id = t_f1;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 renamed own task', v_check; end if;
  update public.tasks set status = 'doing', notes = 'on it' where id = t_f1;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % F1 status update rows=%', v_check, n; end if;
  select status into v_text from public.tasks where id = t_f1;
  if v_text is distinct from 'doing' then raise exception 'FAIL % status is %', v_check, v_text; end if;
  update public.tasks set status = 'done' where id = t_isl;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % F1 updated a board task not assigned to them', v_check; end if;

  v_check := 'rls_friend_project_and_people_readonly';
  update public.projects set stage = 'done' where id = pr1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % F1 edited P1', v_check; end if;
  begin
    insert into public.projects (name) values ('F1 project');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 created a project', v_check; end if;
  begin
    insert into public.project_members (project_id, person_id, role) values (pr1, p_f2, 'member');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 added a member', v_check; end if;
  update public.people set is_owner = true where id = p_f1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % F1 self-escalated', v_check; end if;

  -- ============================================================ F2 (task-only friend)
  v_check := 'rls_friend_task_only';
  perform set_config('request.jwt.claims', json_build_object('sub', u_f2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.projects;        if n <> 0 then raise exception 'FAIL % projects=%', v_check, n; end if;
  select count(*) into n from public.tasks;           if n <> 1 then raise exception 'FAIL % tasks=%', v_check, n; end if;
  select count(*) into n from public.tasks where id = t_f2; if n <> 1 then raise exception 'FAIL % cannot see own task', v_check; end if;
  select count(*) into n from public.project_members; if n <> 0 then raise exception 'FAIL % members=%', v_check, n; end if;
  select count(*) into n from public.task_comments;   if n <> 0 then raise exception 'FAIL % comments=%', v_check, n; end if;
  select count(*) into n from public.hq_my_task_projects(); if n <> 1 then raise exception 'FAIL % my_task_projects rows=%', v_check, n; end if;
  select name into v_text from public.hq_my_task_projects();
  if v_text is distinct from 'RLS P1' then raise exception 'FAIL % my_task_projects name=%', v_check, v_text; end if;
  update public.tasks set status = 'blocked' where id = t_f2;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % F2 status update rows=%', v_check, n; end if;

  v_check := 'rls_friend_never_money';
  begin
    insert into public.money_entries (project_id, kind, amount, currency, entry_date) values (pr1, 'spend', 11, 'USD', fx_date);
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F2 inserted money', v_check; end if;
  select count(*) into n from public.money_entries; if n <> 0 then raise exception 'FAIL % F2 money=%', v_check, n; end if;

  v_check := 'rls_friend_cannot_insert_tasks';
  begin
    insert into public.tasks (project_id, title, assignee_id) values (pr1, 'F2 sneaky', p_f2);
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F2 inserted a task', v_check; end if;

  v_check := 'rls_comments';
  insert into public.task_comments (task_id, author_id, body) values (t_f2, p_f2, 'F2 comment');
  select count(*) into n from public.task_comments; if n <> 1 then raise exception 'FAIL % F2 comments=%', v_check, n; end if;
  begin
    insert into public.task_comments (task_id, author_id, body) values (t_f1, p_f2, 'on F1 task');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F2 commented on an invisible task', v_check; end if;
  begin
    insert into public.task_comments (task_id, author_id, body) values (t_f2, p_f1, 'as F1');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % F2 commented as someone else', v_check; end if;
  delete from public.task_comments where id = c_f1;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % F2 deleted F1 comment', v_check; end if;
  delete from public.task_comments where author_id = p_f2;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % F2 delete own comment=%', v_check, n; end if;

  -- ============================================================ Islom manages members (after F2 checks)
  v_check := 'rls_cofounder_members';
  perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
  insert into public.project_members (project_id, person_id, role) values (pr1, p_f2, 'member');
  delete from public.project_members where project_id = pr1 and person_id = p_f2;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % remove member=%', v_check, n; end if;
  begin
    insert into public.project_members (project_id, person_id, role) values (pr2, p_f1, 'member');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % added member to P2', v_check; end if;
  begin
    insert into public.project_members (project_id, person_id, role) values (pr1, p_f1, 'cofounder');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % made someone a cofounder', v_check; end if;

  -- ============================================================ revoke board access
  v_check := 'rls_board_access_revoked';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  update public.tasks set assignee_id = p_owner where id = t_f1;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % reassign rows=%', v_check, n; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.projects; if n <> 0 then raise exception 'FAIL % F1 projects=%', v_check, n; end if;
  select count(*) into n from public.tasks;    if n <> 0 then raise exception 'FAIL % F1 tasks=%', v_check, n; end if;
  select count(*) into n from public.hq_my_task_projects(); if n <> 0 then raise exception 'FAIL % F1 my_task_projects=%', v_check, n; end if;

  -- ============================================================ own language through the RPC
  v_check := 'rls_set_my_language';
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  select public.hq_set_my_language('ru') into n; if n <> 1 then raise exception 'FAIL % F1 rows=%', v_check, n; end if;
  select language into v_text from public.people where id = p_f1;
  if v_text <> 'ru' then raise exception 'FAIL % F1 language not saved (%)', v_check, v_text; end if;
  begin
    perform public.hq_set_my_language('de');
    ok := true;
  exception when invalid_parameter_value then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 saved an invalid language', v_check; end if;
  begin
    perform public.hq_set_my_language(null);
    ok := true;
  exception when invalid_parameter_value then ok := false;
  end;
  if ok then raise exception 'FAIL % F1 saved a null language', v_check; end if;
  -- It only touches the caller's row: flipping F1 to en leaves the owner, Islom and F2 on ru.
  select public.hq_set_my_language('en') into n; if n <> 1 then raise exception 'FAIL % F1 en rows=%', v_check, n; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  select count(*) into n from public.people where id in (p_owner, p_islom, p_f2) and language <> 'ru';
  if n <> 0 then raise exception 'FAIL % F1 changed someone else (%)', v_check, n; end if;
  select language into v_text from public.people where id = p_f1;
  if v_text <> 'en' then raise exception 'FAIL % F1 en not saved (%)', v_check, v_text; end if;
  -- No people row: nothing to update, so it fails instead of reporting success.
  perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
  begin
    perform public.hq_set_my_language('en');
    ok := true;
  exception when no_data_found then ok := false;
  end;
  if ok then raise exception 'FAIL % uninvited user saved a language', v_check; end if;

  -- ============================================================ plan board (migration 005)
  -- Own project and tasks (ids above); expected dates come from hq_next_due or from today in
  -- Tashkent, never from literals, so the suite does not rot. Only the pure hq_next_due cases
  -- use literal dates, because they pass today explicitly.
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);

  v_check := 'plan_next_due';
  for r in select * from (values
      ('daily',      '2026-12-06', '2026-12-07', '2026-12-07'),
      ('every:3',    '2026-12-01', '2026-12-07', '2026-12-07'),
      ('weekly:1,4', '2026-12-07', '2026-12-07', '2026-12-10'),  -- Monday -> Thursday
      ('monthly:31', '2027-01-31', '2027-01-01', '2027-02-28'),
      ('monthly:31', '2027-02-28', '2027-01-01', '2027-03-31'),
      ('monthly:31', '2028-01-31', '2028-01-01', '2028-02-29'),  -- leap year
      ('monthly:5',  '2026-09-05', '2026-12-07', '2027-01-05')   -- catch-up
    ) as c(rule, prev, today, want) loop
    v_date := public.hq_next_due(r.rule, r.prev::date, r.today::date);
    if v_date is distinct from r.want::date then
      raise exception 'FAIL % % from % today % = % (want %)', v_check, r.rule, r.prev, r.today, v_date, r.want;
    end if;
  end loop;
  -- More than 1000 steps from today raises instead of looping on.
  begin
    perform public.hq_next_due('daily', '2000-01-01', '2026-12-07');
    ok := true;
  exception when program_limit_exceeded then ok := false;
  end;
  if ok then raise exception 'FAIL % 1000-step cap did not raise', v_check; end if;

  v_check := 'plan_repeat_rule_check';
  insert into public.projects (id, name, stage) values (pr4, 'RLS plan board', 'building');
  foreach v_text in array array['weekly:9', 'weekly:0', 'weekly:1,', 'monthly:0', 'monthly:32', 'every:0', 'every:1000', 'hourly', 'daily '] loop
    begin
      insert into public.tasks (project_id, title, assignee_id, due_date, repeat_rule)
        values (pr4, 'bad rule', p_owner, v_today, v_text);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % rule % was accepted', v_check, v_text; end if;
  end loop;

  v_check := 'plan_repeat_fill';
  insert into public.tasks (id, project_id, title, assignee_id, repeat_rule)
    values (t_fill, pr4, 'Fill rule', p_owner, 'daily');
  select due_date, series_id into v_date, v_series from public.tasks where id = t_fill;
  if v_date is distinct from v_today then raise exception 'FAIL % due_date=% (want today %)', v_check, v_date, v_today; end if;
  if v_series is null then raise exception 'FAIL % series_id is null', v_check; end if;

  v_check := 'plan_repeat_fill_service_role';
  -- The connector (service_role) creates a repeating task with no due date. tasks_plan_before is
  -- not definer, so it calls hq_next_due as service_role: that role needs EXECUTE on it.
  set local role service_role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('request.headers', json_build_object('x-hq-actor', 'claude')::text, true);
  insert into public.tasks (id, project_id, title, assignee_id, repeat_rule, created_by)
    values (t_svc, pr4, 'Connector monthly', p_owner, 'monthly:5', p_owner);
  select due_date, series_id into v_date, v_series from public.tasks where id = t_svc;
  v_want := public.hq_next_due('monthly:5', v_today - 1, v_today);
  if v_date is distinct from v_want then raise exception 'FAIL % due_date=% (want %)', v_check, v_date, v_want; end if;
  if v_series is null then raise exception 'FAIL % series_id is null', v_check; end if;
  perform set_config('request.headers', '', true);
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);

  v_check := 'plan_series_id_db_managed';
  -- A signed-in user never writes series_id. The forged one below names t_fill's series on the
  -- same due date, so keeping it would also collide on tasks_series_due_uidx. (The definer insert
  -- of the next task still copies series_id: rls_repeat_no_duplicate and rls_repeat_by_friend.)
  select series_id into v_series from public.tasks where id = t_fill;
  insert into public.tasks (id, project_id, title, assignee_id, due_date, repeat_rule, series_id)
    values (t_ser1, pr4, 'Forged series', p_owner, v_today, 'daily', v_series);
  select series_id into v_uuid from public.tasks where id = t_ser1;
  if v_uuid is null then raise exception 'FAIL % repeating insert got no series_id', v_check; end if;
  if v_uuid = v_series then raise exception 'FAIL % insert kept the forged series_id', v_check; end if;
  insert into public.tasks (id, project_id, title, assignee_id, series_id)
    values (t_ser2, pr4, 'Forged, not repeating', p_owner, v_series);
  select series_id into v_next from public.tasks where id = t_ser2;
  if v_next is not null then raise exception 'FAIL % non-repeating insert kept series_id %', v_check, v_next; end if;
  update public.tasks set series_id = v_series where id = t_ser1;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % update rows=%', v_check, n; end if;
  select series_id into v_next from public.tasks where id = t_ser1;
  if v_next is distinct from v_uuid then raise exception 'FAIL % update changed series_id to %', v_check, v_next; end if;
  update public.tasks set series_id = null where id = t_ser1;
  select series_id into v_next from public.tasks where id = t_ser1;
  if v_next is distinct from v_uuid then raise exception 'FAIL % update cleared series_id (%)', v_check, v_next; end if;
  update public.tasks set series_id = gen_random_uuid() where id = t_ser2;
  select series_id into v_next from public.tasks where id = t_ser2;
  if v_next is not null then raise exception 'FAIL % update set series_id on a non-repeating task (%)', v_check, v_next; end if;

  v_check := 'rls_repeat_no_duplicate';
  insert into public.tasks (id, project_id, title, assignee_id, due_date)
    values (t_rep1, pr4, 'Monthly on the 5th', p_owner, v_today - 2);
  update public.tasks set repeat_rule = 'monthly:5' where id = t_rep1;
  select series_id into v_series from public.tasks where id = t_rep1;
  if v_series is null then raise exception 'FAIL % series_id not set on update', v_check; end if;
  v_date := public.hq_next_due('monthly:5', v_today - 2, v_today);
  update public.tasks set status = 'done' where id = t_rep1;
  update public.tasks set status = 'todo' where id = t_rep1;
  update public.tasks set status = 'done' where id = t_rep1;
  select count(*) into n from public.tasks where series_id = v_series;
  if n <> 2 then raise exception 'FAIL % rows in series=% (want 2)', v_check, n; end if;
  select count(*) into n from public.tasks where series_id = v_series and status <> 'done' and due_date = v_date;
  if n <> 1 then raise exception 'FAIL % open next tasks due %=% (want 1)', v_check, v_date, n; end if;
  select count(*) into n from public.tasks where series_id = v_series and status <> 'done';
  if n <> 1 then raise exception 'FAIL % open tasks in series=% (want 1)', v_check, n; end if;

  v_check := 'rls_repeat_cross_day_no_duplicate';
  -- A re-tick on another day would compute a different next due date, so the unique index alone
  -- cannot catch it. Simulate it: push the generated next task past what a re-tick would give.
  insert into public.tasks (id, project_id, title, assignee_id, due_date, repeat_rule)
    values (t_rep3, pr4, 'Daily cross-day', p_owner, v_today - 3, 'daily');
  select series_id into v_series from public.tasks where id = t_rep3;
  update public.tasks set status = 'done' where id = t_rep3;
  update public.tasks set due_date = v_today + 1 where series_id = v_series and id <> t_rep3;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % moved next rows=%', v_check, n; end if;
  update public.tasks set status = 'todo' where id = t_rep3;
  update public.tasks set status = 'done' where id = t_rep3;
  select count(*) into n from public.tasks where series_id = v_series;
  if n <> 2 then raise exception 'FAIL % rows in series=% (want 2)', v_check, n; end if;
  select count(*) into n from public.tasks where series_id = v_series and status <> 'done';
  if n <> 1 then raise exception 'FAIL % open tasks in series=% (want 1)', v_check, n; end if;

  v_check := 'rls_repeat_by_friend';
  insert into public.tasks (id, project_id, title, notes, assignee_id, visibility, due_date, repeat_rule, money_flag)
    values (t_rep2, pr4, 'Friend repeats', 'keep me', p_f1, 'board', v_today, 'weekly:1,4', true);
  select series_id, created_by into v_series, v_uuid from public.tasks where id = t_rep2;
  if v_uuid is distinct from p_owner then raise exception 'FAIL % original created_by=% (want owner)', v_check, v_uuid; end if;
  v_date := public.hq_next_due('weekly:1,4', v_today, v_today);
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  update public.tasks set status = 'done' where id = t_rep2;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % friend tick rows=%', v_check, n; end if;
  select id into v_next from public.tasks where series_id = v_series and id <> t_rep2;
  if v_next is null then raise exception 'FAIL % friend cannot see the next task', v_check; end if;
  select count(*) into n from public.tasks
    where id = v_next and assignee_id = p_f1 and status = 'todo' and due_date = v_date
      and title = 'Friend repeats' and notes = 'keep me' and visibility = 'board' and money_flag
      and repeat_rule = 'weekly:1,4' and created_by is not distinct from v_uuid;
  if n <> 1 then raise exception 'FAIL % next task fields not copied as expected', v_check; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  select actor into v_text from public.activity_log
    where table_name = 'tasks' and row_id = v_next and action = 'insert';
  if v_text is distinct from p_f1::text then raise exception 'FAIL % insert actor=% (want friend %)', v_check, v_text, p_f1; end if;
  select actor into v_text from public.activity_log
    where table_name = 'tasks' and row_id = t_rep2 and action = 'update' and after ->> 'status' = 'done';
  if v_text is distinct from p_f1::text then raise exception 'FAIL % tick actor=% (want friend %)', v_check, v_text, p_f1; end if;
  -- The friend still cannot change the rule themselves.
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  begin
    update public.tasks set repeat_rule = 'daily' where id = v_next;
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % friend changed repeat_rule', v_check; end if;

  -- ============================================================ private plans (migration 006)
  -- A plan (task_plans row) belongs to its person: nobody else reads or writes it. "Nothing was
  -- written" is counted as service_role, which bypasses RLS, so it covers every person's rows.
  v_check := 'plan_column_gone';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  select count(*) into n from information_schema.columns
   where table_schema = 'public' and table_name = 'tasks' and column_name = 'do_on';
  if n <> 0 then raise exception 'FAIL % tasks.do_on still exists', v_check; end if;

  v_check := 'rls_plans_private';
  insert into public.tasks (id, project_id, title, assignee_id, visibility)
    values (t_do1, pr4, 'Friend plans', p_f1, 'board');
  -- Islom cofounds P1 only; make him a cofounder of the plan board project for this check.
  insert into public.project_members (project_id, person_id, role) values (pr4, p_islom, 'cofounder');
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  insert into public.task_plans (task_id, do_on) values (t_do1, v_today + 1);
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % friend plan rows=%', v_check, n; end if;
  select count(*) into n from public.task_plans;
  if n <> 1 then raise exception 'FAIL % friend sees % plans (want 1)', v_check, n; end if;
  select count(*) into n from public.task_plans where task_id = t_do1 and person_id = p_f1 and do_on = v_today + 1;
  if n <> 1 then raise exception 'FAIL % plan not saved as the friend''s own', v_check; end if;
  -- The app's upsert (on conflict task_id, person_id; person_id from the default) moves the day.
  insert into public.task_plans (task_id, do_on) values (t_do1, v_today + 2)
    on conflict (task_id, person_id) do update set do_on = excluded.do_on;
  select count(*) into n from public.task_plans where task_id = t_do1 and do_on = v_today + 2;
  if n <> 1 then raise exception 'FAIL % upsert did not move the plan', v_check; end if;
  -- The owner and the cofounder both see the task, but not the friend's plan on it.
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  select count(*) into n from public.tasks where id = t_do1;           if n <> 1 then raise exception 'FAIL % owner cannot see the task', v_check; end if;
  select count(*) into n from public.task_plans where task_id = t_do1; if n <> 0 then raise exception 'FAIL % owner sees the friend plan', v_check; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
  select count(*) into n from public.tasks where id = t_do1;           if n <> 1 then raise exception 'FAIL % cofounder cannot see the task', v_check; end if;
  select count(*) into n from public.task_plans where task_id = t_do1; if n <> 0 then raise exception 'FAIL % cofounder sees the friend plan', v_check; end if;

  v_check := 'rls_plans_who_may_plan';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  insert into public.tasks (id, project_id, title, assignee_id, visibility)
    values (t_do2, pr4, 'Owner plans', p_owner, 'board');
  insert into public.tasks (id, project_id, title) values (t_do3, null, 'Personal plan, no assignee');
  -- Each refused write either raises or writes 0 rows.
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  begin
    insert into public.task_plans (task_id, do_on) values (t_do2, v_today);
    get diagnostics n = row_count;
    ok := n > 0;
  exception when insufficient_privilege or check_violation then ok := false;
  end;
  if ok then raise exception 'FAIL % friend planned a task assigned to the owner', v_check; end if;
  begin
    insert into public.task_plans (task_id, person_id, do_on) values (t_do1, p_owner, v_today);
    get diagnostics n = row_count;
    ok := n > 0;
  exception when insufficient_privilege or check_violation then ok := false;
  end;
  if ok then raise exception 'FAIL % friend wrote a plan in the owner''s name', v_check; end if;
  begin
    update public.task_plans set person_id = p_owner where task_id = t_do1;
    get diagnostics n = row_count;
    ok := n > 0;
  exception when insufficient_privilege or check_violation then ok := false;
  end;
  if ok then raise exception 'FAIL % friend handed their plan to the owner', v_check; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do2;
  set local role authenticated;
  if n <> 0 then raise exception 'FAIL % plans on the owner task=% (want 0)', v_check, n; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do1;
  set local role authenticated;
  if n <> 1 then raise exception 'FAIL % plans on the friend task=% (want 1)', v_check, n; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do1 and person_id = p_f1 and do_on = v_today + 2;
  set local role authenticated;
  if n <> 1 then raise exception 'FAIL % the friend''s own plan changed', v_check; end if;
  -- The owner plans his personal task with no assignee, but not a friend's project task.
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  insert into public.task_plans (task_id, do_on) values (t_do3, v_today);
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % owner personal plan rows=%', v_check, n; end if;
  begin
    insert into public.task_plans (task_id, do_on) values (t_do1, v_today);
    get diagnostics n = row_count;
    ok := n > 0;
  exception when insufficient_privilege or check_violation then ok := false;
  end;
  if ok then raise exception 'FAIL % owner planned a friend''s project task', v_check; end if;
  -- The friend can neither see, move nor delete the owner's plan.
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  select count(*) into n from public.task_plans; if n <> 1 then raise exception 'FAIL % friend sees % plans (want 1)', v_check, n; end if;
  update public.task_plans set do_on = v_today + 3 where task_id = t_do3;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % friend moved the owner plan', v_check; end if;
  delete from public.task_plans where task_id = t_do3;
  get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % friend deleted the owner plan', v_check; end if;

  v_check := 'rls_plans_cleared_on_move';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  -- A title edit that resends the same assignee and project (as a full-row save does) keeps it.
  update public.tasks set title = 'Friend plans (renamed)', assignee_id = p_f1, project_id = pr4 where id = t_do1;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % edit rows=%', v_check, n; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do1;
  set local role authenticated;
  if n <> 1 then raise exception 'FAIL % plan lost on a plain edit (rows=%)', v_check, n; end if;
  -- Reassigning deletes the friend's plan; assigning back does not bring it back.
  update public.tasks set assignee_id = p_owner where id = t_do1;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do1;
  set local role authenticated;
  if n <> 0 then raise exception 'FAIL % plan kept after reassign (rows=%)', v_check, n; end if;
  update public.tasks set assignee_id = p_f1 where id = t_do1;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do1;
  set local role authenticated;
  if n <> 0 then raise exception 'FAIL % stale plan back after assigning back (rows=%)', v_check, n; end if;
  -- Moving the owner's planned personal task into a project deletes his plan.
  update public.tasks set project_id = pr4 where id = t_do3;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_do3;
  set local role authenticated;
  if n <> 0 then raise exception 'FAIL % plan kept after personal -> project (rows=%)', v_check, n; end if;

  v_check := 'rls_plans_not_logged';
  insert into public.task_plans (task_id, do_on) values (t_do2, v_today);
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % owner plan rows=%', v_check, n; end if;
  select count(*) into n from public.activity_log where table_name = 'task_plans';
  if n <> 0 then raise exception 'FAIL % activity_log has % task_plans rows', v_check, n; end if;
  select count(*) into n from public.activity_log where before ? 'do_on' or after ? 'do_on';
  if n <> 0 then raise exception 'FAIL % activity_log still holds do_on in % rows', v_check, n; end if;

  v_check := 'rls_plan_write_keeps_task_updated_at';
  -- The tasks trigger sets updated_at := now() (the transaction's start), so the task is inserted
  -- with an updated_at in the past: a plan write that touched tasks would move it to now().
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  insert into public.tasks (id, project_id, title, assignee_id, visibility, updated_at)
    values (t_up, pr4, 'Plan write leaves updated_at', p_f1, 'board', now() - interval '1 day');
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  select updated_at into v_ts from public.tasks where id = t_up;
  if v_ts is null or v_ts >= now() - interval '1 hour' then raise exception 'FAIL % setup: updated_at=%', v_check, v_ts; end if;
  insert into public.task_plans (task_id, do_on) values (t_up, v_today + 1)
    on conflict (task_id, person_id) do update set do_on = excluded.do_on;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % plan insert rows=%', v_check, n; end if;
  insert into public.task_plans (task_id, do_on) values (t_up, v_today + 2)
    on conflict (task_id, person_id) do update set do_on = excluded.do_on;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % plan update rows=%', v_check, n; end if;
  select updated_at into v_ts2 from public.tasks where id = t_up;
  if v_ts2 is distinct from v_ts then raise exception 'FAIL % tasks.updated_at moved from % to % by a plan write', v_check, v_ts, v_ts2; end if;

  v_check := 'rls_plans_cascade';
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  insert into public.tasks (id, project_id, title, assignee_id, visibility)
    values (t_cas, pr4, 'Plan goes with the task', p_f1, 'board');
  perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
  insert into public.task_plans (task_id, do_on) values (t_cas, v_today);
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % plan rows=%', v_check, n; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_cas;
  set local role authenticated;
  if n <> 1 then raise exception 'FAIL % setup: plans on the task=% (want 1)', v_check, n; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  delete from public.tasks where id = t_cas;
  get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % task delete rows=%', v_check, n; end if;
  set local role service_role;
  select count(*) into n from public.task_plans where task_id = t_cas;
  set local role authenticated;
  if n <> 0 then raise exception 'FAIL % plans left after the task was deleted (rows=%)', v_check, n; end if;

  v_check := 'rls_repeat_after_moved_back';
  -- Ticking an occurrence done creates the next one unless another occurrence is still open.
  insert into public.tasks (id, project_id, title, assignee_id, due_date, repeat_rule)
    values (t_mb1, pr4, 'Daily, first moved back', p_owner, v_today - 3, 'daily');
  select series_id into v_series from public.tasks where id = t_mb1;
  update public.tasks set status = 'done' where id = t_mb1;
  select id into v_next from public.tasks where series_id = v_series and id <> t_mb1;
  if v_next is null then raise exception 'FAIL % first tick created no next occurrence', v_check; end if;
  update public.tasks set status = 'done' where id = v_next;
  update public.tasks set status = 'todo', due_date = v_today - 5 where id = t_mb1;
  update public.tasks set status = 'done' where id = t_mb1;
  select count(*) into n from public.tasks where series_id = v_series and status <> 'done';
  if n <> 1 then raise exception 'FAIL % open occurrences=% (want 1)', v_check, n; end if;
  select count(*) into n from public.tasks
   where series_id = v_series and status <> 'done'
     and due_date > (select max(due_date) from public.tasks where series_id = v_series and status = 'done');
  if n <> 1 then raise exception 'FAIL % open occurrence is not after the done ones', v_check; end if;
  -- v2's gap: the open occurrence is moved before a done sibling, then ticked. v2 saw a later
  -- occurrence and stopped, ending the series; stepping from that occurrence's own due date
  -- would land on the done sibling's (series_id, due_date) and be dropped by ON CONFLICT.
  insert into public.tasks (id, project_id, title, assignee_id, due_date, repeat_rule)
    values (t_mb2, pr4, 'Daily, open one moved back', p_owner, v_today, 'daily');
  select series_id into v_series from public.tasks where id = t_mb2;
  update public.tasks set status = 'done' where id = t_mb2;
  select id into v_next from public.tasks where series_id = v_series and id <> t_mb2;
  if v_next is null then raise exception 'FAIL % gap: first tick created no next occurrence', v_check; end if;
  update public.tasks set due_date = v_today - 5 where id = v_next;
  update public.tasks set status = 'done' where id = v_next;
  select count(*) into n from public.tasks where series_id = v_series and status <> 'done';
  if n <> 1 then raise exception 'FAIL % gap: open occurrences=% (want 1)', v_check, n; end if;
  select count(*) into n from public.tasks
   where series_id = v_series and status <> 'done'
     and due_date > (select max(due_date) from public.tasks where series_id = v_series and status = 'done');
  if n <> 1 then raise exception 'FAIL % gap: open occurrence is not after the done ones', v_check; end if;

  -- ============================================================ signed in, no people row
  v_check := 'rls_uninvited_sees_nothing';
  perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
  foreach v_tbl in array array['people', 'people_basic', 'projects', 'project_members', 'tasks', 'task_comments',
                               'money_entries', 'goals', 'usd_rates', 'activity_log', 'task_plans'] loop
    execute format('select count(*) from public.%I', v_tbl) into n;
    if n <> 0 then raise exception 'FAIL % % rows=%', v_check, v_tbl, n; end if;
  end loop;
  select count(*) into n from public.hq_my_task_projects(); if n <> 0 then raise exception 'FAIL % my_task_projects=%', v_check, n; end if;
  begin
    insert into public.projects (name) values ('uninvited');
    ok := true;
  exception when insufficient_privilege then ok := false;
  end;
  if ok then raise exception 'FAIL % uninvited created a project', v_check; end if;

  -- ============================================================ anon role: no table, view or helper
  v_check := 'rls_anon_denied';
  set local role anon;
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  foreach v_tbl in array array['people', 'people_basic', 'projects', 'project_members', 'tasks', 'task_comments',
                               'money_entries', 'goals', 'usd_rates', 'activity_log', 'task_plans'] loop
    begin
      execute format('select count(*) from public.%I', v_tbl) into n;
      ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % anon can read % (rows=%)', v_check, v_tbl, n; end if;
  end loop;
  foreach v_text in array array['public.hq_me()', 'public.hq_is_owner()', 'public.hq_is_cofounder(null)',
                                'public.hq_can_see_board(null)', 'public.hq_can_create_projects()',
                                'public.hq_is_my_task_in(null, null)', 'public.hq_my_task_projects()',
                                'public.hq_set_my_language(''en'')',
                                'public.hq_next_due(''daily'', current_date, current_date)'] loop
    begin
      -- Select the value itself: an unused stable call can be planned away, skipping the check.
      execute 'select (' || v_text || ')::text' into v_tbl;
      ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % anon can execute %', v_check, v_text; end if;
  end loop;

  -- ============================================================ auto-intake inbox (migration 007)
  -- Two owner-only tables of proposed changes and the function that applies a card. Rows are made
  -- as service_role (the connector); everything else is checked as the identities above. This
  -- section has its own block and names, so it only adds to the suite. Expected errors are caught
  -- with `exception when others` and compared by sqlstate and message.
  -- The tasks trigger sets updated_at := now() (the transaction's start). So a task a card should
  -- find "unchanged" is inserted with an updated_at in the past, which is also the card's baseline,
  -- and a "changed since" task is changed after its card was made, which moves updated_at to now().
  declare
    i_ev     constant jsonb := '[{"source":"telegram","ref":"rls-test","at":"2026-12-08T21:40:00Z","snippet":"s"}]';
    ir1      constant uuid := '12000000-0000-4000-8000-000000000001';
    ic_own   constant uuid := '11000000-0000-4000-8000-000000000001';
    ic_fp1   constant uuid := '11000000-0000-4000-8000-000000000002';
    ic_fp2   constant uuid := '11000000-0000-4000-8000-000000000003';
    ic_chk   constant uuid := '11000000-0000-4000-8000-000000000004';
    ic_nt1   constant uuid := '11000000-0000-4000-8000-000000000011';
    ic_nt2   constant uuid := '11000000-0000-4000-8000-000000000012';
    ic_nt3   constant uuid := '11000000-0000-4000-8000-000000000013';
    ic_nt4   constant uuid := '11000000-0000-4000-8000-000000000014';
    ic_nt5   constant uuid := '11000000-0000-4000-8000-000000000015';
    ic_nt6   constant uuid := '11000000-0000-4000-8000-000000000016';
    ic_nt7   constant uuid := '11000000-0000-4000-8000-000000000017';
    ic_nt8   constant uuid := '11000000-0000-4000-8000-000000000018';
    ic_nt9   constant uuid := '11000000-0000-4000-8000-000000000019';
    ic_nt10  constant uuid := '11000000-0000-4000-8000-00000000001a';
    ic_md1   constant uuid := '11000000-0000-4000-8000-000000000021';
    ic_md2   constant uuid := '11000000-0000-4000-8000-000000000022';
    ic_md3   constant uuid := '11000000-0000-4000-8000-000000000023';
    ic_md4   constant uuid := '11000000-0000-4000-8000-000000000024';
    ic_md5   constant uuid := '11000000-0000-4000-8000-000000000025';
    ic_ss1   constant uuid := '11000000-0000-4000-8000-000000000031';
    ic_ss2   constant uuid := '11000000-0000-4000-8000-000000000032';
    ic_ss3   constant uuid := '11000000-0000-4000-8000-000000000033';
    ic_ss4   constant uuid := '11000000-0000-4000-8000-000000000034';
    ic_ss5   constant uuid := '11000000-0000-4000-8000-000000000035';
    ic_np1   constant uuid := '11000000-0000-4000-8000-000000000041';
    ic_no1   constant uuid := '11000000-0000-4000-8000-000000000051';
    ic_no2   constant uuid := '11000000-0000-4000-8000-000000000052';
    ic_no3   constant uuid := '11000000-0000-4000-8000-000000000053';
    ic_none  constant uuid := '11000000-0000-4000-8000-0000000000ff';
    tk_md1   constant uuid := '13000000-0000-4000-8000-000000000021';
    tk_md2   constant uuid := '13000000-0000-4000-8000-000000000022';
    tk_md3   constant uuid := '13000000-0000-4000-8000-000000000023';
    tk_md4   constant uuid := '13000000-0000-4000-8000-000000000024';
    tk_md5   constant uuid := '13000000-0000-4000-8000-000000000025';
    tk_ss1   constant uuid := '13000000-0000-4000-8000-000000000031';
    tk_ss2   constant uuid := '13000000-0000-4000-8000-000000000032';
    tk_ss3   constant uuid := '13000000-0000-4000-8000-000000000033';
    tk_ss4   constant uuid := '13000000-0000-4000-8000-000000000034';
    tk_no    constant uuid := '13000000-0000-4000-8000-000000000051';
    pr_gone  constant uuid := '14000000-0000-4000-8000-0000000000ee';
    v_st     text;
    v_res    jsonb;
    v_uid    uuid;
    v_tid    uuid;
    v_cid    uuid;
  begin
    -- ---------------------------------------------------------- rows made by the connector
    v_check := 'rls_intake_owner_only';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    insert into public.intake_runs (id, trigger, window_from, window_to, actor)
      values (ir1, 'manual', now() - interval '7 days', now(), 'rls-test');
    insert into public.intake_proposals (id, run_id, kind, fingerprint, summary, reason, confidence, payload, evidence)
      values (ic_own, ir1, 'new_task', 'rls-intake-own', 'Visible to the owner only', 'rls', 'high', '{"title":"x"}', i_ev);

    -- Stored grants and policies: nothing for anon or PUBLIC; authenticated reads and updates and
    -- nothing else; exactly one select and one update policy, both owner only.
    foreach v_tbl in array array['intake_runs', 'intake_proposals'] loop
      if has_table_privilege('anon', 'public.' || v_tbl, 'select,insert,update,delete,truncate,references,trigger') then
        raise exception 'FAIL % anon holds a privilege on %', v_check, v_tbl;
      end if;
      select count(*) into n from pg_class c cross join lateral aclexplode(c.relacl) a
       where c.oid = ('public.' || v_tbl)::regclass and a.grantee = 0;
      if n <> 0 then raise exception 'FAIL % PUBLIC holds a privilege on %', v_check, v_tbl; end if;
      if not has_table_privilege('authenticated', 'public.' || v_tbl, 'select')
         or not has_table_privilege('authenticated', 'public.' || v_tbl, 'update') then
        raise exception 'FAIL % authenticated lacks select or update on %', v_check, v_tbl;
      end if;
      if has_table_privilege('authenticated', 'public.' || v_tbl, 'insert,delete,truncate,references,trigger') then
        raise exception 'FAIL % authenticated holds more than select and update on %', v_check, v_tbl;
      end if;
      if not has_table_privilege('service_role', 'public.' || v_tbl, 'select')
         or not has_table_privilege('service_role', 'public.' || v_tbl, 'insert')
         or not has_table_privilege('service_role', 'public.' || v_tbl, 'update')
         or not has_table_privilege('service_role', 'public.' || v_tbl, 'delete') then
        raise exception 'FAIL % service_role lacks DML on %', v_check, v_tbl;
      end if;
      select count(*) into n from pg_policies where schemaname = 'public' and tablename = v_tbl;
      if n <> 2 then raise exception 'FAIL % % has % policies (want 2)', v_check, v_tbl, n; end if;
      select count(*) into n from pg_policies
       where schemaname = 'public' and tablename = v_tbl and roles = array['authenticated']::name[]
         and ((cmd = 'SELECT' and qual like '%hq_is_owner()%')
              or (cmd = 'UPDATE' and qual like '%hq_is_owner()%' and with_check like '%hq_is_owner()%'));
      if n <> 2 then raise exception 'FAIL % % policies are not owner-only select + update (%)', v_check, v_tbl, n; end if;
    end loop;

    -- The owner reads and updates, but nobody (the owner included) inserts, deletes or truncates
    -- as authenticated: those are the connector's.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.intake_runs where id = ir1;        if n <> 1 then raise exception 'FAIL % owner sees % runs (want 1)', v_check, n; end if;
    select count(*) into n from public.intake_proposals where id = ic_own; if n <> 1 then raise exception 'FAIL % owner sees % cards (want 1)', v_check, n; end if;
    update public.intake_proposals set summary = 'Edited by the owner' where id = ic_own;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % owner card update rows=%', v_check, n; end if;
    update public.intake_runs set status = 'ok', finished_at = now() where id = ir1;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % owner run update rows=%', v_check, n; end if;

    foreach v_uid in array array[u_owner, u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      foreach v_tbl in array array['intake_runs', 'intake_proposals'] loop
        foreach v_text in array array['insert into public.% default values', 'delete from public.%', 'truncate public.%'] loop
          begin
            execute replace(v_text, '%', v_tbl);
            ok := true;
          exception when insufficient_privilege then ok := false;
          end;
          if ok then raise exception 'FAIL % user % ran "%" on %', v_check, v_uid, v_text, v_tbl; end if;
        end loop;
      end loop;
    end loop;

    -- A row made as service_role is invisible to everyone but the owner: the cofounder, both
    -- friends and the signed-in user with no people row see 0 rows and update 0 rows.
    foreach v_uid in array array[u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      select count(*) into n from public.intake_proposals; if n <> 0 then raise exception 'FAIL % user % sees % cards', v_check, v_uid, n; end if;
      select count(*) into n from public.intake_runs;      if n <> 0 then raise exception 'FAIL % user % sees % runs', v_check, v_uid, n; end if;
      update public.intake_proposals set status = 'dismissed', summary = 'hijack';
      get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % user % updated % cards', v_check, v_uid, n; end if;
      update public.intake_runs set status = 'failed', actor = 'hijack';
      get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL % user % updated % runs', v_check, v_uid, n; end if;
    end loop;

    set local role anon;
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    foreach v_tbl in array array['intake_runs', 'intake_proposals'] loop
      foreach v_text in array array['select count(*) from public.%', 'update public.% set status = ''failed''',
                                    'insert into public.% default values', 'delete from public.%'] loop
        begin
          execute replace(v_text, '%', v_tbl);
          ok := true;
        exception when insufficient_privilege then ok := false;
        end;
        if ok then raise exception 'FAIL % anon ran "%" on %', v_check, v_text, v_tbl; end if;
      end loop;
    end loop;

    -- The owner's rows are as the owner left them.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.intake_proposals where id = ic_own and status = 'open' and summary = 'Edited by the owner';
    if n <> 1 then raise exception 'FAIL % a card was changed by someone else', v_check; end if;
    select count(*) into n from public.intake_runs where id = ir1 and status = 'ok' and actor = 'rls-test';
    if n <> 1 then raise exception 'FAIL % a run was changed by someone else', v_check; end if;

    -- ---------------------------------------------------------- one open card per fingerprint
    v_check := 'rls_intake_unique_open_fingerprint';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    insert into public.intake_proposals (id, kind, fingerprint, summary, reason, confidence, payload, evidence)
      values (ic_fp1, 'new_task', 'rls-intake-dup', 'First', 'rls', 'high', '{"title":"x"}', i_ev);
    begin
      insert into public.intake_proposals (id, kind, fingerprint, summary, reason, confidence, payload, evidence)
        values (ic_fp2, 'new_task', 'rls-intake-dup', 'Second', 'rls', 'high', '{"title":"x"}', i_ev);
      ok := true;
    exception when others then ok := false; v_st := sqlstate;
    end;
    if ok or v_st <> '23505' then raise exception 'FAIL % second open card: ok=% state=%', v_check, ok, v_st; end if;
    update public.intake_proposals set status = 'dismissed', decided_at = now(), dismiss_reason = 'not_a_task' where id = ic_fp1;
    insert into public.intake_proposals (id, kind, fingerprint, summary, reason, confidence, payload, evidence)
      values (ic_fp2, 'new_task', 'rls-intake-dup', 'Second', 'rls', 'high', '{"title":"x"}', i_ev);
    begin
      update public.intake_proposals set status = 'open' where id = ic_fp1;
      ok := true;
    exception when others then ok := false; v_st := sqlstate;
    end;
    if ok or v_st <> '23505' then raise exception 'FAIL % reopening a dismissed card next to an open one: ok=% state=%', v_check, ok, v_st; end if;

    v_check := 'rls_intake_constraints';
    insert into public.intake_proposals (id, kind, fingerprint, summary, reason, confidence, payload, evidence)
      values (ic_chk, 'new_task', 'rls-intake-chk', 'Checks', 'rls', 'high', '{"title":"x"}', i_ev);
    foreach v_text in array array['kind = ''bogus''', 'status = ''bogus''', 'confidence = ''low''',
                                  'dismiss_reason = ''bogus''', 'evidence = ''[]''::jsonb',
                                  'evidence = ''{}''::jsonb', 'evidence = ''null''::jsonb'] loop
      begin
        execute format('update public.intake_proposals set %s where id = %L', v_text, ic_chk);
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % intake_proposals accepted: %', v_check, v_text; end if;
    end loop;
    foreach v_text in array array['trigger = ''hourly''', 'status = ''bogus'''] loop
      begin
        execute format('update public.intake_runs set %s where id = %L', v_text, ir1);
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % intake_runs accepted: %', v_check, v_text; end if;
    end loop;

    -- ---------------------------------------------------------- fixture for the Accept checks
    -- Tasks are made by the owner (project P1, so the cofounder could write to them, which makes
    -- the non-owner checks real). A past updated_at stands for "when the card was made".
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    insert into public.tasks (id, project_id, title, assignee_id, status, updated_at) values
      (tk_md1, pr1, 'Intake mark-done target',  p_owner, 'todo', now() - interval '1 day'),
      (tk_md2, pr1, 'Intake deleted target',    p_owner, 'todo', now() - interval '1 day'),
      (tk_md3, pr1, 'Intake changed target',    p_owner, 'todo', now() - interval '2 days'),
      (tk_md4, pr1, 'Intake finished target',   p_owner, 'done', now() - interval '1 day'),
      (tk_md5, pr1, 'Intake no-baseline target', p_owner, 'todo', now() - interval '1 day'),
      (tk_ss1, pr1, 'Intake status target',     p_owner, 'todo', now() - interval '1 day'),
      (tk_ss2, pr1, 'Intake blocked target',    p_owner, 'todo', now() - interval '1 day'),
      (tk_ss3, pr1, 'Intake finished status',   p_owner, 'done', now() - interval '1 day'),
      (tk_ss4, pr1, 'Intake changed status',    p_owner, 'todo', now() - interval '2 days'),
      (tk_no,  pr1, 'Intake non-owner target',  p_owner, 'todo', now() - interval '1 day');

    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    insert into public.intake_proposals (id, run_id, kind, fingerprint, summary, reason, confidence, payload, baseline, evidence)
    select c.id, ir1, c.kind, 'rls-intake-' || c.id::text, 'RLS intake card', 'rls', 'high', c.payload, c.baseline, i_ev
    from (values
      (ic_nt1,  'new_task', jsonb_build_object('title', 'Intake task one', 'project_id', pr1, 'waiting_flag', false), null::timestamptz),
      (ic_nt2,  'new_task', jsonb_build_object('title', 'Intake waiting on Islombek', 'project_id', pr1, 'waiting_flag', true), null),
      (ic_nt3,  'new_task', jsonb_build_object('title', 'Intake original title', 'project_id', pr1, 'waiting_flag', false), null),
      (ic_nt4,  'new_task', jsonb_build_object('title', 'Intake bad override', 'project_id', pr1, 'waiting_flag', false), null),
      -- fields outside the whitelist inside the payload itself: none of them may be applied
      (ic_nt5,  'new_task', jsonb_build_object('title', 'Intake smuggled', 'project_id', pr1, 'status', 'done',
                  'visibility', 'board', 'money_flag', true, 'created_by', p_f1, 'repeat_rule', 'daily', 'position', 99), null),
      (ic_nt6,  'new_task', jsonb_build_object('title', 'Intake for the friend', 'project_id', pr1, 'waiting_flag', false), null),
      (ic_nt7,  'new_task', jsonb_build_object('title', 'Intake personal'), null),
      (ic_nt8,  'new_task', jsonb_build_object('title', 'Intake ghost project', 'project_id', pr_gone, 'waiting_flag', false), null),
      (ic_nt9,  'new_task', jsonb_build_object('title', 'Intake explicit no assignee', 'project_id', pr1, 'waiting_flag', false), null),
      (ic_nt10, 'new_task', jsonb_build_object('title', 'Intake full', 'notes', 'A short paraphrase', 'project_id', pr1,
                  'area', 'tech', 'due_date', '2031-05-05', 'waiting_flag', false), null),
      (ic_md1,  'mark_done', jsonb_build_object('task_id', tk_md1), (select updated_at from public.tasks where id = tk_md1)),
      (ic_md2,  'mark_done', jsonb_build_object('task_id', tk_md2), (select updated_at from public.tasks where id = tk_md2)),
      (ic_md3,  'mark_done', jsonb_build_object('task_id', tk_md3), (select updated_at from public.tasks where id = tk_md3)),
      -- a baseline that differs from the task's updated_at, on a task that is already done
      (ic_md4,  'mark_done', jsonb_build_object('task_id', tk_md4), now() - interval '3 days'),
      (ic_md5,  'mark_done', jsonb_build_object('task_id', tk_md5), null),
      (ic_ss1,  'set_status', jsonb_build_object('task_id', tk_ss1, 'status', 'doing'), (select updated_at from public.tasks where id = tk_ss1)),
      (ic_ss2,  'set_status', jsonb_build_object('task_id', tk_ss2, 'status', 'doing'), (select updated_at from public.tasks where id = tk_ss2)),
      (ic_ss3,  'set_status', jsonb_build_object('task_id', tk_ss3, 'status', 'doing'), (select updated_at from public.tasks where id = tk_ss3)),
      (ic_ss4,  'set_status', jsonb_build_object('task_id', tk_ss4, 'status', 'doing'), (select updated_at from public.tasks where id = tk_ss4)),
      (ic_ss5,  'set_status', jsonb_build_object('task_id', tk_ss1, 'status', 'done'), (select updated_at from public.tasks where id = tk_ss1)),
      (ic_np1,  'new_project', jsonb_build_object('name', 'Intake project', 'description', 'Why it matters',
                  'next_step', 'Talk to Islombek', 'stage', 'paying'), null),
      (ic_no1,  'new_task', jsonb_build_object('title', 'Intake non-owner task', 'project_id', pr1, 'waiting_flag', false), null),
      (ic_no2,  'new_project', jsonb_build_object('name', 'Intake non-owner project'), null),
      (ic_no3,  'mark_done', jsonb_build_object('task_id', tk_no), (select updated_at from public.tasks where id = tk_no))
    ) as c(id, kind, payload, baseline);

    -- Things that happen to targets after their card was made.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    delete from public.tasks where id = tk_md2;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % setup: delete rows=%', v_check, n; end if;
    update public.tasks set notes = 'edited after the card' where id in (tk_md3, tk_ss4);
    get diagnostics n = row_count; if n <> 2 then raise exception 'FAIL % setup: edit rows=%', v_check, n; end if;
    select count(*) into n from public.tasks where id in (tk_md3, tk_ss4) and updated_at <= now() - interval '1 hour';
    if n <> 0 then raise exception 'FAIL % setup: updated_at did not move', v_check; end if;

    -- ---------------------------------------------------------- Accept: new_task
    v_check := 'rls_intake_accept_new_task';
    select public.hq_intake_accept(ic_nt1) into v_res;
    if v_res ->> 'table' is distinct from 'tasks' then raise exception 'FAIL % returned table %', v_check, v_res ->> 'table'; end if;
    v_tid := (v_res ->> 'id')::uuid;
    select count(*) into n from public.tasks where title = 'Intake task one';
    if n <> 1 then raise exception 'FAIL % tasks created=% (want 1)', v_check, n; end if;
    select count(*) into n from public.tasks
     where id = v_tid and title = 'Intake task one' and project_id = pr1 and assignee_id = p_owner and visibility = 'task'
       and status = 'todo' and not waiting_flag and created_by = p_owner;
    if n <> 1 then raise exception 'FAIL % the task is not owner-assigned, visibility task, todo, by the owner', v_check; end if;
    select count(*) into n from public.intake_proposals
     where id = ic_nt1 and status = 'accepted' and applied_table = 'tasks' and applied_id = v_tid and decided_at is not null;
    if n <> 1 then raise exception 'FAIL % card not marked accepted with what it applied', v_check; end if;

    -- waiting on someone: unassigned
    select public.hq_intake_accept(ic_nt2) into v_res;
    select count(*) into n from public.tasks
     where id = (v_res ->> 'id')::uuid and title = 'Intake waiting on Islombek' and assignee_id is null and waiting_flag and visibility = 'task';
    if n <> 1 then raise exception 'FAIL % waiting task is not unassigned with the flag', v_check; end if;

    -- an override wins over the payload
    select public.hq_intake_accept(ic_nt3, '{"title":"Intake edited title"}') into v_res;
    select count(*) into n from public.tasks where id = (v_res ->> 'id')::uuid and title = 'Intake edited title' and assignee_id = p_owner;
    if n <> 1 then raise exception 'FAIL % override title did not win', v_check; end if;
    select count(*) into n from public.tasks where title = 'Intake original title';
    if n <> 0 then raise exception 'FAIL % the payload title was applied too', v_check; end if;
    select count(*) into n from public.intake_proposals where id = ic_nt3 and payload ->> 'title' = 'Intake original title';
    if n <> 1 then raise exception 'FAIL % the override rewrote the stored payload', v_check; end if;

    -- a key outside the kind's whitelist is refused, and nothing is written
    begin perform public.hq_intake_accept(ic_nt4, '{"status":"done"}'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'bad_override' then raise exception 'FAIL % status override: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    foreach v_text in array array['{"title":"ok","visibility":"board"}', '{"created_by":"x"}', '{"stage":"paying"}',
                                  '{"task_id":"13000000-0000-4000-8000-000000000021"}', '{"done_at":null}'] loop
      begin perform public.hq_intake_accept(ic_nt4, v_text::jsonb); ok := true;
      exception when others then ok := false; v_st := sqlstate; end;
      if ok or v_st <> 'P0001' then raise exception 'FAIL % override % was not refused (ok=% state=%)', v_check, v_text, ok, v_st; end if;
    end loop;
    foreach v_text in array array['[]', '"title"', 'null', '1'] loop
      begin perform public.hq_intake_accept(ic_nt4, v_text::jsonb); ok := true;
      exception when others then ok := false; v_st := sqlstate; end;
      if ok or v_st <> 'P0001' then raise exception 'FAIL % non-object override % was not refused (ok=% state=%)', v_check, v_text, ok, v_st; end if;
    end loop;
    begin perform public.hq_intake_accept(ic_nt4, '{"title":"   "}'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'bad_override' then raise exception 'FAIL % blank title: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select count(*) into n from public.tasks where title = 'Intake bad override';
    if n <> 0 then raise exception 'FAIL % a refused override still wrote a task', v_check; end if;
    select count(*) into n from public.intake_proposals where id = ic_nt4 and status = 'open' and applied_id is null and decided_at is null;
    if n <> 1 then raise exception 'FAIL % a refused override changed the card', v_check; end if;

    -- payload fields outside the whitelist are not applied
    select public.hq_intake_accept(ic_nt5) into v_res;
    select count(*) into n from public.tasks
     where id = (v_res ->> 'id')::uuid and status = 'todo' and visibility = 'task' and not money_flag and repeat_rule is null
       and position = 0 and created_by = p_owner and assignee_id = p_owner and done_at is null;
    if n <> 1 then raise exception 'FAIL % a field outside the whitelist was applied', v_check; end if;

    -- an assignee_id key (even null) is honoured; without the key the default is the owner
    select public.hq_intake_accept(ic_nt6, jsonb_build_object('assignee_id', p_f1)) into v_res;
    select count(*) into n from public.tasks where id = (v_res ->> 'id')::uuid and assignee_id = p_f1;
    if n <> 1 then raise exception 'FAIL % assignee_id override not applied', v_check; end if;
    select public.hq_intake_accept(ic_nt9, '{"assignee_id":null}') into v_res;
    select count(*) into n from public.tasks where id = (v_res ->> 'id')::uuid and assignee_id is null and not waiting_flag;
    if n <> 1 then raise exception 'FAIL % explicit null assignee_id not honoured', v_check; end if;

    -- no project: a personal task, assigned to the owner
    select public.hq_intake_accept(ic_nt7) into v_res;
    select count(*) into n from public.tasks where id = (v_res ->> 'id')::uuid and project_id is null and assignee_id = p_owner;
    if n <> 1 then raise exception 'FAIL % task without a project is not a personal owner task', v_check; end if;

    -- the other whitelisted fields
    select public.hq_intake_accept(ic_nt10) into v_res;
    select count(*) into n from public.tasks
     where id = (v_res ->> 'id')::uuid and notes = 'A short paraphrase' and area = 'tech' and due_date = '2031-05-05' and project_id = pr1;
    if n <> 1 then raise exception 'FAIL % notes, area and due_date were not applied', v_check; end if;

    -- the project is gone
    begin perform public.hq_intake_accept(ic_nt8); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'not_found' then raise exception 'FAIL % missing project: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select count(*) into n from public.tasks where title = 'Intake ghost project';
    if n <> 0 then raise exception 'FAIL % a task was created for a missing project', v_check; end if;

    -- ---------------------------------------------------------- Accept: mark_done
    v_check := 'rls_intake_accept_mark_done';
    select public.hq_intake_accept(ic_md1) into v_res;
    if v_res ->> 'table' is distinct from 'tasks' or (v_res ->> 'id')::uuid is distinct from tk_md1 then raise exception 'FAIL % returned %', v_check, v_res; end if;
    select count(*) into n from public.tasks where id = tk_md1 and status = 'done' and done_at is not null;
    if n <> 1 then raise exception 'FAIL % the task is not done', v_check; end if;
    select count(*) into n from public.intake_proposals
     where id = ic_md1 and status = 'accepted' and applied_table = 'tasks' and applied_id = tk_md1 and decided_at is not null;
    if n <> 1 then raise exception 'FAIL % card not marked accepted', v_check; end if;
    -- a second accept
    begin perform public.hq_intake_accept(ic_md1); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'already_decided' then raise exception 'FAIL % second accept: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    begin perform public.hq_intake_accept(ic_nt1, p_confirm_changed => true); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_text <> 'already_decided' then raise exception 'FAIL % second accept of a new_task card: ok=% msg=%', v_check, ok, v_text; end if;
    select count(*) into n from public.tasks where title = 'Intake task one';
    if n <> 1 then raise exception 'FAIL % the second accept made another task (%)', v_check, n; end if;
    -- a dismissed card cannot be accepted either
    update public.intake_proposals set status = 'dismissed', decided_at = now() where id = ic_ss5;
    begin perform public.hq_intake_accept(ic_ss5); ok := true;
    exception when others then ok := false; v_text := sqlerrm; end;
    if ok or v_text <> 'already_decided' then raise exception 'FAIL % dismissed card: ok=% msg=%', v_check, ok, v_text; end if;
    update public.intake_proposals set status = 'open', decided_at = null where id = ic_ss5;
    -- the task was deleted after the card was made
    begin perform public.hq_intake_accept(ic_md2); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'not_found' then raise exception 'FAIL % deleted task: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select count(*) into n from public.intake_proposals where id = ic_md2 and status = 'open';
    if n <> 1 then raise exception 'FAIL % card for a deleted task is no longer open', v_check; end if;
    -- the task changed after the card was made: refused until the owner confirms
    begin perform public.hq_intake_accept(ic_md3); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'changed_since' then raise exception 'FAIL % changed task: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    begin perform public.hq_intake_accept(ic_md3, p_confirm_changed => false); ok := true;
    exception when others then ok := false; v_text := sqlerrm; end;
    if ok or v_text <> 'changed_since' then raise exception 'FAIL % changed task, confirm false: ok=% msg=%', v_check, ok, v_text; end if;
    select count(*) into n from public.tasks where id = tk_md3 and status = 'todo';
    if n <> 1 then raise exception 'FAIL % a refused accept changed the task', v_check; end if;
    select count(*) into n from public.intake_proposals where id = ic_md3 and status = 'open';
    if n <> 1 then raise exception 'FAIL % a refused accept changed the card', v_check; end if;
    select public.hq_intake_accept(ic_md3, p_confirm_changed => true) into v_res;
    select count(*) into n from public.tasks where id = tk_md3 and status = 'done';
    if n <> 1 then raise exception 'FAIL % confirmed accept did not mark the task done', v_check; end if;
    select count(*) into n from public.intake_proposals where id = ic_md3 and status = 'accepted' and applied_id = tk_md3;
    if n <> 1 then raise exception 'FAIL % confirmed accept did not mark the card', v_check; end if;
    -- a task that is already done is refused with or without the confirmation, even though its
    -- updated_at also differs from the baseline
    begin perform public.hq_intake_accept(ic_md4); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'already_done' then raise exception 'FAIL % done task: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    begin perform public.hq_intake_accept(ic_md4, p_confirm_changed => true); ok := true;
    exception when others then ok := false; v_text := sqlerrm; end;
    if ok or v_text <> 'already_done' then raise exception 'FAIL % done task, confirmed: ok=% msg=%', v_check, ok, v_text; end if;
    -- a task card with no baseline cannot prove the task is unchanged: confirmation needed
    begin perform public.hq_intake_accept(ic_md5); ok := true;
    exception when others then ok := false; v_text := sqlerrm; end;
    if ok or v_text <> 'changed_since' then raise exception 'FAIL % no baseline: ok=% msg=%', v_check, ok, v_text; end if;
    -- mark_done takes no override at all (the task is the card's own)
    foreach v_text in array array['{"status":"todo"}', '{"task_id":"13000000-0000-4000-8000-000000000021"}'] loop
      begin perform public.hq_intake_accept(ic_md5, v_text::jsonb, true); ok := true;
      exception when others then ok := false; v_st := sqlstate; end;
      if ok or v_st <> 'P0001' then raise exception 'FAIL % mark_done override % was not refused (ok=% state=%)', v_check, v_text, ok, v_st; end if;
    end loop;
    select count(*) into n from public.tasks where id = tk_md5 and status = 'todo';
    if n <> 1 then raise exception 'FAIL % a refused accept marked the task done', v_check; end if;
    select public.hq_intake_accept(ic_md5, p_confirm_changed => true) into v_res;
    select count(*) into n from public.tasks where id = tk_md5 and status = 'done';
    if n <> 1 then raise exception 'FAIL % confirmed accept without baseline did not mark the task done', v_check; end if;

    -- ---------------------------------------------------------- Accept: set_status
    v_check := 'rls_intake_accept_set_status';
    select public.hq_intake_accept(ic_ss1) into v_res;
    if v_res ->> 'table' is distinct from 'tasks' or (v_res ->> 'id')::uuid is distinct from tk_ss1 then raise exception 'FAIL % returned %', v_check, v_res; end if;
    select count(*) into n from public.tasks where id = tk_ss1 and status = 'doing';
    if n <> 1 then raise exception 'FAIL % the task is not doing', v_check; end if;
    select count(*) into n from public.intake_proposals where id = ic_ss1 and status = 'accepted' and applied_table = 'tasks' and applied_id = tk_ss1;
    if n <> 1 then raise exception 'FAIL % card not marked accepted', v_check; end if;
    -- the status can be edited, but only to todo, doing or blocked
    select public.hq_intake_accept(ic_ss2, '{"status":"blocked"}') into v_res;
    select count(*) into n from public.tasks where id = tk_ss2 and status = 'blocked';
    if n <> 1 then raise exception 'FAIL % override status blocked not applied', v_check; end if;
    begin perform public.hq_intake_accept(ic_ss5, '{"status":"done"}'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'bad_override' then raise exception 'FAIL % override status done: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    begin perform public.hq_intake_accept(ic_ss5); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'bad_override' then raise exception 'FAIL % payload status done: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    begin perform public.hq_intake_accept(ic_ss5, '{"title":"x"}'); ok := true;
    exception when others then ok := false; v_text := sqlerrm; end;
    if ok or v_text <> 'bad_override' then raise exception 'FAIL % override title on a set_status card: ok=% msg=%', v_check, ok, v_text; end if;
    -- a done task is not reopened by a card; a changed task needs the confirmation
    begin perform public.hq_intake_accept(ic_ss3, p_confirm_changed => true); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'already_done' then raise exception 'FAIL % done task: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select count(*) into n from public.tasks where id = tk_ss3 and status = 'done';
    if n <> 1 then raise exception 'FAIL % a done task was reopened', v_check; end if;
    begin perform public.hq_intake_accept(ic_ss4); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'changed_since' then raise exception 'FAIL % changed task: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select public.hq_intake_accept(ic_ss4, p_confirm_changed => true) into v_res;
    select count(*) into n from public.tasks where id = tk_ss4 and status = 'doing';
    if n <> 1 then raise exception 'FAIL % confirmed accept did not set doing', v_check; end if;

    -- ---------------------------------------------------------- Accept: new_project
    v_check := 'rls_intake_accept_new_project';
    begin perform public.hq_intake_accept(ic_np1, '{"stage":"building"}'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
    if ok or v_st <> 'P0001' or v_text <> 'bad_override' then raise exception 'FAIL % stage override: ok=% state=% msg=%', v_check, ok, v_st, v_text; end if;
    select public.hq_intake_accept(ic_np1) into v_res;
    if v_res ->> 'table' is distinct from 'projects' then raise exception 'FAIL % returned table %', v_check, v_res ->> 'table'; end if;
    v_tid := (v_res ->> 'id')::uuid;
    select count(*) into n from public.projects where name = 'Intake project';
    if n <> 1 then raise exception 'FAIL % projects created=% (want 1)', v_check, n; end if;
    select count(*) into n from public.projects
     where id = v_tid and stage = 'review' and description = 'Why it matters' and next_step = 'Talk to Islombek' and created_by = p_owner;
    if n <> 1 then raise exception 'FAIL % the project did not land as review with its fields, by the owner', v_check; end if;
    select count(*) into n from public.intake_proposals
     where id = ic_np1 and status = 'accepted' and applied_table = 'projects' and applied_id = v_tid and decided_at is not null;
    if n <> 1 then raise exception 'FAIL % card not marked accepted', v_check; end if;

    -- ---------------------------------------------------------- Accept: not the owner
    v_check := 'rls_intake_accept_non_owner';
    select count(*) into n from pg_proc where oid = 'public.hq_intake_accept(uuid,jsonb,boolean)'::regprocedure and not prosecdef;
    if n <> 1 then raise exception 'FAIL % hq_intake_accept is security definer', v_check; end if;
    select count(*) into n from pg_proc p cross join lateral aclexplode(p.proacl) a
     where p.oid = 'public.hq_intake_accept(uuid,jsonb,boolean)'::regprocedure and a.grantee = 0;
    if n <> 0 then raise exception 'FAIL % PUBLIC can execute hq_intake_accept', v_check; end if;
    if has_function_privilege('anon', 'public.hq_intake_accept(uuid,jsonb,boolean)', 'execute')
       or not has_function_privilege('authenticated', 'public.hq_intake_accept(uuid,jsonb,boolean)', 'execute') then
      raise exception 'FAIL % execute is not authenticated-only', v_check;
    end if;
    -- The cofounder could insert a task into P1 and the friends could update their tasks, so only
    -- the owner check in the function stops them. A card that does not exist gets the same answer.
    foreach v_uid in array array[u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      foreach v_cid in array array[ic_no1, ic_no2, ic_no3, ic_none] loop
        begin perform public.hq_intake_accept(v_cid, '{}', true); ok := true;
        exception when others then ok := false; v_st := sqlstate; v_text := sqlerrm; end;
        if ok or v_st <> '42501' or v_text <> 'not allowed' then
          raise exception 'FAIL % user % card %: ok=% state=% msg=%', v_check, v_uid, v_cid, ok, v_st, v_text;
        end if;
      end loop;
    end loop;
    set local role anon;
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    begin perform public.hq_intake_accept(ic_no1); ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '42501' then raise exception 'FAIL % anon: ok=% state=%', v_check, ok, v_st; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    begin perform public.hq_intake_accept(ic_no1); ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '42501' then raise exception 'FAIL % service_role: ok=% state=%', v_check, ok, v_st; end if;
    -- Nothing changed.
    select count(*) into n from public.tasks where title = 'Intake non-owner task';
    if n <> 0 then raise exception 'FAIL % a non-owner created a task (%)', v_check, n; end if;
    select count(*) into n from public.projects where name = 'Intake non-owner project';
    if n <> 0 then raise exception 'FAIL % a non-owner created a project (%)', v_check, n; end if;
    select count(*) into n from public.tasks where id = tk_no and status = 'todo';
    if n <> 1 then raise exception 'FAIL % a non-owner marked a task done', v_check; end if;
    select count(*) into n from public.intake_proposals where id in (ic_no1, ic_no2, ic_no3) and status = 'open' and applied_id is null;
    if n <> 3 then raise exception 'FAIL % a non-owner changed a card (open cards=%)', v_check, n; end if;

    -- ---------------------------------------------------------- nothing about intake in the log
    v_check := 'rls_intake_not_logged';
    -- service_role bypasses RLS, so this sees every row of the log.
    select count(*) into n from public.activity_log where table_name in ('intake_runs', 'intake_proposals');
    if n <> 0 then raise exception 'FAIL % activity_log has % intake rows', v_check, n; end if;
    select count(*) into n from public.activity_log
     where row_id in (select id from public.intake_proposals union select id from public.intake_runs);
    if n <> 0 then raise exception 'FAIL % activity_log names % intake rows by id', v_check, n; end if;
    select count(*) into n from pg_trigger
     where tgrelid in ('public.intake_runs'::regclass, 'public.intake_proposals'::regclass) and not tgisinternal;
    if n <> 0 then raise exception 'FAIL % the intake tables have % triggers', v_check, n; end if;
    -- The tasks and projects Accept wrote are logged like any other write of the owner.
    select count(*) into n from public.activity_log
     where table_name = 'tasks' and action = 'insert' and actor = p_owner::text and after ->> 'title' = 'Intake task one';
    if n <> 1 then raise exception 'FAIL % the task Accept created is not in the log (%)', v_check, n; end if;
    select count(*) into n from public.activity_log
     where table_name = 'projects' and action = 'insert' and actor = p_owner::text and after ->> 'name' = 'Intake project';
    if n <> 1 then raise exception 'FAIL % the project Accept created is not in the log (%)', v_check, n; end if;
  end;

  -- ======================================================================== 009: due time, reminder lead, source
  declare
    d1   uuid := gen_random_uuid();
    d2   uuid := gen_random_uuid();
    d3   uuid := gen_random_uuid();
    d4   uuid := gen_random_uuid();
    d5   uuid := gen_random_uuid();
    d6   uuid := gen_random_uuid();
    d7   uuid := gen_random_uuid();
    s_ag uuid := gen_random_uuid();
    s_cl uuid := gen_random_uuid();
    s_no uuid := gen_random_uuid();
    s_rp uuid := gen_random_uuid();
    s_ow uuid := gen_random_uuid();
    s_fr uuid := gen_random_uuid();
    r_t  time;
    r_m  int;
    r_s  text;
    r_d  date;
    r_n  uuid;
    r_ser uuid;
    n_log_before int;
    n_log_after  int;
  begin
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);

    v_check := 'due_time_whole_minutes';
    insert into public.tasks (id, project_id, title, assignee_id, due_date, due_time, remind_minutes)
      values (d1, pr4, 'Timed task', p_owner, v_today + 1, '14:30:45', 30);
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d1;
    if r_t is distinct from '14:30:00'::time then raise exception 'FAIL % due_time=% (want 14:30:00)', v_check, r_t; end if;
    if r_m is distinct from 30 then raise exception 'FAIL % remind_minutes=% (want 30)', v_check, r_m; end if;

    v_check := 'due_time_date_only_unchanged';
    insert into public.tasks (id, project_id, title, assignee_id, due_date) values (d2, pr4, 'Date only', p_owner, v_today + 1);
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d2;
    if r_t is not null or r_m is not null then raise exception 'FAIL % a date-only task got time=% lead=%', v_check, r_t, r_m; end if;
    update public.tasks set title = 'Date only, renamed' where id = d2;
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d2;
    if r_t is not null or r_m is not null then raise exception 'FAIL % an update filled time=% lead=%', v_check, r_t, r_m; end if;

    v_check := 'due_time_needs_date';
    insert into public.tasks (id, project_id, title, assignee_id, due_time, remind_minutes)
      values (d3, pr4, 'Time without a date', p_owner, '09:00', 10);
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d3;
    if r_t is not null or r_m is not null then raise exception 'FAIL % insert kept time=% lead=% without a date', v_check, r_t, r_m; end if;
    update public.tasks set due_date = null where id = d1;
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d1;
    if r_t is not null or r_m is not null then raise exception 'FAIL % clearing the date kept time=% lead=%', v_check, r_t, r_m; end if;
    update public.tasks set due_date = v_today + 1, due_time = '07:05', remind_minutes = 0 where id = d1;
    select due_time, remind_minutes into r_t, r_m from public.tasks where id = d1;
    if r_t is distinct from '07:05:00'::time or r_m is distinct from 0 then raise exception 'FAIL % set again: time=% lead=%', v_check, r_t, r_m; end if;

    v_check := 'remind_needs_time';
    update public.tasks set due_time = null where id = d1;
    select remind_minutes into r_m from public.tasks where id = d1;
    if r_m is not null then raise exception 'FAIL % clearing the time kept lead %', v_check, r_m; end if;
    update public.tasks set remind_minutes = 15 where id = d2;
    select remind_minutes into r_m from public.tasks where id = d2;
    if r_m is not null then raise exception 'FAIL % a lead without a time was kept (%)', v_check, r_m; end if;

    v_check := 'remind_minutes_range';
    update public.tasks set due_time = '10:00', remind_minutes = 10080 where id = d1;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % 10080 refused', v_check; end if;
    foreach n in array array[-1, 10081] loop
      begin
        update public.tasks set remind_minutes = n where id = d1;
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % lead % was accepted', v_check, n; end if;
    end loop;

    v_check := 'due_time_repeat_keeps_time';
    insert into public.tasks (id, project_id, title, assignee_id, due_date, due_time, remind_minutes, repeat_rule)
      values (d4, pr4, 'Daily at nine', p_owner, v_today, '09:00', 15, 'daily');
    select series_id into r_ser from public.tasks where id = d4;
    update public.tasks set status = 'done' where id = d4;
    select id, due_date, due_time, remind_minutes into r_n, r_d, r_t, r_m from public.tasks where series_id = r_ser and id <> d4;
    if r_n is null then raise exception 'FAIL % no next occurrence', v_check; end if;
    if r_d <= v_today then raise exception 'FAIL % next due_date % is not after today', v_check, r_d; end if;
    if r_t is distinct from '09:00:00'::time or r_m is distinct from 15 then
      raise exception 'FAIL % next occurrence lost time/lead: % / %', v_check, r_t, r_m;
    end if;

    v_check := 'due_time_repeat_without_date_fill';
    -- A repeating task created with a time but no date gets its date from the database and keeps the time.
    insert into public.tasks (id, project_id, title, assignee_id, due_time, remind_minutes, repeat_rule)
      values (d7, pr4, 'Repeating, no date given', p_owner, '18:45', 5, 'daily');
    select due_date, due_time, remind_minutes into r_d, r_t, r_m from public.tasks where id = d7;
    if r_d is null or r_t is distinct from '18:45:00'::time or r_m is distinct from 5 then
      raise exception 'FAIL % date=% time=% lead=%', v_check, r_d, r_t, r_m;
    end if;

    v_check := 'due_time_friend_cannot_edit';
    insert into public.tasks (id, project_id, title, assignee_id, visibility, due_date, due_time)
      values (d5, pr4, 'Friend task with time', p_f1, 'board', v_today + 3, '12:00');
    perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
    foreach v_text in array array['due_time = ''13:00''', 'remind_minutes = 5', 'source = ''agent'''] loop
      begin
        execute format('update public.tasks set %s where id = %L', v_text, d5);
        get diagnostics n = row_count;
        ok := n > 0;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % a friend changed %', v_check, v_text; end if;
    end loop;
    update public.tasks set status = 'doing' where id = d5;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % a friend could not change status (rows=%)', v_check, n; end if;
    select due_time into r_t from public.tasks where id = d5;
    if r_t is distinct from '12:00:00'::time then raise exception 'FAIL % time changed to %', v_check, r_t; end if;

    -- ------------------------------------------------------------ source
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);

    v_check := 'source_signed_in_is_owner';
    insert into public.tasks (id, project_id, title, assignee_id, source) values (d6, pr4, 'Forged agent', p_owner, 'agent');
    select source into r_s from public.tasks where id = d6;
    if r_s <> 'owner' then raise exception 'FAIL % a signed-in insert got source %', v_check, r_s; end if;
    update public.tasks set source = 'agent' where id = d6;
    select source into r_s from public.tasks where id = d6;
    if r_s <> 'owner' then raise exception 'FAIL % a signed-in update changed source to %', v_check, r_s; end if;
    begin
      update public.tasks set source = 'robot' where id = d6;
      ok := true;
    exception when check_violation then ok := false;
    end;
    -- the trigger resets it before the check sees it, so 'robot' never reaches the constraint
    select source into r_s from public.tasks where id = d6;
    if r_s <> 'owner' then raise exception 'FAIL % source is % after a bad value', v_check, r_s; end if;

    v_check := 'source_service_role_by_actor';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    perform set_config('request.headers', json_build_object('x-hq-actor', 'aziz-si')::text, true);
    insert into public.tasks (id, project_id, title, assignee_id, created_by) values (s_ag, pr4, 'Made by Aziz SI', p_owner, p_owner);
    perform set_config('request.headers', json_build_object('x-hq-actor', 'claude')::text, true);
    insert into public.tasks (id, project_id, title, assignee_id, created_by) values (s_cl, pr4, 'Made in a Claude session', p_owner, p_owner);
    perform set_config('request.headers', '', true);
    insert into public.tasks (id, project_id, title, assignee_id, created_by) values (s_no, pr4, 'Made with no actor header', p_owner, p_owner);
    select source into r_s from public.tasks where id = s_ag; if r_s <> 'agent' then raise exception 'FAIL % aziz-si insert got %', v_check, r_s; end if;
    select source into r_s from public.tasks where id = s_cl; if r_s <> 'owner' then raise exception 'FAIL % claude insert got %', v_check, r_s; end if;
    select source into r_s from public.tasks where id = s_no; if r_s <> 'owner' then raise exception 'FAIL % no-header insert got %', v_check, r_s; end if;
    perform set_config('request.headers', json_build_object('x-hq-actor', 'aziz-si')::text, true);
    update public.tasks set title = 'Made by Aziz SI, renamed' where id = s_cl;
    select source into r_s from public.tasks where id = s_cl;
    if r_s <> 'owner' then raise exception 'FAIL % an aziz-si UPDATE changed source to %', v_check, r_s; end if;
    perform set_config('request.headers', '', true);

    v_check := 'source_repeat_copies_source';
    -- an agent task repeats as an agent task (ticked by the owner); an owner task ticked by Aziz SI stays owner's.
    set local role service_role;
    perform set_config('request.headers', json_build_object('x-hq-actor', 'aziz-si')::text, true);
    insert into public.tasks (id, project_id, title, assignee_id, created_by, due_date, repeat_rule)
      values (s_rp, pr4, 'Agent repeater', p_owner, p_owner, v_today, 'daily');
    insert into public.tasks (id, project_id, title, assignee_id, created_by, due_date, repeat_rule, source)
      values (s_ow, pr4, 'Owner repeater', p_owner, p_owner, v_today, 'daily', 'owner');
    select source into r_s from public.tasks where id = s_ow;
    if r_s <> 'agent' then raise exception 'FAIL % (setup) an aziz-si insert got %', v_check, r_s; end if;
    update public.tasks set source = 'owner' where id = s_ow;     -- privileged roles may set it
    select source into r_s from public.tasks where id = s_ow;
    if r_s <> 'owner' then raise exception 'FAIL % (setup) privileged update could not set source (%)', v_check, r_s; end if;
    update public.tasks set status = 'done' where id = s_ow;       -- ticked by Aziz SI
    select t.source into r_s from public.tasks t
      where t.series_id = (select series_id from public.tasks where id = s_ow) and t.id <> s_ow;
    if r_s is distinct from 'owner' then raise exception 'FAIL % next of an owner task ticked by aziz-si got %', v_check, r_s; end if;
    perform set_config('request.headers', '', true);
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    update public.tasks set status = 'done' where id = s_rp;       -- ticked by the owner
    select t.source into r_s from public.tasks t
      where t.series_id = (select series_id from public.tasks where id = s_rp) and t.id <> s_rp;
    if r_s is distinct from 'agent' then raise exception 'FAIL % next of an agent task ticked by the owner got %', v_check, r_s; end if;

    v_check := 'source_backfill_statement';
    -- The one-off update at the end of 009, replayed on rows made after it ran: an aziz-si insert that
    -- is wrongly 'owner' becomes 'agent', a claude insert stays 'owner', and the log gets no new row.
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    update public.tasks set source = 'owner' where id = s_ag;      -- pretend it predates the column
    reset role;
    select count(*) into n_log_before from public.activity_log where row_id in (s_ag, s_cl);
    do $bf$
    begin
      alter table public.tasks disable trigger user;
      update public.tasks
         set source = 'agent'
       where source <> 'agent'
         and id in (select l.row_id from public.activity_log l
                     where l.table_name = 'tasks' and l.action = 'insert' and l.actor = 'aziz-si');
      alter table public.tasks enable trigger user;
    end $bf$;
    select count(*) into n_log_after from public.activity_log where row_id in (s_ag, s_cl);
    select source into r_s from public.tasks where id = s_ag; if r_s <> 'agent' then raise exception 'FAIL % aziz-si task is %', v_check, r_s; end if;
    select source into r_s from public.tasks where id = s_cl; if r_s <> 'owner' then raise exception 'FAIL % claude task is %', v_check, r_s; end if;
    select source into r_s from public.tasks where id = s_no; if r_s <> 'owner' then raise exception 'FAIL % headerless task is %', v_check, r_s; end if;
    if n_log_after <> n_log_before then raise exception 'FAIL % the backfill wrote % log rows', v_check, n_log_after - n_log_before; end if;
    select count(*) into n from pg_trigger where tgrelid = 'public.tasks'::regclass and not tgisinternal and tgenabled <> 'O';
    if n <> 0 then raise exception 'FAIL % % task triggers left disabled', v_check, n; end if;

    v_check := 'source_backfill_failure_keeps_triggers';
    -- The same three statements as the migration, with a failure after the update: a DO block is one
    -- statement, so the DISABLE TRIGGER is undone with it and no task trigger stays off.
    begin
      do $bf$
      begin
        alter table public.tasks disable trigger user;
        update public.tasks set source = 'agent' where id in (select l.row_id from public.activity_log l where l.actor = 'aziz-si');
        perform 1 / 0;
        alter table public.tasks enable trigger user;
      end $bf$;
      raise exception 'FAIL % the failing block did not fail', v_check;
    exception when division_by_zero then
      null;
    end;
    select count(*) into n from pg_trigger where tgrelid = 'public.tasks'::regclass and not tgisinternal and tgenabled <> 'O';
    if n <> 0 then raise exception 'FAIL % % task triggers left disabled after a failed backfill', v_check, n; end if;
  end;

  raise exception 'TESTS_OK';
exception when others then
  if sqlerrm = 'TESTS_OK' or sqlerrm like 'FAIL %' then
    raise;
  end if;
  raise exception 'FAIL % [%] %', v_check, sqlstate, sqlerrm;
end
$$;

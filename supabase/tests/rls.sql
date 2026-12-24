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

  -- ======================================================================== 010: agent questions
  -- A question the agent asks the owner; answered in HQ or in Telegram, the first answer wins. The
  -- table is the owner's alone (select only, even for him); every change a signed-in user makes goes
  -- through the definer functions. Rows are made as service_role (the connector), and the answers are
  -- given as the owner (via 'hq') or as service_role (via 'telegram', the relayed Telegram reply).
  -- Fixture ids are random and every check is scoped to them, so the suite also passes on a database
  -- holding real questions. Expected errors are caught with `exception when others` and compared by
  -- sqlstate and message.
  declare
    q1  uuid := gen_random_uuid();   -- choice, allow_text, recommended b: owner_reads and the text of the telegram ids
    q2  uuid := gen_random_uuid();   -- confirm
    q3  uuid := gen_random_uuid();   -- first wins: the owner answers first
    q4  uuid := gen_random_uuid();   -- first wins: the telegram reply comes first
    q5  uuid := gen_random_uuid();   -- stays waiting (bad via, unknown calls, ack on a waiting one)
    q6  uuid := gen_random_uuid();   -- answered through telegram
    q7  uuid := gen_random_uuid();   -- bad options
    q8  uuid := gen_random_uuid();   -- allow_text false
    q9  uuid := gen_random_uuid();   -- allow_text true, text only
    q10 uuid := gen_random_uuid();   -- allow_text true, option and text
    q11 uuid := gen_random_uuid();   -- allow_text true, bad texts
    q12 uuid := gen_random_uuid();   -- waiting, past expires_at
    q13 uuid := gen_random_uuid();   -- cancelled, then answered
    q14 uuid := gen_random_uuid();   -- waiting, past expires_at (swept by the owner)
    q15 uuid := gen_random_uuid();   -- waiting, past expires_at (swept by service_role)
    q16 uuid := gen_random_uuid();   -- nudge: due
    q17 uuid := gen_random_uuid();   -- nudge: not due yet
    q18 uuid := gen_random_uuid();   -- nudge: due but already nudged
    q19 uuid := gen_random_uuid();   -- nudge: due but answered
    q20 uuid := gen_random_uuid();   -- nudge: due but expired
    q21 uuid := gen_random_uuid();   -- nudge: due but cancelled
    q22 uuid := gen_random_uuid();   -- cancel
    q_ex uuid := gen_random_uuid();  -- inserted by the validation checks (never exists)
    v_opts constant jsonb := '[{"id":"a","label":"Option A","detail":"the first one"},{"id":"b","label":"Option B"},{"id":"c","label":"Option C","detail":null}]';
    v_yn   constant jsonb := '[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]';
    v_msg   text;
    v_st    text;
    v_res   jsonb;
    v_uid   uuid;
    v_arr   uuid[];
    v_row   jsonb;
    v_row2  jsonb;
    v_fn    text;
    u_own2  constant uuid := gen_random_uuid();
    p_own2  constant uuid := gen_random_uuid();
    pl_d1   constant date := '1999-02-01';
    pl_d2   constant date := '1999-02-02';
    pl_d3   constant date := '1999-02-03';
    pl_d4   constant date := '1999-02-04';
  begin
    -- ---------------------------------------------------------- rows made by the connector
    v_check := 'questions_owner_reads';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    insert into public.agent_questions (id, agent, kind, question, context, options, recommended, allow_text, nudge_at, expires_at) values
      (q1,  'Aziz SI',          'choice',  'Which one?',  'Some context', v_opts, 'b',  true,  default, default),
      (q2,  'Claude (HQ repo)', 'confirm', 'Ship it?',    null,           v_yn,   'yes', false, default, default),
      (q3,  'Aziz SI', 'choice', 'First wins, owner first',    null, v_opts, null, false, default, default),
      (q4,  'Aziz SI', 'choice', 'First wins, telegram first', null, v_opts, null, false, default, default),
      (q5,  'Aziz SI', 'choice', 'Stays waiting',              null, v_opts, null, false, default, default),
      (q6,  'Aziz SI', 'choice', 'Answered in telegram',       null, v_opts, null, true,  default, default),
      (q7,  'Aziz SI', 'choice', 'Bad options',                null, v_opts, null, false, default, default),
      (q8,  'Aziz SI', 'choice', 'No text',                    null, v_opts, null, false, default, default),
      (q9,  'Aziz SI', 'choice', 'Text only',                  null, v_opts, null, true,  default, default),
      (q10, 'Aziz SI', 'choice', 'Option and text',            null, v_opts, null, true,  default, default),
      (q11, 'Aziz SI', 'choice', 'Bad texts',                  null, v_opts, null, true,  default, default),
      (q12, 'Aziz SI', 'choice', 'Past expiry',                null, v_opts, null, true,  now() - interval '2 hours', now() - interval '1 hour'),
      (q13, 'Aziz SI', 'choice', 'Cancelled, then answered',   null, v_opts, null, false, default, default),
      (q14, 'Aziz SI', 'choice', 'Swept by the owner',         null, v_opts, null, false, now() - interval '2 hours', now() - interval '1 hour'),
      (q15, 'Aziz SI', 'choice', 'Swept by the connector',     null, v_opts, null, false, now() - interval '2 hours', now() - interval '1 hour'),
      (q16, 'Aziz SI', 'choice', 'Nudge due',                  null, v_opts, null, false, now() - interval '1 hour',  now() + interval '1 day'),
      (q17, 'Aziz SI', 'choice', 'Nudge not due',              null, v_opts, null, false, now() + interval '1 hour',  now() + interval '1 day'),
      (q18, 'Aziz SI', 'choice', 'Nudge already sent',         null, v_opts, null, false, now() - interval '1 hour',  now() + interval '1 day'),
      (q19, 'Aziz SI', 'choice', 'Nudge, answered',            null, v_opts, null, false, now() - interval '1 hour',  now() + interval '1 day'),
      (q20, 'Aziz SI', 'choice', 'Nudge, expired',             null, v_opts, null, false, now() - interval '3 hours', now() - interval '1 hour'),
      (q21, 'Aziz SI', 'choice', 'Nudge, cancelled',           null, v_opts, null, false, now() - interval '1 hour',  now() + interval '1 day'),
      (q22, 'Aziz SI', 'choice', 'Cancel',                     null, v_opts, null, false, default, default);

    -- Defaults: waiting, nudge after 24 h, expiry after 48 h, nothing answered, acknowledged or sent.
    select count(*) into n from public.agent_questions
     where id = q1 and status = 'waiting' and nudge_at = asked_at + interval '24 hours'
       and expires_at = asked_at + interval '48 hours' and nudged_at is null and agent_ack_at is null
       and answered_at is null and answered_via is null and answer_option is null and answer_text is null
       and telegram_chat_id is null and telegram_message_id is null and allow_text and recommended = 'b';
    if n <> 1 then raise exception 'FAIL % the defaults of a new question are wrong', v_check; end if;

    -- Stored grants, RLS and the one policy: nothing for anon or PUBLIC; authenticated reads and
    -- nothing else; service_role reads, inserts and updates but never deletes; one owner-only select policy.
    if not (select relrowsecurity from pg_class where oid = 'public.agent_questions'::regclass) then
      raise exception 'FAIL % row level security is off', v_check;
    end if;
    if has_table_privilege('anon', 'public.agent_questions', 'select,insert,update,delete,truncate,references,trigger') then
      raise exception 'FAIL % anon holds a privilege on agent_questions', v_check;
    end if;
    select count(*) into n from pg_class c cross join lateral aclexplode(c.relacl) a
     where c.oid = 'public.agent_questions'::regclass and a.grantee = 0;
    if n <> 0 then raise exception 'FAIL % PUBLIC holds a privilege on agent_questions', v_check; end if;
    if not has_table_privilege('authenticated', 'public.agent_questions', 'select')
       or has_table_privilege('authenticated', 'public.agent_questions', 'insert,update,delete,truncate,references,trigger') then
      raise exception 'FAIL % authenticated must hold select and nothing else', v_check;
    end if;
    if not has_table_privilege('service_role', 'public.agent_questions', 'select')
       or not has_table_privilege('service_role', 'public.agent_questions', 'insert')
       or not has_table_privilege('service_role', 'public.agent_questions', 'update')
       or has_table_privilege('service_role', 'public.agent_questions', 'delete,truncate,references,trigger') then
      raise exception 'FAIL % service_role must hold select, insert, update and nothing else', v_check;
    end if;
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'agent_questions';
    if n <> 1 then raise exception 'FAIL % agent_questions has % policies (want 1)', v_check, n; end if;
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename = 'agent_questions' and roles = array['authenticated']::name[]
       and cmd = 'SELECT' and qual like '%hq_is_owner()%';
    if n <> 1 then raise exception 'FAIL % the policy is not an owner-only select', v_check; end if;

    -- The owner reads them, with the options as stored.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.agent_questions where id in (q1, q2, q3, q4, q5);
    if n <> 5 then raise exception 'FAIL % owner sees % of 5 questions', v_check, n; end if;
    select count(*) into n from public.agent_questions
     where id = q1 and agent = 'Aziz SI' and kind = 'choice' and options = v_opts and context = 'Some context';
    if n <> 1 then raise exception 'FAIL % owner does not read the question as stored', v_check; end if;

    -- ---------------------------------------------------------- friends see nothing
    v_check := 'questions_friend_sees_none';
    foreach v_uid in array array[u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      select count(*) into n from public.agent_questions;
      if n <> 0 then raise exception 'FAIL % user % sees % questions', v_check, v_uid, n; end if;
      -- Not even by id, and the owner-only functions refuse them inside (they do hold EXECUTE on these two).
      select count(*) into n from public.agent_questions where id = q1;
      if n <> 0 then raise exception 'FAIL % user % reads a question by id', v_check, v_uid; end if;
      foreach v_text in array array[
        format('select public.hq_answer_question(%L, ''a'', null, ''hq'')', q5),
        'select public.hq_expire_questions()'] loop
        begin
          execute v_text;
          ok := true;
        exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm;
        end;
        if ok or v_st <> '42501' or v_msg <> 'not allowed' then
          raise exception 'FAIL % user % ran "%" (ok=%, % %)', v_check, v_uid, v_text, ok, v_st, v_msg;
        end if;
      end loop;
    end loop;
    set local role anon;
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    foreach v_text in array array['select count(*) from public.agent_questions',
                                  format('select public.hq_answer_question(%L, ''a'', null, ''hq'')', q5),
                                  'select public.hq_expire_questions()'] loop
      begin
        execute v_text;
        ok := true;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % anon ran "%"', v_check, v_text; end if;
    end loop;

    -- ---------------------------------------------------------- no writes for signed-in users
    v_check := 'questions_authenticated_cannot_write';
    set local role authenticated;
    foreach v_uid in array array[u_owner, u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      foreach v_text in array array[
        'insert into public.agent_questions default values',
        'update public.agent_questions set status = ''cancelled''',
        'delete from public.agent_questions',
        'truncate public.agent_questions',
        -- the service_role-only functions are not executable at all
        'select * from public.hq_questions_due_nudge()',
        format('select public.hq_question_mark_nudged(%L)', q5),
        format('select public.hq_question_ack(%L)', q5),
        format('select public.hq_question_cancel(%L)', q5),
        'select public.hq_question_caller()'] loop
        begin
          execute v_text;
          ok := true;
        exception when insufficient_privilege then ok := false;
        end;
        if ok then raise exception 'FAIL % user % ran "%"', v_check, v_uid, v_text; end if;
      end loop;
    end loop;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    foreach v_text in array array['delete from public.agent_questions', 'truncate public.agent_questions',
                                  'select public.hq_question_caller()'] loop
      begin
        execute v_text;
        ok := true;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % service_role ran "%"', v_check, v_text; end if;
    end loop;
    select count(*) into n from public.agent_questions where id = q5 and status = 'waiting';
    if n <> 1 then raise exception 'FAIL % a question was changed by someone who may not write', v_check; end if;

    -- Function definitions: all security definer with a pinned search_path; PUBLIC and anon hold no
    -- EXECUTE; authenticated may call only the two that check the owner inside; service_role all six.
    v_check := 'questions_function_privileges';
    foreach v_fn in array array[
      'public.hq_answer_question(uuid,text,text,text)', 'public.hq_expire_questions()',
      'public.hq_questions_due_nudge()', 'public.hq_question_mark_nudged(uuid)',
      'public.hq_question_ack(uuid)', 'public.hq_question_cancel(uuid)',
      'public.hq_save_daily_plan(uuid,date,text,text,text,text[],text)'] loop
      select count(*) into n from pg_proc p
       where p.oid = v_fn::regprocedure and p.prosecdef and p.proconfig::text like '%search_path=public%';
      if n <> 1 then raise exception 'FAIL % % is not security definer with a pinned search_path', v_check, v_fn; end if;
      select count(*) into n from pg_proc p cross join lateral aclexplode(p.proacl) a
       where p.oid = v_fn::regprocedure and a.grantee = 0;
      if n <> 0 then raise exception 'FAIL % PUBLIC can execute %', v_check, v_fn; end if;
      if has_function_privilege('anon', v_fn, 'execute') then raise exception 'FAIL % anon can execute %', v_check, v_fn; end if;
      if not has_function_privilege('service_role', v_fn, 'execute') then
        raise exception 'FAIL % service_role cannot execute %', v_check, v_fn;
      end if;
      if has_function_privilege('authenticated', v_fn, 'execute')
         is distinct from (v_fn in ('public.hq_answer_question(uuid,text,text,text)', 'public.hq_expire_questions()')) then
        raise exception 'FAIL % wrong EXECUTE for authenticated on %', v_check, v_fn;
      end if;
    end loop;
    foreach v_fn in array array['public.hq_question_caller()', 'public.hq_agent_questions_validate()', 'public.hq_daily_plans_guard()'] loop
      select count(*) into n from pg_proc p cross join lateral aclexplode(p.proacl) a
       where p.oid = v_fn::regprocedure and a.grantee = 0;
      if n <> 0 or has_function_privilege('anon', v_fn, 'execute') or has_function_privilege('authenticated', v_fn, 'execute')
         or has_function_privilege('service_role', v_fn, 'execute') then
        raise exception 'FAIL % % is executable by someone', v_check, v_fn;
      end if;
    end loop;

    -- ---------------------------------------------------------- first answer wins
    v_check := 'questions_answer_first_wins';
    -- The owner answers in HQ first ...
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    v_res := public.hq_answer_question(q3, 'a', null, 'hq');
    if v_res ->> 'ok' <> 'true' or v_res ->> 'status' <> 'answered'
       or v_res -> 'row' ->> 'answer_option' <> 'a' or v_res -> 'row' ->> 'answered_via' <> 'hq'
       or v_res -> 'row' ->> 'status' <> 'answered' or (v_res -> 'row' ->> 'answered_at') is null
       or (v_res -> 'row' ->> 'answer_text') is not null then
      raise exception 'FAIL % the owner''s answer: %', v_check, v_res;
    end if;
    -- ... the relayed Telegram reply comes second and loses: nothing changes, and it gets the winner.
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select to_jsonb(q) into v_row from public.agent_questions q where id = q3;
    v_res := public.hq_answer_question(q3, 'b', null, 'telegram');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'already_answered'
       or v_res -> 'row' ->> 'answer_option' <> 'a' or v_res -> 'row' ->> 'answered_via' <> 'hq' then
      raise exception 'FAIL % the late telegram answer: %', v_check, v_res;
    end if;
    select to_jsonb(q) into v_row2 from public.agent_questions q where id = q3;
    if v_row2 is distinct from v_row then raise exception 'FAIL % the losing answer changed the row', v_check; end if;
    -- The same the other way round: Telegram first, then the owner in HQ.
    v_res := public.hq_answer_question(q4, 'c', null, 'telegram');
    if v_res ->> 'ok' <> 'true' or v_res -> 'row' ->> 'answered_via' <> 'telegram' or v_res -> 'row' ->> 'answer_option' <> 'c' then
      raise exception 'FAIL % the telegram answer: %', v_check, v_res;
    end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    v_res := public.hq_answer_question(q4, 'a', null, 'hq');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'already_answered'
       or v_res -> 'row' ->> 'answer_option' <> 'c' or v_res -> 'row' ->> 'answered_via' <> 'telegram' then
      raise exception 'FAIL % the late HQ answer: %', v_check, v_res;
    end if;
    -- The owner who answers twice in a row gets the conflict too, not a second answer.
    v_res := public.hq_answer_question(q3, 'c', null, 'hq');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'already_answered' or v_res -> 'row' ->> 'answer_option' <> 'a' then
      raise exception 'FAIL % the owner''s second answer: %', v_check, v_res;
    end if;
    -- Who may answer, and with which via; an unknown id is a clear error.
    foreach v_text in array array[
      format('select public.hq_answer_question(%L, ''a'', null, ''telegram'')', q5),
      format('select public.hq_answer_question(%L, ''a'', null, null)', q5),
      format('select public.hq_answer_question(%L, ''a'', null, ''web'')', q5)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
      if ok or v_msg <> 'bad_via' then raise exception 'FAIL % owner ran "%" (ok=%, % %)', v_check, v_text, ok, v_st, v_msg; end if;
    end loop;
    begin perform public.hq_answer_question(gen_random_uuid(), 'a', null, 'hq'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
    if ok or v_msg <> 'question_not_found' then raise exception 'FAIL % unknown id: ok=% % %', v_check, ok, v_st, v_msg; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    begin perform public.hq_answer_question(q5, 'a', null, 'hq'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
    if ok or v_msg <> 'bad_via' then raise exception 'FAIL % service_role answered with via hq (ok=%, % %)', v_check, ok, v_st, v_msg; end if;
    begin perform public.hq_answer_question(gen_random_uuid(), 'a', null, 'telegram'); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
    if ok or v_msg <> 'question_not_found' then raise exception 'FAIL % unknown id (service): ok=% % %', v_check, ok, v_st, v_msg; end if;
    select count(*) into n from public.agent_questions where id = q5 and status = 'waiting' and answered_at is null;
    if n <> 1 then raise exception 'FAIL % a refused answer changed the question', v_check; end if;

    -- ---------------------------------------------------------- an answer relayed from Telegram
    v_check := 'questions_answer_via_telegram';
    v_res := public.hq_answer_question(q6, 'b', null, 'telegram');
    if v_res ->> 'ok' <> 'true' or v_res ->> 'status' <> 'answered' then raise exception 'FAIL % %', v_check, v_res; end if;
    select count(*) into n from public.agent_questions
     where id = q6 and status = 'answered' and answer_option = 'b' and answer_text is null
       and answered_via = 'telegram' and answered_at = now() and agent_ack_at is null;
    if n <> 1 then raise exception 'FAIL % the stored answer is wrong', v_check; end if;
    -- The owner sees it in HQ as answered through Telegram.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.agent_questions where id = q6 and status = 'answered' and answered_via = 'telegram';
    if n <> 1 then raise exception 'FAIL % the owner does not see the telegram answer', v_check; end if;
    -- The two telegram message ids are stored by the agent after it posted the question, both or neither.
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    update public.agent_questions set telegram_chat_id = 5000000001, telegram_message_id = 77 where id = q1;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % could not store the telegram ids', v_check; end if;
    begin update public.agent_questions set telegram_message_id = null where id = q1; ok := true;
    exception when check_violation then ok := false; end;
    if ok then raise exception 'FAIL % one telegram id without the other was accepted', v_check; end if;
    begin update public.agent_questions set telegram_chat_id = 5000000001 where id = q2; ok := true;
    exception when check_violation then ok := false; end;
    if ok then raise exception 'FAIL % a chat id without a message id was accepted', v_check; end if;
    select count(*) into n from public.agent_questions where id = q1 and telegram_chat_id = 5000000001 and telegram_message_id = 77;
    if n <> 1 then raise exception 'FAIL % the telegram ids are not as stored', v_check; end if;

    -- ---------------------------------------------------------- an option that is not on the question
    v_check := 'questions_bad_option_rejected';
    foreach v_text in array array[
      format('select public.hq_answer_question(%L, ''zzz'', null, ''telegram'')', q7),
      format('select public.hq_answer_question(%L, ''A'', null, ''telegram'')', q7),     -- ids are exact
      format('select public.hq_answer_question(%L, ''yes'', null, ''telegram'')', q7),   -- an option of another question
      format('select public.hq_answer_question(%L, ''zzz'', ''text'', ''telegram'')', q9)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
      if ok or v_msg <> 'bad_option' then raise exception 'FAIL % "%" (ok=%, % %)', v_check, v_text, ok, v_st, v_msg; end if;
    end loop;
    foreach v_text in array array[
      format('select public.hq_answer_question(%L, null, null, ''telegram'')', q7),
      format('select public.hq_answer_question(%L, '''', ''   '', ''telegram'')', q7)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
      if ok or v_msg <> 'empty_answer' then raise exception 'FAIL % "%" (ok=%, % %)', v_check, v_text, ok, v_st, v_msg; end if;
    end loop;
    -- The same as the owner in HQ.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    begin perform public.hq_answer_question(q7, 'zzz', null, 'hq'); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'bad_option' then raise exception 'FAIL % the owner could answer with an unknown option', v_check; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select count(*) into n from public.agent_questions where id in (q7, q9) and status = 'waiting' and answered_at is null;
    if n <> 2 then raise exception 'FAIL % a refused answer changed the question', v_check; end if;

    -- ---------------------------------------------------------- text answers
    v_check := 'questions_text_only_when_allowed';
    foreach v_text in array array[
      format('select public.hq_answer_question(%L, null, ''my own words'', ''telegram'')', q8),
      format('select public.hq_answer_question(%L, ''a'', ''and a note'', ''telegram'')', q8)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
      if ok or v_msg <> 'text_not_allowed' then raise exception 'FAIL % "%" (ok=%, % %)', v_check, v_text, ok, v_st, v_msg; end if;
    end loop;
    -- allow_text false still takes an option, and blank text next to it is just ignored.
    v_res := public.hq_answer_question(q8, 'a', '  ', 'telegram');
    if v_res ->> 'ok' <> 'true' or (v_res -> 'row' ->> 'answer_text') is not null then raise exception 'FAIL % option with blank text: %', v_check, v_res; end if;
    -- allow_text true: a text alone (trimmed, no option) ...
    v_res := public.hq_answer_question(q9, null, '  something else  ', 'telegram');
    if v_res ->> 'ok' <> 'true' or v_res -> 'row' ->> 'answer_text' <> 'something else' or (v_res -> 'row' ->> 'answer_option') is not null then
      raise exception 'FAIL % text only: %', v_check, v_res;
    end if;
    -- ... or an option with a text.
    v_res := public.hq_answer_question(q10, 'c', 'but later', 'telegram');
    if v_res ->> 'ok' <> 'true' or v_res -> 'row' ->> 'answer_option' <> 'c' or v_res -> 'row' ->> 'answer_text' <> 'but later' then
      raise exception 'FAIL % option and text: %', v_check, v_res;
    end if;
    begin perform public.hq_answer_question(q11, null, repeat('x', 1001), 'telegram'); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'text_too_long' then raise exception 'FAIL % 1001 characters: ok=% %', v_check, ok, v_msg; end if;
    v_res := public.hq_answer_question(q11, null, repeat('x', 1000), 'telegram');
    if v_res ->> 'ok' <> 'true' then raise exception 'FAIL % 1000 characters refused: %', v_check, v_res; end if;
    -- The owner's text in HQ is the same function.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    begin perform public.hq_answer_question(q5, null, 'text on a no-text question', 'hq'); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'text_not_allowed' then raise exception 'FAIL % the owner''s text was taken by a no-text question', v_check; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);

    -- ---------------------------------------------------------- expired and cancelled questions are closed
    v_check := 'questions_expired_cannot_be_answered';
    -- Past expires_at but still marked waiting (the sweep has not run): refused, nothing changes.
    select to_jsonb(q) into v_row from public.agent_questions q where id = q12;
    v_res := public.hq_answer_question(q12, 'a', null, 'telegram');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'expired' then raise exception 'FAIL % telegram: %', v_check, v_res; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    v_res := public.hq_answer_question(q12, 'a', null, 'hq');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'expired' then raise exception 'FAIL % hq: %', v_check, v_res; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select to_jsonb(q) into v_row2 from public.agent_questions q where id = q12;
    if v_row2 is distinct from v_row then raise exception 'FAIL % the refused answer changed the row', v_check; end if;
    -- Cancelled: the same refusal, with its own reason.
    perform public.hq_question_cancel(q13);
    v_res := public.hq_answer_question(q13, 'a', null, 'telegram');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'cancelled' or v_res -> 'row' ->> 'status' <> 'cancelled' then
      raise exception 'FAIL % cancelled: %', v_check, v_res;
    end if;
    select count(*) into n from public.agent_questions where id = q13 and status = 'cancelled' and answered_at is null and answer_option is null;
    if n <> 1 then raise exception 'FAIL % a cancelled question was answered', v_check; end if;

    -- ---------------------------------------------------------- the expiry sweep
    v_check := 'questions_expire_sweep';
    -- A friend may not run it; the owner may, and so may service_role.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
    begin perform public.hq_expire_questions(); ok := true;
    exception when others then ok := false; v_st := sqlstate; v_msg := sqlerrm; end;
    if ok or v_st <> '42501' then raise exception 'FAIL % a friend ran the sweep', v_check; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select count(*) into n from public.agent_questions where id in (q12, q14, q15, q20) and status = 'waiting';
    if n <> 4 then raise exception 'FAIL % setup: % past-expiry questions are waiting (want 4)', v_check, n; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    n := public.hq_expire_questions();
    if n < 4 then raise exception 'FAIL % the owner''s sweep returned % (want at least 4)', v_check, n; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select count(*) into n from public.agent_questions where id in (q12, q14, q15, q20) and status = 'expired' and answered_at is null;
    if n <> 4 then raise exception 'FAIL % the sweep expired % of 4', v_check, n; end if;
    -- Not yet expired, answered, cancelled: untouched. A second sweep finds nothing of ours.
    select count(*) into n from public.agent_questions where (id = q1 and status = 'waiting')
       or (id = q3 and status = 'answered') or (id = q13 and status = 'cancelled');
    if n <> 3 then raise exception 'FAIL % the sweep touched a question that was not expired', v_check; end if;
    -- service_role may run it as well: a question that runs out after the first sweep.
    update public.agent_questions set nudge_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = q17;
    n := public.hq_expire_questions();
    if n < 1 then raise exception 'FAIL % the connector''s sweep returned %', v_check, n; end if;
    select count(*) into n from public.agent_questions where id = q17 and status = 'expired';
    if n <> 1 then raise exception 'FAIL % the connector''s sweep did not expire the question', v_check; end if;
    -- An expired question is closed for answers too, and "row" shows it as expired.
    v_res := public.hq_answer_question(q14, 'a', null, 'telegram');
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'expired' or v_res -> 'row' ->> 'status' <> 'expired' then
      raise exception 'FAIL % answer after the sweep: %', v_check, v_res;
    end if;
    -- A swept question stays swept: no way back to waiting, and no answer written onto it.
    begin update public.agent_questions set status = 'waiting' where id = q14; ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '55000' then raise exception 'FAIL % an expired question went back to waiting', v_check; end if;

    -- ---------------------------------------------------------- the one reminder
    v_check := 'questions_nudge_due_once';
    perform public.hq_question_mark_nudged(q18);
    perform public.hq_answer_question(q19, 'a', null, 'telegram');
    perform public.hq_question_cancel(q21);
    -- (q20 and q17 were expired by the sweep above.) Of all these, only q16 is due.
    select array_agg(d.id order by d.id) into v_arr from public.hq_questions_due_nudge() d
     where d.id in (q16, q17, q18, q19, q20, q21);
    if v_arr is distinct from array[q16] then raise exception 'FAIL % due now: % (want only q16)', v_check, v_arr; end if;
    perform public.hq_question_mark_nudged(q16);
    select count(*) into n from public.agent_questions where id = q16 and nudged_at = now() and status = 'waiting';
    if n <> 1 then raise exception 'FAIL % nudged_at was not set', v_check; end if;
    select count(*) into n from public.hq_questions_due_nudge() d where d.id in (q16, q17, q18, q19, q20, q21);
    if n <> 0 then raise exception 'FAIL % a nudged question is still due (%)', v_check, n; end if;
    -- A second call (a retry) does not move the time: only the first one counts.
    update public.agent_questions set nudged_at = now() - interval '3 hours' where id = q16;
    perform public.hq_question_mark_nudged(q16);
    select count(*) into n from public.agent_questions where id = q16 and nudged_at = now() - interval '3 hours';
    if n <> 1 then raise exception 'FAIL % a second mark_nudged moved nudged_at', v_check; end if;
    begin perform public.hq_question_mark_nudged(gen_random_uuid()); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'question_not_found' then raise exception 'FAIL % mark_nudged on an unknown id: ok=% %', v_check, ok, v_msg; end if;
    -- Nothing in the nudge answers to a question the owner has answered.
    select count(*) into n from public.agent_questions where id = q19 and nudged_at is null;
    if n <> 1 then raise exception 'FAIL % an answered question was nudged', v_check; end if;

    -- ---------------------------------------------------------- the agent has read the answer
    v_check := 'questions_ack';
    select count(*) into n from public.agent_questions where id = q3 and agent_ack_at is null;
    if n <> 1 then raise exception 'FAIL % setup: q3 was acknowledged already', v_check; end if;
    perform public.hq_question_ack(q3);
    select count(*) into n from public.agent_questions where id = q3 and agent_ack_at = now() and status = 'answered' and answer_option = 'a';
    if n <> 1 then raise exception 'FAIL % agent_ack_at was not set, or the answer moved', v_check; end if;
    update public.agent_questions set agent_ack_at = now() - interval '5 hours' where id = q3;
    perform public.hq_question_ack(q3);
    select count(*) into n from public.agent_questions where id = q3 and agent_ack_at = now() - interval '5 hours';
    if n <> 1 then raise exception 'FAIL % a second ack moved agent_ack_at', v_check; end if;
    -- Not answered (waiting, cancelled, expired): nothing to acknowledge, nothing changes.
    perform public.hq_question_ack(q5);
    perform public.hq_question_ack(q13);
    perform public.hq_question_ack(q14);
    select count(*) into n from public.agent_questions where id in (q5, q13, q14) and agent_ack_at is null;
    if n <> 3 then raise exception 'FAIL % a question that was not answered was acknowledged', v_check; end if;
    begin perform public.hq_question_ack(gen_random_uuid()); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'question_not_found' then raise exception 'FAIL % ack on an unknown id: ok=% %', v_check, ok, v_msg; end if;
    -- The column is only for answered questions, also for a direct write.
    begin update public.agent_questions set agent_ack_at = now() where id = q5; ok := true;
    exception when check_violation then ok := false; end;
    if ok then raise exception 'FAIL % a waiting question was acknowledged by a direct update', v_check; end if;

    -- ---------------------------------------------------------- the agent withdraws a question
    v_check := 'questions_cancel_only_waiting';
    v_res := public.hq_question_cancel(q22);
    if v_res ->> 'ok' <> 'true' or v_res ->> 'status' <> 'cancelled' or v_res -> 'row' ->> 'status' <> 'cancelled' then
      raise exception 'FAIL % cancel a waiting question: %', v_check, v_res;
    end if;
    select count(*) into n from public.agent_questions where id = q22 and status = 'cancelled' and answered_at is null and answer_option is null and answered_via is null;
    if n <> 1 then raise exception 'FAIL % the cancelled row is wrong', v_check; end if;
    v_res := public.hq_question_cancel(q22);
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'cancelled' then raise exception 'FAIL % cancel twice: %', v_check, v_res; end if;
    v_res := public.hq_question_cancel(q3);
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'already_answered' or v_res -> 'row' ->> 'answer_option' <> 'a' then
      raise exception 'FAIL % cancel an answered question: %', v_check, v_res;
    end if;
    v_res := public.hq_question_cancel(q14);
    if v_res ->> 'ok' <> 'false' or v_res ->> 'reason' <> 'expired' then raise exception 'FAIL % cancel an expired question: %', v_check, v_res; end if;
    select count(*) into n from public.agent_questions where (id = q3 and status = 'answered') or (id = q14 and status = 'expired');
    if n <> 2 then raise exception 'FAIL % cancel changed a question that was not waiting', v_check; end if;
    begin perform public.hq_question_cancel(gen_random_uuid()); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'question_not_found' then raise exception 'FAIL % cancel on an unknown id: ok=% %', v_check, ok, v_msg; end if;

    -- ---------------------------------------------------------- the option rules
    v_check := 'questions_options_validation';
    -- Every one of these is refused as a check violation (the validation trigger, with its own message).
    foreach v_text in array array[
      '[]',
      '[{"id":"a","label":"Only one"}]',
      '[{"id":"a","label":"A"},{"id":"b","label":"B"},{"id":"c","label":"C"},{"id":"d","label":"D"},{"id":"e","label":"E"},{"id":"f","label":"F"},{"id":"g","label":"G"}]',
      '{"id":"a","label":"A"}',
      '"a"',
      '[{"id":"a","label":"A"},{"id":"a","label":"A again"}]',
      '[{"id":"","label":"A"},{"id":"b","label":"B"}]',
      '[{"id":"   ","label":"A"},{"id":"b","label":"B"}]',
      '[{"id":"a ","label":"A"},{"id":"b","label":"B"}]',
      '[{"id":1,"label":"A"},{"id":"b","label":"B"}]',
      '[{"label":"A"},{"id":"b","label":"B"}]',
      '[{"id":"a","label":""},{"id":"b","label":"B"}]',
      '[{"id":"a","label":"   "},{"id":"b","label":"B"}]',
      '[{"id":"a"},{"id":"b","label":"B"}]',
      '[{"id":"a","label":7},{"id":"b","label":"B"}]',
      '[{"id":"a","label":"A","detail":5},{"id":"b","label":"B"}]',
      '["a","b"]',
      '[{"id":"a","label":"A","color":"red"},{"id":"b","label":"B"}]',
      '[null,{"id":"b","label":"B"}]'] loop
      begin
        execute format('insert into public.agent_questions (id, agent, kind, question, options) values (%L, ''Aziz SI'', ''choice'', ''q'', %L::jsonb)', q_ex, v_text);
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % options accepted: %', v_check, v_text; end if;
    end loop;
    -- Long values.
    foreach v_text in array array[
      format('[{"id":"a","label":%s},{"id":"b","label":"B"}]', to_jsonb(repeat('x', 81))),
      format('[{"id":%s,"label":"A"},{"id":"b","label":"B"}]', to_jsonb(repeat('x', 41))),
      format('[{"id":"a","label":"A","detail":%s},{"id":"b","label":"B"}]', to_jsonb(repeat('x', 301)))] loop
      begin
        execute format('insert into public.agent_questions (id, agent, kind, question, options) values (%L, ''Aziz SI'', ''choice'', ''q'', %L::jsonb)', q_ex, v_text);
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % a too long option value was accepted', v_check; end if;
    end loop;
    -- The other columns: blank or too long text, an unknown kind, a recommended id that is not an option,
    -- nudge after expiry, bad statuses.
    foreach v_text in array array[
      $q$(agent, kind, question, options) values ('', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values ('   ', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values (repeat('x', 41), 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values ('Aziz SI', 'choice', '', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values ('Aziz SI', 'choice', '  ', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values ('Aziz SI', 'choice', repeat('x', 401), '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, context, options) values ('Aziz SI', 'choice', 'q', repeat('x', 601), '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options) values ('Aziz SI', 'poll', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question, options, recommended) values ('Aziz SI', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', 'zzz')$q$,
      $q$(agent, kind, question, options, nudge_at, expires_at) values ('Aziz SI', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', now() + interval '3 days', now() + interval '2 days')$q$,
      $q$(agent, kind, question, options, status) values ('Aziz SI', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', 'open')$q$,
      $q$(agent, kind, question, options, telegram_chat_id) values ('Aziz SI', 'choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]', 1)$q$] loop
      begin
        execute 'insert into public.agent_questions ' || v_text;
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % accepted: %', v_check, v_text; end if;
    end loop;
    -- A missing agent, question or options is refused (not-null, or the validation trigger's own message).
    foreach v_text in array array[
      $q$(kind, question, options) values ('choice', 'q', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, options) values ('Aziz SI', 'choice', '[{"id":"a","label":"A"},{"id":"b","label":"B"}]')$q$,
      $q$(agent, kind, question) values ('Aziz SI', 'choice', 'q')$q$] loop
      begin
        execute 'insert into public.agent_questions ' || v_text;
        ok := true;
      exception when not_null_violation or check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % accepted: %', v_check, v_text; end if;
    end loop;
    -- The edges that are allowed: 6 options, an id and label at their limits, a null detail, a context of 600
    -- characters, a question of 400, an agent of 40.
    insert into public.agent_questions (id, agent, kind, question, context, options)
      values (q_ex, repeat('a', 40), 'choice', repeat('q', 400), repeat('c', 600),
              jsonb_build_array(
                jsonb_build_object('id', repeat('i', 40), 'label', repeat('l', 80), 'detail', repeat('d', 300)),
                '{"id":"b","label":"B","detail":null}'::jsonb,
                '{"id":"c","label":"C"}'::jsonb, '{"id":"d","label":"D"}'::jsonb, '{"id":"e","label":"E"}'::jsonb, '{"id":"f","label":"F"}'::jsonb));
    select count(*) into n from public.agent_questions where id = q_ex and jsonb_array_length(options) = 6;
    if n <> 1 then raise exception 'FAIL % a question at the limits was not stored', v_check; end if;

    -- ---------------------------------------------------------- a confirm question has exactly two options
    v_check := 'questions_confirm_needs_two';
    foreach v_text in array array[
      '[{"id":"yes","label":"Yes"},{"id":"no","label":"No"},{"id":"later","label":"Later"}]',
      '[{"id":"yes","label":"Yes"}]'] loop
      begin
        execute format('insert into public.agent_questions (agent, kind, question, options) values (''Aziz SI'', ''confirm'', ''q'', %L::jsonb)', v_text);
        ok := true;
      exception when check_violation then ok := false; v_msg := sqlerrm;
      end;
      if ok then raise exception 'FAIL % a confirm question with these options was accepted: %', v_check, v_text; end if;
    end loop;
    begin
      insert into public.agent_questions (agent, kind, question, options)
        values ('Aziz SI', 'confirm', 'q', '[{"id":"yes","label":"Yes"},{"id":"no","label":"No"},{"id":"later","label":"Later"}]');
      ok := true;
    exception when check_violation then ok := false; v_msg := sqlerrm;
    end;
    if ok or v_msg not like '%exactly 2 options%' then raise exception 'FAIL % the error does not say why: %', v_check, v_msg; end if;
    -- Two is fine (q2 was made so), and a choice question may have two as well as six.
    insert into public.agent_questions (agent, kind, question, options)
      values ('Aziz SI', 'choice', 'q', '[{"id":"x","label":"X"},{"id":"y","label":"Y"}]');
    select count(*) into n from public.agent_questions where id = q2 and kind = 'confirm' and jsonb_array_length(options) = 2;
    if n <> 1 then raise exception 'FAIL % the two-option confirm question is missing', v_check; end if;
    -- A question's options cannot be turned into three afterwards either.
    begin
      update public.agent_questions set options = '[{"id":"yes","label":"Yes"},{"id":"no","label":"No"},{"id":"later","label":"Later"}]' where id = q2;
      ok := true;
    exception when others then ok := false; v_st := sqlstate;
    end;
    if ok or v_st <> '55000' then raise exception 'FAIL % the options of an asked question were changed (% %)', v_check, ok, v_st; end if;

    -- ---------------------------------------------------------- what a status may look like
    v_check := 'questions_status_consistency';
    -- Each of these is a write straight to the table (the connector can do that), and each is refused.
    foreach v_text in array array[
      format('update public.agent_questions set status = ''answered'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_at = now(), answered_via = ''hq'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_via = ''hq'', answer_option = ''a'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_at = now(), answer_option = ''a'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_at = now(), answered_via = ''hq'', answer_option = ''zzz'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_at = now(), answered_via = ''web'', answer_option = ''a'' where id = %L', q5),
      format('update public.agent_questions set status = ''answered'', answered_at = now(), answered_via = ''hq'', answer_text = '''' where id = %L', q5),
      format('update public.agent_questions set status = ''cancelled'', answer_option = ''a'' where id = %L', q5),
      format('update public.agent_questions set status = ''expired'', answered_at = now() where id = %L', q5),
      format('update public.agent_questions set answer_option = ''a'' where id = %L', q5),
      format('update public.agent_questions set answered_via = ''telegram'' where id = %L', q5),
      format('update public.agent_questions set status = ''unknown'' where id = %L', q5)] loop
      begin execute v_text; ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % accepted: %', v_check, v_text; end if;
    end loop;
    select count(*) into n from public.agent_questions where id = q5 and status = 'waiting' and answer_option is null and answered_at is null;
    if n <> 1 then raise exception 'FAIL % a refused write changed the question', v_check; end if;
    -- A consistent answered row is fine (nothing here is stricter than the functions).
    update public.agent_questions set status = 'answered', answered_at = now(), answered_via = 'telegram', answer_text = 'by hand'
     where id = q5;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % a consistent answered row was refused', v_check; end if;
    -- A decided question never reopens and its answer never changes, for a direct write as for the function.
    foreach v_text in array array[
      format('update public.agent_questions set status = ''waiting'', answered_at = null, answered_via = null, answer_text = null where id = %L', q5),
      format('update public.agent_questions set answer_text = ''changed'' where id = %L', q5),
      format('update public.agent_questions set status = ''cancelled'', answered_at = null, answered_via = null, answer_text = null where id = %L', q5),
      format('update public.agent_questions set status = ''waiting'', answered_at = null, answered_via = null, answer_option = null where id = %L', q3),
      format('update public.agent_questions set answer_option = ''b'' where id = %L', q3),
      format('update public.agent_questions set status = ''waiting'' where id = %L', q13),
      format('update public.agent_questions set status = ''waiting'' where id = %L', q14)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate;
      end;
      if ok or v_st <> '55000' then raise exception 'FAIL % a decided question was changed: "%" (ok=%, %)', v_check, v_text, ok, v_st; end if;
    end loop;
    select count(*) into n from public.agent_questions where id = q3 and status = 'answered' and answer_option = 'a' and answered_via = 'hq';
    if n <> 1 then raise exception 'FAIL % the answer of q3 changed', v_check; end if;

    -- What was asked cannot be rewritten: the owner answers the question he saw.
    v_check := 'questions_content_frozen';
    foreach v_text in array array[
      format('update public.agent_questions set question = ''Another question?'' where id = %L', q1),
      format('update public.agent_questions set context = ''other'' where id = %L', q1),
      format('update public.agent_questions set agent = ''Someone else'' where id = %L', q1),
      format('update public.agent_questions set kind = ''confirm'' where id = %L', q1),
      format('update public.agent_questions set recommended = ''a'' where id = %L', q1),
      format('update public.agent_questions set allow_text = false where id = %L', q1),
      format('update public.agent_questions set asked_at = asked_at - interval ''1 day'' where id = %L', q1),
      format('update public.agent_questions set options = options || ''[{"id":"d","label":"D"}]''::jsonb where id = %L', q1)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_st := sqlstate;
      end;
      if ok or v_st <> '55000' then raise exception 'FAIL % the content of a question was changed: "%" (ok=%, %)', v_check, v_text, ok, v_st; end if;
    end loop;
    -- The things around it may change: the schedule of a waiting question, the telegram ids, the bookkeeping.
    update public.agent_questions set expires_at = now() + interval '3 days', nudge_at = now() + interval '2 days' where id = q1;
    get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL % the schedule of a waiting question could not move', v_check; end if;

    -- ---------------------------------------------------------- not in the activity log
    v_check := 'questions_not_logged';
    select count(*) into n from public.activity_log where table_name in ('agent_questions', 'daily_plans');
    if n <> 0 then raise exception 'FAIL % activity_log has % rows about questions or plans', v_check, n; end if;
    select count(*) into n from public.activity_log
     where row_id in (select id from public.agent_questions union select id from public.daily_plans);
    if n <> 0 then raise exception 'FAIL % activity_log names % of their rows by id', v_check, n; end if;
    select count(*) into n from pg_trigger
     where tgrelid in ('public.agent_questions'::regclass, 'public.daily_plans'::regclass) and not tgisinternal
       and tgname not in ('agent_questions_validate', 'agent_questions_updated_at', 'daily_plans_guard', 'daily_plans_updated_at');
    if n <> 0 then raise exception 'FAIL % questions or plans have % unexpected triggers', v_check, n; end if;

    -- ======================================================================== 011: daily plans
    -- The morning plan Aziz SI writes for the owner. Owner only and only the person's own plan; written
    -- through hq_save_daily_plan by service_role; a failed run never replaces a ready plan.
    reset role;
    insert into auth.users (id, aud, role, email) values (u_own2, 'authenticated', 'authenticated', 'rls-owner2@hq360.test');
    insert into public.people (id, auth_user_id, name, telegram_username, telegram_user_id, language, is_owner) values
      (p_own2, u_own2, 'Owner Two', 'rls_owner2', 999999990020, 'en', true);

    v_check := 'plans_owner_reads_own';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    select to_jsonb(s) into v_row from public.hq_save_daily_plan(
      p_owner, pl_d1, 'ready', E'First paragraph.\n\nSecond paragraph.', null, array['tasks', 'calendar', 'last-night-check'], 'aziz-si') s;
    if v_row ->> 'status' <> 'ready' or v_row ->> 'body' <> E'First paragraph.\n\nSecond paragraph.'
       or (v_row ->> 'error_note') is not null or v_row ->> 'written_by' <> 'aziz-si'
       or v_row -> 'sources' <> '["tasks", "calendar", "last-night-check"]'::jsonb
       or v_row ->> 'person_id' <> p_owner::text or v_row ->> 'plan_date' <> pl_d1::text then
      raise exception 'FAIL % the saved plan is wrong: %', v_check, v_row;
    end if;
    -- Defaults: a null p_sources is an empty list, a blank p_by is aziz-si.
    select to_jsonb(s) into v_row2 from public.hq_save_daily_plan(p_owner, pl_d4, 'ready', 'Defaults.', null, null, '  ') s;
    if v_row2 -> 'sources' <> '[]'::jsonb or v_row2 ->> 'written_by' <> 'aziz-si' then
      raise exception 'FAIL % defaults: %', v_check, v_row2;
    end if;
    -- Stored grants, RLS and the one policy.
    if not (select relrowsecurity from pg_class where oid = 'public.daily_plans'::regclass) then
      raise exception 'FAIL % row level security is off', v_check;
    end if;
    if has_table_privilege('anon', 'public.daily_plans', 'select,insert,update,delete,truncate,references,trigger') then
      raise exception 'FAIL % anon holds a privilege on daily_plans', v_check;
    end if;
    select count(*) into n from pg_class c cross join lateral aclexplode(c.relacl) a
     where c.oid = 'public.daily_plans'::regclass and a.grantee = 0;
    if n <> 0 then raise exception 'FAIL % PUBLIC holds a privilege on daily_plans', v_check; end if;
    if not has_table_privilege('authenticated', 'public.daily_plans', 'select')
       or has_table_privilege('authenticated', 'public.daily_plans', 'insert,update,delete,truncate,references,trigger') then
      raise exception 'FAIL % authenticated must hold select and nothing else', v_check;
    end if;
    if not has_table_privilege('service_role', 'public.daily_plans', 'select')
       or not has_table_privilege('service_role', 'public.daily_plans', 'insert')
       or not has_table_privilege('service_role', 'public.daily_plans', 'update')
       or has_table_privilege('service_role', 'public.daily_plans', 'delete,truncate,references,trigger') then
      raise exception 'FAIL % service_role must hold select, insert, update and nothing else', v_check;
    end if;
    select count(*) into n from pg_policies where schemaname = 'public' and tablename = 'daily_plans';
    if n <> 1 then raise exception 'FAIL % daily_plans has % policies (want 1)', v_check, n; end if;
    select count(*) into n from pg_policies
     where schemaname = 'public' and tablename = 'daily_plans' and roles = array['authenticated']::name[] and cmd = 'SELECT'
       and qual like '%hq_me()%' and qual like '%hq_is_owner()%';
    if n <> 1 then raise exception 'FAIL % the policy is not "own plan and owner" select only', v_check; end if;
    -- The owner reads his plan, as written.
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.daily_plans where person_id = p_owner and plan_date in (pl_d1, pl_d4);
    if n <> 2 then raise exception 'FAIL % the owner sees % of his 2 plans', v_check, n; end if;
    select count(*) into n from public.daily_plans
     where person_id = p_owner and plan_date = pl_d1 and status = 'ready' and body = E'First paragraph.\n\nSecond paragraph.'
       and sources = array['tasks', 'calendar', 'last-night-check'];
    if n <> 1 then raise exception 'FAIL % the owner does not read the plan as written', v_check; end if;

    v_check := 'plans_friend_sees_none';
    foreach v_uid in array array[u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      select count(*) into n from public.daily_plans;
      if n <> 0 then raise exception 'FAIL % user % sees % plans', v_check, v_uid, n; end if;
    end loop;
    set local role anon;
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    foreach v_text in array array['select count(*) from public.daily_plans',
                                  format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''x'', null, null, null)', p_owner, pl_d2)] loop
      begin execute v_text; ok := true;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % anon ran "%"', v_check, v_text; end if;
    end loop;
    -- A plan cannot be written for a friend at all (nobody could read it, and it would be a way to keep
    -- a friend's data in the owner's table), nor for somebody who does not exist.
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    foreach v_text in array array[
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''x'', null, null, null)', p_f1, pl_d2),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''x'', null, null, null)', p_islom, pl_d2)] loop
      begin execute v_text; ok := true;
      exception when others then ok := false; v_msg := sqlerrm;
      end;
      if ok or v_msg <> 'person_not_owner' then raise exception 'FAIL % a plan for a non-owner: ok=% %', v_check, ok, v_msg; end if;
    end loop;
    begin perform public.hq_save_daily_plan(gen_random_uuid(), pl_d2, 'ready', 'x', null, null, null); ok := true;
    exception when others then ok := false; v_msg := sqlerrm; end;
    if ok or v_msg <> 'person_not_found' then raise exception 'FAIL % a plan for nobody: ok=% %', v_check, ok, v_msg; end if;
    select count(*) into n from public.daily_plans where person_id in (p_f1, p_islom);
    if n <> 0 then raise exception 'FAIL % a plan exists for a non-owner', v_check; end if;

    v_check := 'plans_authenticated_cannot_write';
    set local role authenticated;
    foreach v_uid in array array[u_owner, u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
      foreach v_text in array array[
        'insert into public.daily_plans default values',
        'update public.daily_plans set body = ''hijack''',
        'delete from public.daily_plans',
        'truncate public.daily_plans',
        format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''x'', null, null, null)', p_owner, pl_d2)] loop
        begin execute v_text; ok := true;
        exception when insufficient_privilege then ok := false;
        end;
        if ok then raise exception 'FAIL % user % ran "%"', v_check, v_uid, v_text; end if;
      end loop;
    end loop;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    foreach v_text in array array['delete from public.daily_plans', 'truncate public.daily_plans'] loop
      begin execute v_text; ok := true;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % service_role ran "%"', v_check, v_text; end if;
    end loop;
    select count(*) into n from public.daily_plans where person_id = p_owner and plan_date = pl_d1 and body like 'First%';
    if n <> 1 then raise exception 'FAIL % a plan was changed by someone who may not write', v_check; end if;

    -- ---------------------------------------------------------- a failed run, then a good one
    v_check := 'plans_upsert_replaces_failed';
    select to_jsonb(s) into v_row from public.hq_save_daily_plan(p_owner, pl_d2, 'failed', null, 'calendar did not answer', array['tasks'], 'aziz-si') s;
    if v_row ->> 'status' <> 'failed' or (v_row ->> 'body') is not null or v_row ->> 'error_note' <> 'calendar did not answer' then
      raise exception 'FAIL % the failed plan: %', v_check, v_row;
    end if;
    -- Failed again: the newer note replaces the older one, still one row.
    select to_jsonb(s) into v_row2 from public.hq_save_daily_plan(p_owner, pl_d2, 'failed', null, 'tasks did not answer either', null, 'aziz-si') s;
    if v_row2 ->> 'id' <> v_row ->> 'id' or v_row2 ->> 'error_note' <> 'tasks did not answer either' or v_row2 -> 'sources' <> '[]'::jsonb then
      raise exception 'FAIL % a second failure: %', v_check, v_row2;
    end if;
    -- Then the retry works: the same row becomes the ready plan and the error is gone.
    select to_jsonb(s) into v_row2 from public.hq_save_daily_plan(p_owner, pl_d2, 'ready', 'Good morning.', null, array['tasks', 'calendar'], 'aziz-si') s;
    if v_row2 ->> 'id' <> v_row ->> 'id' or v_row2 ->> 'status' <> 'ready' or v_row2 ->> 'body' <> 'Good morning.'
       or (v_row2 ->> 'error_note') is not null or v_row2 -> 'sources' <> '["tasks", "calendar"]'::jsonb then
      raise exception 'FAIL % the retry: %', v_check, v_row2;
    end if;
    select count(*) into n from public.daily_plans where person_id = p_owner and plan_date = pl_d2;
    if n <> 1 then raise exception 'FAIL % % rows for one person and day', v_check, n; end if;
    -- A later ready plan replaces an earlier ready one (a re-run).
    select to_jsonb(s) into v_row2 from public.hq_save_daily_plan(p_owner, pl_d2, 'ready', 'Good morning, updated.', null, array['tasks'], 'aziz-si') s;
    if v_row2 ->> 'body' <> 'Good morning, updated.' or v_row2 ->> 'id' <> v_row ->> 'id' then
      raise exception 'FAIL % a ready plan was not replaced by a later ready plan: %', v_check, v_row2;
    end if;

    v_check := 'plans_failed_never_overwrites_ready';
    select to_jsonb(p) into v_row from public.daily_plans p where person_id = p_owner and plan_date = pl_d1;
    select to_jsonb(s) into v_row2 from public.hq_save_daily_plan(p_owner, pl_d1, 'failed', null, 'a later run failed', array['tasks'], 'aziz-si') s;
    if v_row2 ->> 'status' <> 'ready' or v_row2 ->> 'body' <> E'First paragraph.\n\nSecond paragraph.' or (v_row2 ->> 'error_note') is not null then
      raise exception 'FAIL % the returned row is not the ready plan: %', v_check, v_row2;
    end if;
    if (select to_jsonb(p) from public.daily_plans p where person_id = p_owner and plan_date = pl_d1) is distinct from v_row then
      raise exception 'FAIL % a failed run changed the ready plan', v_check;
    end if;
    -- Also by a direct write (the connector can do that): refused. A person or day cannot move either.
    begin update public.daily_plans set status = 'failed', body = null, error_note = 'x' where person_id = p_owner and plan_date = pl_d1; ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '55000' then raise exception 'FAIL % a direct update replaced a ready plan with a failed one (% %)', v_check, ok, v_st; end if;
    begin update public.daily_plans set plan_date = pl_d3 where person_id = p_owner and plan_date = pl_d1; ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '55000' then raise exception 'FAIL % a plan was moved to another day (% %)', v_check, ok, v_st; end if;
    begin update public.daily_plans set person_id = p_own2 where person_id = p_owner and plan_date = pl_d1; ok := true;
    exception when others then ok := false; v_st := sqlstate; end;
    if ok or v_st <> '55000' then raise exception 'FAIL % a plan was moved to another person (% %)', v_check, ok, v_st; end if;

    v_check := 'plans_status_body_consistency';
    -- Through the function ...
    foreach v_text in array array[
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', null, null, null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''   '', null, null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', '''', null, null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''failed'', ''some text'', ''why'', null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''text'', ''an error on a ready plan'', null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''weird'', ''text'', null, null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, null, ''text'', null, null, null)', p_owner, pl_d3),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', %L, null, null, null)', p_owner, pl_d3, repeat('x', 4001)),
      format('select public.hq_save_daily_plan(%L, %L, ''failed'', null, %L, null, null)', p_owner, pl_d3, repeat('x', 301)),
      format('select public.hq_save_daily_plan(%L, %L, ''ready'', ''text'', null, null, %L)', p_owner, pl_d3, repeat('x', 41))] loop
      begin execute v_text; ok := true;
      exception when check_violation or not_null_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % accepted: %', v_check, v_text; end if;
    end loop;
    begin perform public.hq_save_daily_plan(p_owner, null, 'ready', 'text', null, null, null); ok := true;
    exception when not_null_violation then ok := false; end;
    if ok then raise exception 'FAIL % a plan without a date was accepted', v_check; end if;
    -- ... and by a direct insert.
    foreach v_text in array array[
      format('(person_id, plan_date, status, body) values (%L, %L, ''ready'', null)', p_owner, pl_d3),
      format('(person_id, plan_date, status, body) values (%L, %L, ''ready'', ''  '')', p_owner, pl_d3),
      format('(person_id, plan_date, status, body) values (%L, %L, ''failed'', ''text'')', p_owner, pl_d3),
      format('(person_id, plan_date, status, body, error_note) values (%L, %L, ''ready'', ''text'', ''err'')', p_owner, pl_d3),
      format('(person_id, plan_date, status) values (%L, %L, ''done'')', p_owner, pl_d3),
      format('(person_id, plan_date, status, body, written_by) values (%L, %L, ''ready'', ''text'', '''')', p_owner, pl_d3)] loop
      begin execute 'insert into public.daily_plans ' || v_text; ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % accepted: insert % ', v_check, v_text; end if;
    end loop;
    select count(*) into n from public.daily_plans where person_id = p_owner and plan_date = pl_d3;
    if n <> 0 then raise exception 'FAIL % a refused plan left a row', v_check; end if;
    -- The limits are allowed: 4000 characters, a 300-character note, a 40-character author.
    perform public.hq_save_daily_plan(p_owner, pl_d3, 'ready', repeat('x', 4000), null, null, repeat('a', 40));
    perform public.hq_save_daily_plan(p_own2, pl_d3, 'failed', null, repeat('e', 300), null, null);
    select count(*) into n from public.daily_plans
     where (person_id = p_owner and plan_date = pl_d3 and char_length(body) = 4000 and char_length(written_by) = 40)
        or (person_id = p_own2 and plan_date = pl_d3 and status = 'failed' and char_length(error_note) = 300);
    if n <> 2 then raise exception 'FAIL % a plan at the limits was not stored', v_check; end if;
    -- A plan goes away with its person, not with anything else (the cascade is in the table definition).
    select count(*) into n from pg_constraint
     where conrelid = 'public.daily_plans'::regclass and contype = 'f' and confdeltype = 'c' and confrelid = 'public.people'::regclass;
    if n <> 1 then raise exception 'FAIL % plans do not follow their person on delete', v_check; end if;

    -- ---------------------------------------------------------- one owner never sees another's plan
    v_check := 'plans_person_isolation';
    perform public.hq_save_daily_plan(p_own2, pl_d1, 'ready', 'The other owner''s plan.', null, array['tasks'], 'aziz-si');
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.daily_plans where plan_date = pl_d1 and person_id in (p_owner, p_own2);
    if n <> 1 then raise exception 'FAIL % the owner sees % plans for the day (want only his own)', v_check, n; end if;
    select count(*) into n from public.daily_plans where person_id = p_own2;
    if n <> 0 then raise exception 'FAIL % the owner reads the other owner''s plans', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_own2, 'role', 'authenticated')::text, true);
    select count(*) into n from public.daily_plans where plan_date = pl_d1 and person_id in (p_owner, p_own2);
    if n <> 1 then raise exception 'FAIL % the second owner sees % plans for the day (want only his own)', v_check, n; end if;
    select count(*) into n from public.daily_plans where person_id = p_own2 and plan_date = pl_d1 and body = 'The other owner''s plan.';
    if n <> 1 then raise exception 'FAIL % the second owner does not see his own plan', v_check; end if;
    select count(*) into n from public.daily_plans where person_id = p_owner;
    if n <> 0 then raise exception 'FAIL % the second owner reads the first owner''s plans', v_check; end if;
    -- Both questions and plans: the second owner is an owner, so he reads questions (the table has one
    -- owner role, by design) but cannot write them.
    select count(*) into n from public.agent_questions where id = q1;
    if n <> 1 then raise exception 'FAIL % an owner does not see the questions', v_check; end if;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  end;

  -- ======================================================================== 012: morning summary
  -- Each person's own board for the Telegram summary. hq_morning_board() runs under the caller's RLS:
  -- Islom gets his tasks and the ones he handed out, never the owner's personal or unshared tasks,
  -- never another person's plan. The switch is per person; the delivery log is service_role only.
  declare
    pr_m    constant uuid := 'c0000000-0000-4000-8000-000000000012';
    tm_isl  constant uuid := 'd0000000-0000-4000-8000-000000000120';
    tm_wait constant uuid := 'd0000000-0000-4000-8000-000000000121';
    tm_done constant uuid := 'd0000000-0000-4000-8000-000000000122';
    tm_p2   constant uuid := 'd0000000-0000-4000-8000-000000000123';
    tm_own  constant uuid := 'd0000000-0000-4000-8000-000000000124';
    v_board jsonb;
    v_ids   text[];
    v_claim uuid;
    v_claim2 uuid;
  begin
    reset role;
    perform set_config('request.jwt.claims', '', true);
    insert into public.projects (id, name, stage) values (pr_m, 'RLS morning', 'building');
    insert into public.project_members (project_id, person_id, role) values (pr_m, p_islom, 'cofounder');
    insert into public.tasks (id, project_id, title, notes, assignee_id, visibility, created_by, due_date, status) values
      (tm_isl,  pr_m, 'Morning: Islom''s own', 'secret note', p_islom, 'board', p_owner, v_today, 'todo'),
      (tm_wait, pr_m, 'Morning: handed to F1', null,          p_f1,    'board', p_islom, v_today, 'todo'),
      (tm_done, pr_m, 'Morning: done',         null,          p_islom, 'board', p_owner, v_today, 'done'),
      (tm_p2,   pr2,  'Morning: owner P2',     null,          p_owner, 'board', p_owner, v_today, 'todo'),
      (tm_own,  null, 'Morning: owner personal', null,        p_owner, 'task',  p_owner, v_today, 'todo');
    insert into public.task_plans (task_id, person_id, do_on) values
      (tm_wait, p_f1,    v_today + 2),   -- F1's private plan on the task Islom handed out
      (tm_own,  p_owner, v_today + 1),   -- the owner's private plan
      (tm_isl,  p_islom, v_today + 3);   -- Islom's own plan

    v_check := 'morning_board_own_only';
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    v_board := public.hq_morning_board();
    if v_board -> 'me' ->> 'id' <> p_islom::text then raise exception 'FAIL % me is %', v_check, v_board -> 'me'; end if;
    select array_agg(x ->> 'id') into v_ids from jsonb_array_elements(v_board -> 'tasks') x;
    if not (tm_isl::text = any(v_ids)) or not (tm_wait::text = any(v_ids)) then
      raise exception 'FAIL % Islom misses his own or handed-out task: %', v_check, v_ids;
    end if;
    if tm_done::text = any(v_ids) or tm_p2::text = any(v_ids) or tm_own::text = any(v_ids) then
      raise exception 'FAIL % Islom gets a done, unshared or personal task: %', v_check, v_ids;
    end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x where x ->> 'project_id' is null;
    if n <> 0 then raise exception 'FAIL % Islom gets % personal tasks', v_check, n; end if;
    -- Plans: his own shows, F1's plan on the handed-out task does not.
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x
     where x ->> 'id' = tm_isl::text and x ->> 'do_on' = (v_today + 3)::text;
    if n <> 1 then raise exception 'FAIL % Islom''s own plan is missing', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x
     where x ->> 'id' = tm_wait::text and x -> 'do_on' <> 'null'::jsonb;
    if n <> 0 then raise exception 'FAIL % Islom sees F1''s private plan', v_check; end if;
    -- No notes leave the database, and only projects he can see are named.
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x where x ? 'notes';
    if n <> 0 then raise exception 'FAIL % task notes are in the board', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'projects') x where x ->> 'id' = pr2::text;
    if n <> 0 then raise exception 'FAIL % Islom gets the unshared project''s name', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'projects') x where x ->> 'id' = pr_m::text and x ->> 'name' = 'RLS morning';
    if n <> 1 then raise exception 'FAIL % the project name is missing', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'people') x where x ->> 'id' = p_f1::text and x ->> 'name' = 'Friend1';
    if n <> 1 then raise exception 'FAIL % the waiting-on name is missing', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'people') x
     where not exists (select 1 from jsonb_array_elements(v_board -> 'tasks') y where y ->> 'assignee_id' = x ->> 'id');
    if n <> 0 then raise exception 'FAIL % the board names % people who hold none of its tasks', v_check, n; end if;

    v_check := 'morning_board_friend_and_nobody';
    -- F1 sees the task he holds, with his own plan, and nothing of Islom's plan.
    perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
    v_board := public.hq_morning_board();
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x where x ->> 'id' in (tm_isl::text, tm_p2::text, tm_own::text);
    if n <> 0 then raise exception 'FAIL % F1 gets other people''s tasks', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x
     where x ->> 'id' = tm_wait::text and x ->> 'do_on' = (v_today + 2)::text;
    if n <> 1 then raise exception 'FAIL % F1 misses his task or his own plan', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
    if public.hq_morning_board() is not null then raise exception 'FAIL % a user outside HQ gets a board', v_check; end if;
    -- The owner's board keeps his plan to himself too.
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    v_board := public.hq_morning_board();
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x
     where x ->> 'id' = tm_isl::text and x -> 'do_on' <> 'null'::jsonb;
    if n <> 0 then raise exception 'FAIL % the owner sees Islom''s private plan', v_check; end if;
    select count(*) into n from jsonb_array_elements(v_board -> 'tasks') x
     where x ->> 'id' = tm_own::text and x ->> 'do_on' = (v_today + 1)::text;
    if n <> 1 then raise exception 'FAIL % the owner misses his personal task or plan', v_check; end if;
    if has_function_privilege('anon', 'public.hq_morning_board()', 'execute') then
      raise exception 'FAIL % anon may call hq_morning_board', v_check;
    end if;

    v_check := 'morning_switch_own_row';
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    if public.hq_set_my_morning_summary(true) is distinct from true then raise exception 'FAIL % turn on', v_check; end if;
    select count(*) into n from public.people where id = p_islom and morning_summary;
    if n <> 1 then raise exception 'FAIL % Islom''s switch did not turn on', v_check; end if;
    update public.people set morning_summary = true where id = p_f1;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL % Islom changed F1''s switch', v_check; end if;
    perform public.hq_set_my_morning_summary(false);
    select count(*) into n from public.people where id = p_islom and not morning_summary;
    if n <> 1 then raise exception 'FAIL % Islom''s switch did not turn off', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
    begin
      perform public.hq_set_my_morning_summary(true); ok := true;
    exception when sqlstate 'P0002' then ok := false;
    end;
    if ok then raise exception 'FAIL % a user outside HQ set a switch', v_check; end if;
    if has_function_privilege('anon', 'public.hq_set_my_morning_summary(boolean)', 'execute') then
      raise exception 'FAIL % anon may call hq_set_my_morning_summary', v_check;
    end if;

    v_check := 'morning_sends_service_only';
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    begin
      perform 1 from public.morning_summary_sends; ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % the owner''s session reads the delivery log', v_check; end if;
    begin
      perform public.hq_morning_claim(p_islom, v_today); ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % authenticated may claim a send', v_check; end if;

    v_check := 'morning_claim_once_a_day';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_claim := public.hq_morning_claim(p_islom, fx_date);
    if v_claim is null then raise exception 'FAIL % the first claim got nothing', v_check; end if;
    if public.hq_morning_claim(p_islom, fx_date) is not null then raise exception 'FAIL % a run in progress was claimed twice', v_check; end if;
    update public.morning_summary_sends set status = 'sent' where id = v_claim;
    if public.hq_morning_claim(p_islom, fx_date) is not null then raise exception 'FAIL % a sent summary was claimed again', v_check; end if;
    -- A test send does not use up the day; a failed send is retried.
    insert into public.morning_summary_sends (person_id, send_date, kind, status) values (p_islom, fx_date + 1, 'test', 'sent');
    v_claim2 := public.hq_morning_claim(p_islom, fx_date + 1);
    if v_claim2 is null then raise exception 'FAIL % a test send blocked the daily one', v_check; end if;
    update public.morning_summary_sends set status = 'failed', error_note = 'telegram 500' where id = v_claim2;
    if public.hq_morning_claim(p_islom, fx_date + 1) is distinct from v_claim2 then raise exception 'FAIL % a failed send is not retried', v_check; end if;
    select count(*) into n from public.morning_summary_sends where id = v_claim2 and status = 'sending' and error_note is null;
    if n <> 1 then raise exception 'FAIL % the retried send was not reset', v_check; end if;
  end;


  -- ======================================================================== 014: money external_id
  -- A stable outside id for entries an agent saves from bank mails. Unique per creator (a retry returns the
  -- first entry); frozen after insert; an entry without a project is the owner's alone, so Islom, Uba (a
  -- friend here) and the morning summary never see it, and the id is only in the owner's activity log.
  declare
    me1 constant uuid := 'e0000000-0000-4000-8000-000000000140';
    me2 constant uuid := 'e0000000-0000-4000-8000-000000000141';
    me3 constant uuid := 'e0000000-0000-4000-8000-000000000142';
    me4 constant uuid := 'e0000000-0000-4000-8000-000000000143';
    me5 constant uuid := 'e0000000-0000-4000-8000-000000000144';
    v_board_e jsonb;
  begin
    reset role;
    perform set_config('request.jwt.claims', '', true);

    v_check := 'money_external_id_unique_per_creator';
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by, external_id, note)
    values (me1, null, 'spend', 10000, 'UZS', fx_date, p_owner, 'ext-rls-1', 'EXTMARK personal card payment');
    begin
      insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by, external_id)
      values (me2, null, 'spend', 10000, 'UZS', fx_date, p_owner, 'ext-rls-1');
      ok := true;
    exception when unique_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % the same creator saved the same outside id twice', v_check; end if;
    -- The same id for another creator is a different entry (no collision, so nobody can probe another's ids).
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by, external_id)
    values (me3, pr1, 'spend', 5, 'USD', fx_date, p_islom, 'ext-rls-1');
    -- Entries without an outside id never collide, however many there are.
    insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by)
    values (null, 'spend', 1, 'UZS', fx_date, p_owner), (null, 'spend', 1, 'UZS', fx_date, p_owner);
    -- The agent's own role (service_role) is held to the same rule.
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, external_id)
      values (null, 'spend', 10000, 'UZS', fx_date, p_owner, 'ext-rls-1');
      ok := true;
    exception when unique_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % service_role saved a duplicate outside id', v_check; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);

    v_check := 'money_external_id_shape';
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, external_id)
      values (null, 'spend', 1, 'UZS', fx_date, 'no-creator');
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % an outside id without a creator was accepted', v_check; end if;
    foreach v_text in array array['', ' padded', 'padded ', repeat('x', 201)] loop
      begin
        insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, external_id)
        values (null, 'spend', 1, 'UZS', fx_date, p_owner, v_text);
        ok := true;
      exception when check_violation then ok := false;
      end;
      if ok then raise exception 'FAIL % a bad outside id was accepted: "%"', v_check, left(v_text, 12); end if;
    end loop;

    v_check := 'money_external_id_frozen';
    begin
      update public.money_entries set external_id = 'ext-rls-moved' where id = me1;
      ok := true;
    exception when sqlstate '55000' then ok := false;
    end;
    if ok then raise exception 'FAIL % the outside id was changed', v_check; end if;
    begin
      update public.money_entries set external_id = null where id = me1;
      ok := true;
    exception when sqlstate '55000' then ok := false;
    end;
    if ok then raise exception 'FAIL % the outside id was cleared', v_check; end if;
    -- Editing the rest of the entry still works and keeps the id.
    update public.money_entries set note = 'EXTMARK edited', category = 'food' where id = me1;
    select count(*) into n from public.money_entries where id = me1 and external_id = 'ext-rls-1' and category = 'food';
    if n <> 1 then raise exception 'FAIL % editing an entry lost its outside id', v_check; end if;

    v_check := 'money_external_id_owner_sees_it';
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_entries where id = me1 and external_id = 'ext-rls-1';
    if n <> 1 then raise exception 'FAIL % the owner does not see his entry', v_check; end if;
    -- A signed-in owner can also add one with an outside id; a second add of the same id is refused.
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, external_id)
    values (me4, null, 'spend', 3, 'UZS', fx_date, 'ext-rls-own');
    select count(*) into n from public.money_entries where id = me4 and created_by = p_owner;
    if n <> 1 then raise exception 'FAIL % created_by of the owner''s own add is not the owner', v_check; end if;
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, external_id)
      values (null, 'spend', 3, 'UZS', fx_date, 'ext-rls-own');
      ok := true;
    exception when unique_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % the owner saved the same outside id twice', v_check; end if;

    v_check := 'money_external_id_others_never_see_it';
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_entries where project_id is null;
    if n <> 0 then raise exception 'FAIL % Islom sees % entries without a project', v_check, n; end if;
    select count(*) into n from public.money_entries where id in (me1, me4) or note like 'EXTMARK%';
    if n <> 0 then raise exception 'FAIL % Islom sees the owner''s outside-id entries', v_check; end if;
    -- He may use the same id on his own project's entry (his own namespace): no collision, no probe.
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, external_id)
    values (me5, pr1, 'spend', 2, 'USD', fx_date, 'ext-rls-own');
    select count(*) into n from public.money_entries where id = me5 and created_by = p_islom;
    if n <> 1 then raise exception 'FAIL % Islom''s own entry with the same id is missing', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_f1, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_entries;
    if n <> 0 then raise exception 'FAIL % a friend sees % money entries', v_check, n; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_entries;
    if n <> 0 then raise exception 'FAIL % a user outside HQ sees % money entries', v_check, n; end if;
    reset role;
    if has_table_privilege('anon', 'public.money_entries', 'select') then
      raise exception 'FAIL % anon may read money_entries', v_check;
    end if;

    v_check := 'money_external_id_not_in_morning_board';
    set local role authenticated;
    foreach v_uuid in array array[u_owner, u_islom, u_f1] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uuid, 'role', 'authenticated')::text, true);
      v_board_e := public.hq_morning_board();
      if v_board_e is null then raise exception 'FAIL % no board', v_check; end if;
      if v_board_e::text like '%EXTMARK%' or v_board_e::text like '%ext-rls-%' or v_board_e ? 'money' or v_board_e::text like '%external_id%' then
        raise exception 'FAIL % the morning board carries money data for %', v_check, v_uuid;
      end if;
    end loop;

    v_check := 'money_external_id_activity_log_owner_only';
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    select count(*) into n from public.activity_log where after::text like '%ext-rls-1%';
    if n <> 0 then raise exception 'FAIL % Islom reads the outside id in the activity log', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.activity_log where after::text like '%ext-rls-1%';
    if n < 1 then raise exception 'FAIL % the owner''s activity log lacks the entry', v_check; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;



  -- ======================================================================== 015: money accounts, balances, transfers
  -- Owner only. Islom (co-founder of pr1), friends, a user outside HQ, anon and the morning summary see nothing; a
  -- card entry has no project, so project money cannot contain it; the agent functions run for service_role only and
  -- follow the agreed rules (idempotent by external_id, never guess).
  declare
    a_uzs constant uuid := 'e0000000-0000-4000-8000-000000000150';
    a_usd constant uuid := 'e0000000-0000-4000-8000-000000000151';
    a_oth constant uuid := 'e0000000-0000-4000-8000-000000000152';
    e_one constant uuid := 'e0000000-0000-4000-8000-000000000153';
    e_two constant uuid := 'e0000000-0000-4000-8000-000000000154';
    e_prj constant uuid := 'e0000000-0000-4000-8000-000000000155';
    v_j   jsonb;
    v_j2  jsonb;
    v_id  uuid;
    v_id2 uuid;
    v_board_f jsonb;
    v_amt numeric;
    v_cat text;
  begin
    reset role;
    perform set_config('request.jwt.claims', '', true);
    -- the agent functions act for the oldest owner. A live database already has its real owner, so make the fixture
    -- owner the oldest one (rolled back with everything else): the test then sees what a one-owner database sees.
    update public.people set created_at = '1970-01-01' where id = p_owner;

    -- fixtures written by the superuser
    insert into public.money_accounts (id, name, bank, bank_name, kind, currency, last4, tracking, created_by)
    values (a_uzs, 'FINMARK card', 'fixbank', 'FINMARK Bank', 'card', 'UZS', '9001', 'auto', p_owner),
           (a_usd, 'FINMARK card', 'fixbank', 'FINMARK Bank', 'card', 'USD', '9001', 'auto', p_owner),
           (a_oth, 'FINMARK other', 'fixbank', 'FINMARK Bank', 'card', 'UZS', '9002', 'hand', p_owner);
    insert into public.money_balances (account_id, amount, as_of, source, created_by)
    values (a_uzs, 123456789, now(), 'bank', p_owner);
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, created_by, account_id, payee, occurred_at, note)
    values (e_one, null, 'spend', 55000, 'UZS', fx_date, p_owner, a_uzs, 'FINMARK Shop', now(), 'FINMARK card payment');
    insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, occurred_at, entry_date, created_by, note)
    values (a_uzs, a_oth, 777000, 777000, now(), fx_date, p_owner, 'FINMARK transfer');

    v_check := 'finance_shape_rules';
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id)
      values (pr1, 'spend', 1, 'UZS', fx_date, p_owner, a_uzs);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % a card entry was saved with a project', v_check; end if;
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id)
      values (null, 'spend', 1, 'USD', fx_date, p_owner, a_uzs);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % a dollar entry was saved on a so''m account', v_check; end if;
    begin
      insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, entry_date, created_by)
      values (null, null, null, null, fx_date, p_owner);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % a transfer with no side was saved', v_check; end if;
    begin
      insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, entry_date, created_by)
      values (a_uzs, a_oth, 100, 99, fx_date, p_owner);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % unequal amounts inside one currency were accepted', v_check; end if;
    -- two currencies may differ
    insert into public.money_transfers (from_account_id, to_account_id, from_amount, to_amount, entry_date, created_by)
    values (a_uzs, a_usd, 1215000, 100, fx_date, p_owner);

    v_check := 'finance_owner_sees_it';
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_accounts where id in (a_uzs, a_usd, a_oth);
    if n <> 3 then raise exception 'FAIL % the owner sees % of 3 accounts', v_check, n; end if;
    select count(*) into n from public.money_balances where account_id = a_uzs;
    if n < 1 then raise exception 'FAIL % the owner does not see his balance', v_check; end if;
    select count(*) into n from public.money_transfers where note = 'FINMARK transfer';
    if n <> 1 then raise exception 'FAIL % the owner does not see his transfer', v_check; end if;
    select count(*) into n from public.money_entries where id = e_one;
    if n <> 1 then raise exception 'FAIL % the owner does not see his card entry', v_check; end if;

    v_check := 'finance_others_see_nothing';
    foreach v_uuid in array array[u_islom, u_f1, u_f2, u_none] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uuid, 'role', 'authenticated')::text, true);
      select count(*) into n from public.money_accounts;
      if n <> 0 then raise exception 'FAIL % % sees % accounts', v_check, v_uuid, n; end if;
      select count(*) into n from public.money_balances;
      if n <> 0 then raise exception 'FAIL % % sees % balances', v_check, v_uuid, n; end if;
      select count(*) into n from public.money_transfers;
      if n <> 0 then raise exception 'FAIL % % sees % transfers', v_check, v_uuid, n; end if;
      select count(*) into n from public.money_shop_categories;
      if n <> 0 then raise exception 'FAIL % % sees % remembered shops', v_check, v_uuid, n; end if;
      select count(*) into n from public.money_entries where account_id is not null or note like 'FINMARK%';
      if n <> 0 then raise exception 'FAIL % % sees % card entries', v_check, v_uuid, n; end if;
      -- and cannot write
      begin
        insert into public.money_accounts (name, kind, currency, created_by) values ('FINMARK intruder', 'card', 'UZS', p_owner);
        ok := true;
      exception when insufficient_privilege then ok := false;
      end;
      if ok then raise exception 'FAIL % % created an account', v_check, v_uuid; end if;
      begin
        insert into public.money_entries (project_id, kind, amount, currency, entry_date, account_id)
        values (null, 'spend', 1, 'UZS', fx_date, a_uzs);
        ok := true;
      exception when others then ok := false;
      end;
      if ok then raise exception 'FAIL % % wrote a card entry', v_check, v_uuid; end if;
    end loop;
    -- Islom does see his project's money, and none of it is a card entry
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    select count(*) into n from public.money_entries where project_id = pr1 and account_id is not null;
    if n <> 0 then raise exception 'FAIL % a card entry shows in a project', v_check; end if;
    reset role;
    if has_table_privilege('anon', 'public.money_accounts', 'select') or has_table_privilege('anon', 'public.money_balances', 'select')
       or has_table_privilege('anon', 'public.money_transfers', 'select') or has_table_privilege('anon', 'public.money_shop_categories', 'select') then
      raise exception 'FAIL % anon may read the finance tables', v_check;
    end if;
    foreach v_text in array array['public.hq_fin_record_payment(jsonb)', 'public.hq_fin_set_balance(jsonb,numeric,timestamptz,text)',
        'public.hq_fin_record_transfer(jsonb,text)', 'public.hq_fin_exchange(jsonb)', 'public.hq_fin_set_category(uuid,text,text)'] loop
      if has_function_privilege('authenticated', v_text, 'execute') or has_function_privilege('anon', v_text, 'execute') then
        raise exception 'FAIL % % is open to signed-in people or anon', v_check, v_text;
      end if;
      if not has_function_privilege('service_role', v_text, 'execute') then
        raise exception 'FAIL % the agent cannot run %', v_check, v_text;
      end if;
    end loop;

    v_check := 'finance_not_in_morning_board_or_activity_log';
    set local role authenticated;
    foreach v_uuid in array array[u_owner, u_islom, u_f1] loop
      perform set_config('request.jwt.claims', json_build_object('sub', v_uuid, 'role', 'authenticated')::text, true);
      v_board_f := public.hq_morning_board();
      if v_board_f::text like '%FINMARK%' or v_board_f::text like '%9001%' or v_board_f ? 'accounts' or v_board_f ? 'balances' then
        raise exception 'FAIL % the morning board carries card data for %', v_check, v_uuid;
      end if;
    end loop;
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    select count(*) into n from public.activity_log where after::text like '%FINMARK%' or before::text like '%FINMARK%';
    if n <> 0 then raise exception 'FAIL % Islom reads card data in the activity log', v_check; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.activity_log where after::text like '%FINMARK%';
    if n < 1 then raise exception 'FAIL % the owner''s activity log lacks the card entry', v_check; end if;

    v_check := 'finance_owner_actions';
    -- type a balance by hand; the bank's own figure is for the agent only
    perform public.hq_money_set_balance(a_oth, 500000, now(), 'hand');
    begin
      perform public.hq_money_set_balance(a_oth, 500000, now(), 'bank');
      ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % the signed-in owner set a bank balance', v_check; end if;
    -- a category is set once for the shop and remembered
    insert into public.money_entries (id, project_id, kind, amount, currency, entry_date, account_id, payee, occurred_at)
    values (e_two, null, 'spend', 20000, 'UZS', fx_date, a_uzs, 'FINMARK  shop', now());
    select count(*) into n from public.money_entries where id = e_two and category is null;
    if n <> 1 then raise exception 'FAIL % a new shop already had a category', v_check; end if;
    n := public.hq_money_set_category(e_one, 'Groceries');
    select count(*) into n from public.money_entries where id in (e_one, e_two) and category = 'Groceries';
    if n <> 2 then raise exception 'FAIL % the shop''s other entry did not get the category (% of 2)', v_check, n; end if;
    insert into public.money_entries (project_id, kind, amount, currency, entry_date, account_id, payee, occurred_at)
    values (null, 'spend', 1000, 'UZS', fx_date, a_uzs, 'finmark shop', now());
    select category into v_cat from public.money_entries where payee = 'finmark shop' and account_id = a_uzs;
    if v_cat is distinct from 'Groceries' then raise exception 'FAIL % the remembered category was not used (%)', v_check, v_cat; end if;
    -- entry -> transfer -> entry
    v_id := public.hq_entry_to_transfer(e_two, a_oth, null);
    select count(*) into n from public.money_entries where id = e_two;
    if n <> 0 then raise exception 'FAIL % the entry is still there after becoming a transfer', v_check; end if;
    select count(*) into n from public.money_transfers where id = v_id and from_account_id = a_uzs and to_account_id = a_oth and from_amount = 20000 and to_amount = 20000;
    if n <> 1 then raise exception 'FAIL % the transfer is not what the entry was', v_check; end if;
    v_id2 := public.hq_transfer_to_entry(v_id, 'from', 'Gifts', 'FINMARK person');
    select count(*) into n from public.money_entries where id = v_id2 and kind = 'spend' and amount = 20000 and account_id = a_uzs and category = 'Gifts';
    if n <> 1 then raise exception 'FAIL % the transfer did not turn back into spending', v_check; end if;
    select count(*) into n from public.money_transfers where id = v_id;
    if n <> 0 then raise exception 'FAIL % the transfer is still there after turning back', v_check; end if;
    -- somebody else cannot act on the owner's rows
    perform set_config('request.jwt.claims', json_build_object('sub', u_islom, 'role', 'authenticated')::text, true);
    begin
      perform public.hq_money_set_category(e_one, 'Hacked');
      ok := true;
    exception when others then ok := false;
    end;
    if ok then raise exception 'FAIL % Islom set a category on the owner''s entry', v_check; end if;
    begin
      perform public.hq_entry_to_transfer(v_id2, a_oth, null);
      ok := true;
    exception when others then ok := false;
    end;
    if ok then raise exception 'FAIL % Islom turned the owner''s entry into a transfer', v_check; end if;
    begin
      perform public.hq_money_set_balance(a_oth, 1, now(), 'hand');
      ok := true;
    exception when others then ok := false;
    end;
    if ok then raise exception 'FAIL % Islom typed a balance on the owner''s account', v_check; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);

    -- ---- the agent functions (service_role only)
    v_check := 'finance_agent_payment';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-1', 'kind', 'spend', 'amount', 48000,
      'occurred_at', '2026-12-20T10:15:00+05:00', 'shop', 'Korzinka', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    if (v_j->>'created_account')::boolean is not true or (v_j->>'already_existed')::boolean is not false then
      raise exception 'FAIL % first payment: %', v_check, v_j;
    end if;
    v_j2 := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-1', 'kind', 'spend', 'amount', 48000,
      'occurred_at', '2026-12-20T10:15:00+05:00', 'shop', 'Korzinka', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    if (v_j2->>'already_existed')::boolean is not true or v_j2->'entry'->>'id' <> v_j->'entry'->>'id' then
      raise exception 'FAIL % a repeat was not recognised: %', v_check, v_j2;
    end if;
    begin
      perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-1', 'kind', 'spend', 'amount', 49000,
        'occurred_at', '2026-12-20T10:15:00+05:00', 'shop', 'Korzinka', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'conflict' then raise exception 'FAIL % a repeat with another amount was not refused (%)', v_check, v_text; end if;
    -- 016: a payment in the other tracked currency is accepted with an estimate; an untracked currency is refused
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-2', 'kind', 'spend', 'amount', 5, 'currency', 'USD',
      'occurred_at', '2026-12-20T10:16:00+05:00', 'shop', 'Netflix', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' or (v_j->'entry'->>'account_amount')::numeric <= 0 then
      raise exception 'FAIL % a dollar payment on a so''m account was not saved as an estimate: %', v_check, v_j;
    end if;
    begin
      perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-2b', 'kind', 'spend', 'amount', 5, 'currency', 'EUR',
        'occurred_at', '2026-12-20T10:16:00+05:00', 'shop', 'Netflix', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'bad_currency' then raise exception 'FAIL % an untracked payment currency was not refused (%)', v_check, v_text; end if;
    -- the category set for a shop is used for the next payment of that shop
    perform public.hq_fin_set_category(null, 'korzinka', 'Groceries');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-pay-3', 'kind', 'spend', 'amount', 10000,
      'occurred_at', '2026-12-21T09:00:00+05:00', 'shop', 'KORZINKA', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    if v_j->>'category' is distinct from 'Groceries' then raise exception 'FAIL % the remembered category was not returned: %', v_check, v_j; end if;
    reset role;
    select category into v_cat from public.money_entries where external_id = 'fin-pay-1';
    if v_cat is distinct from 'Groceries' then raise exception 'FAIL % the shop category was not applied to the older entry', v_check; end if;
    select count(*) into n from public.money_entries where external_id like 'fin-pay-%' and project_id is not null;
    if n <> 0 then raise exception 'FAIL % an agent payment landed in a project', v_check; end if;

    v_check := 'finance_agent_balance_and_cards';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_set_balance(jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 1000000, '2026-12-21T10:00:00+05:00', 'bank');
    if (v_j->>'applied')::boolean is not true then raise exception 'FAIL % first balance: %', v_check, v_j; end if;
    v_j := public.hq_fin_set_balance(jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 900000, '2026-12-21T09:00:00+05:00', 'bank');
    if (v_j->>'applied')::boolean is not false or v_j->>'reason' <> 'older_than_current' then raise exception 'FAIL % an older balance was applied: %', v_check, v_j; end if;
    -- same minute: the later call wins
    perform public.hq_fin_set_balance(jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 950000, '2026-12-21T10:00:00+05:00', 'bank');
    reset role;
    select amount into v_amt from public.money_balances b join public.money_accounts a on a.id = b.account_id
     where a.last4 = '4417' and a.currency = 'UZS' and b.as_of = '2026-12-21T10:00:00+05:00';
    if v_amt is distinct from 950000 then raise exception 'FAIL % the later call at the same time did not win (%)', v_check, v_amt; end if;
    select count(*) into n from public.money_balances b join public.money_accounts a on a.id = b.account_id where a.last4 = '4417' and a.currency = 'UZS';
    if n <> 1 then raise exception 'FAIL % the older balance was stored (% rows)', v_check, n; end if;
    -- a card first seen by its digits only gets its bank later, no second account
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    perform public.hq_fin_set_balance(jsonb_build_object('last4', '5151', 'currency', 'UZS'), 10, '2026-12-21T10:00:00+05:00', 'bank');
    perform public.hq_fin_set_balance(jsonb_build_object('bank', 'laterbank', 'bank_name', 'Later Bank', 'last4', '5151', 'currency', 'UZS'), 20, '2026-12-21T11:00:00+05:00', 'bank');
    reset role;
    select count(*) into n from public.money_accounts where last4 = '5151';
    if n <> 1 then raise exception 'FAIL % a bank filled in later made a second account (%)', v_check, n; end if;
    select count(*) into n from public.money_accounts where last4 = '5151' and bank = 'laterbank' and bank_name = 'Later Bank';
    if n <> 1 then raise exception 'FAIL % the bank was not filled in', v_check; end if;
    -- the same digits at another bank are another card; digits alone are then refused
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    perform public.hq_fin_set_balance(jsonb_build_object('bank', 'otherbank', 'last4', '5151', 'currency', 'UZS'), 30, '2026-12-21T12:00:00+05:00', 'bank');
    begin
      perform public.hq_fin_set_balance(jsonb_build_object('last4', '5151', 'currency', 'UZS'), 40, '2026-12-21T13:00:00+05:00', 'bank');
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'ambiguous_card' then raise exception 'FAIL % ambiguous digits were not refused (%)', v_check, v_text; end if;
    -- a person (authenticated) cannot call the agent functions
    reset role;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    begin
      perform public.hq_fin_set_balance(jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 1, now(), 'bank');
      ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % a signed-in person called an agent function', v_check; end if;
    reset role;

    v_check := 'finance_agent_transfers';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    -- both sides at once, with a fee: 100 500 left, 100 000 arrived
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-1', 'occurred_at', '2026-12-22T12:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 100500,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 100000, 'fee', jsonb_build_object('amount', 500)));
    if (v_j->>'complete')::boolean is not true then raise exception 'FAIL % transfer not complete: %', v_check, v_j; end if;
    reset role;
    select count(*) into n from public.money_transfers where external_id = 'fin-tr-1' and from_amount = 100000 and to_amount = 100000;
    if n <> 1 then raise exception 'FAIL % the transfer did not store the moved amount without the fee', v_check; end if;
    select count(*) into n from public.money_entries e join public.money_transfers t on t.id = e.transfer_id
     where t.external_id = 'fin-tr-1' and e.kind = 'spend' and e.amount = 500 and e.category = 'Fees';
    if n <> 1 then raise exception 'FAIL % the fee is not one spending entry', v_check; end if;
    select count(*) into n from public.money_accounts where last4 = '6262' and tracking = 'none';
    if n <> 1 then raise exception 'FAIL % the far card was not created as untracked', v_check; end if;
    -- an exact repeat changes nothing
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-1', 'occurred_at', '2026-12-22T12:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 100500,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 100000, 'fee', jsonb_build_object('amount', 500)));
    if (v_j->>'already_existed')::boolean is not true then raise exception 'FAIL % a repeat was not recognised: %', v_check, v_j; end if;
    -- amounts that do not add up are refused, not guessed
    begin
      perform public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-bad', 'occurred_at', '2026-12-22T12:00:00+05:00',
        'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 100500,
        'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 100000));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'amounts_dont_add_up' then raise exception 'FAIL % a gap with no fee was not refused (%)', v_check, v_text; end if;
    -- one side first, the other later with the same id and time
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-2', 'occurred_at', '2026-12-23T08:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 300000));
    if (v_j->>'complete')::boolean is not false then raise exception 'FAIL % a half transfer says complete: %', v_check, v_j; end if;
    begin
      perform public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-2', 'occurred_at', '2026-12-23T08:05:00+05:00',
        'to', jsonb_build_object('last4', '7373', 'currency', 'UZS'), 'to_amount', 300000));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'conflict' then raise exception 'FAIL % a second side with another time was not refused (%)', v_check, v_text; end if;
    begin
      perform public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-2', 'occurred_at', '2026-12-23T08:00:00+05:00',
        'to', jsonb_build_object('last4', '7373', 'currency', 'UZS'), 'to_amount', 299000));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'amounts_dont_add_up' then raise exception 'FAIL % a second side that does not add up was not refused (%)', v_check, v_text; end if;
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-2', 'occurred_at', '2026-12-23T08:00:00+05:00',
      'to', jsonb_build_object('last4', '7373', 'currency', 'UZS'), 'to_amount', 300000));
    if (v_j->>'complete')::boolean is not true or v_j->'filled' <> '["to"]'::jsonb then raise exception 'FAIL % the second side did not complete it: %', v_check, v_j; end if;
    -- a fee known only later, together with the receiving side
    perform public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-3', 'occurred_at', '2026-12-24T08:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 200800));
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-tr-3', 'occurred_at', '2026-12-24T08:00:00+05:00',
      'to', jsonb_build_object('last4', '7373', 'currency', 'UZS'), 'to_amount', 200000, 'fee', jsonb_build_object('amount', 800)));
    if (v_j->>'complete')::boolean is not true then raise exception 'FAIL % a late fee did not complete it: %', v_check, v_j; end if;
    -- an exchange inside one card is a transfer between its two currency accounts, not spending
    v_j := public.hq_fin_exchange(jsonb_build_object('external_id', 'fin-ex-1', 'occurred_at', '2026-12-24T09:00:00+05:00',
      'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417'), 'from', jsonb_build_object('amount', 1215000, 'currency', 'UZS'),
      'to', jsonb_build_object('amount', 100, 'currency', 'USD')));
    if (v_j->>'complete')::boolean is not true then raise exception 'FAIL % exchange: %', v_check, v_j; end if;
    reset role;
    select count(*) into n from public.money_entries e join public.money_transfers t on t.id = e.transfer_id where t.external_id = 'fin-ex-1';
    if n <> 0 then raise exception 'FAIL % an exchange made spending entries', v_check; end if;
    select count(*) into n from public.money_transfers t join public.money_accounts f on f.id = t.from_account_id join public.money_accounts o on o.id = t.to_account_id
     where t.external_id = 'fin-ex-1' and f.last4 = '4417' and o.last4 = '4417' and f.currency = 'UZS' and o.currency = 'USD';
    if n <> 1 then raise exception 'FAIL % the exchange is not between the two accounts of the card', v_check; end if;
    -- a half transfer waits and moves nothing it does not know
    select count(*) into n from public.money_transfers where external_id = 'fin-tr-2' and from_account_id is not null and to_account_id is not null;
    if n <> 1 then raise exception 'FAIL % the half transfer is not complete in the table', v_check; end if;

    -- ---- the owner converts, then the agent retries: nothing is saved twice (the owner has decided)
    v_check := 'finance_retry_after_conversion';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    -- (a) payment saved, owner turns it into a transfer, agent repeats the payment
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-cv-1', 'kind', 'spend', 'amount', 70000,
      'occurred_at', '2026-12-24T10:00:00+05:00', 'shop', 'Conv shop', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    v_id := (v_j->'entry'->>'id')::uuid;
    reset role;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    perform public.hq_entry_to_transfer(v_id, a_oth, null);
    reset role;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-cv-1', 'kind', 'spend', 'amount', 70000,
      'occurred_at', '2026-12-24T10:00:00+05:00', 'shop', 'Conv shop', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS')));
    if (v_j->>'already_existed')::boolean is not true or (v_j->>'changed_by_owner')::boolean is not true then
      raise exception 'FAIL % payment retry after conversion: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into n from public.money_entries where external_id = 'fin-cv-1';
    if n <> 0 then raise exception 'FAIL % the retried payment made a second entry (%)', v_check, n; end if;
    select count(*) into n from public.money_transfers where external_id = 'fin-cv-1';
    if n <> 1 then raise exception 'FAIL % the owner''s transfer is gone (%)', v_check, n; end if;
    -- (a2) a retry for a payment on a card never seen before must not create that card either
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fin-cv-1', 'kind', 'spend', 'amount', 70000,
      'occurred_at', '2026-12-24T10:00:00+05:00', 'shop', 'Conv shop', 'account', jsonb_build_object('bank', 'agentbank', 'last4', '9191', 'currency', 'UZS')));
    reset role;
    select count(*) into n from public.money_accounts where last4 = '9191';
    if n <> 0 then raise exception 'FAIL % a retry after conversion created an account', v_check; end if;

    -- (b) transfer saved, owner turns it into spending, agent repeats the transfer
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-2', 'occurred_at', '2026-12-24T11:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 80000,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 80000));
    v_id := (v_j->>'transfer_id')::uuid;
    reset role;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    perform public.hq_transfer_to_entry(v_id, 'from', null, null);
    reset role;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-2', 'occurred_at', '2026-12-24T11:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 80000,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 80000));
    if (v_j->>'already_existed')::boolean is not true or (v_j->>'changed_by_owner')::boolean is not true then
      raise exception 'FAIL % transfer retry after conversion: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into n from public.money_transfers where external_id = 'fin-cv-2';
    if n <> 0 then raise exception 'FAIL % the retried transfer came back (%)', v_check, n; end if;
    select count(*) into n from public.money_entries where external_id = 'fin-cv-2';
    if n <> 1 then raise exception 'FAIL % the owner''s entry is not the only one (%)', v_check, n; end if;

    -- (c) one side saved, owner turns it into spending, the second side arrives later
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-3', 'occurred_at', '2026-12-24T12:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 90000));
    v_id := (v_j->>'transfer_id')::uuid;
    reset role;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    perform public.hq_transfer_to_entry(v_id, 'from', null, null);
    reset role;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-3', 'occurred_at', '2026-12-24T12:00:00+05:00',
      'to', jsonb_build_object('last4', '8484', 'currency', 'UZS'), 'to_amount', 90000));
    if (v_j->>'already_existed')::boolean is not true or (v_j->>'changed_by_owner')::boolean is not true then
      raise exception 'FAIL % second side after conversion: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into n from public.money_transfers where external_id = 'fin-cv-3';
    if n <> 0 then raise exception 'FAIL % the second side made a transfer again (%)', v_check, n; end if;
    select count(*) into n from public.money_accounts where last4 = '8484';
    if n <> 0 then raise exception 'FAIL % the second side created an account', v_check; end if;

    -- (d) the same with a fee: no second fee entry
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-4', 'occurred_at', '2026-12-24T13:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 100500,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 100000, 'fee', jsonb_build_object('amount', 500)));
    v_id := (v_j->>'transfer_id')::uuid;
    reset role;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    perform public.hq_transfer_to_entry(v_id, 'from', null, null);
    reset role;
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fin-cv-4', 'occurred_at', '2026-12-24T13:00:00+05:00',
      'from', jsonb_build_object('bank', 'agentbank', 'last4', '4417', 'currency', 'UZS'), 'from_amount', 100500,
      'to', jsonb_build_object('last4', '6262', 'currency', 'UZS'), 'to_amount', 100000, 'fee', jsonb_build_object('amount', 500)));
    if (v_j->>'changed_by_owner')::boolean is not true then raise exception 'FAIL % transfer with fee retried after conversion: %', v_check, v_j; end if;
    reset role;
    select count(*) into n from public.money_entries where external_id = 'fin-cv-4:fee';
    if n <> 1 then raise exception 'FAIL % the fee was saved again (%)', v_check, n; end if;
    select count(*) into n from public.money_transfers where external_id = 'fin-cv-4';
    if n <> 0 then raise exception 'FAIL % the transfer with a fee came back (%)', v_check, n; end if;
    -- an exchange follows the same path (it calls record_transfer)
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_exchange(jsonb_build_object('external_id', 'fin-ex-1', 'occurred_at', '2026-12-24T09:00:00+05:00',
      'account', jsonb_build_object('bank', 'agentbank', 'last4', '4417'), 'from', jsonb_build_object('amount', 1215000, 'currency', 'UZS'),
      'to', jsonb_build_object('amount', 100, 'currency', 'USD')));
    if (v_j->>'already_existed')::boolean is not true then raise exception 'FAIL % exchange repeat: %', v_check, v_j; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;

  -- ======================================================================== 016: a payment from another currency's account
  -- Invented data only. The entry keeps the bank's figure (so'm) and gets account_amount in the account's currency:
  -- bank_delta (balance difference, inside the band) or rate_estimate. The balance of the same mail is the bank's.
  declare
    v_c    jsonb;
    v_j    jsonb;
    v_acc  uuid;
    v_acc2 uuid;
    v_id   uuid;
    v_basis text;
    v_amt  numeric;
    v_gap  numeric;
    v_bal  numeric;
    v_cnt  integer;
  begin
    reset role;
    perform set_config('request.jwt.claims', '', true);
    update public.people set created_at = '1970-01-01' where id = p_owner;
    insert into public.usd_rates (rate_date, rate) values ('2030-01-01', 12000) on conflict (rate_date) do update set rate = 12000;

    -- ---- the rules on the entry itself
    v_check := 'foreign_entry_rules';
    insert into public.money_accounts (id, name, bank, kind, currency, last4, tracking, created_by)
    values ('e0000000-0000-4000-8000-000000000160', 'FXTEST usd', 'fxbank', 'card', 'USD', '7000', 'auto', p_owner);
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id)
      values (null, 'spend', 120000, 'UZS', '2030-01-02', p_owner, 'e0000000-0000-4000-8000-000000000160');
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % so''m on a dollar account without account_amount was accepted', v_check; end if;
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id, account_amount, account_basis)
      values (null, 'spend', 5, 'USD', '2030-01-02', p_owner, 'e0000000-0000-4000-8000-000000000160', 5, 'rate_estimate');
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % account_amount on an entry in the account currency was accepted', v_check; end if;
    begin
      insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id, account_amount)
      values (null, 'spend', 120000, 'UZS', '2030-01-02', p_owner, 'e0000000-0000-4000-8000-000000000160', 10);
      ok := true;
    exception when check_violation then ok := false;
    end;
    if ok then raise exception 'FAIL % account_amount without a basis was accepted', v_check; end if;
    insert into public.money_entries (project_id, kind, amount, currency, entry_date, created_by, account_id, account_amount, account_basis)
    values (null, 'spend', 120000, 'UZS', '2030-01-02', p_owner, 'e0000000-0000-4000-8000-000000000160', 10, 'rate_estimate');
    delete from public.money_entries where account_id = 'e0000000-0000-4000-8000-000000000160';
    delete from public.money_accounts where id = 'e0000000-0000-4000-8000-000000000160';

    -- ---- bank_delta, estimate, band, retry
    v_check := 'foreign_payment_basis';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'bank_name', 'Demo Bank', 'last4', '7007', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 1000, '2030-01-10T10:00:00+05:00', 'bank');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 990, 'as_of', '2030-01-10T12:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'bank_delta' or (v_j->'entry'->>'account_amount')::numeric <> 10 or (v_j->>'balance_applied')::boolean is not true
       or (v_j->'entry'->>'amount')::numeric <> 120000 or v_j->'entry'->>'currency' <> 'UZS' then
      raise exception 'FAIL % first payment should be a bank_delta of 10: %', v_check, v_j;
    end if;
    -- out of the band: the entry is an estimate, the balance is still the bank's
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-2', 'kind', 'spend', 'amount', 60000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T13:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 984, 'as_of', '2030-01-10T13:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' or (v_j->'entry'->>'account_amount')::numeric <> 5
       or (v_j->'entry'->>'account_gap')::numeric <> 0.2 or (v_j->>'balance_applied')::boolean is not true then
      raise exception 'FAIL % out-of-band payment should be an estimate of 5 with gap 0.2: %', v_check, v_j;
    end if;
    -- inside the band: bank_delta again, the gap is recorded
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-3', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T14:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 974.2, 'as_of', '2030-01-10T14:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'bank_delta' or (v_j->'entry'->>'account_amount')::numeric <> 9.8 or (v_j->'entry'->>'account_gap')::numeric <> -0.02 then
      raise exception 'FAIL % in-band payment should be a bank_delta of 9.80 with gap -0.02: %', v_check, v_j;
    end if;
    -- a retry changes nothing
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 990, 'as_of', '2030-01-10T12:00:00+05:00')));
    if (v_j->>'already_existed')::boolean is not true or v_j->'entry'->>'account_basis' <> 'bank_delta' then
      raise exception 'FAIL % a retry changed or lost the payment: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into v_cnt from public.money_balances b join public.money_accounts a on a.id = b.account_id where a.last4 = '7007' and a.bank = 'fxbank';
    if v_cnt <> 4 then raise exception 'FAIL % expected 4 balances (1 typed by the bank + 3 mails), found %', v_check, v_cnt; end if;
    select count(*) into v_cnt from public.money_entries where external_id in ('fx-1', 'fx-2', 'fx-3');
    if v_cnt <> 3 then raise exception 'FAIL % a retry saved a second entry (%)', v_check, v_cnt; end if;

    -- ---- a so'm payment from the so'm side is as before (no account_amount, no basis)
    v_check := 'foreign_same_currency_unchanged';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-u1', 'kind', 'spend', 'amount', 50000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T15:00:00+05:00', 'shop', 'DEMO SHOP', 'account', jsonb_build_object('bank', 'fxbank', 'last4', '7007', 'currency', 'UZS'),
      'balance_after', jsonb_build_object('amount', 4000000, 'as_of', '2030-01-10T15:00:00+05:00')));
    if v_j->'entry'->'account_amount' <> 'null'::jsonb or v_j->'entry'->'account_basis' <> 'null'::jsonb then
      raise exception 'FAIL % a same-currency payment got an account_amount: %', v_check, v_j;
    end if;
    -- one card, two accounts, no double: the dollar account found above is the same one
    reset role;
    select count(*) into v_cnt from public.money_accounts where bank = 'fxbank' and last4 = '7007';
    if v_cnt <> 2 then raise exception 'FAIL % the card should have exactly 2 accounts, found %', v_check, v_cnt; end if;

    -- ---- reversed order: the newer mail first, then the older one
    v_check := 'foreign_reversed_order';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7008', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 500, '2030-01-10T10:00:00+05:00', 'bank');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-c', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490, 'as_of', '2030-01-10T12:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'bank_delta' then raise exception 'FAIL % the newer mail alone should be a bank_delta: %', v_check, v_j; end if;
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-b', 'kind', 'spend', 'amount', 12000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T11:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 499, 'as_of', '2030-01-10T11:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' or (v_j->>'balance_applied')::boolean is not false or v_j->>'balance_reason' <> 'older_than_current' then
      raise exception 'FAIL % the older mail must be an estimate and must not replace the newer balance: %', v_check, v_j;
    end if;
    reset role;
    select account_basis into v_basis from public.money_entries where external_id = 'fx-c';
    if v_basis <> 'rate_estimate' then raise exception 'FAIL % the newer bank_delta was not downgraded by the older movement inside its window (%)', v_check, v_basis; end if;
    select b.amount into v_bal from public.money_balances b join public.money_accounts a on a.id = b.account_id
     where a.last4 = '7008' and a.bank = 'fxbank' and a.currency = 'USD' order by b.as_of desc limit 1;
    if v_bal <> 490 then raise exception 'FAIL % the newest bank balance was replaced (%)', v_check, v_bal; end if;

    -- ---- two payments in the same minute fall back to the estimate
    v_check := 'foreign_same_minute';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7009', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 300, '2030-01-10T10:00:00+05:00', 'bank');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-p1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 290, 'as_of', '2030-01-10T12:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'bank_delta' then raise exception 'FAIL % the first payment of the minute should be a bank_delta: %', v_check, v_j; end if;
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-p2', 'kind', 'spend', 'amount', 60000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 285, 'as_of', '2030-01-10T12:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' or (v_j->>'balance_applied')::boolean is not true or v_j->>'balance_reason' <> 'same_minute_replaced' then
      raise exception 'FAIL % the second payment of the minute must be an estimate and its lower balance must replace the first: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into v_cnt from public.money_entries where external_id in ('fx-p1', 'fx-p2') and account_basis = 'rate_estimate';
    if v_cnt <> 2 then raise exception 'FAIL % both same-minute payments must be estimates (%)', v_check, v_cnt; end if;
    select b.amount into v_bal from public.money_balances b join public.money_accounts a on a.id = b.account_id
     where a.last4 = '7009' and a.bank = 'fxbank' and a.currency = 'USD' and b.source = 'bank' order by b.as_of desc limit 1;
    if v_bal <> 285 then raise exception 'FAIL % the current balance after two spends in one minute is % instead of 285', v_check, v_bal; end if;

    -- ---- same minute, spends and incomes: every arrival order gives the right current balance and no false line
    v_check := 'foreign_same_minute_orders';
    for v_cnt in 1..4 loop
      set local role service_role;
      perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
      v_c := jsonb_build_object('bank', 'fxbank', 'last4', '70' || (20 + v_cnt)::text, 'currency', 'USD');
      perform public.hq_fin_set_balance(v_c, 500, '2030-01-10T10:00:00+05:00', 'bank');
      -- cnt 1: spend 10 (490) then spend 5 (485); cnt 2: the later mail (485) first, then the earlier (490)
      -- cnt 3: income 10 (510) then income 5 (515); cnt 4: the later mail (515) first, then the earlier (510)
      if v_cnt = 1 then
        perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-1a', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
        v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-1b', 'kind', 'spend', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 485)));
        v_amt := 485;
      elsif v_cnt = 2 then
        perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-2b', 'kind', 'spend', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 485)));
        v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-2a', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
        v_amt := 485;
      elsif v_cnt = 3 then
        perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-3a', 'kind', 'income', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 510)));
        v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-3b', 'kind', 'income', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 515)));
        v_amt := 515;
      else
        perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-4b', 'kind', 'income', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 515)));
        v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-4a', 'kind', 'income', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 510)));
        v_amt := 515;
      end if;
      -- a third payment in a later minute: its balance is the next one
      v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fo-' || v_cnt || 'c', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T13:00:00+05:00', 'account', v_c,
        'balance_after', jsonb_build_object('amount', v_amt - 10)));
      if v_j->'entry'->>'account_basis' <> 'bank_delta' then raise exception 'FAIL % order % the third payment should be a bank_delta: %', v_check, v_cnt, v_j; end if;
      reset role;
      select b.amount into v_bal from public.money_balances b join public.money_accounts a on a.id = b.account_id
       where a.last4 = '70' || (20 + v_cnt)::text and a.bank = 'fxbank' and a.currency = 'USD' and b.source = 'bank' and b.as_of = '2030-01-10T12:00:00+05:00';
      if v_bal <> v_amt then raise exception 'FAIL % order %: the balance of the shared minute is % instead of %', v_check, v_cnt, v_bal, v_amt; end if;
      set local role authenticated;
      perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
      select count(*) into n from public.hq_money_to_sort() t join public.money_accounts a on a.id = t.account_id where a.last4 = '70' || (20 + v_cnt)::text and a.bank = 'fxbank';
      if n <> 0 then raise exception 'FAIL % order %: % false lines to sort', v_check, v_cnt, n; end if;
      reset role;
    end loop;

    -- mixed directions in one minute: the first balance is kept, flagged, and no line is drawn around it
    v_check := 'foreign_same_minute_mixed';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7030', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 500, '2030-01-10T10:00:00+05:00', 'bank');
    perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fm-1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fm-2', 'kind', 'income', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 495)));
    if (v_j->>'balance_applied')::boolean is not false or v_j->>'balance_reason' <> 'same_minute_unsettled' then
      raise exception 'FAIL % mixed directions must keep the first balance and flag it: %', v_check, v_j;
    end if;
    perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fm-3', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T13:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 485)));
    reset role;
    select b.amount, b.settled::text into v_amt, v_text from public.money_balances b join public.money_accounts a on a.id = b.account_id
     where a.last4 = '7030' and a.bank = 'fxbank' and a.currency = 'USD' and b.as_of = '2030-01-10T12:00:00+05:00';
    if v_amt <> 490 or v_text <> 'false' then raise exception 'FAIL % the kept balance is % settled=%', v_check, v_amt, v_text; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into n from public.hq_money_to_sort() t join public.money_accounts a on a.id = t.account_id where a.last4 = '7030' and a.bank = 'fxbank';
    if n <> 0 then raise exception 'FAIL % % lines to sort around an unsettled balance', v_check, n; end if;
    reset role;
    -- the agent's own explicit balance settles the minute again
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7031', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 500, '2030-01-10T10:00:00+05:00', 'bank');
    perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fm-4', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
    perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fm-5', 'kind', 'income', 'amount', 60000, 'currency', 'UZS', 'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 495)));
    perform public.hq_fin_set_balance(v_c, 495, '2030-01-10T12:00:00+05:00', 'bank');
    reset role;
    if (select b.settled from public.money_balances b join public.money_accounts a on a.id = b.account_id
         where a.last4 = '7031' and a.bank = 'fxbank' and a.currency = 'USD' and b.as_of = '2030-01-10T12:00:00+05:00') is not true then
      raise exception 'FAIL % an explicit hq_fin_set_balance did not settle the minute', v_check;
    end if;

    -- ---- a movement between the two balances forces the estimate (a transfer here)
    v_check := 'foreign_movement_between';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7012', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 200, '2030-01-10T10:00:00+05:00', 'bank');
    perform public.hq_fin_record_transfer(jsonb_build_object('external_id', 'fx-tr1', 'occurred_at', '2030-01-10T11:00:00+05:00',
      'from', jsonb_build_object('bank', 'fxbank', 'last4', '7012', 'currency', 'USD'), 'from_amount', 1,
      'to', jsonb_build_object('last4', '7013', 'currency', 'USD'), 'to_amount', 1), 'none');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-m1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'account', v_c, 'balance_after', jsonb_build_object('amount', 190, 'as_of', '2030-01-10T12:00:00+05:00')));
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' then raise exception 'FAIL % a transfer in the window must force the estimate: %', v_check, v_j; end if;

    -- ---- the balance arrives first (hq_set_balance), the payment later with the same time and the same balance
    v_check := 'foreign_balance_before_payment';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_c := jsonb_build_object('bank', 'fxbank', 'last4', '7040', 'currency', 'USD');
    perform public.hq_fin_set_balance(v_c, 500, '2030-01-10T10:00:00+05:00', 'bank');
    perform public.hq_fin_set_balance(v_c, 490, '2030-01-10T12:00:00+05:00', 'bank');
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-bf1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
    -- the stored balance already includes this payment: a change of 0 is NOT a bank_delta
    if v_j->'entry'->>'account_basis' <> 'rate_estimate' or (v_j->>'balance_applied')::boolean is not true then
      raise exception 'FAIL % a payment whose balance was stored before must be an estimate, balance unchanged: %', v_check, v_j;
    end if;
    reset role;
    select count(*) into v_cnt from public.money_balances b join public.money_accounts a on a.id = b.account_id where a.last4 = '7040' and a.bank = 'fxbank' and a.currency = 'USD';
    if v_cnt <> 2 then raise exception 'FAIL % the balance was stored twice or lost (% rows)', v_check, v_cnt; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*) into v_cnt from public.hq_money_to_sort() t join public.money_accounts a on a.id = t.account_id where a.last4 = '7040' and a.bank = 'fxbank';
    if v_cnt <> 0 then raise exception 'FAIL % a line to sort remained after the payment arrived (%)', v_check, v_cnt; end if;
    reset role;
    -- every answer to a call with balance_after carries balance_applied, a repeat too
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-bf1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 490)));
    if (v_j->>'already_existed')::boolean is not true or v_j->'balance_applied' is null or (v_j->>'balance_applied')::boolean is not true then
      raise exception 'FAIL % a repeat must still answer balance_applied: %', v_check, v_j;
    end if;
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-bf1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c, 'balance_after', jsonb_build_object('amount', 480)));
    if (v_j->>'already_existed')::boolean is not true or (v_j->>'balance_applied')::boolean is not false or v_j->>'balance_reason' <> 'repeat_balance_unchanged' then
      raise exception 'FAIL % a repeat with another balance must say it changed nothing: %', v_check, v_j;
    end if;
    -- a call without balance_after has no such field
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-bf1', 'kind', 'spend', 'amount', 120000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T12:00:00+05:00', 'shop', 'DEMO SHOP', 'account', v_c));
    if v_j ? 'balance_applied' then raise exception 'FAIL % balance_applied appeared without balance_after: %', v_check, v_j; end if;
    -- a first call in the same-currency case also answers balance_applied (so'm payment on the so'm account)
    v_j := public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-bf2', 'kind', 'spend', 'amount', 50000, 'currency', 'UZS',
      'occurred_at', '2030-01-10T15:00:00+05:00', 'shop', 'DEMO SHOP', 'account', jsonb_build_object('bank', 'fxbank', 'last4', '7040', 'currency', 'UZS'),
      'balance_after', jsonb_build_object('amount', 1000000)));
    if (v_j->>'balance_applied')::boolean is not true then raise exception 'FAIL % same-currency call lacks balance_applied: %', v_check, v_j; end if;
    reset role;

    -- ---- other currencies are refused with a reason
    v_check := 'foreign_other_currency_refused';
    set local role service_role;
    perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    begin
      perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-eur', 'kind', 'spend', 'amount', 10, 'currency', 'EUR',
        'occurred_at', '2030-01-10T16:00:00+05:00', 'account', jsonb_build_object('bank', 'fxbank', 'last4', '7007', 'currency', 'USD')));
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'bad_currency' then raise exception 'FAIL % a EUR payment was not refused (%)', v_check, v_text; end if;
    begin
      perform public.hq_fin_set_balance(jsonb_build_object('bank', 'fxbank', 'last4', '7014', 'currency', 'EUR'), 5, '2030-01-10T16:00:00+05:00', 'bank');
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'bad_currency' then raise exception 'FAIL % a EUR account was not refused (%)', v_check, v_text; end if;

    -- ---- to sort: what the balances do not explain; the owner decides; others see nothing
    v_check := 'foreign_to_sort';
    reset role;
    -- card 7007 dollars: only fx-2 (estimate 5, balance fell by 6) leaves a difference of -1.00
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select count(*), min(diff) into v_cnt, v_amt from public.hq_money_to_sort() t join public.money_accounts a on a.id = t.account_id where a.last4 = '7007' and a.currency = 'USD';
    if v_cnt <> 1 or v_amt <> -1.00 then raise exception 'FAIL % card 7007 should have one line of -1.00 (% lines, %)', v_check, v_cnt, v_amt; end if;
    -- an income without a mail: a rise on card 7010
    reset role;
    insert into public.money_accounts (id, name, bank, kind, currency, last4, tracking, created_by)
    values ('e0000000-0000-4000-8000-000000000161', 'FXTEST top-up', 'fxbank', 'card', 'USD', '7010', 'auto', p_owner),
           ('e0000000-0000-4000-8000-000000000162', 'FXTEST exch so''m', 'fxbank', 'card', 'UZS', '7011', 'auto', p_owner),
           ('e0000000-0000-4000-8000-000000000163', 'FXTEST exch usd', 'fxbank', 'card', 'USD', '7011', 'auto', p_owner);
    insert into public.money_balances (account_id, amount, as_of, source, created_by) values
      ('e0000000-0000-4000-8000-000000000161', 100, '2030-01-11T10:00:00+05:00', 'bank', p_owner),
      ('e0000000-0000-4000-8000-000000000161', 130, '2030-01-12T10:00:00+05:00', 'bank', p_owner),
      ('e0000000-0000-4000-8000-000000000162', 2000000, '2030-01-11T10:00:00+05:00', 'bank', p_owner),
      ('e0000000-0000-4000-8000-000000000162', 800000, '2030-01-12T10:00:00+05:00', 'bank', p_owner),
      ('e0000000-0000-4000-8000-000000000163', 50, '2030-01-11T10:00:00+05:00', 'bank', p_owner),
      ('e0000000-0000-4000-8000-000000000163', 150, '2030-01-12T10:00:00+05:00', 'bank', p_owner);
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    select diff into v_amt from public.hq_money_to_sort() where account_id = 'e0000000-0000-4000-8000-000000000161';
    if v_amt <> 30 then raise exception 'FAIL % the unexplained rise should be 30 (%)', v_check, v_amt; end if;
    begin
      perform public.hq_money_sort_as_entry('e0000000-0000-4000-8000-000000000161', '2030-01-12T10:00:00+05:00', 'spend');
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'kind_mismatch' then raise exception 'FAIL % a rise was accepted as spending (%)', v_check, v_text; end if;
    v_id := public.hq_money_sort_as_entry('e0000000-0000-4000-8000-000000000161', '2030-01-12T10:00:00+05:00', 'income');
    select count(*) into v_cnt from public.hq_money_to_sort() where account_id = 'e0000000-0000-4000-8000-000000000161';
    if v_cnt <> 0 then raise exception 'FAIL % the line stayed after it was sorted as income', v_check; end if;
    -- an exchange: so'm fall, dollars rise, marked as one transfer; same direction and same currency are refused
    begin
      perform public.hq_money_sort_as_exchange('e0000000-0000-4000-8000-000000000162', '2030-01-12T10:00:00+05:00', 'e0000000-0000-4000-8000-000000000162', '2030-01-12T10:00:00+05:00');
      ok := true;
    exception when others then ok := false; v_text := sqlerrm;
    end;
    if ok or v_text <> 'same_account' then raise exception 'FAIL % exchange with itself (%)', v_check, v_text; end if;
    v_id := public.hq_money_sort_as_exchange('e0000000-0000-4000-8000-000000000163', '2030-01-12T10:00:00+05:00', 'e0000000-0000-4000-8000-000000000162', '2030-01-12T10:00:00+05:00');
    select count(*) into v_cnt from public.hq_money_to_sort() where account_id in ('e0000000-0000-4000-8000-000000000162', 'e0000000-0000-4000-8000-000000000163');
    if v_cnt <> 0 then raise exception 'FAIL % lines stayed after the exchange was marked (%)', v_check, v_cnt; end if;
    reset role;
    select from_amount, to_amount into v_amt, v_gap from public.money_transfers where id = v_id;
    if v_amt <> 1200000 or v_gap <> 100 then raise exception 'FAIL % the exchange moved % / % instead of 1200000 / 100', v_check, v_amt, v_gap; end if;
    -- neither is spending nor income
    select count(*) into v_cnt from public.money_entries where account_id in ('e0000000-0000-4000-8000-000000000162', 'e0000000-0000-4000-8000-000000000163');
    if v_cnt <> 0 then raise exception 'FAIL % the exchange left entries (%)', v_check, v_cnt; end if;
    -- nobody else sees any line
    foreach v_uuid in array array[u_islom, u_f1, u_f2, u_none] loop
      set local role authenticated;
      perform set_config('request.jwt.claims', json_build_object('sub', v_uuid, 'role', 'authenticated')::text, true);
      select count(*) into v_cnt from public.hq_money_to_sort();
      if v_cnt <> 0 then raise exception 'FAIL % % sees % lines to sort', v_check, v_uuid, v_cnt; end if;
      begin
        perform public.hq_money_sort_as_entry('e0000000-0000-4000-8000-000000000161', '2030-01-12T10:00:00+05:00', 'income');
        ok := true;
      exception when others then ok := false;
      end;
      if ok then raise exception 'FAIL % % sorted somebody''s line', v_check, v_uuid; end if;
      reset role;
    end loop;

    -- ---- the agent tools are service_role only, the rate band is one constant
    v_check := 'foreign_grants';
    if public.hq_fin_rate_band() <> 0.05 then raise exception 'FAIL % the band changed', v_check; end if;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
    begin
      perform public.hq_fin_record_payment(jsonb_build_object('external_id', 'fx-no', 'kind', 'spend', 'amount', 1, 'occurred_at', '2030-01-10T10:00:00+05:00',
        'account', jsonb_build_object('bank', 'fxbank', 'last4', '7007', 'currency', 'USD')));
      ok := true;
    exception when others then ok := false;
    end;
    if ok then raise exception 'FAIL % the signed-in owner called the agent payment function', v_check; end if;
    reset role;
    perform set_config('request.jwt.claims', '', true);
  end;

  raise exception 'TESTS_OK';
exception when others then
  if sqlerrm = 'TESTS_OK' or sqlerrm like 'FAIL %' then
    raise;
  end if;
  raise exception 'FAIL % [%] %', v_check, sqlstate, sqlerrm;
end
$$;

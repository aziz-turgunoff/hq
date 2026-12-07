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

  -- ============================================================ signed in, no people row
  v_check := 'rls_uninvited_sees_nothing';
  perform set_config('request.jwt.claims', json_build_object('sub', u_none, 'role', 'authenticated')::text, true);
  foreach v_tbl in array array['people', 'people_basic', 'projects', 'project_members', 'tasks', 'task_comments',
                               'money_entries', 'goals', 'usd_rates', 'activity_log'] loop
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
                               'money_entries', 'goals', 'usd_rates', 'activity_log'] loop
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
                                'public.hq_set_my_language(''en'')'] loop
    begin
      -- Select the value itself: an unused stable call can be planned away, skipping the check.
      execute 'select (' || v_text || ')::text' into v_tbl;
      ok := true;
    exception when insufficient_privilege then ok := false;
    end;
    if ok then raise exception 'FAIL % anon can execute %', v_check, v_text; end if;
  end loop;

  raise exception 'TESTS_OK';
exception when others then
  if sqlerrm = 'TESTS_OK' or sqlerrm like 'FAIL %' then
    raise;
  end if;
  raise exception 'FAIL % [%] %', v_check, sqlstate, sqlerrm;
end
$$;

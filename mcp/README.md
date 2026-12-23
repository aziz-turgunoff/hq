# HQ360 MCP connector

A local stdio MCP server named `hq`. It lets Claude and Aziz SI read and edit HQ (projects, tasks,
money, people) and search the Second Brain. It runs on Azizbek's PC only, because the Second Brain
does.

It never sends a Telegram or any other message. `hq_overdue` only returns data.

## Tools

| Tool | What it does |
| --- | --- |
| `hq_today` | Azizbek's Today board, same as the web app (Tashkent day): `{ top, also, waiting, unassigned, days, later, none }`. See "Today board" below |
| `hq_overdue` | Open tasks past due (Tashkent day) with assignee name. For nudge drafts. Data only |
| `hq_list_projects`, `hq_get_project` | Read the board, one project with its tasks |
| `hq_upsert_project`, `hq_move_project` | Create/update, or move to a stage |
| `hq_list_tasks`, `hq_upsert_task`, `hq_move_task` | Read, create/update, move. `hq_upsert_task` takes `do_on`, `repeat_rule`, `due_time` and `remind_minutes`; `hq_list_tasks` can filter by `source`; `hq_move_task` takes `do_on` |
| `hq_add_money`, `hq_money_summary` | Add an entry (optional `external_id`: the same id again returns the first entry, `already_existed: true`, unique per creator, migration 014), totals (UZS or USD) with per-person split |
| `hq_add_comment` | Comment on a task (`task_id`, `body`), authored by the owner |
| `hq_list_people` | People and their ids |
| `hq_brain_search` | Second Brain search (`query`, `limit`). Taken away from the intake run (`intake/disallowed-tools.json`): it searches through this connector's own brain child, which has no client exclusion |
| `hq_intake_start`, `hq_propose`, `hq_intake_finish` | Local-only, owner-only Inbox check: open a run, file one finding as a card (nothing changes in tasks or projects until Azizbek accepts it in the app), close the run and get the one-line report. Not in the hosted connector. See "Intake" below |
| `hq_github_prs` | Local-only, owner-only. Read-only GitHub PRs of a repo listed in `intake/repos.json`. Arguments: `repo` (`owner/name`, required), `number` (one PR) and `since` (ISO date; default 7 days ago), for example `{ "repo": "aziz-turgunoff/hq", "since": "2026-12-08T04:00:00.000Z" }`. Evidence for `mark_done` cards. Not in the hosted connector |
| `hq_ask_question` | Local-only. Files one question as an Inbox card (service role). Arguments: `kind` (`choice` | `confirm`), `question`, `options` (2 to 6 of `{id, label, detail?}`), optional `context`, `recommended`, `allow_text`, `agent`, `nudge_hours`, `expire_hours`. Returns the row. Needs migration 010 live |
| `hq_list_questions` | Local-only. Reads questions; filters `id`, `status`, `unacknowledged_answers`, `overdue_waiting`, `limit` |
| `hq_answer_question` | Local-only. Records an answer given in Telegram (`id`, `option` or `text`); returns `{ok, ...row}`, a lost race is a result, not an error |
| `hq_question_ack`, `hq_question_cancel`, `hq_expire_questions`, `hq_questions_nudges`, `hq_question_set_telegram` | Local-only. Acknowledge an answer, withdraw a waiting question, close past-expiry questions, the one reminder (`mark_sent` to record), store the Telegram ids |
| `hq_save_daily_plan` | Local-only. Stores the 08:00 plan (`date`, `status` ready | failed, `body` or `error`, `sources`); a failed run never replaces a ready plan. Needs migration 011 live |
| `hq_delete_project`, `hq_delete_task`, `hq_delete_money` | PERMANENT delete, explicit id required. The activity log keeps the deleted project/task/money row (a project delete also logs its cascaded tasks and money; members and comments are not logged). Ask Azizbek first |

Writes use the service role, which bypasses RLS. Every request sends `x-hq-actor: <HQ_ACTOR>`, so the
activity log shows who changed what (`claude` or `aziz-si`). New rows are authored by the owner
(`people.is_owner`).

`hq_add_money` asks the `usd-rate` Edge Function for the date's rate. If that fails, the entry is
saved with no rate and the web app's Money screen fills it in later.

The same tool code also serves the hosted connector (Edge Function `mcp`, see "Hosted connector"
below) with `viewer: { kind: 'person' }`; this local connector always runs with
`viewer: { kind: 'service-owner' }` and behaves as described here.

## Intake

`hq_intake_start`, `hq_propose`, `hq_intake_finish`, `hq_github_prs` and the question and plan tools (`mcp/src/questionTools.ts`) exist only on this local connector.
They are not in the hosted connector (`HOSTED_TOOL_NAMES`), and each refuses any viewer but the service
owner. They are driven by the daily Inbox check in `intake/` (see `intake/README.md`); the code is
`mcp/src/intake.ts`, `localTools.ts` and `verify.ts`.

- **Home Alliance exclusion, fail closed.** Before `hq_intake_start` writes anything (no run row, no card expiry), it starts the
  brain the way the run's brain server will start (`BRAIN_EXCLUDE_CLIENTS=cli_home_alliance`, the value `intake/mcp.intake.json`
  sets; `probeBrainExclusion` in `mcp/src/brain.ts`), asks one `search` (limit 1, keyword mode: no embedding call) and requires
  `structuredContent.applied_filters.exclude_clients` to contain `cli_home_alliance` exactly. Otherwise it fails with "the brain
  does not honour the Home Alliance exclusion; deploy the brain branch feat/search-doc-ids-filter ... restart the connector"
  (or "could not check ..." when the brain cannot be started, errors or is silent for 90 seconds) and opens no run. Once per
  run start, not per call; the probe child is closed. The context's `checkBrainExclusion` must be wired (`index.ts` does it); a
  context without it cannot start a run. The verification child (below) is started WITHOUT the exclusion and every Home Alliance
  check refuses an answer whose `applied_filters.exclude_clients` is not empty. Deploy order: the brain commit `e14f2c7`
  (with `2b0b734` before it) into the brain checkout, restart the brain, then rebuild and restart this connector. The first
  manual run (10 Dec 2026) happened before this and its model saw Home Alliance material (41 of 92 search hits); see
  `intake/README.md`, "Prerequisite 3", for what the brain exclusion covers (`search`, `timeline`, `get_context`,
  `get_document`) and what it does not (`get_entity`).
- Window: from the last `ok` run's `window_to` minus 2 hours (overlap); the first run looks back 7 days.
- Cap: at most 10 new cards per run. Extra findings come back `held_back` and are offered to the next run.
- Evidence is verified in code, for the two ref shapes it can read. `brain:<doc_id>`: the snippet must appear
  in the document; the document's header (client, project, source type, source path), the chunk found by
  searching for the snippet, one more search filtered to Home Alliance, and a one-document check (a search
  restricted to THIS document and to the Home Alliance client: any hit, on any chunk of it) are all checked,
  and Home Alliance material is excluded (its client, the `ha-ppl-ecosystem`, `ha-licence-audit` and `Desktop/claude/tasks` session paths, Slack).
  GitHub PR (`owner/repo#12` or a PR URL): the repo must be on the `intake/repos.json` allowlist (another repo
  is out of scope) and the PR's state must match its `claim`. Any other ref shape is rejected. A brain check
  that cannot be completed rejects the finding (nothing is filed); a GitHub outage leaves the item unverified.
  What the one-document check covers: **the Home Alliance client tag on any chunk of the cited document** (not only the
  cited chunk). It does not cover a chunk other than the cited one that is tagged only with a Home Alliance PROJECT (the header's and the cited chunk's projects are resolved to their client): the check asks for the client only,
  and the brain has no project under the Home Alliance client today (read-only check, 10 Dec 2026: `cli_home_alliance`
  lists no projects; the only project without a client, `prj_dev_pev`, is not Home Alliance). If Home Alliance gets a
  project, re-check and extend the check (a second `doc_ids` query with `projects`).
  **Needs a brain with the `doc_ids` search filter.** That is the brain branch `feat/search-doc-ids-filter` (commit
  `2b0b734`, cut from `github/main`). HQ spawns the brain from the checkout `C:/Users/azizbek/Desktop/claude/2nd-brain/second-brain`
  (currently on branch `merge/telegram-access`), so deploying means: cherry-pick `2b0b734` into that checkout (one
  conflict is expected, in `CHANGELOG` only), restart the brain, then restart the HQ connector. Until then every
  brain-sourced finding is rejected with this reason: "the brain does not have the search doc_ids filter yet; the owner must deploy the brain branch feat/search-doc-ids-filter (commit 2b0b734)"
  because an older brain ignores the filter and the check would prove nothing; nothing is filed from the brain on an old
  brain. The check asks the brain to report the filters it applied (`structuredContent.applied_filters`) and throws when
  `doc_ids` is missing or not this document, when the Home Alliance client is not among the clients, or when any other
  applied filter (`projects`, `people`, `source_types`, `tags`) is not an empty list; a deployed brain that answers
  inconsistently is rejected as "the brain answer was inconsistent" (nothing to deploy). GitHub findings are not affected.
- Cards expire after 14 days. A finding dismissed in the last 30 days comes back `suppressed`.
- `intake/repos.json` is read once at startup: after editing it, restart the connector.

## Today board

`hq_today` is built by the web app's own `planBoard` (owner view), so it matches the Today screen:

| Key | Contents |
| --- | --- |
| `top` | The auto top 3 of Azizbek's open tasks (spec 5.4 ranking). A task pushed to a later day with `do_on` is not here |
| `also` | The rest of his tasks due today or overdue |
| `waiting` | Tasks he is waiting on others for (R20), each with `waiting_on` |
| `unassigned` | Project tasks nobody holds (due today or overdue first, then those on later days or undated), each with its effective `day` (`do_on`, else `due_date`, else null) |
| `days` | The next 6 days, tomorrow to today+6: `[{ date, items }]`, his tasks placed by `do_on`, else `due_date` |
| `later` | His tasks planned beyond today+6 |
| `none` | His tasks with no day |

`days`, `later` and `none` hold only his own tasks; unassigned ones are all in `unassigned`. Every task carries
`id, title, status, due_date, due_time, remind_minutes, source, do_on, repeat_rule, project, project_id, assignee, money_flag, waiting_flag`.
The response also has `day`, today's Tashkent date. There is no `limit` any more: `top` is always 3.

## Do-on day and repeat rules

- `do_on` (`YYYY-MM-DD`, or `null` to clear) is Azizbek's own private plan for a task. It lives in the
  `task_plans` table (one row per task and person), not on the task, and the connector reads and writes only
  his row: every task it returns carries his `do_on` or `null`, never anyone else's plan. A day is rejected
  unless the task (after the change) is assigned to Azizbek, or is personal with no other assignee. `null`
  clears only his own plan (nothing to clear is not an error). A task moved or reassigned between personal and
  project loses all its plans in the database, so when a call changes the assignee or project and also gives
  a `do_on`, the connector saves the task change first and the plan after it; if that second write fails the
  error says `the change was saved; setting do_on failed: ...`. A call with only `id` and `do_on` writes just
  the plan. `hq_upsert_task` returns the task after the writes; `hq_move_task` returns
  `{ id, status, position, do_on }` with his `do_on` after the writes, or `null`.
- `repeat_rule` is one of `daily`, `weekly:1,4` (ISO weekdays, 1 = Mon .. 7 = Sun), `monthly:N` (N 1..31),
  `every:N` (N 1..999 days), or `null` to stop repeating. Anything else is an error listing these forms. The
  connector sends the canonical form (`weekly:4,1,4` is stored as `weekly:1,4`). A repeating task with no due date
  gets one from the database. `series_id` is managed by the database and cannot be set here.

## Time of day, reminder lead and source (migration 009)

- `due_time` (`HH:MM`, 24 h, Asia/Tashkent wall clock, or `null`) is optional and needs a `due_date`. The
  database keeps whole minutes and returns `HH:MM:SS`. `remind_minutes` (0..10080, or `null`) is how many
  minutes before `due_time` a reminder should fire (0 = at that time) and needs a `due_time`. Both are stored data
  only: nothing in HQ sends the reminder, a later job (Aziz SI) reads them. A call that shows the problem itself
  (a time with no date, a lead with no time) is refused before any write, and so is an update whose stored task
  has no date (for a time) or no time (for a lead): the message says what is missing and that nothing was saved. A repeating task keeps its time
  and lead on every next occurrence. A task with only a date has `due_time: null, remind_minutes: null` and
  behaves exactly as before.
- `source` is `owner` or `agent`, set by the database and not writable here. It is `agent` when the local
  connector creates the task as `x-hq-actor: aziz-si`, and `owner` for everything else (the web app, the hosted
  connector, Claude sessions acting for him). The next occurrence of a repeating task copies the source of the
  occurrence just completed. `hq_list_tasks { source: "agent" }` returns the tasks Aziz SI wrote.
  **`agent` means "written by Aziz SI", not "Aziz SI's own idea":** Aziz SI also writes the tasks Azizbek asks for
  in Telegram, and those are `agent` too. Source is provenance for display and filtering. **Nothing may close,
  delete or change a task because of its source alone**; closing is the owner's decision or an accepted Inbox card.

Examples:

```
hq_upsert_task { title: "Call the notary", due_date: "2026-12-10", due_time: "14:30", remind_minutes: 30 }
hq_list_tasks  { source: "agent", open: true }
hq_upsert_task { title: "Pay rent", repeat_rule: "monthly:5" }
hq_upsert_task { id: "<task id>", do_on: "2026-12-10" }          // plan it for Thursday
hq_upsert_task { id: "<task id>", do_on: null, repeat_rule: null }
hq_move_task   { id: "<task id>", status: "doing", do_on: "2026-12-12" }
```

## Staying current

Claude and Aziz SI start the connector through `mcp/run.mjs`, never `dist/index.js` directly. The
launcher compares `dist/index.js` with the code it is bundled from (`mcp/src`, `shared`, `web/src/lib`)
and runs `npm run build -w mcp` first when any of it is newer, so a merge can never leave a freshly
started connector on old code. A failed build is reported on stderr and the existing build starts.

A connector that is already running keeps the code it loaded. If `dist/index.js` is rebuilt while it
runs, every later tool call returns "The HQ connector was updated on disk after this session started.
Restart this session (or Aziz SI)…" and changes nothing, instead of writing with old code against a new
schema. Restarting the session (or Aziz SI's listener) loads the new build.

Configure it as `node C:/Users/azizbek/Desktop/claude/hq/repo/mcp/run.mjs` in `~/.claude.json` (`hq`)
and in `dean-ai/app/.mcp.json` (`hq`).

## Environment

| Variable | Value |
| --- | --- |
| `HQ_SUPABASE_URL` | `https://svqldsxelocvsslgifpn.supabase.co` |
| `HQ_SUPABASE_SERVICE_KEY` | the `sb_secret_...` key, a Windows User env var (set with `tools/set-env-secret.ps1 -Name HQ_SUPABASE_SERVICE_KEY`). Never put it on a command line, in a config file, or in this repo |
| `HQ_ACTOR` | `claude` or `aziz-si` |

The server exits with a clear message naming any missing variable (never its value). The Second
Brain child process gets only a small allowlist of system variables, never `HQ_*`.

## Build

```
npm install
npm run build -w mcp      # typechecks, then bundles to mcp/dist/index.js (dist is gitignored)
npx vitest run mcp        # unit tests against a fake Supabase client
```

## Register for Claude (Step 4, needs Azizbek's go)

The key is inherited from the User environment variable, so it is not in the command:

```
claude mcp add hq --scope user -e HQ_SUPABASE_URL=https://svqldsxelocvsslgifpn.supabase.co -e HQ_ACTOR=claude -- node C:\Users\azizbek\Desktop\claude\hq\repo\mcp\dist\index.js
```

## Check (Step 5)

In a fresh Claude session: `hq_list_projects` returns the board, and `hq_brain_search` with
`query: "Uno"` returns results.

## Register for Aziz SI

Same server, different actor. In Aziz SI's own MCP config (a separate task in Aziz SI's own
session, `C:\Users\azizbek\Desktop\claude\dean-ai`):

```
command: node
args:    C:\Users\azizbek\Desktop\claude\hq\repo\mcp\dist\index.js
env:     HQ_SUPABASE_URL=https://svqldsxelocvsslgifpn.supabase.co
         HQ_ACTOR=aziz-si
         (HQ_SUPABASE_SERVICE_KEY inherited from the User environment)
```

### Nudge drafts

1. Call `hq_overdue`.
2. For each assignee with overdue tasks, draft one short Telegram message for Azizbek: the task
   titles and due dates, one ask. Show the drafts to Azizbek.
3. Azizbek sends them himself. Aziz SI never sends from this connector.

## Hosted connector

For everyone in HQ (Islom, friends who hold tasks), not only Azizbek's PC: the Edge Function `mcp`,
URL `https://svqldsxelocvsslgifpn.supabase.co/functions/v1/mcp`. People paste it into their AI app as a
custom connector, sign in with Telegram on the HQ consent page and approve.

- Logic: `mcp/src/hosted.ts`, bundled with the shared tool code to `supabase/functions/mcp/_gen/hosted.js`
  by `npm run build:hosted -w mcp` (commit the output; a test fails when it is stale). npm imports are
  mapped by `supabase/functions/mcp/deno.json`.
- Streamable HTTP, stateless, JSON responses, a fresh server per request.
- Auth: Supabase Auth's OAuth 2.1 server. No or a bad token answers 401 with
  `WWW-Authenticate: Bearer resource_metadata=".../functions/v1/mcp/.well-known/oauth-protected-resource"`;
  that path returns `{ resource, authorization_servers: [".../auth/v1"] }`. The token is verified with
  `auth.getClaims` and must carry a `client_id` claim (set by the OAuth server; a plain web-app session has
  none and gets 401). A user with no active `people` row gets 403 `not available to you`.
- Key: `SUPABASE_PUBLISHABLE_KEY`, falling back to `SUPABASE_ANON_KEY`; with neither the function stops at boot.
- Every query runs with the public key plus the caller's token, so RLS decides. The function never
  loads the service-role key. Tools: `HOSTED_TOOL_NAMES` in `hq.ts` (no brain search, no deletes), with
  `HOSTED_WORDING` where the local text speaks of Azizbek. A refusal answers `not available to you`.
- `config.toml`: `[functions.mcp] verify_jwt = false`, so discovery and the 401 challenge reach the code.

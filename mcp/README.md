# HQ360 MCP connector

A local stdio MCP server named `hq`. It lets Claude and Aziz SI read and edit HQ (projects, tasks,
money, people) and search the Second Brain. It runs on Azizbek's PC only, because the Second Brain
does.

It never sends a Telegram or any other message. `hq_overdue` only returns data.

## Tools

| Tool | What it does |
| --- | --- |
| `hq_today` | Top 3 ranked open tasks for Azizbek (spec 5.4, Tashkent day) plus "waiting on others" (R20) |
| `hq_overdue` | Open tasks past due (Tashkent day) with assignee name. For nudge drafts. Data only |
| `hq_list_projects`, `hq_get_project` | Read the board, one project with its tasks |
| `hq_upsert_project`, `hq_move_project` | Create/update, or move to a stage |
| `hq_list_tasks`, `hq_upsert_task`, `hq_move_task` | Read, create/update, move |
| `hq_add_money`, `hq_money_summary` | Add an entry, totals (UZS or USD) with per-person split |
| `hq_list_people` | People and their ids |
| `hq_brain_search` | Second Brain search (`query`, `limit`) |
| `hq_delete_project`, `hq_delete_task`, `hq_delete_money` | PERMANENT delete, explicit id required. The activity log keeps the deleted project/task/money row (a project delete also logs its cascaded tasks and money; members and comments are not logged). Ask Azizbek first |

Writes use the service role, which bypasses RLS. Every request sends `x-hq-actor: <HQ_ACTOR>`, so the
activity log shows who changed what (`claude` or `aziz-si`). New rows are authored by the owner
(`people.is_owner`).

`hq_add_money` asks the `usd-rate` Edge Function for the date's rate. If that fails, the entry is
saved with no rate and the web app's Money screen fills it in later.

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

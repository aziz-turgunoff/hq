# HQ Inbox check: brief for Aziz SI's own session

This folder is the HQ side of the daily Inbox check. The job for Aziz SI (in `C:\Users\azizbek\Desktop\claude\dean-ai`)
is small: a new reminder kind that runs `check.md` in a restricted, fresh Claude run. Design:
`hq/docs/2026-12-09-hq360-auto-intake-design.md` (sections 1, 2, 3, 6 and "Settled after the builder check").

**Registering this in Aziz SI needs Azizbek's typed go, relayed through the coordination hub** (HQ360 is a side
project, so it is the hub session in `2nd-brain`; ask it, and wait for the relay). Until that relayed go arrives, only read and prepare; do not add a schedule entry, do not edit
`.mcp.json`, do not send a Telegram line. The first run is by hand (see "Test it").

## Prerequisite

`mcp.intake.json` points at the main checkout, `C:/Users/azizbek/Desktop/claude/hq/repo/mcp/run.mjs`. That
checkout has no intake tools (`hq_intake_start`, `hq_propose`, `hq_intake_finish`, `hq_github_prs`) until the
`feat/intake-inbox` branch is merged to `main` and the connector is rebuilt and restarted (the launcher rebuilds
on start; a connector already running keeps its old code). Without that, a run has no intake tools.

## Prerequisite 2: the brain needs the `doc_ids` filter and the client exclusion

The connector checks that no chunk of a cited brain document carries the Home Alliance client by asking the brain's
`search` to look at that one document (`doc_ids`) and the Home Alliance client. That filter exists on the brain branch
`feat/search-doc-ids-filter` (in `C:/Users/azizbek/Desktop/claude/2nd-brain/wt-search-doc-ids`, local commits, not pushed),
which is cut from `github/main`: commit `2b0b734` adds `doc_ids` and `applied_filters`, commit `e14f2c7` adds the
Home Alliance exclusion (next section). HQ spawns the brain from the checkout
`C:/Users/azizbek/Desktop/claude/2nd-brain/second-brain` (currently on branch `merge/telegram-access`), so "deploy the new
brain" means, in this order, all done by the owner:

1. cherry-pick `2b0b734`, then `e14f2c7`, into that checkout (one conflict is expected in `CHANGELOG`, and possibly in
   `STATUS`, only);
2. restart the brain;
3. restart the HQ connector (it must be rebuilt and restarted with this branch's code before a run can start at all).

## Prerequisite 3: Home Alliance is kept out of the model's view (the brain exclusion)

The first manual run (10 Dec 2026, run `48183113`) showed that the model's own brain `search` was unfiltered: 41 of 92 hits
(15 documents) were tagged `cli_home_alliance`. Nothing was filed from them, but the material was in the model's context. So
the first run's model saw Home Alliance material; every run after this change is meant not to.

- `mcp.intake.json` starts the model's `brain` server with `BRAIN_EXCLUDE_CLIENTS=cli_home_alliance`. The brain (commit
  `e14f2c7`) then always leaves that client out of `search` (every mode, beside every other filter) and `timeline`, and refuses
  `get_context`, `get_document` and `brain://doc` for a document with any chunk (or its filing) under that client. The model
  cannot lift it (`search`'s own `exclude_clients` only adds) and cannot forget it (it is the server's setting). A name that does
  not resolve refuses the call instead of searching without the exclusion.
- **The connector fails closed.** `hq_intake_start` first starts the brain the way the run's brain will start (same env var), asks
  one tiny `search` (limit 1, keyword mode) and requires `structuredContent.applied_filters.exclude_clients` to contain
  `cli_home_alliance` exactly. If the brain does not report it (an older brain ignores the variable), answers an error, cannot be
  started or does not answer within 90 seconds, `hq_intake_start` fails with "the brain does not honour the Home Alliance
  exclusion; deploy ..." and opens no run and writes nothing; the run answers `HQ check failed: could not start the run`. So
  deploying the brain commit comes BEFORE the next run, and a run on a brain without it cannot start.
- `hq_brain_search` is taken away from the run (`disallowed-tools.json`): it searches through the connector's own verification
  child, which must see Home Alliance chunks (that is how it rejects them) and so cannot exclude them. The model has the
  brain's own `search` for that.
- **Not covered, so the model can still be handed Home Alliance text there:** `get_entity` (and `brain://entity/{id}`): the AI
  profile summary and notes of an entity, and its most recent snippets; asking for the Home Alliance client itself, one of its
  projects or its people returns them. `list_entities` returns names only. An untagged chunk of a document that has a tagged
  chunk elsewhere is still returned by `search` and `timeline` (the document itself is refused by `get_document` and
  `get_context`). A chunk indexed before its project was moved under Home Alliance keeps its old tags until a reindex.
- The connector's own verification child (the Home Alliance checks on a cited document) is started WITHOUT the exclusion, on
  purpose: it must see those chunks. Do not set `BRAIN_EXCLUDE_CLIENTS` in the brain's `.env` (every brain process of that
  checkout would read it); the checks refuse any answer that shows an exclusion was applied.

Until the running brain has the filter, every brain-sourced finding is rejected with a reason that says so (GitHub
findings still work). This is on purpose: without the filter the check cannot see a Home Alliance chunk that is not the
cited one. A brain that has the filter but answers inconsistently (a hit of another document, or an applied filter other
than the document and the Home Alliance client) is rejected as "the brain answer was inconsistent", with no advice to deploy.

## Files here

| File | Purpose |
| --- | --- |
| `check.md` | The procedure the model follows. Versioned with the code: changing the rules is a commit here |
| `mcp.intake.json` | The only connectors the run gets: `brain` (started with `BRAIN_EXCLUDE_CLIENTS=cli_home_alliance`, see Prerequisite 3) and `hq` (actor `aziz-si`). No Telegram, Google, Jira or Chrome |
| `disallowed-tools.json` | JSON array of tools taken away at the CLI: brain writes, every HQ write tool, and the built-ins that write, run commands, reach the network, spawn agents or schedule (Bash, PowerShell, Write, Edit, NotebookEdit, WebFetch, WebSearch, Read, Glob, Grep, Agent, Task, SendMessage, Monitor, Cron*, RemoteTrigger, ...) |
| `repos.json` | The GitHub repos `hq_github_prs` may read: Azizbek's own repos and the collaborator repos he works in, none of them Home Alliance work (see "GitHub allowlist" below) |

The service key is never in these files: `mcp.intake.json` holds `${HQ_SUPABASE_SERVICE_KEY}`, expanded from the
User environment variable (the same one `dean-ai/app/.mcp.json` already uses for `hq`).

## The contract

A reminder `kind: "intake"` in `data/reminders.json` that, when due, calls `runClaude` like this:

- `prompt`: the full text of `intake/check.md`, then one line `Trigger: schedule` (or `catchup`, or `manual`).
  Passing the text in the prompt is why `Read`, `Glob` and `Grep` are in the disallowed list: the run has no file
  access at all. (If you would rather have the model read the file, drop those three from the list and set `cwd`
  to this folder; say so in your report.)
- `mcpConfig`: absolute path of `intake/mcp.intake.json`. `runClaude` already passes `--strict-mcp-config`, so
  nothing else loads.
- `disallowedTools`: the array in `disallowed-tools.json`, read at run time. **Recommended instead: an
  allowlist** (`--tools` / `--allowedTools`) for the `intake` kind: only `hq_intake_start`, `hq_propose`,
  `hq_intake_finish`, `hq_github_prs`, the HQ read tools (`hq_today`, `hq_list_projects`, `hq_get_project`,
  `hq_list_tasks`, `hq_list_people`, `hq_overdue`, `hq_money_summary`; all prefixed
  `mcp__hq__`; NOT `hq_brain_search`, see Prerequisite 3) and the brain's `search`, `timeline`, `get_context`, `get_document` (`mcp__brain__`). The run
  reads untrusted chat text under `bypassPermissions`, and a denylist is only as complete as the CLI's built-in
  tool list on the day it was written (this Windows setup, for instance, has a `PowerShell` tool as well as
  `Bash`). **If the allowlist is not done, the denylist must be re-checked against the CLI's built-in tool set
  before each registration** and whenever the CLI is updated.
- **No `sessionId`: a fresh session every time.** Never the main conversation: the run reads untrusted chat
  text and must not mix it into his normal assistant.
- `quietWhen: 'NO_REPORT'`: the model's answer is exactly the line `hq_intake_finish` returned, or `NO_REPORT`
  when nothing new was filed. Send the line to Azizbek through the listener; send nothing on `NO_REPORT`.
  Two answers are deliberate failure lines: `HQ check failed: could not start the run` and
  `HQ check failed: could not finish the run`. Aziz SI sends anything that is not exactly `NO_REPORT`, so a
  broken check is not silent; it may repeat every day until it is fixed.
- Keep `chrome` and `guard` off, and give the run a neutral `cwd` (an empty folder, for example one under the
  system temp directory). `runClaude` defaults `cwd` to the dean-ai root, which would load Aziz SI's own
  `CLAUDE.md` and memory into a run that reads untrusted text.
- `HQ_SUPABASE_SERVICE_KEY` must be in the listener's own environment (it is inherited by the CLI and expanded
  into the MCP config). If it was added after the listener started, restart the listener.
- Schedule: daily at 23:59 Tashkent, with the existing catch-up (a missed run stays due until the listener is
  back; start it with trigger `catchup`). Check that the PC's clock or the entry's time zone really is Tashkent.
- Phrase: "check HQ now" runs the same job with trigger `manual`.
- Run it only through the queue the other tasks use (one at a time), and do not retry a failed run
  in a loop: the next scheduled run starts from the last successful one, so nothing is skipped.

Read these files in `dean-ai/app` first (read-only, do not edit anything else):

- `connectors/shared/claude.mjs`: `runClaude` (`mcpConfig`, `disallowedTools`, `sessionId`; `--strict-mcp-config` is always set).
- `connectors/shared/reminders.mjs`: `addReminder`, `takeDue`, the repeat handling (today only `kind: "task"` and message).
- `listener/main.mjs`: the reminder handling (about line 556) and `runTask(..., { quietWhen: NO_REPORT })`.
  Note `runTask` runs inside the main conversation today; the `intake` kind must call `runClaude` directly with no `sessionId`.

## What the server enforces (so check.md and this brief match)

- Evidence: `ref` is `brain:<doc_id>` for anything from the brain (ids look like `doc_<hex>`), or `owner/repo#12` /
  a PR URL for GitHub with `claim` (merged, closed, open). Any other ref is rejected, whatever the source label. `at` is the message or PR time: a date alone is fine, a
  time needs an explicit zone, and not more than a day in the future. The snippet must be copied verbatim: the
  server checks it appears in the document after normalisation and redacts secrets itself.
- Limits (a rejection is normal, not an error): summary at most 140 characters, reason at most 1000, at most 10
  evidence items per `hq_propose`, links http or https only and with no secret in them. At most 10 new cards per
  run: extra findings come back `held_back` and the next run is offered them. Findings dismissed in the last 30
  days are `suppressed`.
- Home Alliance material is excluded where the server can see it, and the procedure forbids it as well. What is
  checked: brain documents by client (`cli_home_alliance`, also through their project), by source path
  (`ha-ppl-ecosystem`, `ha-licence-audit`, the hub task sessions at and under `Desktop/claude/tasks`) and by source type (all Slack), plus a
  search filtered to Home Alliance for the cited snippet; GitHub PRs only in the `repos.json` allowlist. The list
  is deliberately over-inclusive. A brain document whose scope cannot be checked is rejected. The one-document search
  (`doc_ids` + the Home Alliance client, see "Prerequisite 2") covers exactly one thing: the Home Alliance CLIENT tag on any
  chunk of the cited document, not only on the cited chunk. A chunk other than the cited one that is tagged only with a Home Alliance PROJECT is not covered (the header's and the cited chunk's projects are resolved to their client), because Home Alliance has no projects in the brain today (read-only check, 10 Dec 2026); re-check, and extend the check,
  if that changes. The brain must report the filters it applied; an older brain that does not makes every brain finding
  rejected until it is deployed. Not covered: a document the brain never tagged as Home Alliance and that is not under the
  listed paths looks clean to every check.
- Home Alliance is also kept out of what the model reads, not only out of what it can file: the brain it searches is started
  with the client excluded and a run does not start unless the connector has seen the brain report that (Prerequisite 3).
- New findings are not written to HQ until Azizbek accepts them in the Inbox. The run only proposes.
- A tool error for an unknown or already finished run is a real error: the run finishes `failed`.
- The connector reads `intake/repos.json` once at startup. **Editing it needs a restart of the connector** (a
  restart of Aziz SI's listener, or the session that started it); the same goes for a rebuilt connector (it
  answers "updated on disk, restart" until then).

## GitHub allowlist

`repos.json` was set on 10 Dec 2026 from the real repo lists of the signed-in account (`gh repo list`, `gh api user/repos`),
read-only. In: every repo of `aziz-turgunoff` that shows no Home Alliance work (archived ones included: they cannot
gain pull requests) and the collaborator repos where Azizbek has commits or that were already listed
(`islombeck-g/robot-montajor`, `road`, `dramo`, `deliveryTGBot`). Deliberately out, Home Alliance: the whole `homealliance`
organisation (Azizbek is an outside collaborator there, not a member), `ai-operating-metrics`,
`sprint-aziz-turgunoff`, `aziz-os` and `aos-dashboard` (the employer dashboard, committed as the work account), the
profile repo `aziz-turgunoff/aziz-turgunoff` (its README names the employer) and `RomarioMisan/HA-Chat`. Out because
he only has access and no work there was seen: `islombeck-g/marketCalculationApp`, `Xikmati/pikap`, `Xikmati/pikap_backend`,
`etoshakti/parny-muzey`, `boburisakov/tg-bot`, `Madko111/FIFA`. `tools/intake-config.test.mjs` fails if a Home
Alliance repo is added. A repo is added after reading its README and recent commits, never on its name alone.

## Test it (nothing is sent)

1. With the relayed go in hand, wire the job but leave the schedule off. Run the job once by hand with trigger
   `manual` (no Telegram send: print the model's answer in the terminal or the log only).
2. Expect: the answer is one `HQ Inbox: N new ...` line or `NO_REPORT`; a run row exists (`intake_runs`, actor
   `aziz-si`, status `ok`); new cards show in the app's Inbox. If the `hq` tools answer with an authorisation
   error, the `${HQ_SUPABASE_SERVICE_KEY}` placeholder did not expand: check the User environment variable.
3. Read the Inbox in the app (`#/inbox`). Do not call `hq_intake_start` in another run to read `open_cards`: it
   opens a `running` run row and expires old cards. Check:
   no card from Home Alliance, no secret in a snippet, every card has evidence you can open, and nothing in HQ's
   tasks changed. Record the cost of the run if the CLI JSON reports `total_cost_usd`.
4. Report to the hub what you saw. Azizbek reviews the cards; his accept rate is the baseline. Only after his
   go for the schedule is the daily entry added.

# HQ Inbox check: brief for Aziz SI's own session

This folder is the HQ side of the daily Inbox check. The job for Aziz SI (in `C:\Users\azizbek\Desktop\claude\dean-ai`)
is small: a new reminder kind that runs `check.md` in a restricted, fresh Claude run. Design:
`hq/docs/2026-12-09-hq360-auto-intake-design.md` (sections 1, 2, 3, 6 and "Settled after the builder check").

**Registering this in Aziz SI needs Azizbek's typed go, relayed through the coordination hub** (HQ360 is a side
project, so it is the hub session in `2nd-brain`; ask it, and wait for the relay). Until that relayed go arrives, only read and prepare; do not add a schedule entry, do not edit
`.mcp.json`, do not send a Telegram line. The first run is by hand (see "Test it").

## Files here

| File | Purpose |
| --- | --- |
| `check.md` | The procedure the model follows. Versioned with the code: changing the rules is a commit here |
| `mcp.intake.json` | The only connectors the run gets: `brain` and `hq` (actor `aziz-si`). No Telegram, Google, Jira or Chrome |
| `disallowed-tools.json` | JSON array of tools taken away at the CLI: brain writes, every HQ write tool, Bash, Write, Edit, NotebookEdit, WebFetch, WebSearch, Read, Glob, Grep |
| `repos.json` | The GitHub repos `hq_github_prs` may read |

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
- `disallowedTools`: the array in `disallowed-tools.json`, read at run time.
- **No `sessionId`: a fresh session every time.** Never the main conversation: the run reads untrusted chat
  text and must not mix it into his normal assistant.
- `quietWhen: 'NO_REPORT'`: the model's answer is exactly the line `hq_intake_finish` returned, or `NO_REPORT`
  when nothing new was filed. Send the line to Azizbek through the listener; send nothing on `NO_REPORT`.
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
  a PR URL for GitHub with `claim` (merged, closed, open). `at` is the message or PR time: a date alone is fine, a
  time needs an explicit zone, and not more than a day in the future. The snippet must be copied verbatim: the
  server checks it appears in the document after normalisation and redacts secrets itself.
- Limits (a rejection is normal, not an error): summary at most 140 characters, reason at most 1000, at most 10
  evidence items per `hq_propose`, links http or https only and with no secret in them. At most 10 new cards per
  run: extra findings come back `held_back` and the next run is offered them. Findings dismissed in the last 30
  days are `suppressed`.
- Home Alliance material (client `cli_home_alliance`, path `ha-ppl-ecosystem`) is excluded server-side and the
  procedure forbids it as well.
- New findings are not written to HQ until Azizbek accepts them in the Inbox. The run only proposes.
- A tool error for an unknown or already finished run is a real error: the run finishes `failed`.
- The connector reads `intake/repos.json` once at startup. **Editing it needs a restart of the connector** (a
  restart of Aziz SI's listener, or the session that started it); the same goes for a rebuilt connector (it
  answers "updated on disk, restart" until then).

## Test it (nothing is sent)

1. With the relayed go in hand, wire the job but leave the schedule off. Run the job once by hand with trigger
   `manual` (no Telegram send: print the model's answer in the terminal or the log only).
2. Expect: the answer is one `HQ Inbox: N new ...` line or `NO_REPORT`; a run row exists (`intake_runs`, actor
   `aziz-si`, status `ok`); new cards show in the app's Inbox. If the `hq` tools answer with an authorisation
   error, the `${HQ_SUPABASE_SERVICE_KEY}` placeholder did not expand: check the User environment variable.
3. Read the Inbox (the app's `#/inbox`, or `hq_intake_start`'s `open_cards` in a throwaway `claude` run). Check:
   no card from Home Alliance, no secret in a snippet, every card has evidence you can open, and nothing in HQ's
   tasks changed. Record the cost of the run if the CLI JSON reports `total_cost_usd`.
4. Report to the hub what you saw. Azizbek reviews the cards; his accept rate is the baseline. Only after his
   go for the schedule is the daily entry added.

# HQ360 backup, restore test and health check

## What a backup is

`node tools/backup.mjs export` writes a folder `backups/hq-<UTC time>/` (git-ignored):

- `manifest.json`: format, time, source (`live`), the migration files of the checkout, and per table the row
  count, SHA-256, columns and primary key. No row content.
- `<table>.jsonl`: one row per line, exactly as Postgres prints it (`to_jsonb(row)::text`), ordered by primary
  key. The text is never parsed, so amounts keep their scale and size.

It covers **every table in the `public` schema** (people, projects, project_members, tasks, task_comments,
task_plans, money_entries, goals, usd_rates, activity_log, intake_runs, intake_proposals, and any table a later
migration adds: the list is read from the database, not from this file).

It does **not** cover:

- the schema: that is `supabase/migrations/` in git (restore builds the database from it);
- auth accounts (`auth.users`): people sign in again through Telegram, which relinks `people.auth_user_id`.
  The local restore inserts empty placeholder rows so the links have something to point at;
- Edge Function secrets, the Telegram bot token, anything outside the database.

The folder holds private data (money, tasks, comments, intake cards). Keep it off GitHub and shared drives;
move it to an encrypted place you control.

The export only sends `select` statements, each checked by `assertReadOnly` before it leaves the machine. Pages
are separate queries, so a write that lands mid-export can make two tables disagree by a row. Run it when
nobody is editing (or run it twice and keep the later one).

## Commands

| Command | What it does | Touches |
|---|---|---|
| `node tools/backup.mjs export [--out <dir>]` | Backs up the live project. Prints table names and row counts only. | live: reads only |
| `node tools/backup.mjs verify <dir>` | Re-hashes the files against the manifest. | nothing |
| `node tools/backup.mjs restore-local <dir>` | Builds a fresh `hqrestore` database in the local Docker Postgres from the migrations, loads the backup, reads every table back and compares rows and checksums. Ends with `RESTORE_OK`. | local container only |
| `npm run test:backup:local` | Round trip on synthetic data (`supabase/tests/backup-fixture.sql`): export, verify, restore, compare, plus a damaged-backup check. Ends with `SELFTEST_OK`. | local container only |

`export` needs `SUPABASE_ACCESS_TOKEN` (the same token as `tools/sql.mjs`; `tools/set-env-secret.ps1` stores it).
It first asks the database for its session time zone and stops, having written nothing, if it is not UTC.

## How restore is proven

Constraints stay on while loading (a row that breaks a foreign key or check fails the load); only user triggers
are off, so nothing is logged or recomputed and the rows go in exactly as exported. Sequences continue after the
restored rows. Then every table is read back out of the restored database with the same query and compared with
the manifest: same row count, same checksum. The self-test also proves the restored database is alive (the
activity trigger fires again, ids continue) and that a damaged backup is refused before anything is loaded.

`restore-local` is the only restore this tool has, and it can only reach the local container. Restoring into a
Supabase project is a disaster-recovery step done by hand (build the schema from the migrations, then load with
the same `loadSql` statements) and needs its own go.

## Health check

`GET https://svqldsxelocvsslgifpn.supabase.co/functions/v1/health` returns exactly `{"ok":true}` (200) or
`{"ok":false}` (503), nothing else: no counts, names, versions, timings or error text. `HEAD` gives the status
only. It reads one row id from `people` with the service role and throws it away. The answer is cached for 10
seconds, so polling it does not load the database. `verify_jwt` is off (an uptime monitor has no token), so it
is open to anyone, which is why it says so little. Point an uptime monitor at it and alert on anything but 200.

## Going live (each step needs Azizbek's go)

1. **Migration 009** (due time, reminder lead, source): `node tools/test-rls.mjs --with supabase/migrations/009_due_time_source.sql`
   first (dry run, expects `TESTS_OK`, rolls back), then `node tools/sql.mjs --file supabase/migrations/009_due_time_source.sql`.
   Rollback: the comment block at the top of the migration (restore the two functions from 006 first, then
   drop the three columns and their data). Rolling back after people have used times or agent tasks loses them.
2. **Hosted MCP function** (so Islombek's and other hosted callers see the new fields):
   `supabase functions deploy mcp --no-verify-jwt --project-ref svqldsxelocvsslgifpn` from a checkout that
   has `_gen/hosted.js` rebuilt (it is committed). Deploy only after step 1, or `hq_list_tasks` returns rows the
   old code does not know about (harmless) and `hq_upsert_task` with `due_time` fails (the column is missing).
   Rollback: redeploy the previous commit's function.
3. **Health function**: `supabase functions deploy health --no-verify-jwt --project-ref svqldsxelocvsslgifpn`.
   Rollback: `supabase functions delete health --project-ref svqldsxelocvsslgifpn`.
4. **Web app**: merge to `main` and push (GitHub Pages builds it). Do this after step 1. A date-only task
   sends exactly what it always did, so it would save even before the migration, but choosing a time needs
   the column. Rollback: revert the merge commit and push (rows that already have a time keep it, unseen).
5. **Local connectors** (`hq/repo` checkout that Aziz SI runs from): after the merge, running hq connectors
   refuse calls until restarted (stale guard), so restart the Claude sessions that use them.
6. **First live export**: `node tools/backup.mjs export`, then `node tools/backup.mjs restore-local <folder>`.
   Expect `EXPORT_OK`, then `RESTORE_OK`. Do the first one while the app is quiet.

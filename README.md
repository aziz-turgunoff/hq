# HQ360

Personal command centre: a PWA on GitHub Pages backed by Supabase (project `svqldsxelocvsslgifpn`, Frankfurt).

## Layout

- `web/` - the PWA (workspace, added in a later task)
- `mcp/` - MCP server (workspace, added in a later task)
- `shared/` - code shared by web and functions, tested with vitest
- `supabase/` - migrations and Edge Functions (`functions/_shared/` for shared helpers)
- `docs/` - design and implementation plan
- `tools/` - CLI helpers
- `intake/` - the daily Inbox check (procedure, restricted MCP config, repo allowlist); see `intake/README.md`

## Tools

- `node tools/sql.mjs --file <path>` or `--query "<sql>"` runs SQL through the Supabase Management API and prints JSON rows. Needs `SUPABASE_ACCESS_TOKEN`.
- `tools/set-env-secret.ps1 -Name <VAR>` stores a secret as a User environment variable (prompts twice, prints only "Saved").
- `tools/set-function-secret.ps1 -Name <NAME>` sets an Edge Function secret (prompts securely, prints only the status).
- `node tools/make-icons.mjs [--preview <dir>]` regenerates the app icons in `web/public/icons` from `web/src/ui/mark.ts` (needs the `sharp` dev dependency). `--preview` also writes the maskable icon under a circle mask for checking by eye.
- `node tools/backup.mjs export` reads every table of the live project (SELECTs only) into `backups/hq-<time>/`; `restore-local`, `verify` and `selftest` check a backup. Needs `SUPABASE_ACCESS_TOKEN` for `export`. See `docs/backup.md`.
- `node tools/morning.mjs secret | dry-run <person> | test <person> | run` manages the daily Telegram morning summary (see `docs/morning-summary.md`). Needs `SUPABASE_ACCESS_TOKEN`; never prints a secret.
- `node tools/dev-login.mjs <telegram_username> [--base <url>]` prints a one-time sign-in URL (treat it like a password). `--base` accepts only `http://localhost`, `http://127.0.0.1` or the live origin. Needs `SUPABASE_ACCESS_TOKEN`.

## Design system

`web/src/ui/` holds the tokens, components and icons every screen uses; see `web/src/ui/README.md`. A live reference of every component is at `#/gallery` when signed in.

## Tests

`npm install` then `npm test`.

`npm run test:rls:local` runs every migration and `supabase/tests/rls.sql` on a throwaway local Postgres in Docker (container `hq-local-pg`, port 54329; Docker must be running). It never touches the live project. A pass ends with `TESTS_OK`.

`npm run test:backup:local` does the whole backup round trip on synthetic data in the same container: fixture, export, verify, restore into a fresh database, compare every table by row count and checksum. A pass ends with `SELFTEST_OK`. No network and no live data.

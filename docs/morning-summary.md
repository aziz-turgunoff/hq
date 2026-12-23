# Morning summary in Telegram

Every person in HQ can get their own board in Telegram each morning at 09:00 Asia/Tashkent, from the HQ bot
(@aziz_brain_bot, the bot behind the Telegram login). It is off until the person turns it on in
**Settings → Morning summary in Telegram**. The owner's Aziz SI morning plan (`daily_plans`, migration 011)
is a separate thing and is not changed by this.

## What is in it

The same placement as that person's Today screen (`planBoard`, `web/src/lib/plan.ts`), in the same look as the
Aziz SI morning plan. Sent as Telegram HTML (`parse_mode: HTML`, only `<b>` and `<i>`), in the person's HQ
language (ru or en):

```
☀️ Thursday, 24 Dec

🎯 Today
1. Call the client — 🟡 today 14:30 · Kadr          (name in bold, due state in italic)

📌 Also due / overdue
• Send the deck — 🔴 overdue since 21 Dec · Kadr

🔄 In progress
• Building the bot · Kadr

⏳ Waiting on
• Friend One: Design review, Another one

📅 Next days
• Fri, 25 Dec: Plan sprint, Another one

1 more open task has no date                        (small italic line)
Turn this off: HQ → Settings → Morning summary.     (small italic line)
```

- **Today**: for the owner the ranked top tasks; for everyone else what is due or planned today. Numbered.
- **Also due / overdue**: the rest of today, and the overdue ones (`🔴 overdue since <date>`).
- States: `🟡 today` (with the time when there is one), `🔴 overdue since 21 Dec`, `⚪ no date`, `⚪ due 30 Dec`
  (planned for today but due later).
- **In progress**, **Waiting on** (grouped by person, tasks the person handed out), **Next days** (their own
  tasks for the next three days, up to three titles a day), then the count of open tasks with no date.
- Empty sections are left out; one blank line between sections; nothing due: "✅ Nothing due today and nothing overdue."
- Titles and project names only: no notes, no money amounts. Each section stops at 7 lines ("+N more").

Text: `web/src/lib/morning.ts` (tests next to it). Every task, project and person name goes through `escapeHtml`
(`&`, `<`, `>`), after the title was cut to 120 characters, so an entity is never split. The message is kept
under 4000 characters (tags count); when it is longer, whole lines are dropped from the end of the last section
(with a "+N more" note), never half a line or half a tag. The builder also returns a `plain` twin with no markup:
if Telegram answers that it cannot parse the HTML (`sendHtmlOrPlain`, `_shared/morning-run.ts`), the same
text goes out plain, so nobody misses the summary. Any other Telegram error is not retried.

## Who sees what

`hq_morning_board()` (migration 012) is `SECURITY INVOKER`. The Edge Function calls it inside a read-only
transaction as the person (`set local role authenticated` plus their JWT claims), so ordinary RLS decides
what goes in: never the owner's personal tasks, money or unshared projects, and only the person's own plans
(`task_plans`). Tests: `supabase/tests/rls.sql`, checks `morning_*`.

## Moving parts

| Part | Where |
|---|---|
| Switch `people.morning_summary`, `hq_set_my_morning_summary(boolean)` | migration 012 |
| Board as the caller sees it, `hq_morning_board()` | migration 012 |
| Delivery log `morning_summary_sends` (status only, no text), `hq_morning_claim()` (one daily send per person) | migration 012 |
| Edge Function `morning-summary` (`verify_jwt = false`, checks header `x-hq-cron`) | `supabase/functions/morning-summary/` |
| Run rules (claim, build, send, log) | `supabase/functions/_shared/morning-run.ts` |
| Schedule: pg_cron `hq-morning-summary` 04:00 UTC, `hq-morning-summary-retry` 04:30 UTC | migration 013 |
| Scheduler secret: function secret `MORNING_CRON_SECRET` = vault secret `hq_morning_cron_secret` | `node tools/morning.mjs secret` |

The retry at 09:30 sends only to people whose 09:00 send failed or never happened. A Telegram error
(for example a person who never opened the bot: "bot can't initiate conversation") is stored as a short
`error_note` on that day's log row.

## Operating it

- `node tools/build-morning.mjs` after changing `web/src/lib/morning.ts` or the board rules (a test fails
  while the committed bundle is stale).
- Deploy: `npx supabase@latest functions deploy morning-summary --no-verify-jwt --project-ref svqldsxelocvsslgifpn --use-api`.
- `node tools/morning.mjs dry-run <people.id>` prints the HTML text that person would get; nothing is sent.
- `node tools/morning.mjs test <people.id>` sends a test summary now (marked as a test; the daily one still goes).
- `node tools/morning.mjs run` runs the daily send now.
- Turn it off for everyone: `select cron.unschedule('hq-morning-summary'); select cron.unschedule('hq-morning-summary-retry');`

## Why the switch is in Settings, not a bot command

@aziz_brain_bot is also long-polled by Aziz SI (its own `getUpdates` loop), so HQ only *sends* through it.
Setting a webhook or answering commands from HQ would break Aziz SI's bot; messages people send to the
bot belong to Aziz SI.

# Questions and the morning plan: contract for Aziz SI

Written for the Aziz SI session that builds its part later. It says what the database does (migrations
010 and 011) and what the agent must do. It describes no agent code, because none exists yet.

Status of every name below:

- **in migration 010 / 011** = exists in `supabase/migrations/010_agent_questions.sql` or
  `011_daily_plans.sql`, tested in `supabase/tests/rls.sql`. Not applied to the live project until
  Azizbek gives the go.
- **connector tool** = exists in the local HQ connector (`mcp/src/questionTools.ts`, local only, not in the hosted
  connector). Tool names are fixed here; they work once the migrations are applied live.
- **to be built** = does not exist yet (the agent's Telegram code).

## 1. Who writes what

| Who | Does | Through |
|---|---|---|
| Agent (Aziz SI, or a Claude session) | creates a question | plain `INSERT` into `agent_questions` as `service_role` — connector tool `hq_ask_question`; table in migration 010 |
| Agent | reads questions (answered ones, expired ones, one by id) | `SELECT` on `agent_questions` — connector tool `hq_list_questions` (filters: `id`, `status`, `unacknowledged_answers`, `overdue_waiting`) |
| Agent | stores the Telegram ids after posting | `UPDATE telegram_chat_id, telegram_message_id` on its row connector tool `hq_question_set_telegram` |
| Agent, relaying the owner's Telegram reply | answers | SQL function `hq_answer_question(p_id, p_option, p_text, p_via)` with `p_via = 'telegram'` (**in migration 010**); connector tool `hq_answer_question` (always sends `p_via = 'telegram'`) |
| Owner, in the HQ web app | answers | the same SQL function, as the signed-in owner, `p_via = 'hq'` (**in migration 010**). The web app is built separately; it never writes the table directly |
| Agent | confirms it read an answer | `hq_question_ack(p_id)` (**in migration 010**); connector tool `hq_question_ack` |
| Agent | withdraws a waiting question | `hq_question_cancel(p_id)` (**in migration 010**); connector tool `hq_question_cancel` |
| Agent | sends the one reminder | `hq_questions_due_nudge()` then `hq_question_mark_nudged(p_id)` (**in migration 010**); connector tool `hq_questions_nudges` wraps both: with no input it lists what is due; with `mark_sent` (ids) it records them first and then lists what is still due |
| Agent (and the owner's app) | closes questions past expiry | `hq_expire_questions()` (**in migration 010**); connector tool `hq_expire_questions` |
| Agent | saves the morning plan | `hq_save_daily_plan(p_person, p_date, p_status, p_body, p_error, p_sources, p_by)` (**in migration 011**); connector tool `hq_save_daily_plan` (person defaults to the owner) |

The agent always connects as `service_role`. The database tells callers apart by the Postgres role of the
request, so a call made as anything else (the owner's browser session, a friend, `anon`, a direct
`postgres` session) is refused where the table above says `service_role` or "owner" only.

## 2. What the agent fills when it asks (`agent_questions`, migration 010)

Required:

- `agent` — who is asking, 1 to 40 characters, not blank: `'Aziz SI'`, `'Claude (HQ repo)'`.
- `kind` — `'choice'` or `'confirm'`. A `confirm` question has exactly 2 options (the database refuses
  any other number, with that message).
- `question` — 1 to 400 characters, not blank.
- `options` — JSON array of 2 to 6 objects `{"id": text, "label": text, "detail"?: text}`. Ids are
  non-empty, unique, at most 40 characters, no leading or trailing spaces. Labels are 1 to 80 characters.
  `detail` is optional, at most 300. No other keys. The label is what the owner sees and what appears
  in "Answered: <label>".

Optional:

- `context` — up to 600 characters.
- `recommended` — one of the option ids. Default null.
- `allow_text` — `true` if a free-text answer is accepted. Default `false`.
- `nudge_at` (default 24 h after creation), `expires_at` (default 48 h). `nudge_at` must not be after
  `expires_at`.

Never set by the agent at creation: `status` (starts `waiting`), `answer_*`, `answered_*`,
`agent_ack_at`, `nudged_at`. `id` is generated; keep the returned one.

After the question is posted in Telegram, the agent stores `telegram_chat_id` and
`telegram_message_id` (both, or neither: the database refuses one without the other).

Fixed after creation: `agent`, `kind`, `question`, `context`, `options`, `recommended`, `allow_text`,
`asked_at` cannot be changed (an answer must be about the question the owner saw). To reword a
question, `hq_question_cancel` it and ask a new one. A question that is answered, expired or cancelled
never changes its status or answer again.

Statuses: `waiting`, `answered`, `expired`, `cancelled`. Only `answered` has `answer_option` and/or
`answer_text`, `answered_via` (`'hq'` or `'telegram'`) and `answered_at`.

## 3. How a question looks in Telegram (agent's code, **to be built**)

- One message per question: the `question` text (and `context` if present), with one button per option,
  labelled with the option `label`. The `recommended` option is marked in its button (for example a
  leading star); the button order is the order in `options`.
- `allow_text = true`: a free-text reply to that message is accepted as the answer (the reply is matched
  to the question through `telegram_message_id`). `allow_text = false`: text replies are not answers; the
  database would refuse them (`text_not_allowed`).
- Telegram limits `callback_data` to 64 bytes. The question id (36 characters) plus an option id (up to
  40) does not fit, so the agent keeps its own mapping from the message to the question and uses short
  callback data.
- Only the owner's chat is used. Proposals from the Inbox are not questions (section 8).

## 4. Answered in Telegram closes the HQ card

1. The owner taps a button (or replies with text).
2. The agent calls `hq_answer_question(id, <option id or null>, <text or null>, 'telegram')`.
3. Result `{"ok": true, "status": "answered", "row": ...}`: the agent edits the Telegram message to
   `Answered: <label>` (the text answer for a text reply), removes the buttons, then calls
   `hq_question_ack(id)`. The HQ card shows the answer as soon as the row changes.
4. Result `{"ok": false, ...}`: see section 6.

## 5. Answered in HQ closes the Telegram message

The owner answers in the HQ Inbox. HQ calls `hq_answer_question(..., 'hq')`. Nothing pushes to the
agent, so it polls (interval is the agent's choice; a minute or two keeps the message honest):

1. List questions with `status = 'answered'` and `agent_ack_at is null` and `answered_via = 'hq'`.
2. For each: edit the Telegram message (`telegram_chat_id`, `telegram_message_id`) to
   `Answered in HQ: <label>` (the label of `answer_option`, or the text answer), remove the buttons.
3. Call `hq_question_ack(id)`. This sets `agent_ack_at`; the HQ card then shows "Aziz SI has it".

A question with no Telegram ids (it was never posted) is only acknowledged. `hq_question_ack` does
nothing for a question that is not answered or is already acknowledged, so a retry is safe.

## 6. Conflict: first answer wins

`hq_answer_question` locks the row; the first caller to get there wins. The loser changes nothing and
gets `{"ok": false, "reason": <reason>, "row": <the row as it is>}` with reason `already_answered`,
`cancelled` or `expired`. For the agent relaying a Telegram tap that lost:

- `already_answered` and `row.answered_via = 'hq'`: do section 5 steps 2 and 3 now, using `row`.
- `already_answered` and `row.answered_via = 'telegram'` (a double tap): nothing to do.
- `cancelled` / `expired`: edit the message to `Cancelled` / `Expired`, remove the buttons.

The HQ web app does the same on its side: a loser shows the winning answer from `row`. An unknown id
raises `question_not_found`; a wrong `p_via` for the caller raises `bad_via`; an option id that is not on
the question raises `bad_option`; text on a question without `allow_text` raises `text_not_allowed`; no
option and no text raises `empty_answer`; text over 1000 characters raises `text_too_long`. These
raise errors (nothing is stored), unlike the conflict states above, which are results.

## 7. Reminder after 24 hours, expiry after 48 hours

Reminder (once):

1. Call `hq_questions_due_nudge()`: waiting questions with `nudge_at <= now()`, not yet nudged, not
   expired.
2. For each, send one short reminder message in Telegram (a reply to the question message is fine), then
   call `hq_question_mark_nudged(id)`.
3. Never send a second one. `nudged_at` is set by the first `hq_question_mark_nudged` only; a retry
   leaves it unchanged.

Expiry:

1. Before the sweep, list the questions with `status = 'waiting'` and `expires_at <= now()`. These are
   the Telegram messages to close.
2. Call `hq_expire_questions()` (it returns the number marked `expired`).
3. Edit each of those Telegram messages to `Expired` and remove the buttons. Do nothing else: no task,
   project or other HQ record is created or changed because a question ran out. The only HQ change is the
   question's `status`.

The HQ web app also shows a waiting question past `expires_at` as expired, so nothing depends on the
agent running the sweep. A late answer to such a question is refused with `reason: "expired"`, whether or
not the sweep ran.

## 8. Proposals are not questions

Inbox proposals (`intake_proposals`, migration 007) are never sent to Telegram as cards. The only
Telegram mention is one line per day, separate from any question: `N proposals waiting in HQ Inbox`,
where N is the number of `intake_proposals` with `status = 'open'`. Send it only when N > 0.

## 9. The morning plan (`daily_plans`, migration 011)

- The agent writes it at 08:00 Asia/Tashkent with `hq_save_daily_plan`:
  `p_person` = the owner's `people.id`, `p_date` = the Tashkent date it is for, `p_status = 'ready'`,
  `p_body` = plain text, paragraphs separated by a blank line, at most 4000 characters, `p_error = null`,
  `p_sources` = what it used (for example `{tasks,calendar,last-night-check}`), `p_by = 'aziz-si'`.
- On failure it still writes: `p_status = 'failed'`, `p_body = null`, `p_error` = a short reason, at most
  300 characters, no secrets. No other status exists.
- One row per person and date. A later `ready` replaces an earlier `failed` or `ready`; a `failed` never
  replaces a `ready` (the call returns the existing ready row instead). So a retry after a failure is
  just another call, and a late failed run cannot wipe a good plan.
- `p_person` must be an owner (`people.is_owner`); otherwise `person_not_owner`.
- The function returns the row as it stands afterwards. The owner's Today screen reads it through its own
  RLS (the owner's own plan only). Display states are the web app's: `status = 'failed'` shows
  "Plan failed" (with `error_note`); no row for today but an earlier one shows "Plan from yesterday".
  Those are screen rules, not database values.

## 10. Privacy

- Everything here is the owner's alone. RLS on `agent_questions` and `daily_plans` lets only the owner read
  (and `daily_plans` only the owner's own rows); friends and cofounders see zero rows and cannot call the
  owner functions. Signed-in users, the owner included, have no insert, update or delete on either table;
  changes go through the functions. Neither table is written to the activity log.
- The agent must not put Home Alliance work, secrets (keys, tokens, passwords), or other people's private
  messages into `question`, `context`, option text, answers, `body` or `error_note`. Questions and plans
  also pass through Telegram, so write them as if a screenshot could leak.
- `error_note` is for a short reason ("calendar did not answer"), not for an error dump.

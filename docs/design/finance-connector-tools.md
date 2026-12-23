# Finance v1: connector tools for Aziz SI (proposal, local connector only)

Status: proposal to agree with the Aziz SI session. Not built. Local connector only (service-owner viewer), never in the
hosted bundle. Nothing is written to live HQ without Azizbek's typed go.

Common rules
* Every write is idempotent by `external_id` (an opaque id per bank mail, unique per creator). A repeat returns the
  same row with `already_existed: true` and changes nothing.
* A card is named by `{ bank, last4, currency }`. Bank is a fixed string per bank ("Kapitalbank"), last4 a string of 4
  digits. One card with two currencies = two accounts; the tool picks the one that matches `currency`.
* Times are ISO 8601 with offset ("2026-12-23T13:42:00+05:00"). Amounts are positive numbers; the tool decides the sign
  from the operation, never from the amount.
* Unknown card: created on first sight (`kind: card`, `tracking: auto`, name "<bank> ·<last4>"), reply says
  `created_account: true` so it can be named later. A card we cannot track (only a bank name, or only digits) is created
  with `tracking: none`: it can be a transfer end, it never has a balance, and it is left out of the totals.

Tools
1. `hq_record_payment { external_id, account, kind: "spend"|"income", amount, occurred_at, shop, balance_after? }`
   -> `{ entry, category | null, created_account, already_existed, balance: {applied, reason?} }`.
   Category comes from the shop memory (empty -> entry goes to "To sort"). If `balance_after` is given it is stored as a
   bank balance at `occurred_at` (see 2).
2. `hq_set_balance { account, amount, as_of, source: "bank" }` -> `{ applied, reason? }`.
   Mails arrive out of order: a balance older than the newest bank balance of that account is NOT applied
   (`applied: false, reason: "older_than_current"`); same time and same account is a harmless repeat. The screen then
   adds later entries as an estimate.
3. `hq_record_transfer_side { external_id, side: "out"|"in", account, amount, occurred_at, counterpart?: {bank?, last4?},
   fee?: {amount} }` -> `{ transfer_id, complete, matched, ambiguous? }`.
   For when one mail shows one side. It first looks for an open transfer missing exactly this side: the other side's card
   equals `counterpart` (or is unknown), within 36 hours, and in the same currency also the same amount. One candidate ->
   the transfer is completed (`matched: true`). None -> a new open transfer. Two or more -> not merged, both stay open,
   `ambiguous: true` (they show in "To sort"). A fee becomes a normal spending entry linked to the transfer.
4. `hq_add_transfer { external_id, from: account, to: account, from_amount, to_amount, occurred_at, fee? }` for when both
   sides are known at once. Different currencies are allowed (amounts differ); inside one currency they must be equal.
5. `hq_exchange { external_id, account: {bank, last4}, from: {amount, currency}, to: {amount, currency}, occurred_at, fee? }`
   = a transfer between the two currency accounts of the same card (it is not spending).
6. `hq_shop_category { shop }` -> `{ category | null }` (read only). `hq_set_category { entry_id | shop, category }`
   sets one entry (and, with `shop`, the remembered category for that shop and the entries of it that still have none).
7. `hq_list_accounts {}` -> accounts with their current balance view (amount, as_of, kind bank/hand/estimate).

What changes in migration 015 for this (it is not live yet, so it can change freely)
* `money_transfers`: each side may be empty while only one mail has been seen (`from_account_id` / `to_account_id` and
  their amounts nullable, at least one side set), plus `from_external_id` / `to_external_id` so a repeat of either mail
  is recognised. A transfer with a missing side shows as "waiting for the other side" and is not counted in balances of
  the missing account.
* `money_accounts.tracking` gains `none`.

Not yet seen by the sender: real transfer and exchange mails (tested on invented data only), purchases in USD.
Those two tools are built to the proposal and corrected when a real mail is available.

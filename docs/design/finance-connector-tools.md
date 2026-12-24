# Finance v1: connector tools for Aziz SI (shape v2, agreed with the Aziz SI session)

Status: shape fixed for the TEST version, not built yet. Local connector only (service-owner viewer), never in the hosted
bundle. Nothing is written to live HQ without Azizbek's typed go.

Basis: Aziz SI has seen only two real bank mails (one UZS purchase, one code). Everything about transfers, exchanges
and USD purchases is tested on invented data and must be corrected when a real mail exists. Where something is
unknown the tool refuses; it never guesses.

## Common rules
* Idempotent by `external_id` (opaque, unique per creator). An exact repeat returns `already_existed: true` and changes
  nothing. Exception (transfers only): a repeat may FILL a value that is still empty; a value that differs from a stored
  one is refused (`conflict`).
* A card is `{ bank, last4, currency, bank_name? }`. `bank` is a fixed lower-case id ("kapitalbank", "uzum"); `bank_name`
  is the display name and is stored separately. Amounts are positive; HQ decides the sign. Times are ISO with offset.
* Card lookup is by (last4, currency). If the stored account has no bank yet, a call that brings the bank FILLS it (no
  second account). A different non-empty bank for the same digits is a different card. If only the digits are given and
  two cards share them, the call is refused (`ambiguous_card`), never guessed.
* An unseen card is created on first sight (`kind: card`, `tracking: auto`, name "<bank_name or bank> ·<last4>"; reply has
  `created_account: true`). A card we cannot track (only a bank, or only digits) gets `tracking: none`: it can be a
  transfer end, never has a balance, and is left out of the totals.

## Tools
1. `hq_record_payment { external_id, account, kind: "spend"|"income", amount, currency?, occurred_at, shop, balance_after?: {amount, as_of?} }`
   -> `{ entry, category | null, created_account, already_existed, balance_applied, balance_reason? }`.
   `account.currency` is the currency of the account (the one the "Dostupno" balance is in). `amount`/`currency` are the
   payment exactly as the mail shows it and may be the OTHER tracked currency (UZS <-> USD; migration 016). Then
   `entry.amount/currency` stay the bank's own figure and the entry also carries
   * `account_amount`: what the account lost or gained, in the account's currency;
   * `account_basis`: `bank_delta` (learned from the change of the bank balance: `balance_after` sent, a previous bank
     balance exists, nothing else moved the account in between, and the result is within the 5 % band of the rate
     estimate) or `rate_estimate` (converted at the CBU rate; shown as an estimate, never as a bank figure);
   * `account_gap`: relative difference between the two ways of knowing it, recorded to tune the band.
   `balance_after` (the balance the SAME mail shows, in the account currency) is always saved as the bank's figure, also
   when the entry is only an estimate. Order rules: a mail older than the newest bank balance never replaces it
   (`balance_applied: false, balance_reason: "older_than_current"`) and never becomes a `bank_delta`; two payments in
   the same minute are both estimates; of two different balances for that minute only spends keep the LOWER (the later) one, only incomes the HIGHER one, whatever the arrival order (`"same_minute_replaced"` when the new one replaces the stored, `"same_minute_kept_current"` when the stored one stays); spend and income (or a transfer) in one minute cannot be told apart: the first balance is kept, flagged `settled=false` (`"same_minute_unsettled"`), shown as an estimate and left out of the "unexplained" list until an explicit `hq_set_balance` settles it; a later movement
   that lands inside an earlier `bank_delta`'s window turns that one into an estimate. Calls on one account are
   serialised, so two at once give the same result as one after the other.
   Every answer to a call WITH `balance_after` carries `balance_applied`, a repeat (`already_existed`) too: there it says
   whether the stored bank balance for that time equals the one sent (`true`) or not (`false`,
   `repeat_balance_unchanged`; `changed_by_owner` when he turned the payment into a transfer). A repeat never writes.
   If the balance of the mail was already stored before the payment arrived (a separate `hq_set_balance`, same time),
   the payment is a `rate_estimate` (a change of 0 is never read as a `bank_delta`), the balance stays, and the
   "unexplained" list shows a line only if the estimate misses the real fall by more than the 5 % band.
   Another currency than UZS/USD is refused (`bad_currency`, with the reason); an unavailable CBU rate is
   `rate_unavailable`. Category comes from the shop memory; null -> "To sort". A repeat (`already_existed`) never
   touches the balance or the entry.
   Balance changes the recorded movements do not explain are never guessed: they appear in Azizbek's list "Unexplained
   balance changes" (`hq_money_to_sort()`), and he marks them as income, spending, or one exchange. They are never
   counted as spending by themselves.
2. `hq_set_balance { account, amount, as_of, source: "bank" }` -> `{ applied, reason? }`. Newest time wins: older than the
   newest stored bank balance -> `applied: false, reason: "older_than_current"`. At EQUAL time the later call wins
   (the bank gives no seconds; Aziz SI sends same-minute mails in the order in which the balances add up).
   `balance_after` in tool 1 follows the same rule.
3. `hq_record_transfer { external_id, from?, to?, from_amount?, to_amount?, occurred_at, fee?: {amount, currency?} }`
   -> `{ transfer_id, complete, already_existed, filled: [...] }`.
   * `from` / `to` are card refs; either may be missing at first. The second side arrives later with the SAME
     `external_id`; only empty values are filled; a differing value is refused. HQ never searches for a match.
   * `from_amount` = everything that left the card, fee included; `to_amount` = what arrived. Inside one currency
     `from_amount - to_amount` must equal the fee, else refused (`amounts_dont_add_up`). The transfer row stores the
     moved amount, the fee becomes an ordinary spending entry (category "Fees") on the sending card.
     Different currencies: both amounts as given; the fee defaults to the sending side's currency.
   * A fee needs the sending side to be known (in this or an earlier call).
   * Undecided transfers are not sent; they stay "needs a look" on Aziz SI's side.
4. `hq_exchange { external_id, account: {bank, last4}, from: {amount, currency}, to: {amount, currency}, occurred_at, fee? }`
   = a transfer between the two currency accounts of one card. Not spending.
5. `hq_shop_category { shop }` -> `{ category | null }`; `hq_set_category { entry_id | shop, category }`.
6. `hq_list_accounts {}` -> accounts with the current balance view (amount, as_of, bank / hand / estimate).

(The earlier tools 3 "record one transfer side" and 4 "add transfer" are merged into tool 3 above.)

## What changes in migration 015 (not live, so free to change)
* `money_transfers`: both account ids and both amounts nullable (at least one side set), `fee_entry_id`; a transfer
  with a missing side shows as "waiting for the other side", is not in "To sort" (Aziz SI does not send undecided ones),
  and does not move the balance of the side that is missing.
* `money_accounts`: `bank` becomes the lower-case id, new `bank_name`, `tracking` gains `none`; the unique index stays on
  (creator, bank, last4, currency) and bank is filled by UPDATE, never by a second row.

## Privacy note for the go
The accounts put the LIST of Azizbek's cards (bank and last four digits) and their balances into HQ. Until now that list
stayed on his PC. In HQ it is owner-only by RLS (one policy per table, tests for Islam, friends, anon, the morning
summary), but it also lands in the daily backup file. The go for the live step must name this.

## Settled after Aziz SI's test version (v2.1)
* Aziz SI sends the balance on its own (`hq_set_balance`, last one per card), not on the payment. `balance_after` stays
  optional and unused.
* A transfer's second side carries the first side's `external_id` AND its `occurred_at` (the two mails differ by minutes
  and a differing value is refused). Both are fine with the rules above.
* A card known only by digits arrives as `{ last4, currency }`.
* No category is sent; `hq_record_payment` looks the shop up itself.

### Plain `hq_add_money` entry first, `hq_record_payment` later (same external_id): NOT built
Aziz SI never re-sends a payment once HQ has given it an id, and the agreed live order is screen and tools first, card
payments only through `hq_record_payment`. So `hq_record_payment` keeps the plain rule: an exact repeat changes nothing,
a difference is refused (`conflict`). No adoption of old plain entries. (A plain personal entry would otherwise show in
the Projects view under "Personal"; another reason to keep that order.) The fill for the SECOND TRANSFER SIDE stays.

### As built (test version)
`hq_record_payment` has no `balance_after` (not built; Aziz SI sends the balance with `hq_set_balance`). Tools are in
`mcp/src/financeTools.ts`, the work is done by the database functions `hq_fin_*` in migration 015 (service_role only).

### When the owner has changed an entry (v2.3)
Azizbek can turn a saved payment into a transfer between his accounts, or a transfer back into a payment. The external id
goes with it. If you then repeat the call (a retry, or the second side of a transfer that he already turned into a
payment), HQ treats it as his decision: it changes nothing, creates no account, no fee entry and no second row, and
answers with a success, not an error, so you do not retry:
* `hq_record_payment` -> `{ entry: null, transfer_id, already_existed: true, changed_by_owner: true, created_account: false }`
* `hq_record_transfer` / `hq_exchange` -> `{ transfer_id: null, entry_id, complete: false, already_existed: true, changed_by_owner: true, filled: [] }`

Stop sending that external id; do not try to "fix" it. (Known edge: a transfer he turned back into income through its
receiving side, then a repeated payment of kind spend, is a `conflict`: the owner's rows differ from the mail.)

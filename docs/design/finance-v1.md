# Finance v1: "my cards" on the Money screen (test version)

Status: test version. Branch `feat/finance-v1`, local Postgres only. Not pushed, migration 015 not applied live.
Idea source: the Second Brain finance module (accounts, transfers as linked halves, categories remembered per shop,
"to sort" list). Copy the ideas, not the size. Debts, monthly bills, category limits and saving goals are later.

## What Azizbek gets
1. How much is on each card, with how old that figure is, and whether it is the bank's figure or an estimate.
2. Total in so'm and in dollars at the top.
3. Where the money goes this month, by category, against last month.
4. Moves between own cards are transfers: not spending, not income, only a fee is spending.
5. A short "To sort" list for entries with no category; once a shop has a category it is remembered.

## Screen order (Money tab, owner only)
Segmented control at the top: **My money** (new, default for the owner) | **Projects** (today's screen, unchanged).
A co-founder never sees the control: they get the Projects screen as now.

My money, top to bottom:
1. Total card: so'm total and dollar total (cash and savings are in it), one line under it "on cards / cash / savings",
   a calm note when a figure is an estimate (≈, grey, never red) or a card has no balance yet.
2. Cards: one row per card; a card with two currencies is one row with two balance lines.
   Each line: amount, age ("2 h ago"), "bank" / "typed by you" / "estimate" tag. Archived cards are hidden.
3. To sort (only when something is waiting): entries with no category, newest first, max 5 then "show all".
4. Where it goes: month, spent so far, change against **the same days of last month** ("+12% against 1-24 Nov"),
   the full last month as a small second figure; top 5 categories with a bar ("No category" in neutral grey) and
   "show all"; colour only for a change of 10% or more, else neutral.
5. Operations: filters (card, All / Spending / Income / Transfers), top 5 rows newest first, "show all". A transfer row
   shows "card A -> card B", both amounts when the currencies differ, neutral colour; a one-sided transfer says it is
   waiting for the other side.

Tap actions (small sheets, owner only, each calls one database function): a card row types a balance by hand
(`hq_money_set_balance`, source `hand`; the bank's own figure comes from the agent only); an entry sets a category
(`hq_money_set_category`, remembered per shop and applied to that shop's other uncategorised entries) or becomes a
transfer to another own account (`hq_entry_to_transfer`); a transfer turns back into spending or income from one of
its sides (`hq_transfer_to_entry`). A fee entry belongs to its transfer and is not edited alone.

## Data (migration 015, owner only)
| Table / column | Meaning |
| --- | --- |
| `money_accounts` | name, bank (lower-case id) + bank_name, kind card/cash/savings, currency UZS/USD, last4, tracking auto/hand/none (`none` = only seen as a transfer end: no balance, not in the totals), archived_at. Unique per (creator, bank, last4, currency). |
| `money_balances` | append-only snapshots: account, amount, as_of (the bank's time or when typed), source bank/hand. Unique per (account, as_of, source), so a repeat is harmless. |
| `money_transfers` | one row links both halves: from/to account and amount, either side may be empty until the other bank mail arrives (at least one side). Inside one currency the two amounts are equal (enforced); `from_amount` is the moved amount without the fee. Its fee is an ordinary spending entry (category Fees) with `transfer_id`. |
| `money_shop_categories` | remembered category per (creator, shop key). Filled by a trigger when an entry gets a category. |
| `money_entries` + `account_id`, `payee`, `occurred_at`, `transfer_id` | A card entry has `account_id` and **no project** (check constraint), so existing RLS keeps it owner only and project totals never see it. |

Balance rule (pure code, `web/src/lib/finance.ts`): take the newest snapshot. Entries and transfers after its time are
added; if there are any, the figure is an **estimate** and is labelled so. No snapshot: no balance is shown (never a
guess presented as a bank figure).

Transfers: `hq_entry_to_transfer` turns a wrongly saved entry into a transfer (other card; other amount when the
currency differs) and `hq_transfer_to_entry` turns it back. The entry's external id moves with it, and both agent functions look in the other table too (an owner conversion is a decision: they change nothing, create nothing and answer `already_existed` + `changed_by_owner`), so an agent retry
cannot add it twice.

## What changes in existing code
* `listMoney` (web) and the connector's money tools must skip account entries (`account_id is null`) so project and
  personal-project totals stay as they are. Done in this branch; deploy order: migration first, then web.
* `shared/types.ts`: new optional fields on `MoneyEntry`, new `MoneyAccount`, `MoneyBalance`, `MoneyTransfer`.
* New: `web/src/lib/finance.ts` (pure), `financeData.ts` (reads), `FinanceView.tsx` (screen), en + ru strings, css.
* Money screen: the segmented control, nothing else of the Projects screen moves.
* Not touched: morning summary (`hq_morning_board` carries no money), migrations 012/013, hosted connector.

## Privacy
The four new tables: one owner-only policy each. A friend, Islam (co-founder of a project) and anon get nothing.
Card entries have no project, so the co-founder policy on `money_entries` cannot match them. RLS tests in
`supabase/tests/rls.sql` (block 015). Demo data in the repo is invented.

## Connector tools for Aziz SI (local connector only)
Agreed shape and rules: `docs/design/finance-connector-tools.md` (v2.2). Built in `mcp/src/financeTools.ts`:
`hq_record_payment`, `hq_set_balance`, `hq_record_transfer`, `hq_exchange`, `hq_shop_category`, `hq_set_category`,
`hq_list_accounts`. The writes go through `hq_fin_*` database functions that only service_role may run. They are not in
the hosted bundle (test). The connector's money summary skips card entries.

## Languages
The app has English and Russian; both get every new string (test enforces equal keys). No Uzbek UI exists yet.

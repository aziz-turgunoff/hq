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
1. Total card: so'm total and dollar total, "includes N estimates" when any balance is an estimate.
2. Cards: one row per card; a card with two currencies is one row with two balance lines.
   Each line: amount, age ("2 h ago"), "bank" / "typed by you" / "estimate" tag. Archived cards are hidden.
3. Where it goes: month, spent so far, change against last month (same days of the month are NOT compared in v1: full
   previous month, labelled so), then one row per category with a bar and the change.
4. To sort: entries with no category (spending and income), newest first, max 5 then "show all".
5. Operations: filters (card, All / Spending / Income / Transfers), rows newest first. A transfer row shows
   "card A -> card B", both amounts when the currencies differ, neutral colour.

## Data (migration 015, owner only)
| Table / column | Meaning |
| --- | --- |
| `money_accounts` | name, bank, kind card/cash/savings, currency UZS/USD, last4, tracking auto/hand, archived_at. Unique per (creator, bank, last4, currency). |
| `money_balances` | append-only snapshots: account, amount, as_of (the bank's time or when typed), source bank/hand. Unique per (account, as_of, source), so a repeat is harmless. |
| `money_transfers` | one row links both halves: from/to account, from/to amount (equal inside one currency, enforced), occurred_at, external_id. Its fee is an ordinary spending entry with `transfer_id`. |
| `money_shop_categories` | remembered category per (creator, shop key). Filled by a trigger when an entry gets a category. |
| `money_entries` + `account_id`, `payee`, `occurred_at`, `transfer_id` | A card entry has `account_id` and **no project** (check constraint), so existing RLS keeps it owner only and project totals never see it. |

Balance rule (pure code, `web/src/lib/finance.ts`): take the newest snapshot. Entries and transfers after its time are
added; if there are any, the figure is an **estimate** and is labelled so. No snapshot: no balance is shown (never a
guess presented as a bank figure).

Transfers: `hq_entry_to_transfer` turns a wrongly saved entry into a transfer (other card; other amount when the
currency differs) and `hq_transfer_to_entry` turns it back. The entry's external id moves with it, so an agent retry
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
`hq_list_accounts`, `hq_upsert_account`, `hq_set_balance` (account, amount, as_of, source), `hq_add_transfer`
(from, to, amounts, external_id), `hq_set_category` (entry, category). Shape to agree with the Aziz SI session first.

## Languages
The app has English and Russian; both get every new string (test enforces equal keys). No Uzbek UI exists yet.

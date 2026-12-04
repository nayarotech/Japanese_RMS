# Phase 3B.1 — Navigation, Daily Sales and Business-Day Close

**Date:** 2026-12-04 · **Builds on:** [Phase 3A](phase-3a-restaurant-settings.md) and the
[audit](../production-readiness/README.md) (blocker [B-07](../production-readiness/03-production-blockers.md#b-07-no-daily-close-sales-summary-cash-reconciliation-or-settled-bill-correction)).
Earlier documents are unchanged.
**State:** implemented and verified locally. **Not committed, not deployed.**

## 1. Executive summary

Two changes to the restaurant app (RMS):

1. **A calmer sidebar.** Service screens stay one tap away. The setup screens now live under a single **管理 (Manage)**
   entry, shown as tabs. The logout tile is replaced by a compact account block. The sidebar fits an iPad in
   landscape without scrolling.
2. **売上・締め (Sales & Close).** For each business day of a branch, the screen shows:
   - a daily sales report built from frozen records
   - the opening-float workflow
   - a four-step close with counted cash and an over/short (過不足) figure
   - an owner-only reopen with re-authentication

   A closed day cannot change: every write that would alter its figures is refused by the server.

The server recomputes every figure. Closes, reopens and cash entries are append-only, and every sensitive action is
audited. Out of scope, as instructed: settled-bill reversal, refunds, receipt history and reprint.

| Metric                   | Phase 3A | Phase 3B.1                                       |
| ------------------------ | -------- | ------------------------------------------------ |
| API tests                | 701¹     | **745** (all passing; +11 unit, +33 integration) |
| Browser E2E tests        | 46       | **50** (all passing)                             |
| Marketing tests          | 13       | 13                                               |
| Migrations               | 13¹      | 14 (`2026120501_business_day_close`)             |
| i18n keys (web, ja = en) | 1045¹    | 1188                                             |

¹ After the 2026-12-04 rebase onto `e27298d` (time-based menu prices added tests, i18n keys and 1 migration).

## 2. Baseline

Before any change:

- no merge or rebase was in progress
- the tree was the rebased `6b16be0`
- API **701 / 701**, marketing **13 / 13**, E2E **46 / 46**
- format (one known upstream warning, below), lint, typecheck and production builds passed

## 3. Navigation (Part 1)

| Sidebar (in order)               | Permission                                            |
| -------------------------------- | ----------------------------------------------------- |
| テーブル (Tables; also POS/会計) | `tables.view`                                         |
| キッチン (Kitchen)               | `kitchen.view`                                        |
| フロア (Floor)                   | `floor.view`                                          |
| オンライン注文 (Online)          | `online_orders.view` + plan feature `online_ordering` |
| 売上・締め (Sales & Close)       | `sales.view` (owner, manager, cashier)                |
| 管理 (Manage)                    | shown only if at least one tab below is permitted     |

Manage tabs: メニュー, メニュー・時間帯, 店舗ページ, テーブルQR, スタッフ, 設定. Each tab is shown only with its own
permission, the same as before.

- `/admin` opens the first permitted tab.
- A tab the role may not use renders the standard "この操作を行う権限がありません。" instead of the page. The API
  refuses it anyway.
- Every existing URL and deep link is unchanged: `/admin/menu`, `/admin/settings` and the others.

**Account block.** The bottom of the sidebar shows the branch, the staff member's name and role, and a ログアウト
button. It replaces the logout tile.

**Layout.** At 1024×768 the sidebar is 88 px wide with six 56 px tiles, with no overflow; the E2E test asserts this.
Icons are SVG masks in the existing stroke style, with a new `logout.svg`.

**Dev indicator.** The Next.js dev indicator is off (`devIndicators: false`) in `apps/web` and `apps/admin`.

The menu label is オンライン注文. The online page itself and the customer-facing copy still say ネット注文
(see §11).

## 4. Business day

- A business date `D` of a branch is the window `[D + cutoff, D + 1 day + cutoff)` in the branch's own time zone
  (`locations.time_zone`, `locations.business_day_cutoff`; default Asia/Tokyo and 04:00).
  - Example: a sale at 01:30 belongs to the previous date.
  - Example: a sale at exactly 04:00 belongs to the new date.
- The date of an instant is defined by window membership. Every screen and query therefore agrees, including across
  23- and 25-hour DST days.
- The browser never decides a date: it receives the branch's current business date ("today") from the API.
- The clock is the database transaction time `now()`, the same clock that stamps `payments.created_at`.

## 5. Daily report

Built in `modules/reporting/application/daily-report.ts`, read-only.

| Figure                       | Source and rule                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gross (税込), net, tax       | Completed `payments` in the window, **each counted once**. Net = gross − tax.                                                                        |
| Channels                     | Dine-in = payment with a table session. Pickup/delivery = payment of an online order (1:1 `online_orders.order_id`). The channels sum to gross.      |
| Tax by rate                  | Summed from each transaction's **frozen** breakdown (receipt snapshot / `online_orders.tax_breakdown`). Nothing is recalculated (Q6 still open).     |
| Receipts, transactions, avg. | Receipts = dine-in receipts issued (online payments have none). Average = gross ÷ transactions, rounded down.                                        |
| Payment methods              | Grouped by `payments.method`. Only cash exists today.                                                                                                |
| Voids                        | Dine-in lines voided in the window: lines, quantity, amount. Never part of sales.                                                                    |
| Online cancellations         | Rejected or cancelled online orders scheduled in the window. Paid-then-cancelled orders are listed as **要返金** and their cash stays in the drawer. |
| Outstanding (unpaid)         | Open table sessions opened before the window's end, and unfinished online orders scheduled before it. "未回収" counts only money not yet collected.  |
| Cash                         | Opening float (confirmed), cash sales, expected = float + cash sales.                                                                                |
| Integrity                    | Each payment must equal its frozen breakdown. Any mismatch is counted, and a non-zero count blocks the close.                                        |

No double counting: an online payment has no receipt, and a dine-in payment has exactly one. A test asserts that the
report's gross equals `SUM(payments)` in the database.

## 6. Opening float, closing and reopening

**Opening float (釣銭準備金).**

- The owner sets a branch default in 設定 → その他; this is only a prefill.
- Each day an owner or manager confirms the amount. Who confirmed it and when is recorded.
- A correction is a **new** entry that names the one it replaces and requires a reason. Nothing is overwritten.
- A stale screen is refused with `409 opening_float_changed`.
- The float must be confirmed before the day can be closed.

**Close** (owner or manager), four steps:

1. **確認** (review): the day's figures. Blocked while:
   - the float is unconfirmed
   - any outstanding table or online order exists (each listed, with 伝票を開く or オンライン注文へ)
   - integrity issues exist
2. **現金を数える** (count): expected cash is shown. The counted total is typed in, or counted by denomination
   (¥10,000 … ¥1).
3. **過不足** (over/short): the difference, prominent. Green when even, amber when over (過剰), red when short (不足).
   A reason is required unless the difference is zero.
4. **確定** (confirm): a summary, then the permanent close.

The server, under the day's row lock:

- recomputes every figure
- refuses if the reviewed expected cash differs (`409 report_changed`; the screen returns to review with fresh
  figures)
- checks every blocker again
- stores the full report snapshot as JSON in `business_day_closes`
- audits `business_day.closed`

Duplicate submissions replay through the `Idempotency-Key`. A second close of a closed day is refused.

**Reopen** (owner only):

- requires a mandatory reason and the owner's password, typed again
- is rate-limited (5 attempts per 5 minutes per person)
- a failed attempt is audited (`business_day.reopen_denied`) and changes nothing
- names the close number, so a stale screen cannot reopen a newer close
- writes a `business_day_reopens` row and audits `business_day.reopened`

Closing again creates close #2; close #1 stays unchanged.

**Closed days.** The following writes are refused with `409 business_day_closed` when their business day is closed:

- cash checkout of a table
- online cash payment
- dine-in item void
- opening a table session (staff or QR guest)
- placing an online order (by its scheduled time)

Staff, guests and storefront customers each see a localized message. The closed day shows its immutable snapshot.

## 7. Concurrency and integrity

- **Locks.**
  - Every guarded write upserts the day's `business_days` row and holds it `FOR SHARE` until commit.
  - Close, opening-float changes and reopen take it `FOR UPDATE`.
  - Under READ COMMITTED this means: a payment that got there first is counted by the close; a payment that arrives
    after the close commits is refused.
  - Writers never block one another.
  - Tests cover both orders, and concurrent closes (exactly one succeeds).
- **Append-only.**
  - `UPDATE`/`DELETE` are revoked from the runtime role on `cash_movements`, `business_day_closes` and
    `business_day_reopens`.
  - `DELETE` is revoked on `business_days`.
  - CHECK constraints enforce: discrepancy = counted − expected, and a reason whenever the discrepancy is not zero.
- **Isolation.** All four tables have RLS (ENABLE + FORCE, tenant policy). Every query is scoped to the session's
  branch; no request carries a branch id. Tests cover another branch, another restaurant and raw RLS.
- **Money.** Integer yen everywhere. Large totals are stored as `bigint`.
- **Migration.** Additive only.
  - Existing branches get a ¥0 default float.
  - New indexes support the report queries: voided items by time, online orders by scheduled time, open sessions.
  - Index creation is not `CONCURRENTLY` (see §11).

## 8. Permissions

| Action                               | Owner | Manager | Cashier | Waiter / Kitchen |
| ------------------------------------ | :---: | :-----: | :-----: | :--------------: |
| View daily report (`sales.view`)     |   ✓   |    ✓    |    ✓    |        —         |
| Confirm/correct float, close the day |   ✓   |    ✓    |    —    |        —         |
| Reopen a closed day (+ password)     |   ✓   |    —    |    —    |        —         |
| Set the default float (Settings)     |   ✓   |    —    |    —    |        —         |

Checked in the service layer. The UI only hides what the API would refuse.

## 9. API

| Method & path                                   | Purpose                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/v1/sales/daily?date=YYYY-MM-DD`       | Report + status, cash entries, every close/reopen, recent days, permissions   |
| `PUT /api/v1/business-days/:date/opening-float` | `{ amountYen, replacesId, reason? }`                                          |
| `POST /api/v1/business-days/:date/close`        | `{ countedCashYen, expectedCashYen, discrepancyReason? }` + `Idempotency-Key` |
| `POST /api/v1/business-days/:date/reopen`       | `{ closeNo, reason, password }`                                               |

Error codes:

- `business_day_closed`, `business_date_in_future`
- `opening_float_required`, `opening_float_changed`
- `unresolved_transactions` (with the list), `report_inconsistent`, `report_changed`
- `reauth_failed`, `close_changed`, `business_day_not_closed`

The routes are not entitlement-gated: a suspended restaurant can still close its days.

## 10. Verification

| Check                                                                  | Result                                                                                                          |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`                                                    | Pass, except the known upstream warning in `apps/web/src/features/customer/cart.ts` (from `ccec9ba`, untouched) |
| `pnpm lint`, `pnpm typecheck`                                          | Pass                                                                                                            |
| `pnpm test`                                                            | API **745 / 745** (43 files), marketing 13 / 13                                                                 |
| Production builds                                                      | api, worker, marketing; web and admin (isolated `.next-e2e`)                                                    |
| E2E (isolated stack: API 4300, RMS 3200, admin 3300, own DB and Redis) | **50 / 50**                                                                                                     |
| i18n                                                                   | en/ja key sets identical (1188); every literal key used by the changed screens exists                           |

The integration tests are in `apps/api/test/integration/business-day-close.test.ts` (33 tests; 3 consecutive green
runs). They cover:

- **Boundaries.** Payments around the 04:00 cutoff; a Kathmandu branch with a 05:00 cutoff.
- **Domain unit tests.** Midnight and cutoff, month and year ends, DST 23/25-hour days, and a tiling property
  (every instant lies in exactly one day).
- **Opening float.** Prefill, duplicate confirmation, correction with a reason, append-only rows.
- **Reconciliation.** Positive, negative and zero discrepancy; a reason is required; `report_changed`.
- **Unpaid work.** Dine-in and online orders block the close and are listed. Paid-then-cancelled online orders show as
  要返金.
- **Double counting.** Gross equals `SUM(payments)`; channels sum to gross; tax per rate equals the total tax.
- **Duplicates and concurrency.** Idempotent replay, concurrent closes, close vs in-flight payment in both orders.
- **Unauthorized actions.** A cashier closing, or a manager or cashier reopening, is refused at the API.
- **Isolation.** Another branch, another restaurant, RLS.
- **Reopen.** A wrong password is audited; a stale close number is refused; after a reopen and a second close, close #1
  is unchanged.
- **Closed day.** Session, payment, online order and QR join are all refused; the snapshot is immutable; the runtime
  role cannot UPDATE or DELETE.
- **Migration.** ¥0 default float, forced RLS, migration recorded.

The E2E tests are in `apps/admin/e2e/08-sales-close.spec.ts` (iPad landscape 1024×768). They cover:

- the sidebar fits with the account block visible; 管理 opens the first tab; deep links work
- a waiter has no Sales entry and is refused by the page and the API
- a cashier can view but cannot close (UI and API)
- the default float set in Settings is prefilled on the Sales screen
- an unpaid table blocks the close, with a link to its bill
- a close short by ¥100 with a reason
- a new session on the closed day is refused
- English labels
- a manager cannot reopen; the owner reopens (a wrong password is refused first)
- the manager closes again with no difference; close #1 is unchanged; the audit sequence is checked

Specs 06 and 07 were updated to reach Staff and Settings through 管理.

## 11. Limitations and decisions owed

1. **Tax presentation (Q6, B-08).** Tax per rate is summed from frozen breakdowns only. The report has no
   qualified-invoice layout and no recalculation. The tax mode is shown as 内税/外税, or as mixed if the setting
   changed during the day.
2. **"Net sales".** Net is defined here as gross − tax (税抜売上). If FORRES means "after discounts/refunds", that
   needs the refund model first. There are no discounts today.
3. **Out of scope (as instructed).** Settled-bill reversal, refunds, receipt history and reprint, cash in/out. The
   model is ready for them: `cash_movements.kind` and a report "cash" section built to take more entries.
4. **要返金 online orders** stay in collected cash and do not block the close. Returning the money is a later phase.
5. **Paid online orders not yet handed over block the close.** A later cancellation would change the day. FORRES may
   prefer a softer rule.
6. **A confirmed opening float is required to close.** ¥0 is allowed, but it must be confirmed.
7. **Closing early stops service.** Once day D is closed, new sessions, QR joins, payments and online orders that
   belong to D are refused until the owner reopens. This is intended, but staff must close only after service.
8. **Index creation is not `CONCURRENTLY`.** This is fine for current data sizes. A large production table would need
   a concurrent-index migration step.
9. **Copy.** The new Japanese strings are marked `draft` in `translation-status.json` for native review. The online
   page still says ネット注文, while the menu says オンライン注文.
10. **Denomination counts are not stored.** Only the counted total is stored.
11. **No printout of the close report.** Thermal printing is part of the printer work (Phase 3C).

## 12. Files

- **API.**
  - `modules/reporting/` (domain, application, http, `business-day-guard.ts`)
  - migration `2026120501_business_day_close`
  - schema types, permissions (`sales.view`, `business_day.close`, `business_day.reopen`), rate limiter
    `reauthPerUser`, default float in Settings
  - the guard in payments, orders, tables and online orders
- **Contracts.** Daily sales DTOs; `defaultOpeningFloatYen` in branch preferences.
- **Web.**
  - `features/staff/nav.ts` and `Sidebar.tsx`; `/admin` layout and index
  - `/sales` page and `features/sales/*`
  - Settings default float
  - error mapping (`business_day_closed` for staff, QR guests and the storefront)
  - wide `Dialog`, `logout.svg`, en/ja messages
- **E2E.** `08-sales-close.spec.ts` (new); 06 and 07 updated.

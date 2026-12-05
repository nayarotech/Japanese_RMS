# Phase 3A — Restaurant Settings

**Date:** 2026-12-02 · **Builds on:** [Phase 1](phase-1-foundation.md), [2A](phase-2a-platform-foundation.md),
[2B](phase-2b-admin-ui.md), [2C](phase-2c-staff-management.md) and the [audit](../production-readiness/README.md).
Those documents are unchanged.
**State:** implemented and verified locally. **Not committed, not deployed.**

## 1. Executive summary

Owners can now configure their restaurant in the RMS, with no SQL or FORRES help. The new **設定 (Settings)** screen
covers:

- **店舗情報 (restaurant information):** shared with the FORRES console, one source of truth.
- **拠点情報 (branch information).**
- **営業時間 (opening hours):** lunch and dinner, closed days, overnight periods, special closures and special hours.
- **税率設定 (tax settings):** a safe, approved subset (below).
- **レシート設定 (receipt settings):** applies to future receipts only.
- **その他 (other):** a QR-ordering switch that really works and stays subject to the plan.

Every change goes through authenticated APIs with permission checks at the route and service level. Each section has
its own optimistic concurrency, is scoped to the branch of the current session, and writes an audit event in the same
transaction.

**Deliberately conservative choices** ([§17](#17-forres-decisions-required)):

- **Owner-only changes.** Managers may view settings; cashiers, waiters and kitchen staff may not.
- **Restaurant-wide changes** need an owner of **every** branch.
- **Opening hours are informational.** They do not block any order.
- **Tax mode, rounding, time zone and the standard/reduced rates stay read-only** until FORRES and a tax professional
  approve changes.
- **Receipt settings change only future receipts.** Issued receipts are immutable snapshots and are proven unchanged.

| Metric                   | Phase 2C | Phase 3A                                 |
| ------------------------ | -------- | ---------------------------------------- |
| API tests                | 657      | **696** (all passing)                    |
| Browser E2E tests        | 37       | **46** (all passing, 3 consecutive runs) |
| Marketing tests          | 13       | 13                                       |
| Migrations               | 11       | 12 (`2026120401_restaurant_settings`)    |
| Production advisories    | 0        | 0                                        |
| i18n keys (web, ja = en) | 886      | 1022                                     |

## 2. Baseline test results

Before any change, `pnpm --filter @restaurant-platform/api test` passed **657 / 657 (38 files)**, matching the Phase 2C
report. The Phase 2C report's other claims (37 E2E, 13 marketing, clean production audit, staff management and branch
selection present) were confirmed by the same suites in §14.

## 3. Exact features implemented

| Section      | Owner can                                                                                                                                                       | Read-only / not offered                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 店舗情報     | Restaurant name, legal/trade name, contact person, contact email and phone                                                                                      | Plan and contract status ("FORRESが管理"); FORRES's internal notes are never sent to the restaurant |
| 拠点情報     | Branch name, address, phone (current branch)                                                                                                                    | Time zone (FORRES-managed)                                                                          |
| 営業時間     | Weekly periods (up to 6 a day, overnight allowed), closed days; special days: closed all day or special hours, with a note; "open now / today" status           | Not enforced on orders (policy not approved)                                                        |
| 税率設定     | See rates with standard/reduced/additional labels and how many menu items use each; add a rate; remove an **unused** additional rate                            | Tax-inclusive pricing, rounding, editing or removing the standard (10 %) and reduced (8 %) rates    |
| レシート設定 | Header and footer message (≤ 500 characters, line breaks kept); print restaurant name, branch address, branch phone; live preview                               | Logo on receipts, layout, legal fields (Phase 3C)                                                   |
| その他       | QR ordering on/off (enforced by QR ordering; cannot be switched on if the plan lacks it); link to the existing storefront page for logo, photos and description | Online-ordering hours and delivery stay on the Online screen (existing)                             |

**UI behaviour:**

- The screen always shows "設定中の店舗: {branch}" and explains that switching branch means signing in again.
- Managers get a view-only notice.
- Each section has its own Save button and a "保存しました。" confirmation.
- A version conflict shows "他の人が先に変更しました…" and reloads the current values.
- The browser warns before leaving with unsaved edits.
- The layout is responsive and tested at 390 px.

## 4. Database migrations

`2026120401_restaurant_settings` is forward-only and additive. Existing rows keep every value.

- **`locations`:**
  - `version`, `hours_version` and `receipt_version`: optimistic concurrency per section, so editing hours never
    conflicts with editing the receipt.
  - `receipt_show_restaurant_name`, `receipt_show_address`, `receipt_show_phone`: default `false`, so existing
    receipts' layout is unchanged.
  - `settings_updated_at`, `settings_updated_by`.
- **`location_operating_hours`:** weekly periods, using the same convention as `menu_schedules`.
  - Checks: day 0–6, start < 24:00, start ≠ end; unique per branch, day and start.
  - Composite FK `(tenant_id, location_id)` to `locations`.
- **`location_special_days`:** one row per branch and date (unique), `is_closed`, a note of 1–200 characters,
  `version` and who changed it.
- **`location_special_day_hours`:** periods of a special day; FK to the special day with `ON DELETE CASCADE`.
- **Security:** the three new tables have FORCE row-level security with the standard `tenant_isolation` policy. The
  composite keys make a row of tenant A that points at a branch of tenant B impossible (tested).

**Verified on:**

| Database                                                                      | Result                                                                  |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Fresh (test bootstrap, every run)                                             | Migration applies                                                       |
| Isolated E2E database (recreated each run)                                    | Migration applies                                                       |
| The **existing development database**, with two branches, orders and receipts | Applied once; existing branches keep their values with the new defaults |

Nothing was rewritten.

## 5. Backend API changes

New, under `/api/v1`, behind the staff session, CSRF + Origin checks and the per-session mutation rate limit:

| Method & path                                                | Permission                                | Notes                                                                                                                                      |
| ------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /settings`                                              | `settings.view`                           | Everything above, for the current branch; `permissions.canManage` / `canManageRestaurant`; no secrets, no notes                            |
| `PATCH /settings/restaurant`                                 | `settings.manage` + owner of every branch | `{version, name?, legalName?, contactName?, contactEmail?, contactPhone?}`. Uses `tenants.version`, the same counter as the FORRES console |
| `PATCH /settings/branch`                                     | `settings.manage`                         | `{version, name?, address?, phone?, qrOrderingEnabled?}`. Strict schema: a `locationId` is rejected                                        |
| `PUT /settings/hours`                                        | `settings.manage`                         | `{version, weekly[]}`. Replaces the weekly hours atomically                                                                                |
| `POST /settings/special-days` · `PUT …/:id` · `DELETE …/:id` | `settings.manage`                         | Dates from today (branch-local) to two years ahead; per-day `version`                                                                      |
| `POST /settings/tax-rates` · `DELETE …/:id`                  | `settings.manage`                         | Integer basis points 0–10 000; duplicate → 409 `tax_rate_exists`; defaults → 409 `tax_rate_protected`; used → 409 `tax_rate_in_use`        |
| `PATCH /settings/receipt`                                    | `settings.manage`                         | `{version, header?, footer?, showRestaurantName?, showAddress?, showPhone?}`                                                               |

**Concurrency.** Every mutation:

1. locks the row;
2. compares the version and returns `409 version_conflict` with `details.currentVersion` on a mismatch;
3. writes;
4. increments the version;
5. writes its audit event, all in one transaction.

Two simultaneous saves of the same version give exactly one 200, one 409 and one audit event (tested).

**Changed:** issuing a receipt now copies `restaurantName`, `address` and `phone` into the immutable snapshot **only
when** the matching display option is on. `getLocationSettings` exposes the new fields. Nothing else in ordering,
pricing or checkout changed.

Code:

- [restaurants/application/settings.ts](../../apps/api/src/modules/restaurants/application/settings.ts)
- [restaurants/http/settings-routes.ts](../../apps/api/src/modules/restaurants/http/settings-routes.ts)
- [restaurants/domain/operating-hours.ts](../../apps/api/src/modules/restaurants/domain/operating-hours.ts), which
  reuses the menu-schedule window validation rather than duplicating it.

## 6. Permission rules

| Role                     | `settings.view` | `settings.manage` |
| ------------------------ | --------------- | ----------------- |
| owner                    | ✓               | ✓                 |
| manager                  | ✓ (view only)   | —                 |
| cashier, waiter, kitchen | —               | —                 |

- **Restaurant-wide fields:** `settings.manage` **and** an active membership granting it at **every** branch of the
  restaurant. A branch-only owner can edit their branch but not the restaurant's name (403
  `restaurant_wide_permission_required`).
- **Branch fields:** always the session's branch, which is chosen at sign-in and validated against active memberships.
  No request carries a branch id. Another branch's or restaurant's special day or tax rate id returns 404.
- **Two layers:** the routes and the service functions both check permissions. Hidden buttons are convenience only;
  tests call the API directly.
- **No plan bypass:** a preference cannot enable a feature the plan does not include (403 `feature_not_entitled`).

## 7. Restaurant and branch settings

**Restaurant information has one source of truth.** These fields live on `tenants` and are edited by both FORRES
(admin console) and the owner (RMS), protected by the same `version`, so a stale save on either side is refused, never
merged silently.

- FORRES keeps sole control of: status, plan and subscription, brand, internal notes, ids.
- Contact values are personal data. The audit records **that** they changed (field names), not the values.

**Branch fields.** The restaurant owns name, address and phone. FORRES keeps the time zone, because changing it would
move menu schedules, online hours, business-day boundaries and receipt times. A FORRES-side branch editor is still
missing (Phase 2B limitation); the owner can now maintain these details.

## 8. Operating-hours behavior

- **Model:** weekly periods belong to the day they start; start-inclusive, end-exclusive. An end at or before the
  start ends the next day, so Friday 17:00–01:00 is allowed.
- **Validation** rejects overlaps across the whole week, including a Saturday-night period running into Sunday. It
  also rejects zero-length periods, more than 6 periods a day, and invalid times.
- **Special days** replace the weekly hours of that one date. A special day is either closed all day or open with ≥ 1
  periods. The previous evening's overnight period still runs into a special day (tested).
- **Evaluated in the branch's time zone**, with local wall-clock times across DST changes (tested with
  America/New_York). The UI shows "現在営業中 / 現在営業時間外" and today's hours.
- **Not enforced.** Dine-in, staff POS, QR, menu schedules and online-ordering hours are **unchanged**; a test opens a
  table and orders outside the published hours. Enforcement for any channel needs an approved policy. No switch was
  added, because a switch that does nothing would be misleading.
- **Distinct from:** menu availability (`menu_schedules`) and online-ordering hours (`online_ordering_hours`), which
  are untouched.

## 9. Tax-management behavior

- **Visible:** tax-inclusive pricing, rounding, and every rate with its kind (標準税率 / 軽減税率 / 追加の税率) and the
  number of menu items using it.
- **Allowed** (all owner-only):
  - Add a rate, in integer basis points; the UI converts "8.5" by string arithmetic, never floating point.
  - Duplicates of an existing percentage are refused.
  - Remove an additional rate that no menu item uses. The database foreign key is the final guard.
- **Not allowed** (pending approval): changing or removing the standard and reduced rates, switching tax-inclusive
  pricing, changing rounding.
- **History never changes:**
  - Order lines snapshot `tax_rate_bp`, and receipts snapshot their tax breakdown.
  - Tests add and remove rates after a sale: the receipt is unchanged, and every order line keeps 10 %.
  - POS totals after the changes still match the expected integer tax (`floor(total × 1000 / 11000)`).
- **No compliance claims:**
  - No qualified-invoice registration number, reduced-rate marker or new rounding was added.
  - The receipt keeps its "layout pending the approved specification" notice.

## 10. Receipt preference behavior

- Preferences live on the branch (`locations`), separate from issued receipts.
- At checkout the chosen fields are **copied into** the receipt snapshot. Later edits never touch issued receipts:
  tests compare an old receipt byte for byte before and after, and the browser shows it unchanged.
- **Rendering:** the receipt page shows `restaurantName`, `address` and `TEL phone` only when the snapshot has them,
  so old receipts render exactly as before.
- **Safe text:** header and footer are plain text (React escapes them). `<b>…</b>` is shown literally (tested in the
  browser). Oversized text returns 400.
- **Not included:** language preference (the current renderer uses the viewer's UI language) and logo printing.

## 11. Audit events

Written to the existing append-only restaurant audit trail in the same transaction as the change. Every event has the
acting user, tenant, branch (`location_id`), request id, IP, time, and `metadata.sessionId` and
`metadata.category`.

| Action                                                   | Metadata                                                              |
| -------------------------------------------------------- | --------------------------------------------------------------------- |
| `settings.restaurant.updated`                            | fields; before/after for name and legal name (contact values omitted) |
| `settings.branch.updated`                                | fields, before/after                                                  |
| `settings.preferences.updated`                           | `qrOrderingEnabled` before/after                                      |
| `settings.hours.updated`                                 | weekly periods before/after                                           |
| `settings.special_day.created` / `.updated` / `.deleted` | date, closed, periods, note                                           |
| `settings.tax_rate.created` / `.deleted`                 | code, rate                                                            |
| `settings.receipt.updated`                               | fields, before/after                                                  |

No passwords, tokens, cookies or CSRF values appear (asserted).

## 12. Automated security tests

New tests, all passing against real PostgreSQL (runtime role, RLS) and Redis:

- **Unit:** [`operating-hours.test.ts`](../../apps/api/src/modules/restaurants/domain/operating-hours.test.ts), 17
  tests.
  - multiple periods, closed days, overnight periods and their exclusive end
  - overlaps, including across midnight and across the week
  - special closures and special hours, and an overnight period into a closed special day
  - the branch time zone versus another zone, and a DST transition
- **Integration / security:** [`restaurant-settings.test.ts`](../../apps/api/test/security/restaurant-settings.test.ts),
  22 tests.

| Area                | Covered                                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permissions         | Owner edits; manager views but every mutation 403; cashier, waiter and kitchen 403 on read and on all six mutation types; branch-only owner refused restaurant-wide changes                                                                                                                             |
| Isolation           | Restaurant 2 sees only itself and gets 404 on restaurant 1's special days and tax rates; the same owner's A2 session cannot reach A's records; a strict schema rejects `locationId`; RLS hides other tenants' hours; composite FK rejects cross-tenant rows                                             |
| Hours               | Lunch/dinner/overnight saved; overlap 400; stale 409; concurrent saves → one winner, one audit event; special days create/duplicate/validation (past, impossible date, closed + periods, open without periods, long note)/update/stale/delete; other branch unaffected; dine-in ordering not restricted |
| Tax                 | Defaults 10 %/8 % present and protected; exact basis points (8.5 and other non-integers rejected); duplicate refused; used rate protected; unused custom removable; other branch's and restaurant's rate 404; history unchanged after rate changes; POS tax still correct                               |
| Receipts            | New receipt carries the configured fields; old receipt identical; markup stored as text; stale 409; > 500 characters 400; other branch independent                                                                                                                                                      |
| Preferences         | QR off → guests cannot order, on → can; audited; cannot enable without the plan feature                                                                                                                                                                                                                 |
| Concurrency / audit | Restaurant stale save 409 with `currentVersion`; one audit event per save; all ten action types present with session and category                                                                                                                                                                       |

## 13. Playwright browser test results

**Setup.** The isolated Phase 2B/2C stack is unchanged: API :4300 on `restaurant_platform_e2e` (recreated each run),
Redis DB 13, RMS :3200 and admin :3300, both built into `.next-e2e`. Development data was never touched.

The new spec [`07-restaurant-settings.spec.ts`](../../apps/admin/e2e/07-restaurant-settings.spec.ts) drives the real UI
in Japanese:

- FORRES's console provisions the restaurant and later adds a second branch.
- Sales for the receipt checks are created through the real API from the signed-in owner's page (table, menu item,
  order, cash checkout).

The shared RMS helpers (sign-in with branch choice, activation, staff invitation, in-page API calls) moved into
`e2e/support.ts`; spec 06 now uses them.

**Results: 46 / 46 passed on three consecutive full runs (43.9 s, 42.9 s, 42.3 s).** That is the 37 earlier scenarios
plus 9 new ones:

| Test                              | Covers (spec steps)                                                                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Restaurant and branch information | 1–6: provision, activate, sign in, open 設定 ("設定中の店舗: 本店"), edit name and legal name, phone and address, plan shown as FORRES-managed, time zone read-only                                          |
| Hours and special closure         | 7–8: Monday 11:00–14:30 + 17:00–22:00, Friday 17:00–01:00 shown as 翌日, Tuesday 定休日; an overlapping period refused with an explanation; a closure tomorrow with a note                                   |
| Tax and receipt                   | 9–10: 10 % 標準税率 and 8 % 軽減税率 shown, defaults have no remove button; header, footer and three print options with live preview                                                                         |
| Persistence                       | 11–12: after a reload every value is still there                                                                                                                                                             |
| Conflict                          | 15: two browser windows; the second saves first; the first gets "他の人が先に変更しました" and the newer value is loaded                                                                                     |
| Receipts                          | 16–17: the receipt issued before any change shows none of the new text; a new receipt shows the restaurant name, address, TEL, header and footer; `<b>` in the footer is shown as text with no `<b>` element |
| Cashier                           | 13–14: invited through スタッフ管理; no 設定 link; the page says 権限がありません; GET and three kinds of PATCH/POST return 403                                                                              |
| Second branch                     | 18: FORRES adds 二号店; the owner joins and signs in choosing it; shared restaurant name, but empty branch phone, 定休日, no special days and an empty receipt header                                        |
| Phone (390×844)                   | 19: no horizontal overflow in the header or content; the hours Save button is reachable                                                                                                                      |

**Bugs the first runs found:**

- _Real bug, fixed:_ formatting a special day's date with both `dateStyle` and `weekday` throws in the browser, which
  crashed the page right after saving a special day. It now uses explicit date parts.
- _One transient failure:_ closing a browser context after passing assertions timed out once. It was not
  reproducible (see §16).

## 14. Full regression results

All run locally against PostgreSQL 18 and Redis 8.

| Check                             | Result                                                                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline                          | API 657 / 657                                                                                                                                                                                                              |
| `pnpm test`                       | **API 696 / 696 (40 files)**, marketing 13 / 13                                                                                                                                                                            |
| New tests                         | 17 unit (hours), 22 integration/security (settings)                                                                                                                                                                        |
| Regression suites                 | Tenant and branch isolation, staff management, POS/dine-in, QR, kitchen, Floor, checkout, receipts, entitlements, menu scheduling, online ordering, WebSocket, Redis outage, platform suites: all pass, unchanged          |
| Browser E2E                       | **46 / 46**, three consecutive runs (admin, owner onboarding, permissions, responsive, staff management, settings)                                                                                                         |
| `pnpm typecheck`                  | Pass (7 packages)                                                                                                                                                                                                          |
| `pnpm lint` / `pnpm format:check` | Pass                                                                                                                                                                                                                       |
| i18n parity                       | web **1022 keys** (ja = en), admin 415                                                                                                                                                                                     |
| `pnpm build`                      | Pass: contracts, config, admin, marketing, api, web, worker. Web and admin were built with `NEXT_DIST_DIR=.next-e2e` so the running dev servers were not disturbed; `pnpm typecheck` covers the type check that mode skips |
| `pnpm audit --prod`               | **No known vulnerabilities**                                                                                                                                                                                               |
| `pnpm audit` (incl. dev)          | 1 critical + 2 moderate, dev-only (eslint → `cross-spawn`, `minimatch`), unchanged; release-age policy unchanged                                                                                                           |

No dependencies were added (`package.json` and `pnpm-lock.yaml` are untouched).

### Acceptance criteria

| #   | Criterion                                            | Status              | Evidence                                                                 |
| --- | ---------------------------------------------------- | ------------------- | ------------------------------------------------------------------------ |
| 1   | Functioning Settings screen                          | ✓                   | E2E 07                                                                   |
| 2   | Restaurant information editable with authorization   | ✓                   | API (restaurant-wide rule) + E2E                                         |
| 3   | Branch settings independently manageable             | ✓                   | API A vs A2 + E2E second branch                                          |
| 4   | Lunch/dinner and overnight hours                     | ✓                   | Unit + API + E2E                                                         |
| 5   | Special closures and exceptions                      | ✓                   | Unit + API + E2E                                                         |
| 6   | Tax readable and safely editable where approved      | ✓ (approved subset) | §9; standard/reduced/mode/rounding pending approval                      |
| 7   | Historical financial records immutable               | ✓                   | Receipt and order-line tests                                             |
| 8   | Receipt information configurable for future receipts | ✓                   | API + E2E new receipt                                                    |
| 9   | No historical receipt rewritten                      | ✓                   | API byte-equal + E2E old receipt                                         |
| 10  | Optimistic concurrency                               | ✓                   | 409 tests, concurrent test, E2E conflict UI                              |
| 11  | Tenant and branch isolation                          | ✓                   | API + DB-level tests                                                     |
| 12  | API- and service-level permissions                   | ✓                   | Direct API tests (API + E2E)                                             |
| 13  | Changes audited                                      | ✓                   | Audit test                                                               |
| 14  | Japanese UI functional, translations complete        | ✓                   | E2E in Japanese; i18n parity 1022 = 1022                                 |
| 15  | Real browser tests pass                              | ✓                   | §13                                                                      |
| 16  | Existing POS and restaurant workflows work           | ✓                   | All earlier API suites and E2E specs 01–06                               |
| 17  | Production builds pass                               | ✓                   | §14                                                                      |
| 18  | Production audit clean                               | ✓                   | §14                                                                      |
| 19  | No unapproved compliance claims or business rules    | ✓                   | Hours not enforced; tax mode/rounding/defaults locked; no invoice fields |
| 20  | Decisions and limitations documented                 | ✓                   | §15–§18                                                                  |

## 15. Remaining compliance questions (for a Japanese tax professional, via FORRES; Q6)

1. Must prices be tax-inclusive (内税) for these restaurants? May an owner switch between inclusive and exclusive?
2. Rounding: once per rate per bill, rounding down? May it differ per restaurant?
3. When the consumption-tax rate changes by law, how should existing menu items move to the new rate, and from which
   moment (order time or payment time)?
4. Is the restaurant a registered qualified-invoice issuer? If so, the T-number, the reduced-rate marker (※) and the
   per-rate breakdown wording on receipts.
5. Formal 領収書 with 宛名 / 但し書き, and the revenue-stamp threshold.
6. Should receipts print the legal name and address (in addition to or instead of the display name)?

## 16. Known limitations

- **Opening hours** are informational: not shown to guests and not enforced on any channel.
- **Time zone** is read-only. A future change needs FORRES and a plan for historical business days.
- **Standard/reduced rate values**, tax mode and rounding are read-only (§15).
- **Receipts:** no logo, layout or language options; only the five display fields.
- **Branch switching** is sign-in again; the screen says which branch is being edited.
- **No restaurant-side audit viewer** (the events are recorded).
- **Special days:** up to two years ahead. Past days are kept for 30 days in the list and are not editable as new.
- **Unsaved-changes warning** uses the browser's own prompt (leaving or reloading the page), not in-app navigation.
- **One transient E2E timeout:** one run of the new spec timed out while closing a browser context after its
  assertions had passed. A debug rerun showed no dialog and every test passed. Results in §13 are from clean runs.

## 17. FORRES decisions required

| Decision                                                                                    | Current behaviour                |
| ------------------------------------------------------------------------------------------- | -------------------------------- |
| May managers change any settings (e.g. hours, receipt messages)?                            | View only                        |
| Should opening hours restrict any channel (QR, pickup, delivery), and with what lead times? | Not enforced                     |
| Who may change the time zone, and what happens to history?                                  | FORRES only, not exposed         |
| Tax questions in §15                                                                        | Locked                           |
| Should FORRES also see and edit branch address/phone in the console?                        | Restaurant edits them in the RMS |
| Japanese copy review of the new strings                                                     | Marked `draft`                   |

## 18. Remaining production blockers

- **Infrastructure** (B-09, Q9): hosting, TLS, DNS, managed DB/Redis, secrets, backups, monitoring.
- **Daily close and settled-bill void** (B-07), which is Phase 3B.
- **Receipt and tax compliance sign-off** (B-08, Q6), which is Phase 3C.
- **Pilot hardware validation** (B-13).
- **Process:** email delivery (Q8); E2E not yet in CI.
- **Dependencies:** the dev-only advisories stay visible (unchanged).

B-06 (restaurant settings) is resolved for the approved subset; the tax-sensitive remainder waits for §15.

## 19. Recommended Phase 3B scope

1. **Business day and daily close.** Use the branch time zone and `business_day_cutoff` (now visible infrastructure)
   to close a business day, with totals by payment method and tax rate from the existing order and receipt snapshots.
2. **Cash reconciliation** at close (expected vs counted, with a reason for differences, audited).
3. **Settled-bill void / reversal** with manager or owner approval. It must create reversing records instead of
   editing the receipt, so history stays immutable.
4. **A restaurant-side audit view** for settings, staff and financial actions.
5. **Prerequisite decisions:** §15 items 1–3, because close totals depend on the tax mode and rounding.

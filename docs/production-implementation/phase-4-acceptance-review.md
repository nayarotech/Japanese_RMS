# Phase 4 POS hardware: production-readiness and acceptance review

**Date:** 2026-12-17 · **Scope:** the uncommitted Phase 4 working tree (terminals, cash drawer, receipt prints) on
top of `9ce0ec0`. **Nothing was committed, pushed, deployed or migrated outside local test databases.**
**Verdict: blocked for production; ready for a hardware pilot after the release steps below.** No device has been
physically verified.

## 1. Defects found and corrected

| #   | Severity    | Defect                                                                                                                                                                                                                                                                                                                          | Fix                                                                                                                                                                       | Test                                                                                                       |
| --- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | **Blocker** | The stashed, never-released Phase 3B.2 migration `2026120601_cash_register` was copied into the tree and registered **between released migrations**. Every database migrated by the committed code would refuse to upgrade ("corrupted migrations"; reproduced on a scratch database). It also shipped a partial refund schema. | Unregistered; the untracked copy moved out of the tree (byte-identical original still in `stash@{0}`).                                                                    | `migration-upgrade.test.ts`: released prefix/order check + real upgrade of a previous-release DB with data |
| 2   | High        | A replayed payment request (idempotency replay, reload, request from another register) could create a **new sale drawer opening long after the sale** (e.g. first call without terminal key, replay minutes later).                                                                                                             | `SALE_DRAWER_WINDOW_MS` (2 min) from `payments.created_at`; returns `drawerSkipped: "stale"`.                                                                             | stale replay; in-window replay returns the same operation                                                  |
| 3   | High        | Online orders issue no receipt, but the drawer decision assumed the receipt would carry the drawer: on SII (print-only drawer) a sale operation was queued that **could never execute**.                                                                                                                                        | `hasReceipt: false` for online-order payments: plan never prints; only drawer-only connections qualify.                                                                   | online + SII → `unsupported`, no operation                                                                 |
| 4   | High        | Online order panel never ran the maker-app tap step (missing workflow step).                                                                                                                                                                                                                                                    | `OrderDetailPanel` keeps the payment's hardware plan and runs the same `SaleHardwarePanel` (drawer only, returns to `/online`); the online page reports the app's result. | web flow test (receipt-less sale)                                                                          |
| 5   | High        | A maker-app combined print + drawer that **failed** reported the drawer `failed`, although PassPRNT `drawer=ahead` / `<pulse>` fire before printing (drawer may be open).                                                                                                                                                       | Shared `device-return.ts`: combined failure → drawer `unknown`; drawer-only failure → `failed`.                                                                           | unit tests                                                                                                 |
| 6   | Medium      | Any staff device could report results for a print made on another register; RawBT / serial / dialog prints and serial drawers could be reported `confirmed` (they never report results).                                                                                                                                        | Reports bound to the print's terminal; `cannot_confirm` unless the connection reports results; dialog prints accept no report; non-dialog prints must name their printer. | unauthorized / forged callback tests                                                                       |
| 7   | Medium      | Recovery openings were not tied to the register (register A could recover B's operation and open A's drawer) and could be repeated without limit.                                                                                                                                                                               | Same-terminal rule; original row locked; one live recovery until it fails; stale operations settled first (bug found in the new code by its own test).                    | recovery isolation + concurrency test                                                                      |
| 8   | Medium      | A failure of the post-payment hardware step returned **no plan**: the register showed nothing, staff were not told the drawer was not handled.                                                                                                                                                                                  | Returns `drawerSkipped: "error"` for the terminal.                                                                                                                        | unit test with a failing DB                                                                                |
| 9   | Medium      | Late device / printer acknowledgments after `unknown` were rejected or ignored (status less accurate than known).                                                                                                                                                                                                               | `unknown → confirmed/failed` accepted and audited (`cash_drawer.late_report`); cloud late `SetResponse` / job result recorded; never re-sends anything.                   | device and Epson late-result tests                                                                         |
| 10  | Medium      | A double tap on "reprint" made two numbered reprints.                                                                                                                                                                                                                                                                           | Server guard: a second print of the same receipt within 3 s of one in flight → `print_in_progress`.                                                                       | API concurrency test, E2E                                                                                  |
| 11  | Medium      | Registers could be configured with connections their browser cannot drive (RawBT on iPad, maker apps on a PC, Web Serial outside desktop Chrome/Edge).                                                                                                                                                                          | `platform.ts`: such printers are disabled in ハードウェア設定; a sale on such a register shows "open by hand" instead of trying.                                          | platform matrix unit tests                                                                                 |
| 12  | Medium      | Wording: "confirmed" shown as 確認済み / "ドロアが開きます" — an acknowledgment presented as proof of a physical opening.                                                                                                                                                                                                       | 機器の応答あり; every acknowledged drawer shows "check by eye"; operator guide corrected.                                                                                 | i18n check                                                                                                 |
| 13  | Low (doc)   | TSP650II drawer blocked on a false premise ("documented only for mC-Print2/3 and TSP100IV"); Star's table lists IFBD-HI01X/HI02X fw 1.1.0+. Portable-printer drawers were justified by form factor.                                                                                                                             | TSP650II drawer allowed (06 A-4 checks interface fw); portable models remain blocked as "not documented", not "no port".                                                  | TSP650II `X-Star-CashDrawer: start` test                                                                   |
| 14  | Low         | Lint failed (`apps/web/vitest.config.ts` outside the TS project); `render.ts` unformatted.                                                                                                                                                                                                                                      | tsconfig include; formatted.                                                                                                                                              | `pnpm lint`                                                                                                |

Verified as already correct (no change): transaction boundary (payment commits first; hardware in its own
transaction); one sale opening per payment (partial unique index + `ON CONFLICT`, concurrent duplicates tested);
RLS + location filters on every hardware query; drawer commands built only server-side; uncollected cloud drawer jobs
expire at 90 s and are never delivered late; sent drawer jobs are never re-offered; receipts carry
`X-Star-CashDrawer: none`, `drawer=off`, `Drawer=no`, no `<pulse>`, no `ESC p` (DB CHECK forbids a pin on non-drawer
jobs); cloud printer endpoints authenticate by per-printer token.

## 2. Architecture assessment

Sound for a pilot. Strengths: server-owned drawer commands, DB-enforced idempotency, forward-only state machine,
expiry instead of retry, hardware strictly after commit. Residual design limits: the trust boundary for device-app
results is the registered terminal + staff session (a malicious insider on that register can still mark a result;
it can never cause a command); no channel can verify a physical opening; drawer jobs rely on lazy expiry at poll /
read time (bounded by the printer's own poll, safe because expiry is checked before delivery).

## 3. Automated results (2026-12-17)

| Gate                                     | Result                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| API (vitest, real PostgreSQL + Redis)    | **832 / 832** (was 817; +15)                                                                         |
| Web unit (vitest)                        | **42 / 42** (was 22)                                                                                 |
| Browser E2E (Playwright, isolated stack) | **53 / 53**                                                                                          |
| Migration tests                          | order check + previous-release upgrade with data: pass                                               |
| Typecheck (all packages) / lint          | clean / clean                                                                                        |
| i18n                                     | web 1,695 keys, admin 418 keys: OK                                                                   |
| Builds                                   | contracts, api, worker, web, admin, marketing: OK                                                    |
| `format:check`                           | one pre-existing warning: `apps/api/assets/demo-photos/CREDITS.md` (committed in db9ddd0, untouched) |
| Physically verified devices              | **0**                                                                                                |

## 4. Remaining limitations

- No physical verification (see [hardware/06](../hardware/06-physical-acceptance-checklist.md), [08](../hardware/08-forres-pilot-acceptance-package.md)).
- TM Print Assistant URL scheme and drawer pass-through: undocumented in reachable sources.
- Citizen / Bixolon / Epson ESC/POS command references not retrieved (404/403): rows remain de facto.
- iOS Safari custom-scheme behaviour and Web Serial grant persistence across browser restarts: undocumented; covered by 06 R-4 / N-4.
- Printer- or driver-side "open drawer on print" settings can open the drawer on reprints; the app cannot prevent it (06 A-5 / R-3).
- Browser refresh during a device-app sale: the tap step is lost; the operation fails after 2 minutes (`not_executed`) and staff open by hand. No auto-resume (by design: never risk a double opening).
- Refunds: not implemented; see [hardware/09](../hardware/09-refund-drawer-integration.md).
- FORRES decisions still owed: cashier manual opening, rate limit, Japanese wording, refund flow.
- **Local developer database**: has the 3B.2 migration applied and will refuse the current migrator until reset
  (`pnpm --filter @restaurant-platform/api db:reset`, wipes local data; owner's decision).

## 5. Proposed commits (not made)

1. `feat(pos-hardware): terminals, cash drawer and receipt print records (API, contracts, migration)` —
   `packages/contracts`, `apps/api/**` (migration `2026121601_pos_hardware`, migrator, schema, hardware module and
   routes, payments / online-order hooks, protocols, permissions, rate limit, all API tests incl. migration tests).
2. `feat(pos-hardware): register hardware in the POS (checkout, online orders, receipts, settings)` —
   `apps/web/**` (hardware feature, platform guard, receipt history, i18n, vitest), `apps/admin/e2e/09-pos-hardware.spec.ts`,
   `pnpm-lock.yaml`.
3. `docs(pos-hardware): compatibility matrix, Forres pilot package, acceptance review` — `docs/hardware/**`,
   `docs/production-implementation/phase-4-*.md`.

Each commit builds on its own in that order (the web uses contracts from commit 1). Not to be committed:
`next-env.d.ts` rewrites, build outputs. `stash@{0}` stays untouched.

## 6. Deployment (requires explicit authorization for each production step)

1. Staging first, with a copy of production data: back up, run `db:migrate` (adds `2026121601_pos_hardware` only),
   deploy API, then web. Run 06 on the pilot devices against staging.
2. Production: take a backup/snapshot → run the migration (additive tables; `print_jobs` gets new columns and
   replaced CHECKs under a brief lock — small table) → deploy **API** → deploy **web**. API-first is safe: the
   current web never sends `X-Terminal-Key`, so no drawer is created until the new web is live and a device is
   registered.
3. Enable per restaurant: register terminals only in pilot restaurants; others are unaffected (no terminal = no drawer).

## 7. Rollback

The migration is forward-only and stays in place; only code is rolled back. **The previous API would serve `drawer`
jobs as if they were receipts and re-offer sent ones after 60 s**, so drawer jobs must be neutralised first:

1. Roll back **web** (no more terminal keys → no new drawer operations).
2. Wait 2 minutes (open drawer commands expire or settle).
3. Run as the database **superuser** (RLS is forced on `print_jobs`, so the migrator and app roles would update
   nothing without a tenant set):
   `UPDATE app.print_jobs SET status = 'failed', error = 'rollback', finished_at = now() WHERE kind = 'drawer' AND status IN ('queued', 'sent');`
4. Roll back **API**. Hardware tables remain unused; receipts and payments are unaffected.
5. Roll forward later by redeploying API then web (no migration needed).

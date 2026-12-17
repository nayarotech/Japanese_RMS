# 09 Refund (Phase 3B.2) and cash drawer integration

**Audience:** the engineer who revives Phase 3B.2 (cancellations 取消, cash refunds 返金, 入金 / 出金) on top of
Phase 4. **No refund code is in the working tree.** This note was written from a read-only inspection of
`stash@{0}` ("phase-3b2 cash register untracked files", 2026-12-08); the stash was not applied, changed or dropped.

## What the stash contains (9 new files; its edits to tracked files were lost before stashing)

- `migrations/2026120601_cash_register.ts`: `cash_movements` kinds `cash_in` / `cash_out` / `refund` (refund names
  its payment, one per payment), `payment_cancellations`, online `payment_status = 'refunded'`, close columns and
  denominations.
- `reporting/application/transactions.ts` (cancel / refund with password re-entry, `payments.cancel`),
  `cash-drawer.ts` (入金 / 出金, `cash_drawer.manage`), `payment-records.ts`, `reauth.ts`.
- `test/integration/cash-register.test.ts`, `apps/admin/e2e/09-cash-register.spec.ts`, `features/sales/Transactions.tsx`,
  and the phase report.

## Required before or while reviving it

1. **Rename the migration.** `2026120601_cash_register` sorts before already-released migrations. Kysely refuses to
   migrate any database that ran them ("corrupted migrations"; reproduced in this review). Give it a name after
   `2026121601_pos_hardware` (for example `2026121801_cash_register`). The migration-order test
   (`test/integration/migration-upgrade.test.ts`) fails until this is done.
2. **The developer database** has `2026120601_cash_register` applied (2026-12-04). It cannot run the current migrator
   ("previously executed migration … is missing") until it is reset with `pnpm --filter @restaurant-platform/api db:reset`,
   which wipes local data and needs the owner's go-ahead.
3. **Permissions.** Phase 4 added `cash_drawer.open` (manual opening). 3B.2 needs `cash_drawer.manage` (入金 / 出金)
   and `payments.cancel`. Keep them separate: recording a refund must not grant opening the drawer by hand, or the
   reverse.
4. **E2E file name clash.** Both phases use `apps/admin/e2e/09-…`. Renumber the 3B.2 spec (e.g. `10-cash-register.spec.ts`).

## Drawer integration points (to build with the refund, not before)

| Point                         | Rule                                                                                                                                                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When the drawer opens         | Only after the `refund` cash movement has **committed** (like `hardwareAfterPayment`), in its own transaction; a hardware failure never undoes or repeats the refund. A cancellation without cash returned (返金待ち) never opens it.                                              |
| Which drawer                  | The register that recorded the refund (`X-Terminal-Key`), only if its `refund_drawer` setting is on (exists today; default off).                                                                                                                                                   |
| Once per refund (DB-enforced) | New migration: `drawer_operations.cash_movement_id uuid` + FK `(tenant_id, cash_movement_id)`, `CHECK ((reason = 'refund') = (cash_movement_id IS NOT NULL))`, and `UNIQUE (cash_movement_id) WHERE reason = 'refund'`. Today a `refund` opening is a manual opening with no link. |
| Authorization                 | The refund itself is authorized by `payments.cancel` + password re-entry; its automatic opening then needs no `cash_drawer.open` (as a sale needs only `checkout.perform`). A manual `refund` opening keeps requiring `cash_drawer.open`.                                          |
| Freshness                     | Same as sales: no new opening for a refund movement older than `SALE_DRAWER_WINDOW_MS` (a late replay never pops the drawer).                                                                                                                                                      |
| Connection                    | A refund prints no receipt, so only `drawerOnly` connections qualify (pass `hasReceipt: false`-style logic). SII URL Print Agent cannot open for a refund.                                                                                                                         |
| 入金 / 出金                   | If they should open the drawer, add reasons `cash_in` / `cash_out` linked to their movement the same way; otherwise staff use a manual opening. FORRES decision.                                                                                                                   |
| Expected cash                 | Drawer operations are physical events only. They never change expected cash or the close; the `refund` / `cash_in` / `cash_out` movements do.                                                                                                                                      |
| Receipts                      | Reprinting a cancelled transaction's receipt must show the 取消 mark (3B.2 open item) and, like every reprint, never carries a drawer command.                                                                                                                                     |
| Deploy                        | 3B.2's close requires a `reportFingerprint`: web and API deploy together.                                                                                                                                                                                                          |

Tests to add with it: refund opens once under concurrent refunds and replays; pending refund never opens; refund on
a register with `refund_drawer` off does not open; SII register refused; stale replay; cross-tenant refund id refused.

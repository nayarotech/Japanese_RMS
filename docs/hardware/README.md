# POS hardware: receipt printers and cash drawers

**Date:** 2026-12-16, acceptance review 2026-12-17 · **State:** implemented and tested with automated tests and mock
adapters. **No printer or drawer has been physically tested yet.** Not committed, not deployed.

| Document                                                                      | For                                           |
| ----------------------------------------------------------------------------- | --------------------------------------------- |
| [01 Architecture](01-architecture.md)                                         | Engineers                                     |
| [02 Compatibility matrix](02-compatibility-matrix.md)                         | Forres, sales, engineers                      |
| [03 Installation and configuration](03-install-and-configuration.md)          | Forres staff installing a restaurant          |
| [04 操作ガイド（店舗スタッフ向け）](04-operator-guide-ja.md)                  | Restaurant owners and staff                   |
| [05 Troubleshooting](05-troubleshooting.md)                                   | Support, restaurant managers                  |
| [06 Physical acceptance checklist](06-physical-acceptance-checklist.md)       | Whoever tests real devices                    |
| [07 Adapter developer guide](07-adapter-developer-guide.md)                   | Engineers adding a printer family             |
| [08 試験導入パッケージ（Forres 向け）](08-forres-pilot-acceptance-package.md) | Forres: pilot setup, tests, registration form |
| [09 Refund and drawer integration](09-refund-drawer-integration.md)           | Engineers reviving Phase 3B.2                 |

The phase report is [production-implementation/phase-4-pos-hardware.md](../production-implementation/phase-4-pos-hardware.md);
the acceptance review is [production-implementation/phase-4-acceptance-review.md](../production-implementation/phase-4-acceptance-review.md).

## The rules this work keeps

1. **A payment never depends on hardware.** The payment commits first. The drawer and printer work happens afterwards,
   in a separate transaction, and every error there is caught. A hardware error cannot undo or repeat a payment.
2. **The drawer opens at most once per payment.** A database unique index enforces this (`drawer_operations` has one
   `sale` row per payment). Retries, double taps, duplicate events and page reloads all reuse that one row.
3. **No drawer opening is ever re-sent automatically if its result is unknown.** Staff recover it by hand. That
   recovery needs the `cash_drawer.open` permission and is audited.
4. **Nothing is reported as printed or opened without the device saying so.** Each operation shows one of these
   states: queued, processing, sent (not confirmed), confirmed, failed, unknown. "Confirmed" appears only when the
   printer or the maker's app returns a result, and it means **acknowledged**, never "the drawer physically opened":
   the screen tells staff to check by eye. Connections that never report (RawBT, Web Serial, the print dialog) can
   never become "confirmed"; the server refuses it.
5. **A drawer never opens long after a sale.** A sale's drawer is created only within 2 minutes of the payment;
   uncollected cloud commands expire after 90 seconds; device operations not executed within 2 minutes fail.
6. **A reprint never creates a payment and never opens the drawer.** It is marked 【再印刷】 with its copy number and is
   audited. A receipt print job cannot carry a drawer pulse; a database CHECK constraint enforces this.

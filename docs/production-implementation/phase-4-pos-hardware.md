# Phase 4 — POS hardware: receipt printers, cash drawers, reprints

**Date:** 2026-12-16/17 · **Builds on:** the printing work in commits `5d9c9ca`, `e8ae953` and `9ce0ec0`.
**State:** implemented and verified with automated tests only. **No physical device has been tested. Not committed,
not deployed.** Detailed documents: [docs/hardware](../hardware/README.md).

> **Superseded in part by the [acceptance review of 2026-12-17](phase-4-acceptance-review.md)**: 14 defects fixed
> (including a release-blocking migration ordering error), test counts now API 832 / web 42 / E2E 53, the TSP650II
> drawer is no longer blocked, and the online order panel now runs the drawer step. Where this report and the
> review differ, the review is current.

## 1. Summary

- **Cash drawer.** After a successful payment that has a completed cash part, the drawer opens automatically, at most
  once per payment.
  - It works through Epson Server Direct Print and Star CloudPRNT with no tap, through the maker's apps with one tap,
    and on a PC through Web Serial ESC/POS.
  - It never opens for a cashless, failed or cancelled payment.
  - Manual opening (manual, refund, test or recovery) needs the `cash_drawer.open` permission. Each opening is
    rate-limited, audited and limited to the register it was requested on.
- **Registers (POS terminals).** Each tablet or PC is registered by the owner and has its own settings: printer,
  自動印刷, 自動開放, drawer connection and pin, and refund opening.
- **Receipts.**
  - A receipt prints automatically after payment, without the dialog when the printer allows it.
  - Every print is recorded. The first print is the original; later prints are numbered reprints marked 【再印刷】.
  - A new レシート履歴 screen lists receipts and leads to reprinting.
- **Reliability.**
  - Each operation shows its real state: queued, processing, sent, confirmed, failed or unknown.
  - An undelivered drawer command expires and can never fire late. An uncertain one is never re-sent.
  - The payment never depends on any of this.
- **Docs.** Architecture, compatibility matrix, installation guide, Japanese operator guide, troubleshooting, a
  physical acceptance checklist and an adapter guide.

| Metric                      | Before | After                                                                         |
| --------------------------- | ------ | ----------------------------------------------------------------------------- |
| API tests                   | 784    | **817** (all passing; +33: drawer policy, protocols, 21 hardware integration) |
| Web unit tests              | 0      | **22** (escpos bytes, device links, receipt layout, flows with mock adapters) |
| Browser E2E                 | 50     | **53** (all passing; +3 in `09-pos-hardware.spec.ts`)                         |
| Typecheck / lint / i18n     | clean  | clean (API, web, admin, contracts; 1,684 i18n keys)                           |
| Physically verified devices | 0      | **0**                                                                         |

## 2. Files

**New**

- **API**
  - `migrations/2026121601_pos_hardware.ts`
  - `modules/printing/hardware.ts`
  - `modules/printing/drawer-policy.ts` and `drawer-policy.test.ts`
  - `modules/printing/protocols.test.ts`
  - `modules/printing/http/hardware-routes.ts`
  - `test/integration/pos-hardware.test.ts`
- **Web**
  - `features/hardware/`: escpos, serial, adapters, flows, mock, terminal, browser, DrawerControl, SaleHardwarePanel
    and their tests
  - `features/settings/HardwareSection.tsx`
  - `app/(staff)/(console)/sales/receipts/page.tsx`
  - `vitest.config.ts`
- **E2E:** `apps/admin/e2e/09-pos-hardware.spec.ts`
- **Docs:** `docs/hardware/*`

**Changed**

- **API**
  - `schema.ts`, `migrator.ts` and `app.ts` (mounting)
  - `rate-limit.ts`: `drawerOpenPerTerminal`
  - `authorization`: `cash_drawer.open`
  - `printing/index.ts`: drawer jobs, expiry, print records
  - `printing/protocols.ts`: `<pulse>`, `X-Star-CashDrawer`
  - `printing/http/routes.ts`
  - `payments/http/routes.ts` and `online-orders/http/staff-routes.ts`: `hardwareAfterPayment`
- **Contracts:** capabilities, DTOs, the Citizen, Bixolon and serial models, and `MODELS_WITHOUT_DRAWER_PORT`.
- **Web**
  - The checkout page: the hardware panel
  - The receipt page: print records, the reprint label and mark, app callbacks reported
  - The sales page: the history link
  - Settings: the hardware section and PrintersSection (new brands, serial test)
  - `receipt/device.ts`: drawer flags on PassPRNT and SII links
  - `receipt/render.ts`: the reprint mark
  - `lib/api.ts`: the `X-Terminal-Key` header
  - `StaffProvider`
  - `ja.json` and `en.json`
  - `package.json`: vitest 5.1.0, already used by the API, so no new dependency for the monorepo

## 3. Decisions to confirm (FORRES)

1. **Cashier manual opening.** Default: cashiers cannot open the drawer by hand; owners and managers can. Sales by any
   role still open it automatically.
2. **Rate limit.** 6 manual openings per register per minute.
3. **Japanese wording.** The `hardware.*` and `receipt.*` texts are drafts and need partner review.
4. **Refund opening.** The setting exists, but there is no refund flow in the code. Phase 3B.2 is only in the stash. A
   refund opening today is a manual opening with the reason 返金.

## 4. Blockers and limits (exact)

- **No device testing.** Every row in the compatibility matrix is "unverified". Before production, at least one Epson
  and one Star printer (with a drawer) must pass [06](../hardware/06-physical-acceptance-checklist.md).
- **Epson TM Print Assistant.** Its URL specification could not be retrieved (HTTP 403/404), so it is not confirmed
  that it passes `<pulse>` through.
- **Citizen, Bixolon, Epson ESC/POS.** Their command references were not read in this work. The commands (`ESC p`,
  `GS v 0`, `DLE EOT`) are the de facto ESC/POS set.
- **Star TSP650II.** The drawer is blocked in settings: Star documents `X-Star-CashDrawer` only for mC-Print2/3 and
  TSP100IV.
- **Portable printers.** Drawers are blocked on them. This is conservative, based on their portable form factor.
- **No drawer-only command on SII URL Print Agent.** A sale opens the drawer only together with the automatic receipt.
  Manual opening is refused with `drawer_needs_print`.
- **No confirmation from RawBT or Web Serial.** These reach `sent` at most.
- **The print dialog cannot open a drawer.**
- **Unsupported devices.** Drawers with their own USB interface and USB printers without a virtual COM port would need
  a desktop agent, which was deliberately not built.
- **Online order panel.** The cash endpoints open the drawer, and the response carries the plan. The online
  OrderDetailPanel does not yet run the tap step for device-app drawers; cloud drawers work without it.
- **Cashless payments do not exist yet.** The payment method CHECK allows only cash. The policy and tests already
  handle cashless and split tenders.

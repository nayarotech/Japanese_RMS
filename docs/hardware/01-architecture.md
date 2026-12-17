# 01 Architecture

## 1. The starting point (before this work)

The POS already printed receipts in three ways:

- **Cloud printers.** Epson Server Direct Print (ePOS-Print XML) and Star CloudPRNT. The printer polls
  `/api/v1/cloudprint/{epson|star}/:token`; it can sit on any LAN or Wi-Fi network with internet access.
- **The maker's app on the tablet.** These printers connect by Bluetooth or the app's own link. The supported apps
  are Star PassPRNT, Epson TM Print Assistant, SII URL Print Agent and RawBT (Android, ESC/POS).
- **The browser's print dialog.**

Receipts are drawn on a canvas into a 1-bit raster image. This is why Japanese text prints the same way on every brand,
with no code pages or printer fonts involved. The code had no cash-drawer support, no notion of a POS terminal, no
print history and no reprint marking.

## 2. Concepts

| Concept                 | Where                                              | What it is                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **POS terminal (レジ)** | `pos_terminals`                                    | One device (tablet or PC) registered by the owner. It sends `X-Terminal-Key: <id>.<secret>`; the server stores only the SHA-256 hash of the secret. Holds the per-terminal hardware settings. |
| **Drawer operation**    | `drawer_operations`                                | One request to open the drawer: its reason (sale, manual, refund, test, recovery), channel, state and audit trail.                                                                            |
| **Receipt print**       | `receipt_prints`                                   | One print of one receipt: original or reprint, copy number, channel and state.                                                                                                                |
| **Print job**           | `print_jobs` (now also `kind = 'drawer'`)          | What a cloud printer collects. A drawer job carries no image, only a pin.                                                                                                                     |
| **Capabilities**        | `connectionCapabilities()` in `packages/contracts` | What each connection can do: drawer, drawer without printing, pins, result confirmation, unattended operation.                                                                                |
| **Adapter**             | `apps/web/src/features/hardware/adapters.ts`       | The browser side of one channel: `printReceipt`, `openCashDrawer`, `testConnection`, `getDeviceStatus`, plus `capabilities` (including how the device is discovered).                         |

### Channels

| Channel      | Connections                                                | Who sends to the device                                    | Confirms?                                                            | Needs a tap?                             |
| ------------ | ---------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------- |
| `cloud`      | `epson_sdp`, `star_cloudprnt`                              | Server (the printer polls)                                 | Yes (the printer reports success or an error)                        | No                                       |
| `device_app` | `star_passprnt`, `epson_tmassistant`, `sii_agent`, `rawbt` | The maker's app, opened by URL                             | PassPRNT, TM Print Assistant and SII return a result; RawBT does not | Yes (browsers only open apps from a tap) |
| `serial`     | `escpos_serial` (Web Serial)                               | The browser, over USB virtual COM, RS-232 or Bluetooth SPP | No: reaches `sent` at most                                           | No                                       |
| `dialog`     | `browser`                                                  | The operating system print driver                          | No (the dialog has no result)                                        | Yes                                      |

## 3. A cash sale, step by step

```
Checkout (POST /sessions/:id/checkout/cash, Idempotency-Key, X-Terminal-Key)
 ├─ tx 1: payment + receipt committed           ← the only thing that decides "paid"
 └─ tx 2: hardwareAfterPayment (errors caught → hardware: undefined, payment unaffected)
     ├─ saleDrawerDecision(payment, terminal, printer capabilities)
     │    open only if: a completed cash part exists AND auto drawer on AND drawer connected
     │                  AND a printer whose connection supports the drawer (SII: only with auto print)
     ├─ INSERT drawer_operations (reason sale, payment_id) ON CONFLICT (one per payment) → reuse
     └─ cloud: INSERT print_jobs (kind drawer, pin) for the printer to collect
Response: { …payment, hardware: { terminalId, drawer | null, drawerSkipped } }

Browser (SaleHardwarePanel → runSaleHardware)
 ├─ cloud: follow the operation until confirmed / failed / unknown
 ├─ device_app / serial: POST /drawer-operations/:id/claim (succeeds only once), then execute:
 │    serial: ESC p pulse (+ receipt bytes when auto print)   → report sent / failed
 │    app: one URL with the receipt AND the drawer flag (PassPRNT drawer=ahead, SII Drawer=yes)
 │         → report sent; the app's callback then reports confirmed / failed
 └─ auto print: POST /receipts/:id/prints {auto: true}  (at most one automatic print per receipt)
```

The idempotent replay of a checkout returns the same payment and the same drawer operation. Since that operation was
already claimed or collected, nothing runs again.

### Time limits (server)

| Situation                                     | After  | Becomes                                            |
| --------------------------------------------- | ------ | -------------------------------------------------- |
| Cloud drawer job not collected by the printer | 90 s   | `failed` (`not_collected`): it can never open late |
| Cloud drawer job collected, no result         | 60 s   | `unknown` (`no_confirmation`): never re-sent       |
| Device operation never claimed                | 120 s  | `failed` (`not_executed`)                          |
| Device operation claimed, never reported      | 120 s  | `unknown` (`no_report`)                            |
| Receipt print by app, never reported          | 2 min  | `unknown` (`no_report`)                            |
| Other cloud jobs (receipts, tests)            | 10 min | as before                                          |

A Star printer never receives a drawer job a second time. The job-fetch branch that serves a job by id excludes drawer
jobs.

## 4. Reprints

`POST /receipts/:id/prints {channel, printerId?, auto?}`, under an advisory lock on the receipt:

- The **first print that did not fail is the original** (copy 0). Every later print is a **reprint** numbered 1, 2, …
  If the original failed, the next print is the original again.
- `auto: true` is allowed once per receipt (unique index); later attempts get 409 `already_auto_printed`. This is why
  reloading `?print=1` never prints twice.
- A reprint draws 【再印刷】 at the top and "再印刷 第N回 (time)" at the bottom, on every channel including the dialog.
- Audit records: `receipt.printed` (original) and `receipt.reprinted` (with the copy number).
- A cloud job for a receipt must name its print record (`receiptPrintId`). The job has to match the record: the same
  receipt, the cloud channel, the same printer, state queued and no job yet. Older clients that send no record get one
  created for them.

## 5. Security

| Control            | Implementation                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal identity  | A random secret per terminal, stored as a SHA-256 hash and compared in constant time. Re-pairing (moving to a new tablet) changes the secret. Revoking marks the terminal revoked; the row and its history are kept.                        |
| Terminal scope     | Every drawer route needs a recognized terminal of the **session's tenant and branch**. A device cannot claim or report another terminal's operation.                                                                                        |
| Permissions        | `cash_drawer.open`: owner and manager (manual, refund, test, recovery). `checkout.perform`: claiming and reporting a sale's operation. `settings.manage`: owner (terminals and their settings). `settings.view` / `receipts.view`: reading. |
| Validated commands | Strict zod bodies (unknown fields → 400). The server alone builds every printer command; the browser can only choose a pin the connection supports. There is no raw-bytes endpoint.                                                         |
| Rate limit         | `drawerOpenPerTerminal`: 6 manual openings per terminal per 60 s (Redis).                                                                                                                                                                   |
| Audit              | `pos_terminal.*`, `cash_drawer.open_requested`, `cash_drawer.open_unconfirmed`, `receipt.printed`, `receipt.reprinted`.                                                                                                                     |
| Database           | Forced RLS on the new tables. `DELETE` is revoked from the app role. CHECK constraints: a sale ↔ a payment, recovery ↔ the operation it recovers, a cloud job only on the cloud channel, a receipt job has no pulse.                        |
| Origins            | The existing CORS allow-list and session cookies; the new routes are under the authenticated staff API. The printer poll endpoints use their existing per-printer tokens.                                                                   |

## 6. Why no desktop app

Each supported connection can be driven from the browser:

- LAN and Wi-Fi printers use the maker's cloud protocol.
- Bluetooth printers use the maker's app.
- USB and serial printers use Web Serial in Chrome or Edge.

A desktop agent would add installation, updates and code signing, plus a local attack surface. It would only be
needed for:

- USB printers that expose no virtual COM port (most Epson TM models need the TM Virtual Port Driver; see
  [03](03-install-and-configuration.md));
- drawers connected straight to USB with their own driver;
- Safari on a Mac, which has no Web Serial.

All three are listed as unsupported in [02](02-compatibility-matrix.md), and no such agent was built.

## 7. Code map

| Layer     | Files                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB        | `apps/api/src/infrastructure/database/migrations/2026121601_pos_hardware.ts`, `schema.ts`                                                                                                                     |
| Rules     | `apps/api/src/modules/printing/drawer-policy.ts` (pure), `hardware.ts` (terminals, drawer, receipt prints)                                                                                                    |
| Protocols | `apps/api/src/modules/printing/protocols.ts` (`<pulse>`, `X-Star-CashDrawer`), `index.ts` (queue, expiry)                                                                                                     |
| HTTP      | `apps/api/src/modules/printing/http/hardware-routes.ts`; checkout and online-order routes call `hardwareAfterPayment`                                                                                         |
| Contracts | `packages/contracts/src/index.ts`: DTOs, `connectionCapabilities`, models (Citizen, Bixolon, serial)                                                                                                          |
| Web       | `apps/web/src/features/hardware/*` (escpos, serial, adapters, flows, mock, terminal, browser, DrawerControl, SaleHardwarePanel); `features/settings/HardwareSection.tsx`; `/receipts/[id]`; `/sales/receipts` |

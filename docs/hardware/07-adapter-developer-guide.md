# 07 Adapter developer guide

How to add a printer family or connection without weakening the guarantees in [README](README.md).

## 1. Decide the channel

| If the device is driven by…                       | Channel      | Side |
| ------------------------------------------------- | ------------ | ---- |
| Polling our server (cloud protocol)               | `cloud`      | API  |
| A maker's app opened by URL                       | `device_app` | Web  |
| Bytes from the browser (Web Serial, later WebUSB) | `serial`     | Web  |
| The OS print dialog                               | `dialog`     | Web  |

A new channel needs a contract change (`HardwareChannel`, the DB CHECK constraints, `channelOf`). Prefer an existing
channel.

## 2. Steps

1. **Read the official documentation** and note the URLs. For the drawer, find:
   - the exact command;
   - which pins it supports;
   - whether a drawer-only command exists;
   - whether a result comes back.

   If you cannot find these, mark the drawer as unverified and leave it off. Do not infer it.

2. **Contracts** (`packages/contracts/src/index.ts`):
   - Add a `PrinterConnection` value if needed.
   - Add its case in `connectionCapabilities()`. The switch is exhaustive, so TypeScript reports it if you forget.
   - Add `PRINTER_MODELS` rows.
   - Add models with no DK port to `MODELS_WITHOUT_DRAWER_PORT`.
3. **Cloud (API)**, in `apps/api/src/modules/printing/protocols.ts`:
   - Build the job body: a receipt image, or a drawer job with **no image**.
   - A receipt job must never contain a pulse. The DB CHECK `print_jobs_drawer_shape_check` enforces this.
   - Map the device's status and error codes into `finishJob(…, error)`.
   - Make sure a sent drawer job is **never served again**. See `nextJob` and its drawer exclusion.
4. **Web**:
   - Implement `PrinterAdapter` in `apps/web/src/features/hardware/adapters.ts` and return it from `adapterFor`.
   - `printReceipt` and `openCashDrawer` return a `HwResult`. Return `confirmed` **only** when the device said so;
     `sent` when the data left without a result; `failed` with a machine code otherwise.
   - Never throw for a device error.
   - Add each new error code to `TROUBLE_CODES` and to `hardware.trouble.*` in both `ja.json` and `en.json`.
5. **Mock**: extend `createMockHardware()` (`mock.ts`) so `flows.test.ts` can run your channel's success, failure and
   duplicate paths.
6. **Tests**:
   - Unit tests for the exact bytes, XML or headers.
   - Integration tests for the API rules:
     - one opening per payment;
     - no resend;
     - expiry;
     - settings refused when a capability is missing.
7. **Docs**:
   - Add a row to [02](02-compatibility-matrix.md) as "protocol-compatible, unverified", with its sources.
   - Run [06](06-physical-acceptance-checklist.md) on the device before calling it verified.

## 3. Rules adapters must keep

- **Execute only claimed operations.** Device channels call `POST /drawer-operations/:id/claim` first; it succeeds
  once. Report forward only: processing → sent / confirmed / failed / unknown, and sent → confirmed / failed / unknown.
- **No automatic retry of a drawer command whose outcome is uncertain.** A timeout after the data was sent is
  `unknown`, never "try again".
- **Reprints never carry a drawer pulse.** `printReceipt` receives `drawer` only for a claimed sale operation.
- **No raw commands from users.** The browser builds bytes only from the fixed builders in `escpos.ts`. The server
  builds cloud XML and headers itself. No endpoint accepts printer commands.
- **Payments do not wait for hardware.** Anything you add after a payment goes through `hardwareAfterPayment` (its own
  transaction, errors caught) or runs in the browser after the response.

## 4. The abstraction, mapped to the requested operations

| Requested         | Here                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `discoverDevices` | `capabilities.discovery`: `printer_polls` (cloud: the printer appears 接続中), `port_picker` (`choosePort`), `maker_app` (pairing in the app), `os_driver` |
| `getDeviceStatus` | `PrinterAdapter.getDeviceStatus()` (cloud: last poll; serial: DLE EOT status bytes)                                                                        |
| `testConnection`  | `PrinterAdapter.testConnection()` and テスト印刷                                                                                                           |
| `printReceipt`    | `flows.printReceipt()` (records the print, then `adapter.printReceipt`)                                                                                    |
| `reprintReceipt`  | `flows.printReceipt()` again: the server decides it is a reprint and numbers it                                                                            |
| `openCashDrawer`  | Sale: server `hardwareAfterPayment` + `runSaleHardware`. Manual: `POST /terminals/current/drawer/open` + `executeDrawer`                                   |
| `getCapabilities` | `printerCapabilities(model)` / `connectionCapabilities(connection)`; `adapter.capabilities`                                                                |

# 05 Troubleshooting

Every failed or unknown operation carries a machine code. The screen turns it into advice (the `hardware.trouble.*`
messages). Support can read the code under 設定 → ハードウェア設定 → 最近のキャッシュドロア操作, in the receipt's 印刷履歴, or
in the database (`drawer_operations.error`, `receipt_prints.error`).

| Code                            | Meaning                                                                                     | Fix                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `not_collected`                 | A cloud printer did not fetch the drawer job within 90 s. The job will **never** run later. | The printer is off, offline, or polling the wrong URL. Check 設定 → プリンター (接続中?), then open the drawer by hand. |
| `no_confirmation`               | The printer fetched the drawer job but did not report back within 60 s.                     | Look at the drawer. If it is closed, open it by hand (復旧). Check the network.                                         |
| `no_report`                     | The maker's app was opened but never returned to the POS.                                   | The app may not be installed or paired, or the staff member did not come back. Open the app once and print a test page. |
| `not_executed`                  | A device operation was never started (nobody tapped) within 120 s.                          | Open the drawer by hand if it is needed.                                                                                |
| `EPTR_REC_EMPTY` / `410`        | Out of paper (Epson / Star).                                                                | Replace the roll, then reprint.                                                                                         |
| `EPTR_COVER_OPEN` / `420`       | Cover open.                                                                                 | Close it, then reprint.                                                                                                 |
| `serial_unsupported`            | This browser has no Web Serial.                                                             | Use Chrome or Edge on a PC, opened over https.                                                                          |
| `serial_not_chosen`             | No port chosen yet on this PC.                                                              | ハードウェア設定 → プリンターを選ぶ.                                                                                    |
| `serial_not_found`              | The chosen port is gone (unplugged, or the driver changed).                                 | Re-plug the cable, then choose the port again.                                                                          |
| `serial_busy`                   | Another program holds the port.                                                             | Close the printer utility, the Windows driver queue or another tab.                                                     |
| `serial_timeout` / `no_reply`   | The printer did not answer the status query.                                                | Check power and the baud rate. Some USB virtual ports do not answer status queries; a test print decides.               |
| `drawer_needs_print`            | SII URL Print Agent opens the drawer only while printing.                                   | Expected for Seiko printers through the app: drawers open with the receipt (auto print on).                             |
| `render_failed`                 | The receipt could not be drawn (very old browser or out of memory).                         | Reload the page and reprint.                                                                                            |
| `terminal_not_recognized` (403) | This device is not a registered register, or it was revoked.                                | The owner registers it, or moves the register here.                                                                     |
| `rate_limited` (429)            | More than 6 manual openings in a minute on this register.                                   | Wait a minute. Repeated openings are recorded.                                                                          |
| `already_auto_printed` (409)    | The automatic print already ran for this receipt (for example, after a page reload).        | Nothing to do. Use レシート再印刷 if a copy is needed.                                                                  |

## Common situations

- **The drawer opens but the screen says 結果不明.** The printer executed the pulse, but its confirmation did not reach
  the server. Do **not** recover it. Check the network between the printer and the internet.
- **The drawer opens twice.** This should not be possible: the database allows one sale opening per payment. Collect
  the two `drawer_operations` rows and the audit log and report it as a bug. A manual opening by staff shows up as a
  separate row with its own reason.
- **Receipts print but the drawer never opens:**
  - Check that the drawer cable is in the **DK** port and not the LAN port. Both are RJ-type sockets.
  - Check the pin setting: try pin 2 first.
  - Check that the drawer is a 24 V printer-driven model.
  - On Star, check that the firmware supports `X-Star-CashDrawer` (mC-Print2/3 fw 1.2+, TSP100IV).
- **Japanese is cut off at the right edge.** The paper width set for the printer does not match the roll. Set 58 mm
  or 80 mm to match.
- **The register "forgot" it is a register.** The browser's site data was cleared. The owner uses
  登録済みの端末をこの端末に移す.

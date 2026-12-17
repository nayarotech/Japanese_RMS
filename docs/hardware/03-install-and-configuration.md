# 03 Installation and configuration

For Forres staff setting up a restaurant. Settings are made in the POS under **設定 → プリンター** (the branch's
printers) and **設定 → ハードウェア設定** (this register). Only the owner account can change them; managers can view them.

## 0. Deploying this version

1. Run the migration `2026121601_pos_hardware` (`pnpm --filter @restaurant-platform/api db:migrate`). It adds
   `pos_terminals`, `drawer_operations` and `receipt_prints`, and extends `print_jobs`. Existing printers and jobs
   are unchanged.
2. Deploy the API and the web app together. An older web client still prints: the server creates the print record for
   it. It does not open drawers.
3. Nothing changes for a restaurant until the owner registers a terminal. Without a terminal there is no drawer and no
   automatic printing after payment; checkout still offers "レシートを印刷" as before.

## 1. Choose the setup

| Restaurant has                                            | Use                                                                                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| iPad or Android tablet + LAN / Wi-Fi Epson TM-m30III etc. | **Epson Server Direct Print** (no app, prints and opens the drawer without a tap) — recommended                                                           |
| Tablet + LAN / Wi-Fi Star mC-Print3 / TSP100IV            | **Star CloudPRNT** (no app, no tap) — recommended                                                                                                         |
| Tablet + Bluetooth Star printer                           | **Star PassPRNT** app (one tap per sale)                                                                                                                  |
| Tablet + Bluetooth Epson printer                          | Epson TM Print Assistant app (one tap; the app's URL and drawer handling are **not documented** in any source we could read: drawer only after 06 passes) |
| Tablet + Seiko printer                                    | SII URL Print Agent (one tap; drawer only together with a receipt)                                                                                        |
| Android + Bluetooth ESC/POS (Citizen, Bixolon, others)    | RawBT app (one tap; no confirmation)                                                                                                                      |
| Windows PC + USB / serial printer                         | Chrome or Edge, "USB / シリアル接続" (no tap; no confirmation)                                                                                            |

The cash drawer goes into the printer's **DK port** (the RJ11/RJ12 socket labelled "DK" or "DRAWER"). It must be a
24 V printer-driven drawer. A drawer with its own USB cable is not supported.

## 2. Add the printer (設定 → プリンター)

1. Choose **メーカー → 接続方法 → 機種**, then the paper width (58 mm / 80 mm), and mark one printer as 標準
   (the branch default).
2. For cloud printers, open **設定方法** and enter the URL that is shown into the printer:
   - **Epson:** in EpsonNet Config / Web Config, open Server Direct Print and turn it on. Set the URL and an interval
     of 3–5 s.
   - **Star:** open the printer's web page, go to CloudPRNT, and set the Server URL and a 3–5 s polling interval.

   The printer shows 接続中 within a minute.

3. For app printers, install the app from the App Store or Google Play and pair the printer in the app first.
4. Press **テスト印刷**. Check that the Japanese text is sharp and fully within the paper, and that the paper is cut.

## 3. Register the register (設定 → ハードウェア設定)

On **the tablet or PC that will be the register**, signed in as the owner:

1. Enter a 端末名 (e.g. "レジ1") and press **この端末をレジとして登録**. The device keeps its secret in the browser's
   storage. Clearing site data, or using a private window, forgets it.
2. Choose its **レシートプリンター**. "店舗の標準プリンター" follows the branch default.
3. Turn **自動印刷** on or off: print the receipt automatically after each payment.
4. Set **キャッシュドロアの接続** to "レシートプリンターのドロア端子", then:
   - **ドロア端子のピン:** pin 2 for almost every drawer; pin 5 only for a second drawer.
   - **自動開放:** open the drawer after a payment with cash in it.
   - **返金時のドロア開放を許可:** lets permitted staff open the drawer for a refund from this register.

   The screen only offers what the printer can do; the server checks the same rules again.

   Printers this device's browser cannot drive (for example RawBT on an iPad, a maker app on a PC, Web Serial
   outside desktop Chrome / Edge) are shown as "この端末では使えません" and cannot be chosen.

5. **保存**, then run all three diagnostics: **テスト印刷**, **接続を確認** and **テスト開放**. The drawer must
   actually open.

Several registers in the same branch are registered one by one, each on its own device.

### A USB / serial printer on a PC

1. Use Chrome or Edge, with the POS opened over https.
2. **Epson USB models:** install the **TM Virtual Port Driver** so the printer appears as a COM port. Citizen and
   Bixolon USB models: install the maker's virtual COM driver, or set the printer's interface to USB-serial if the
   model allows it.
3. In ハードウェア設定, pick the **通信速度** that matches the printer's setting (9600 is the usual factory value on
   RS-232; USB virtual ports usually ignore it). Press **プリンターを選ぶ** and pick the port.
4. Close any other program that uses the same port, such as a printer utility or another browser tab.

### Replacing a tablet

On the new device, signed in as the owner: ハードウェア設定 → **登録済みの端末をこの端末に移す**, then pick the
register. The old device immediately stops being that register. To revoke a lost device without replacing it, use
**登録を取り消す** in the terminal list.

## 4. Permissions

| Role    | Sale drawer (automatic) | Manual / refund / test / recovery opening | Terminal settings | Reprint |
| ------- | ----------------------- | ----------------------------------------- | ----------------- | ------- |
| Owner   | ✓                       | ✓                                         | Edit              | ✓       |
| Manager | ✓                       | ✓                                         | View              | ✓       |
| Cashier | ✓                       | ✗                                         | —                 | ✓       |

Whether cashiers may open the drawer by hand is a **FORRES decision** that is still pending. The default is no.

## 5. What is recorded

Every opening and every print is stored with who did it, on which register, why, and the result. The records are
kept in `drawer_operations` and `receipt_prints`, and in the audit log: `cash_drawer.open_requested`,
`cash_drawer.open_unconfirmed`, `cash_drawer.late_report` (a device's result that arrived after the operation was marked unknown), `receipt.printed`, `receipt.reprinted` and `pos_terminal.*`. The app role cannot
delete these rows.

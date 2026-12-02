# 08 — Japanese restaurant requirements

> Localization is not compliance. Nothing here is a legal or tax guarantee. Items marked **[tax professional]** need
> written confirmation from FORRES's qualified Japanese tax professional before launch.

## Lunch / dinner menus (important market requirement)

| Requirement                               | Status                  | Evidence / notes                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate Lunch and Dinner menus           | **Implemented, tested** | `menus` + `menu_schedules` + `menu_item_assignments`; `/admin/menus`; [19-menu-scheduling.md](../architecture/19-menu-scheduling.md); `menu-scheduling.test.ts` (1,032 lines)                                                                                                                                       |
| Several windows per day; weekday-specific | Implemented, tested     | per-weekday windows                                                                                                                                                                                                                                                                                                 |
| Overnight service (e.g. 18:00–02:00)      | Implemented, tested     | `is_overnight`; window belongs to its start day                                                                                                                                                                                                                                                                     |
| Server-enforced in POS, QR, online        | Implemented, tested     | `assertItemsOrderableAt` → 422 `item_not_available_at_time`                                                                                                                                                                                                                                                         |
| Live switch at 15:00 etc.                 | Implemented, tested     | `nextChangeAt` + `menu.availability.changed` event                                                                                                                                                                                                                                                                  |
| **Different lunch and dinner prices**     | **Partial**             | One price per item. **Pilot workaround:** create the lunch version as its own item (ランチ唐揚げ定食 ¥980) on the Lunch menu and the regular item (唐揚げ定食 ¥1,200) on the Dinner menu. The workaround is safe because both items are time-gated server-side. Cost: duplicate items in menu admin and in reports. |
| Per-menu price override (proper solution) | Missing                 | P1: `menu_item_assignments.price_yen_override` resolved by the same availability resolver, snapshotted on the order line                                                                                                                                                                                            |
| Happy hour / time discounts               | Missing                 | Explicitly out of scope in doc 19; P2                                                                                                                                                                                                                                                                               |

## Meal sets and options

| Requirement                                        | Status  | Notes                                                                |
| -------------------------------------------------- | ------- | -------------------------------------------------------------------- |
| Fixed set (定食, 日替わりランチ) at a set price    | Works   | One item; description lists contents; kitchen sees one line          |
| Configurable set (choose main + drink/dessert)     | Missing | P1. Needs option groups, server-side pricing and kitchen breakdown.  |
| Options with surcharge (大盛り +¥100, トッピング)  | Missing | P1. Today: free-text note (no price change) or separate items.       |
| Free options (麺の硬さ, 辛さ, no onions)           | Works   | Per-item note (140 chars) shown on the kitchen ticket                |
| Course menus / 飲み放題 (all-you-can-drink, timed) | Missing | P2. Ask whether the pilot needs it.                                  |
| お通し (table charge) / service charge             | Missing | Ask FORRES. Can be modelled as an item added by staff for the pilot. |

## Consumption tax

| Topic                                 | Implementation                                                              | Status / question                                                    |
| ------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Standard 10% dine-in                  | per-item `tax_rate_id`                                                      | Implemented                                                          |
| Reduced 8% takeout / delivery food    | per-item `takeout_tax_rate_id`; online orders use the takeout rate          | Implemented. **[tax professional]** per-item classification          |
| Alcohol always 10%                    | demo data sets beer/highball takeout at standard                            | Data choice per item. **[tax professional]**                         |
| Counter takeaway via the POS at 8%    | **Not supported.** POS orders always use the dine-in rate.                  | Ask whether the pilot sells takeaway at the register                 |
| Tax-inclusive (内税) display, default | `prices_include_tax = true`; tax = base × r / (1 + r)                       | Implemented. **[tax professional]** confirm                          |
| Tax-exclusive (外税)                  | supported by the engine                                                     | Implemented                                                          |
| Rounding                              | once **per rate per bill**, floor (切り捨て) default; round/ceil selectable | Implemented. **[tax professional]** confirm per-bill-per-rate method |
| Delivery fee tax rate                 | standard rate (service)                                                     | **[tax professional]**                                               |
| Rate changes over time                | new rate rows; order lines snapshot `tax_rate_bp`                           | Implemented                                                          |

## Receipts (レシート / 領収書)

| Topic                                                                         | Status                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Immutable receipt snapshot with lines, tax breakdown by rate, payment, change | Implemented                                                                                                                                                               |
| Sequential receipt number per branch                                          | Implemented (`location_counters`, gap-free per transaction)                                                                                                               |
| Store name, header and footer text                                            | Implemented as data; **not editable in the product** (B-06)                                                                                                               |
| **Qualified-invoice registration number (T + 13 digits)**                     | **Missing as a structured field.** It could be typed into the header text today, but only via the DB. **[tax professional]** Is the pilot restaurant a registered issuer? |
| **Reduced-rate item marker (※ 軽減税率対象)**                                 | **Missing.** Breakdown shows rates but lines are not marked. **[tax professional]**                                                                                       |
| 領収書 (formal receipt) with 宛名 / 但し書き                                  | Missing. Ask whether staff must issue these.                                                                                                                              |
| Revenue stamp (収入印紙) threshold for large cash receipts                    | Not handled. **[tax professional]** confirm whether relevant to the pilot's price range.                                                                                  |
| Reprint / receipt history                                                     | Only by direct URL. History list is part of B-07.                                                                                                                         |
| Void receipt (取消)                                                           | Missing (B-07)                                                                                                                                                            |
| Online-order receipts                                                         | Missing (README); Milestone B                                                                                                                                             |
| Thermal layout (58/80 mm)                                                     | `window.print()` with print CSS; **untested on a printer**                                                                                                                |

## Devices and hardware

| Device                               | Status                                                                 | What FORRES must provide                                                    |
| ------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| POS tablet (iPad / Android)          | Technically possible (responsive web app); **untested**                | Model + OS + browser version                                                |
| Desktop browser (cashier)            | Technically possible; untested                                         | OS + browser                                                                |
| Kitchen display tablet               | Technically possible; untested (screen wake lock, sound, 12 h session) | Model, mounting, whether sound alerts are required                          |
| Waiter phones (Floor)                | Technically possible; untested                                         | Shared or personal phones; OS                                               |
| Customer phones (QR)                 | Technically possible; untested on real devices                         | (Use a test matrix: recent iOS Safari, Android Chrome, LINE in-app browser) |
| Receipt printer                      | **Browser printing only.** No direct printer integration.              | Exact model, connection (USB / LAN / Bluetooth / AirPrint), paper width     |
| Kitchen printer                      | **Not supported**                                                      | Whether the kitchen needs paper tickets in addition to the screen           |
| Cash drawer                          | **Not supported** (drawer kick needs printer-driven integration)       | Whether an automatic drawer is required or a manual drawer is acceptable    |
| Card / e-money / QR payment terminal | **Not supported** (cash only)                                          | Out of pilot scope unless FORRES says otherwise                             |
| QR code printing for tables          | Implemented (generated in `/admin/tables`); paper output untested      | Stand/sticker format                                                        |
| Network                              | Online-only; reconnect + reconcile implemented                         | Restaurant internet type; backup connection (mobile hotspot recommended)    |

If a specific thermal printer must print without the browser dialog, or must open a drawer, evaluate the
manufacturer's web-printing SDKs (for example, network printers that accept print jobs from a browser). That is a
separate integration (L effort) and should be decided only after FORRES names the hardware.

## Other localized operational needs

| Need                                                 | Status                                                                |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| Japanese-first UI with English toggle                | Implemented; **Japanese copy marked draft, pending FORRES review**    |
| Business day crossing midnight (営業日 cutoff 04:00) | Stored per branch; **not used yet** (needed by the daily close, B-07) |
| JST time handling on the server                      | Implemented (`shared/time/zoned.ts`)                                  |
| Full-width input normalization (phone, postal code)  | Implemented                                                           |
| Japanese phone format validation                     | Implemented                                                           |
| Holiday / special closing days                       | Missing (online hours only, weekly); P2                               |
| APPI privacy notice and retention                    | Not implemented; needs FORRES legal text and policy                   |

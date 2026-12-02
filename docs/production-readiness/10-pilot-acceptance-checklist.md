# 10 — Pilot acceptance checklist (Milestone A: dine-in)

## How to use this checklist

- Run every item on **staging first, then production**, on the **actual pilot devices**.
- Each item passes only if its condition is observed exactly. Record the result, the tester, the date, the device and
  the browser.
- Items marked **(B)** apply only if FORRES enables online pickup/delivery for the pilot.

## 1. Platform admin and onboarding

| ID   | Step                                                          | Pass condition                                                                                                   |
| ---- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| O-1  | Operator signs in without completing MFA                      | Access to any admin page is refused                                                                              |
| O-2  | Operator signs in with password + TOTP                        | Dashboard loads; audit shows the login                                                                           |
| O-3  | Support-role operator tries to suspend a restaurant           | Action is refused (403 / disabled with explanation); nothing changes                                             |
| O-4  | Create restaurant with first branch, Basic plan, owner email  | Restaurant appears in the list with status Active, plan Basic, onboarding "Invitation sent"; one-time link shown |
| O-5  | Press "Create" twice quickly (or retry after a network error) | Exactly one restaurant exists                                                                                    |
| O-6  | Owner opens the invitation link and sets a password           | Owner lands in the restaurant app; onboarding shows "Owner activated"                                            |
| O-7  | Open the same invitation link again                           | Refused with a neutral "link invalid or expired" message                                                         |
| O-8  | Open an invitation older than its expiry                      | Refused                                                                                                          |
| O-9  | Restaurant detail → Audit tab                                 | Shows creation, plan assignment and invitation with operator name and time; no tokens or passwords visible       |
| O-10 | Change plan Basic → Standard, then back                       | Effective features list updates; audit shows before/after; restaurant gains/loses the Online screen within 1 min |

## 2. Accounts and staff

| ID  | Step                                                                 | Pass condition                                                                                      |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| S-1 | Owner invites a cashier, a waiter and a kitchen user                 | Each activates via their link and lands on their role's home screen                                 |
| S-2 | Manager tries to make someone an owner                               | Refused                                                                                             |
| S-3 | Owner deactivates the waiter while the waiter's Floor screen is open | Waiter's screen signs out within 1 minute; waiter cannot sign in again                              |
| S-4 | Kitchen user opens `/checkout/...` or presses any checkout action    | Refused                                                                                             |
| S-5 | Owner issues a password-reset link for the cashier; cashier uses it  | New password works; old sessions of the cashier are signed out; link cannot be reused               |
| S-6 | 10 wrong passwords for one account                                   | Account temporarily locked; correct password also refused until the lock expires                    |
| S-7 | Operator suspends the restaurant during a test service               | Within 1 minute: staff screens signed out, login shows "account not active", QR menu refuses orders |
| S-8 | Operator reactivates                                                 | Staff can sign in; QR ordering works again; no data lost                                            |

## 3. Restaurant setup

| ID  | Step                                                                                | Pass condition                                                                           |
| --- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| C-1 | Owner sets store name, receipt header/footer, registration number (if applicable)   | Values appear on the next receipt                                                        |
| C-2 | Owner creates categories and items with photos, tax rates as agreed in the tax spec | Items visible in POS and on the QR menu with photos                                      |
| C-3 | Owner creates Lunch (e.g. 11:00–15:00) and Dinner (17:00–23:00) menus               | At 14:59 lunch items orderable; at 15:00 they are refused on POS and QR (server message) |
| C-4 | Lunch-price item vs dinner-price item (workaround or override, per FORRES decision) | Lunch price charged at lunch, dinner price at dinner; receipt shows the charged price    |
| C-5 | Mark an item sold out                                                               | Disappears/greys out on POS and QR within 1 minute; ordering it is refused               |
| C-6 | Create all pilot tables and print their QR codes                                    | Every printed QR opens the correct table name on a phone                                 |

## 4. Dine-in service

| ID   | Step                                                                                                  | Pass condition                                                               |
| ---- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| D-1  | Guest scans a free table's QR                                                                         | Table shows occupied on the table map within 5 s                             |
| D-2  | Two guests at one table order simultaneously from two phones                                          | Both orders appear on POS and kitchen; one combined bill                     |
| D-3  | Guest adds a note ("less spicy")                                                                      | Note shown on the kitchen ticket for that line only                          |
| D-4  | Waiter adds items from the POS on the same table                                                      | Appear on the same bill and the kitchen                                      |
| D-5  | Double-tap "Send" on POS (or toggle airplane mode during send and retry)                              | Exactly one order created                                                    |
| D-6  | Kitchen marks one of two items ready                                                                  | Waiter's Floor screen alerts for that item only; the other stays "preparing" |
| D-7  | Waiter marks picked up, then served                                                                   | Item disappears from other waiters' ready lists; kitchen shows served        |
| D-8  | Edit quantity before the kitchen starts; try again after it started                                   | First succeeds; second refused with a clear message                          |
| D-9  | Void an item with a reason                                                                            | Removed from bill; kitchen shows it voided; audit has the reason             |
| D-10 | Unplug the kitchen tablet's network for 2 minutes during service, place an order meanwhile, reconnect | Missed order appears within 10 s of reconnecting; no duplicates              |
| D-11 | Same as D-10 for the POS                                                                              | POS shows current state after reconnect; no duplicate orders                 |

## 5. Checkout and money

| ID   | Step                                                                              | Pass condition                                                                                                          |
| ---- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| M-1  | Check out ¥3,280 with ¥5,000 received                                             | Change ¥1,720 shown and on the receipt; table becomes free                                                              |
| M-2  | Received amount less than total                                                   | Refused                                                                                                                 |
| M-3  | A guest orders while the cashier is on the checkout screen, then cashier confirms | Refused with "bill changed"; cashier sees the new total                                                                 |
| M-4  | Two cashiers check out the same table at the same time                            | Exactly one payment and one receipt                                                                                     |
| M-5  | Previous guest's phone tries to order after checkout                              | Refused                                                                                                                 |
| M-6  | Tax on a mixed bill (10% items, and 8% items if applicable)                       | Tax per rate and total match the tax professional's worked example to the yen                                           |
| M-7  | Receipt printed on the pilot printer                                              | Fits paper width; all fields required by the approved spec present and legible; Japanese renders correctly              |
| M-8  | Reprint yesterday's receipt from receipt history                                  | Identical content to the original                                                                                       |
| M-9  | Manager voids a settled bill with a reason; cashier tries the same                | Manager: void recorded, receipt marked void, excluded from net sales. Cashier: refused                                  |
| M-10 | Daily close after a test day (≥ 10 checkouts, 1 void, 1 voided item)              | Gross, tax by rate, cash expected and void lines equal a manual tally of the receipts; counted-cash difference recorded |
| M-11 | Service past midnight (if business-day cutoff is used)                            | Orders before the cutoff count toward the previous business day                                                         |

## 6. Hardware and devices

| ID  | Step                                                             | Pass condition                                                                          |
| --- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| H-1 | POS tablet, full service (≥ 2 hours)                             | No crashes; touch targets usable; no session expiry during the service                  |
| H-2 | Kitchen tablet left on all day                                   | Stays signed in for the configured service hours; new-order sound audible (if required) |
| H-3 | Waiter phones (each model)                                       | Ready alerts arrive within 5 s                                                          |
| H-4 | Customer phones: iOS Safari, Android Chrome, LINE in-app browser | QR menu loads, orders submit, Japanese text not clipped                                 |
| H-5 | Receipt printer                                                  | M-7 passes; printing takes ≤ 2 interactions                                             |
| H-6 | Restaurant Wi-Fi drops                                           | Staff see an offline indicator; paper fallback procedure is known to staff              |

## 7. Operations and security

| ID  | Step                                                          | Pass condition                                                                       |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| X-1 | Restore the production database backup to a new instance      | Restore completes within the agreed RTO; restored data matches a known order         |
| X-2 | Stop the API process in staging                               | Alert reaches the named on-call person within 5 minutes                              |
| X-3 | Trigger a test error in API and web                           | Appears in error tracking with request id, without passwords/tokens/PII              |
| X-4 | Stop Redis in staging during a test order                     | POS ordering and checkout still work over HTTP; real-time resumes when Redis returns |
| X-5 | Deploy a new version during a test service; then roll back    | No failed requests beyond automatic retries; rollback completes                      |
| X-6 | Staff of branch B (if multi-branch) open a branch-A order URL | Not found                                                                            |
| X-7 | `pnpm audit --prod` on the release commit                     | No high/critical advisories                                                          |
| X-8 | Production config check                                       | `APP_ENV=production`; API refuses to start if `COOKIE_SECURE=false` is injected      |
| X-9 | Visible branding on every public and staff page               | FORRES-approved branding only; no developer names                                    |

## 8. Online ordering (B), only if enabled for the pilot

| ID  | Step                                                                                            | Pass condition                                                                                |
| --- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| B-1 | Pickup order in a valid slot                                                                    | Appears on the Online screen; accept → kitchen; ready → hand over + cash; status page updates |
| B-2 | Pickup slot outside hours or menu time                                                          | Refused                                                                                       |
| B-3 | Delivery with the provider disabled                                                             | Delivery option unavailable; pickup works                                                     |
| B-4 | Delivery acceptance address set ([05](05-delivery-validation.md#real-address-acceptance-tests)) | 100% in-range accepted with correct fee; 0 imprecise or out-of-range accepted                 |
| B-5 | Tampered request with `feeYen: 0`                                                               | Rejected (400)                                                                                |

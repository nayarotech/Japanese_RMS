# 19. Menu scheduling and availability (Basic package and above)

Status: **implemented**. Lunch, Dinner, All-Day and custom menus per branch, weekly schedules, and automatic,
server-enforced availability in the POS, table QR ordering, online pickup and online delivery.

Out of scope (separate future phases): time-based prices, combos/meal sets, happy hour, inventory.

## Model

```
menu_items (unchanged: ids, prices, categories, photos, tax)
   ▲ many-to-many
menu_item_assignments (menu_id, menu_item_id, display_order)
   ▼
menus (name ja/en, description, menu_type label, availability_mode, is_active, display_order, version)
   ▼
menu_schedules (day_of_week, start_time, end_time, is_overnight [generated], is_active)
```

- One item can be on several menus (green tea on Lunch, Dinner and All-Day) without duplication. Orders keep
  referencing `menu_items.id`; price/name/tax snapshots, kitchen tickets and checkout are untouched.
- `menu_type` (`lunch` / `dinner` / `all_day` / `custom`) is a **label only**. Behaviour comes from
  `availability_mode`:
  - `scheduled`: available inside its own active weekly windows;
  - `operating_hours`: available whenever the ordering channel operates (see below).
- Branch isolation: composite FKs `(tenant_id, location_id, id)` on menus, schedules and assignments make
  cross-tenant/cross-branch assignments impossible in the database; RLS (`tenant_isolation`) on all three tables.
- Menu names are unique per branch (case-insensitive, `menus_location_name_uq`).

## Schedule semantics

- Evaluated on the branch's wall clock (`locations.time_zone`, default `Asia/Tokyo`), never the client's clock.
- Start-inclusive, end-exclusive: `11:00 <= t < 15:00`. At exactly 15:00 lunch is closed.
- A window belongs to the weekday it **starts** on. `end <= start` means it ends the next day
  (Fri 18:00–02:00 covers Friday 18:00 up to Saturday 01:59:59). `24:00` ends at midnight.
- Several windows per day are allowed; windows of the same menu may not overlap (overnight and Saturday→Sunday
  wrap included). Different menus may overlap (Lunch + All-Day).

## Operating hours

The platform has exactly one configured set of hours: the **online ordering hours** (`online_ordering_hours`).
There are no dine-in opening hours in the system, and inventing them would create a second source of truth.

| Channel                            | Operating hours used by `operating_hours` menus                                |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `ONLINE_PICKUP`, `ONLINE_DELIVERY` | online ordering hours (closed = not orderable, even for All-Day)               |
| `DINE_IN_QR`, `STAFF_POS`          | none configured: follows the open dining session (unchanged dine-in behaviour) |

Restaurants that want a time-bounded "all-day" dine-in menu give it explicit windows (e.g. daily 11:00–22:00).

## Authoritative service time

| Context           | Service time                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `STAFF_POS`       | server `now`                                                                                   |
| `DINE_IN_QR`      | server `now`                                                                                   |
| `ONLINE_PICKUP`   | the chosen pickup slot; must be one of the server-generated slots (else `invalid_pickup_time`) |
| `ONLINE_DELIVERY` | server `now` (order placement)                                                                 |

Delivery is ASAP-only and its `scheduled_for` is a fixed prep-time estimate (`delivery_prep_minutes`, no travel
time). It is not reliable enough to unlock a later menu, so delivery menus are checked at placement time — the
moment the kitchen starts on it. Clients never send a service time (request bodies are strict objects).

## Resolver

`modules/menus/domain/availability.ts` (pure) + `modules/menus/scheduling/availability.ts`:

- `resolveAvailableMenus(tx, locationId, { context, serviceTime, onlineHours? })` → available menus,
  `availableUntil` / `nextAvailableAt` per menu, `nextChangeAt`, and item → available-menu map.
- `assertItemsOrderableAt(...)` is called from `getOrderableItems`, which every order submission (POS, QR,
  online) and the online quote already use. Failure: `422 item_not_available_at_time` with
  `details: { menuItemIds, serviceTime, context }` — only the offending items, so clients keep the rest of the cart.
- There is no privileged override (none existed before); owners are checked like everyone else.

Time-zone math (`localParts`, `zonedToUtc`) lives in `shared/time/zoned.ts`, shared with online ordering hours.

## API

| Method & path                                         | Who           | Purpose                                                    |
| ----------------------------------------------------- | ------------- | ---------------------------------------------------------- |
| `GET /menus`                                          | `menu.view`   | menus with schedules, ordered item ids, unassigned items   |
| `POST /menus`                                         | `menu.manage` | create (details + schedule + items, one transaction)       |
| `PUT /menus/:id` `{…, version}`                       | `menu.manage` | replace; `409 version_conflict` on a concurrent edit       |
| `DELETE /menus/:id` `{version}`                       | `menu.manage` | delete menu, schedule and assignments (items/orders kept)  |
| `GET /menus/preview?date=&time=`                      | `menu.manage` | admin preview (dine-in + online), never affects ordering   |
| `GET /menu/orderable`                                 | `menu.view`   | POS: orderable menu now + availability                     |
| `POST /menu/items` `{…, menuIds?}`                    | `menu.manage` | new item joins `menuIds`, default: active all-day menus    |
| `GET /public/tables/:token`                           | public        | now includes `availability`; `menu` = available items only |
| `GET /public/stores/:token?fulfillment=&pickupTime=`  | public        | menu for the slot / delivery now; `pickup.slotMenuIds`     |
| `POST /public/stores/:token/quote` `{…, pickupTime?}` | public        | items checked for the slot                                 |

Writes are entitlement-gated with `dine_in_pos` (menu management is part of the Basic package), audited
(`menu.created` / `menu.updated` / `menu.deleted` with before/after schedule summaries and item diffs) and emit
`menu.availability.changed`.

## Transitions and real time

- Responses carry `nextChangeAt`; clients refetch then, timed against the server's `serviceTime` (client clock
  skew does not matter), plus on page wake-up. No polling job, no background worker.
- Admin changes emit `menu.availability.changed` (outbox) → staff room (POS) and a branch-wide guest room
  (`t:…:l:…:guests`, id-only payload). Online storefront visitors have no socket: they refresh at `nextChangeAt` and
  are revalidated at quote and submission.
- Stale carts: the cart flags lines whose item is no longer in the server menu ("no longer available for this
  ordering time") with a one-tap removal; nothing is removed silently and valid lines stay.

## Migration (`2026113001_menu_scheduling`)

Additive. For every branch without a menu it creates **終日メニュー / All-Day Menu** (`all_day`,
`operating_hours`) with all of its items (inactive ones too, so re-activation behaves as before), in category order.
Result: identical behaviour after the migration — dine-in unrestricted, online limited by its existing hours.
Verified on a copy of the local development database (1 branch, 14 items, 16 orders): one menu, 14 assignments,
0 unassigned items, orders untouched, FORCE RLS restored. Forward-only.

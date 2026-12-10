/**
 * Menu items: "not available for takeout" and real deletion.
 *
 * - `menu_items.takeout_available`: false = dine-in only. The item is hidden from the online storefront and refused on
 *   takeout/delivery orders (some dishes do not travel). Existing rows: available.
 * - `menu_items.deleted_at`: set when a manager deletes a dish that past orders (or photo records) still refer to.
 *   Such a row is kept only so receipts, bills and sales keep their link; every menu screen (admin included) and
 *   every order path treats it as gone. A dish with no history is removed outright instead.
 * - `menu_categories.deleted_at`: the same for a category whose only remaining dishes are such deleted ones (their
 *   rows still point at it).
 *
 * Ownership: menus.
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
ALTER TABLE app.menu_items
  ADD COLUMN takeout_available boolean NOT NULL DEFAULT true,
  ADD COLUMN deleted_at timestamptz;
ALTER TABLE app.menu_categories ADD COLUMN deleted_at timestamptz;
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(new Error("Forward-only migration."));
}

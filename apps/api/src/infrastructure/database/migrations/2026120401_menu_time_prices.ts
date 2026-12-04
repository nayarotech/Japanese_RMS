/**
 * Time-of-day pricing (e.g. a breakfast dish ordered at lunch costs a little more):
 * - `menu_item_assignments.price_yen`: optional price of an item ON THAT MENU. NULL = the item's normal price.
 *   The price charged is resolved by the server from the menus available at the service time (lowest when several
 *   apply), so the same item can be ¥500 on the Breakfast menu and ¥600 on the Lunch menu.
 * - `menus.menu_type` gains the 'breakfast' display label (behaviour still comes from `availability_mode`).
 * Additive; existing assignments keep NULL (unchanged prices).
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
ALTER TABLE app.menu_item_assignments
  ADD COLUMN price_yen integer CHECK (price_yen BETWEEN 0 AND 10000000);
ALTER TABLE app.menus DROP CONSTRAINT menus_menu_type_check;
ALTER TABLE app.menus ADD CONSTRAINT menus_menu_type_check
  CHECK (menu_type IN ('breakfast', 'lunch', 'dinner', 'all_day', 'custom'));
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(new Error("Forward-only migration."));
}

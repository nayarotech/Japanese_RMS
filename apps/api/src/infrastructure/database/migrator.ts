import { Kysely, PostgresDialect } from "kysely";
import { type Migration, type MigrationProvider, Migrator } from "kysely/migration";
import pg from "pg";
import * as foundation from "./migrations/2026112001_foundation.js";
import * as dineIn from "./migrations/2026112002_dine_in.js";
import * as onlineOrdering from "./migrations/2026112003_online_ordering.js";
import * as menuItemImages from "./migrations/2026112401_menu_item_images.js";
import * as storefront from "./migrations/2026112701_storefront.js";
import * as floorPickup from "./migrations/2026112801_floor_pickup.js";
import * as kitchenImmediate from "./migrations/2026112901_kitchen_immediate_preparing.js";
import * as menuScheduling from "./migrations/2026113001_menu_scheduling.js";
import * as planCatalogue from "./migrations/2026120101_plan_catalogue.js";
import * as platformFoundation from "./migrations/2026120201_platform_foundation.js";
import * as platformOperations from "./migrations/2026120301_platform_operations.js";
import * as menuTimePrices from "./migrations/2026120401_menu_time_prices.js";
import * as restaurantSettings from "./migrations/2026120401_restaurant_settings.js";
import * as businessDayClose from "./migrations/2026120501_business_day_close.js";
import * as menuOptions from "./migrations/2026120801_menu_options.js";
import * as plansStaffCall from "./migrations/2026120901_plans_staff_call.js";
import * as itemTakeoutDelete from "./migrations/2026121001_menu_item_takeout_delete.js";
import * as printers from "./migrations/2026121002_printers.js";
import * as posHardware from "./migrations/2026121601_pos_hardware.js";

/** Static provider: migrations are bundled with the build (no filesystem scanning at runtime). */
export class StaticMigrationProvider implements MigrationProvider {
  getMigrations(): Promise<Record<string, Migration>> {
    return Promise.resolve({
      "2026112001_foundation": foundation,
      "2026112002_dine_in": dineIn,
      "2026112003_online_ordering": onlineOrdering,
      "2026112401_menu_item_images": menuItemImages,
      "2026112701_storefront": storefront,
      "2026112801_floor_pickup": floorPickup,
      "2026112901_kitchen_immediate_preparing": kitchenImmediate,
      "2026113001_menu_scheduling": menuScheduling,
      "2026120101_plan_catalogue": planCatalogue,
      "2026120201_platform_foundation": platformFoundation,
      "2026120301_platform_operations": platformOperations,
      "2026120401_menu_time_prices": menuTimePrices,
      "2026120401_restaurant_settings": restaurantSettings,
      "2026120501_business_day_close": businessDayClose,
      "2026120801_menu_options": menuOptions,
      "2026120901_plans_staff_call": plansStaffCall,
      "2026121001_menu_item_takeout_delete": itemTakeoutDelete,
      "2026121002_printers": printers,
      "2026121601_pos_hardware": posHardware,
    });
  }
}

export interface MigratorConnection {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
}

/** Runs pending migrations as the MIGRATOR role. Never call this from the running API or worker. */
export async function migrateToLatest(conn: MigratorConnection): Promise<string[]> {
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ ...conn, max: 1, ssl: conn.ssl ? { rejectUnauthorized: true } : false }),
    }),
  });
  try {
    const migrator = new Migrator({
      db,
      provider: new StaticMigrationProvider(),
      migrationTableSchema: "app",
    });
    const { error, results } = await migrator.migrateToLatest();
    const failed = results?.find((r) => r.status === "Error");
    if (error || failed) {
      throw new Error(
        `Migration failed${failed ? ` at ${failed.migrationName}` : ""}: ${String(error)}`,
      );
    }
    return (results ?? []).map((r) => r.migrationName);
  } finally {
    await db.destroy();
  }
}

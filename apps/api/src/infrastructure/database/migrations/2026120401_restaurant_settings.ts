/**
 * Restaurant settings (Phase 3A, audit B-06).
 *
 * 1. Optimistic concurrency per settings section of a branch: `locations.version` (branch information and operational
 *    preferences), `hours_version` (weekly operating hours) and `receipt_version` (receipt display). Separate counters,
 *    so saving the receipt footer never conflicts with someone editing the opening hours.
 * 2. Receipt DISPLAY preferences for receipts issued from now on: whether the restaurant name, branch address and branch
 *    phone are printed. Issued receipts are immutable snapshots (`receipts.body`) and are never rewritten.
 * 3. Operating hours of a branch (the restaurant's opening hours). These are NOT menu availability schedules
 *    (`menu_schedules`) and NOT online-ordering hours (`online_ordering_hours`); nothing enforces them yet (policy
 *    pending), they are shown to staff and evaluated for "open now".
 *    - `location_operating_hours`: weekly periods, same convention as menu schedules: a period belongs to the weekday
 *      it starts on, start-inclusive / end-exclusive, `end_time <= start_time` = ends the next day (overnight).
 *    - `location_special_days`: one row per branch and date: closed all day, or open with its own periods
 *      (`location_special_day_hours`), replacing the weekly hours for that date only.
 *
 * All new tables are tenant-isolated by RLS (FORCE) and branch-scoped by composite foreign keys. Existing rows keep
 * every value (defaults: version 1, nothing extra printed on receipts, no hours configured).
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
ALTER TABLE app.locations
  ADD COLUMN version                      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD COLUMN hours_version                integer NOT NULL DEFAULT 1 CHECK (hours_version >= 1),
  ADD COLUMN receipt_version              integer NOT NULL DEFAULT 1 CHECK (receipt_version >= 1),
  ADD COLUMN receipt_show_restaurant_name boolean NOT NULL DEFAULT false,
  ADD COLUMN receipt_show_address         boolean NOT NULL DEFAULT false,
  ADD COLUMN receipt_show_phone           boolean NOT NULL DEFAULT false,
  ADD COLUMN settings_updated_at          timestamptz,
  ADD COLUMN settings_updated_by          uuid REFERENCES app.users(id);

CREATE TABLE app.location_operating_hours (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL,
  location_id uuid NOT NULL,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6), -- 0 = Sunday; the day the period STARTS
  start_time  time NOT NULL CHECK (start_time < '24:00'),
  end_time    time NOT NULL,
  CHECK (end_time <> start_time),
  UNIQUE (location_id, day_of_week, start_time),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id)
);
CREATE INDEX location_operating_hours_location_idx ON app.location_operating_hours (location_id);

CREATE TABLE app.location_special_days (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL,
  location_id  uuid NOT NULL,
  service_date date NOT NULL,
  is_closed    boolean NOT NULL,
  note         text CHECK (char_length(btrim(note)) BETWEEN 1 AND 200),
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by   uuid REFERENCES app.users(id),
  updated_by   uuid REFERENCES app.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (location_id, service_date),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id)
);

CREATE TABLE app.location_special_day_hours (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      uuid NOT NULL,
  special_day_id uuid NOT NULL,
  start_time     time NOT NULL CHECK (start_time < '24:00'),
  end_time       time NOT NULL,
  CHECK (end_time <> start_time),
  UNIQUE (special_day_id, start_time),
  FOREIGN KEY (tenant_id, special_day_id) REFERENCES app.location_special_days (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['location_operating_hours', 'location_special_days', 'location_special_day_hours']
  LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON app.%I USING (tenant_id = app.current_tenant_id())
                    WITH CHECK (tenant_id = app.current_tenant_id())', t);
  END LOOP;
END $$;
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(
    new Error("Forward-only migrations: restore from backup or write a new migration."),
  );
}

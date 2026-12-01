/**
 * Menu scheduling and availability (Basic package and above): named menus (Lunch, Dinner, All-Day, custom) per
 * branch, weekly schedule windows, and the assignment of EXISTING menu items to menus.
 *
 * - `menus`: one row per named menu of a branch. `menu_type` is a display label only; `availability_mode` decides
 *   behaviour: 'scheduled' (own weekly windows) or 'operating_hours' (follows the ordering channel's hours).
 * - `menu_schedules`: weekly windows in the branch's time zone, start-inclusive / end-exclusive. A window belongs to
 *   the weekday it starts on; `end_time <= start_time` means it ends the next day (generated `is_overnight`).
 * - `menu_item_assignments`: many-to-many link to `menu_items`. One item (e.g. green tea) can sit on several menus
 *   without being duplicated: item ids, prices, categories, photos, kitchen flow and order snapshots are untouched.
 *   Branch-scoped composite foreign keys make a cross-tenant or cross-branch assignment impossible in the database.
 *
 * Existing data: every branch that has no menu yet gets ONE "終日メニュー / All-Day Menu" ('operating_hours') holding
 * all of its existing items (active or not, category order preserved). Nothing that was orderable before disappears:
 * dine-in is unrestricted as before and online orders keep their existing ordering-hours rules.
 *
 * Ownership: menus -> menus, menu_schedules, menu_item_assignments.
 */
import { type Kysely, sql } from "kysely";

/**
 * Creates the default All-Day menu (with every item of the branch) for each branch that has NO menu yet.
 * Idempotent. Runs under whatever RLS context the caller has (the migration lifts FORCE RLS; fixtures set a tenant).
 */
export const DEFAULT_MENU_BACKFILL_SQL = `
WITH created AS (
  INSERT INTO app.menus (tenant_id, location_id, name_ja, name_en, menu_type, availability_mode, display_order)
  SELECT l.tenant_id, l.id, '終日メニュー', 'All-Day Menu', 'all_day', 'operating_hours', 0
    FROM app.locations l
   WHERE NOT EXISTS (SELECT 1 FROM app.menus m WHERE m.location_id = l.id)
  RETURNING id, tenant_id, location_id
)
INSERT INTO app.menu_item_assignments (tenant_id, location_id, menu_id, menu_item_id, display_order)
SELECT i.tenant_id, i.location_id, created.id, i.id,
       (row_number() OVER (PARTITION BY i.location_id
                           ORDER BY c.sort_order, c.id, i.sort_order, i.id) - 1)::integer
  FROM created
  JOIN app.menu_items i ON i.location_id = created.location_id AND i.tenant_id = created.tenant_id
  JOIN app.menu_categories c ON c.id = i.category_id
`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
-- Branch-scoped composite key so assignments can reference (tenant, branch, item) together.
ALTER TABLE app.menu_items ADD CONSTRAINT menu_items_tenant_location_id_uq UNIQUE (tenant_id, location_id, id);

CREATE TABLE app.menus (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         uuid NOT NULL,
  location_id       uuid NOT NULL,
  name_ja           text NOT NULL CHECK (char_length(btrim(name_ja)) BETWEEN 1 AND 60),
  name_en           text CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 60),
  description_ja    text CHECK (char_length(description_ja) BETWEEN 1 AND 300),
  description_en    text CHECK (char_length(description_en) BETWEEN 1 AND 300),
  menu_type         text NOT NULL CHECK (menu_type IN ('lunch', 'dinner', 'all_day', 'custom')),
  availability_mode text NOT NULL CHECK (availability_mode IN ('operating_hours', 'scheduled')),
  is_active         boolean NOT NULL DEFAULT true,
  display_order     integer NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 10000),
  version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by        uuid REFERENCES app.users(id),
  updated_by        uuid REFERENCES app.users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id)
);
-- Two menus of one branch cannot share a (Japanese) name; names are compared case-insensitively.
CREATE UNIQUE INDEX menus_location_name_uq ON app.menus (location_id, lower(btrim(name_ja)));
CREATE INDEX menus_location_order_idx ON app.menus (location_id, display_order);

CREATE TABLE app.menu_schedules (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL,
  location_id  uuid NOT NULL,
  menu_id      uuid NOT NULL,
  day_of_week  smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6), -- 0 = Sunday; the day the window STARTS
  start_time   time NOT NULL CHECK (start_time < '24:00'),
  end_time     time NOT NULL,                                       -- '24:00' = midnight; <= start = next day
  is_overnight boolean GENERATED ALWAYS AS (end_time <= start_time) STORED,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (menu_id, day_of_week, start_time),
  FOREIGN KEY (tenant_id, location_id, menu_id)
    REFERENCES app.menus (tenant_id, location_id, id) ON DELETE CASCADE,
  CHECK (end_time <> start_time)
);
CREATE INDEX menu_schedules_location_idx ON app.menu_schedules (location_id, menu_id);

CREATE TABLE app.menu_item_assignments (
  tenant_id     uuid NOT NULL,
  location_id   uuid NOT NULL,
  menu_id       uuid NOT NULL,
  menu_item_id  uuid NOT NULL,
  display_order integer NOT NULL DEFAULT 0 CHECK (display_order BETWEEN 0 AND 100000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (menu_id, menu_item_id),
  FOREIGN KEY (tenant_id, location_id, menu_id)
    REFERENCES app.menus (tenant_id, location_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, location_id, menu_item_id)
    REFERENCES app.menu_items (tenant_id, location_id, id)
);
CREATE INDEX menu_item_assignments_item_idx ON app.menu_item_assignments (menu_item_id);
CREATE INDEX menu_item_assignments_location_idx
  ON app.menu_item_assignments (location_id, menu_id, display_order);

-- ---------------------------------------------------------------- existing data
-- FORCE RLS applies to the table owner too: lift it for this backfill only (new tables get RLS right after).
ALTER TABLE app.locations NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.menu_items NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.menu_categories NO FORCE ROW LEVEL SECURITY;
${DEFAULT_MENU_BACKFILL_SQL};
ALTER TABLE app.locations FORCE ROW LEVEL SECURITY;
ALTER TABLE app.menu_items FORCE ROW LEVEL SECURITY;
ALTER TABLE app.menu_categories FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['menus', 'menu_schedules', 'menu_item_assignments']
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

/**
 * Time-limited plans (食べ放題 / 飲み放題 / コース) and the table "call staff" button.
 *
 * - `menu_plans`: per branch. A price PER PERSON (tax-inclusive integer yen, taxed at `tax_rate_id`), a time limit
 *   (`duration_minutes`) and when the last-order warning starts (`last_order_minutes` before the end).
 * - `menu_plan_items`: the menu items included in a plan. While a plan runs on a table, guests see only these, at ¥0.
 * - `table_session_plans`: a plan running on a dining session. Name, price, persons and tax rate are SNAPSHOTS taken
 *   when staff start it; `ends_at` / `last_order_at` are fixed then (staff may extend). At most one active plan per
 *   session. Status: active (running or time over) | finished (replaced by a later plan) | cancelled.
 * - `order_items.line_kind`: 'item' (a dish, as before) or 'plan' (the plan charge: price per person x persons, no
 *   menu item, no kitchen ticket). Bills, receipts and daily reports sum order lines, so the plan charge needs no
 *   special handling anywhere. `order_items.session_plan_id` marks the charge line and the ¥0 dishes ordered under the
 *   plan. Existing rows: line_kind 'item', no plan.
 * - `table_sessions.staff_called_at`: set when a guest taps 呼び出し, cleared when staff acknowledge.
 *
 * Ownership: menus -> menu_plans, menu_plan_items; orders -> table_session_plans and the order_items columns;
 * tables -> table_sessions.staff_called_at.
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
CREATE TABLE app.menu_plans (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL,
  location_id          uuid NOT NULL,
  name_ja              text NOT NULL CHECK (char_length(btrim(name_ja)) BETWEEN 1 AND 60),
  name_en              text CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 60),
  description_ja       text CHECK (char_length(description_ja) BETWEEN 1 AND 300),
  description_en       text CHECK (char_length(description_en) BETWEEN 1 AND 300),
  price_per_person_yen integer NOT NULL CHECK (price_per_person_yen BETWEEN 0 AND 10000000),
  tax_rate_id          uuid NOT NULL,
  duration_minutes     integer NOT NULL CHECK (duration_minutes BETWEEN 10 AND 1440),
  last_order_minutes   integer NOT NULL DEFAULT 30 CHECK (last_order_minutes BETWEEN 0 AND 720),
  is_active            boolean NOT NULL DEFAULT true,
  sort_order           integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
  version              integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, tax_rate_id) REFERENCES app.tax_rates (tenant_id, id),
  CHECK (last_order_minutes < duration_minutes)
);
CREATE INDEX menu_plans_location_idx ON app.menu_plans (location_id, sort_order);

CREATE TABLE app.menu_plan_items (
  tenant_id    uuid NOT NULL,
  location_id  uuid NOT NULL,
  plan_id      uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  PRIMARY KEY (plan_id, menu_item_id),
  FOREIGN KEY (tenant_id, location_id, plan_id)
    REFERENCES app.menu_plans (tenant_id, location_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, location_id, menu_item_id)
    REFERENCES app.menu_items (tenant_id, location_id, id) ON DELETE CASCADE
);
CREATE INDEX menu_plan_items_item_idx ON app.menu_plan_items (menu_item_id);

CREATE TABLE app.table_session_plans (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            uuid NOT NULL,
  location_id          uuid NOT NULL,
  table_session_id     uuid NOT NULL,
  plan_id              uuid NOT NULL,
  name_ja              text NOT NULL,
  name_en              text,
  price_per_person_yen integer NOT NULL CHECK (price_per_person_yen >= 0),
  persons              integer NOT NULL CHECK (persons BETWEEN 1 AND 99),
  tax_rate_bp          integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  started_at           timestamptz NOT NULL,
  last_order_at        timestamptz NOT NULL,
  ends_at              timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished', 'cancelled')),
  started_by           uuid NOT NULL REFERENCES app.users(id),
  cancelled_at         timestamptz,
  cancelled_by         uuid REFERENCES app.users(id),
  version              integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, table_session_id) REFERENCES app.table_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id, plan_id) REFERENCES app.menu_plans (tenant_id, location_id, id),
  CHECK (started_at <= last_order_at AND last_order_at <= ends_at),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX table_session_plans_one_active_uq
  ON app.table_session_plans (table_session_id) WHERE status = 'active';
CREATE INDEX table_session_plans_session_idx ON app.table_session_plans (table_session_id, created_at);

ALTER TABLE app.order_items
  ALTER COLUMN menu_item_id DROP NOT NULL,
  ADD COLUMN line_kind text NOT NULL DEFAULT 'item' CHECK (line_kind IN ('item', 'plan')),
  ADD COLUMN session_plan_id uuid,
  ADD CONSTRAINT order_items_session_plan_fk
    FOREIGN KEY (tenant_id, session_plan_id) REFERENCES app.table_session_plans (tenant_id, id),
  ADD CONSTRAINT order_items_line_kind_ck
    CHECK ((line_kind = 'item') = (menu_item_id IS NOT NULL)
       AND (line_kind = 'item' OR session_plan_id IS NOT NULL));

ALTER TABLE app.table_sessions ADD COLUMN staff_called_at timestamptz;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['menu_plans', 'menu_plan_items', 'table_session_plans']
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
  return Promise.reject(new Error("Forward-only migration."));
}

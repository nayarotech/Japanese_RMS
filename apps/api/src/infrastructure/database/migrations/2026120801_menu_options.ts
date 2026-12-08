/**
 * Menu options (Japanese restaurant menus: rice size 並/大盛り/特盛, noodle firmness, toppings ...), item tags and
 * allergens, and the option snapshot on order lines.
 *
 * - `menu_option_groups`: REUSABLE groups per branch. `min_select`/`max_select` are the selection rule; a group is
 *   "required" exactly when `min_select >= 1`, and "single choice" (radio) exactly when `max_select = 1`. Nothing else
 *   encodes either, so the two can never disagree.
 * - `menu_options`: the choices of a group, each with an integer-yen `price_delta_yen` (may be negative, e.g. ご飯少なめ
 *   -¥50; the server rejects an order line whose resulting unit price would be below zero) and its own sold-out flag.
 * - `menu_item_option_groups`: many-to-many, ordered. The same group (e.g. "ご飯の量") is attached to many items.
 *   Branch-scoped composite foreign keys make a cross-branch attachment impossible in the database.
 * - `menu_items.tags` / `menu_items.allergens`: fixed vocabularies (allergens: the 8 mandatory 特定原材料 and the 20
 *   recommended 特定原材料に準ずるもの of the Japanese Food Labeling Standard). Display only.
 * - `order_items.base_price_yen` + `order_items.options`: the item price and the chosen options (names in every
 *   language, price delta) AT ORDER TIME. `unit_price_yen` stays the full per-unit price (base + deltas), so bills,
 *   tax and reports are unchanged. Later menu edits never alter past orders. Existing rows: base = unit, no options.
 * - `kitchen_ticket_items.options`: option names for the kitchen screen (snapshot, no prices).
 *
 * Ownership: menus -> menu_option_groups, menu_options, menu_item_option_groups; orders -> order_items columns;
 * kitchen -> kitchen_ticket_items column.
 */
import { type Kysely, sql } from "kysely";

export const MENU_ITEM_TAG_CODES = ["recommended", "popular", "new", "spicy"] as const;
export const ALLERGEN_CODES = [
  // 特定原材料 (mandatory)
  "shrimp",
  "crab",
  "walnut",
  "wheat",
  "buckwheat",
  "egg",
  "milk",
  "peanut",
  // 特定原材料に準ずるもの (recommended)
  "almond",
  "abalone",
  "squid",
  "salmon_roe",
  "orange",
  "cashew",
  "kiwi",
  "beef",
  "sesame",
  "salmon",
  "mackerel",
  "soybean",
  "chicken",
  "banana",
  "pork",
  "matsutake",
  "peach",
  "yam",
  "apple",
  "gelatin",
] as const;

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
CREATE TABLE app.menu_option_groups (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   uuid NOT NULL,
  location_id uuid NOT NULL,
  name_ja     text NOT NULL CHECK (char_length(btrim(name_ja)) BETWEEN 1 AND 60),
  name_en     text CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 60),
  min_select  integer NOT NULL DEFAULT 0 CHECK (min_select BETWEEN 0 AND 20),
  max_select  integer NOT NULL DEFAULT 1 CHECK (max_select BETWEEN 1 AND 20),
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
  version     integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, location_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  CHECK (max_select >= min_select)
);
CREATE INDEX menu_option_groups_location_idx ON app.menu_option_groups (location_id, sort_order);

CREATE TABLE app.menu_options (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL,
  location_id     uuid NOT NULL,
  group_id        uuid NOT NULL,
  name_ja         text NOT NULL CHECK (char_length(btrim(name_ja)) BETWEEN 1 AND 60),
  name_en         text CHECK (char_length(btrim(name_en)) BETWEEN 1 AND 60),
  price_delta_yen integer NOT NULL DEFAULT 0 CHECK (price_delta_yen BETWEEN -1000000 AND 1000000),
  is_default      boolean NOT NULL DEFAULT false,
  is_available    boolean NOT NULL DEFAULT true,
  sort_order      integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id, group_id)
    REFERENCES app.menu_option_groups (tenant_id, location_id, id) ON DELETE CASCADE
);
CREATE INDEX menu_options_group_idx ON app.menu_options (group_id, sort_order);

CREATE TABLE app.menu_item_option_groups (
  tenant_id    uuid NOT NULL,
  location_id  uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  group_id     uuid NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 1000),
  PRIMARY KEY (menu_item_id, group_id),
  FOREIGN KEY (tenant_id, location_id, menu_item_id)
    REFERENCES app.menu_items (tenant_id, location_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, location_id, group_id)
    REFERENCES app.menu_option_groups (tenant_id, location_id, id) ON DELETE CASCADE
);
CREATE INDEX menu_item_option_groups_group_idx ON app.menu_item_option_groups (group_id);

ALTER TABLE app.menu_items
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}'
    CHECK (tags <@ ARRAY[${sqlList(MENU_ITEM_TAG_CODES)}]::text[]),
  ADD COLUMN allergens text[] NOT NULL DEFAULT '{}'
    CHECK (allergens <@ ARRAY[${sqlList(ALLERGEN_CODES)}]::text[]);

ALTER TABLE app.order_items
  ADD COLUMN base_price_yen integer CHECK (base_price_yen BETWEEN 0 AND 10000000),
  ADD COLUMN options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array');
ALTER TABLE app.order_items NO FORCE ROW LEVEL SECURITY;
UPDATE app.order_items SET base_price_yen = unit_price_yen WHERE base_price_yen IS NULL;
ALTER TABLE app.order_items FORCE ROW LEVEL SECURITY;

ALTER TABLE app.kitchen_ticket_items
  ADD COLUMN options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['menu_option_groups', 'menu_options', 'menu_item_option_groups']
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

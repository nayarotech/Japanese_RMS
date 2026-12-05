/**
 * Business-day close (Phase 3B.1, audit B-07): opening cash, the daily sales report and the closing record.
 *
 * A business day of a branch is the window [business_date + cutoff, business_date + 1 day + cutoff) in the branch's
 * time zone (`locations.time_zone`, `locations.business_day_cutoff`, both existing): a sale at 01:30 with a 04:00 cutoff
 * belongs to the previous date.
 *
 * 1. `locations.default_opening_float_yen`: the change fund a branch normally starts the day with (prefill only).
 * 2. `business_days`: one row per branch and business date, created on first use. Its row lock serializes the close
 *    with every write that would change that day's figures (payments, item voids, new sessions, online orders):
 *    writers hold FOR SHARE, the close takes FOR UPDATE. `status` = open | closed.
 * 3. `cash_movements`: append-only cash entries of a business day. Phase 3B.1 records only the opening float; a
 *    correction is a NEW row that supersedes the previous one (with a reason), so nothing is ever overwritten. Later
 *    phases add kinds (cash in / cash out / refund) without changing the model.
 * 4. `business_day_closes`: immutable closing records. Closing again after a reopen adds close_no 2, 3, ... and keeps
 *    every earlier record. `report` is the full server-computed snapshot shown for a closed day.
 * 5. `business_day_reopens`: immutable record of each reopen (owner, reason), one per close at most.
 *
 * Additive only: existing rows keep every value; existing branches get a 0-yen default float until the owner sets it.
 */
import { type Kysely, sql } from "kysely";
import { roleNames } from "./roles.js";

export async function up(db: Kysely<unknown>): Promise<void> {
  const { app } = roleNames();
  await sql
    .raw(
      `
ALTER TABLE app.locations
  ADD COLUMN default_opening_float_yen integer NOT NULL DEFAULT 0
    CHECK (default_opening_float_yen BETWEEN 0 AND 10000000);

CREATE TABLE app.business_days (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  location_id   uuid NOT NULL,
  business_date date NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  close_count   integer NOT NULL DEFAULT 0 CHECK (close_count >= 0),
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'open' OR close_count >= 1),
  UNIQUE (location_id, business_date),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id)
);

CREATE TABLE app.cash_movements (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL,
  location_id     uuid NOT NULL,
  business_day_id uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('opening_float')),
  amount_yen      integer NOT NULL CHECK (amount_yen BETWEEN 0 AND 10000000),
  -- A correction names the entry it replaces; each entry can be replaced once (a linear history).
  supersedes_id   uuid UNIQUE REFERENCES app.cash_movements (id),
  reason          text CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  recorded_by     uuid NOT NULL REFERENCES app.users (id),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (supersedes_id IS NULL OR reason IS NOT NULL),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, business_day_id) REFERENCES app.business_days (tenant_id, id)
);
CREATE INDEX cash_movements_day_idx ON app.cash_movements (business_day_id);

CREATE TABLE app.business_day_closes (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL,
  location_id        uuid NOT NULL,
  business_day_id    uuid NOT NULL,
  business_date      date NOT NULL,
  close_no           integer NOT NULL CHECK (close_no >= 1),
  window_start       timestamptz NOT NULL,
  window_end         timestamptz NOT NULL CHECK (window_end > window_start),
  gross_sales_yen    bigint NOT NULL CHECK (gross_sales_yen >= 0),
  tax_total_yen      bigint NOT NULL CHECK (tax_total_yen >= 0),
  transaction_count  integer NOT NULL CHECK (transaction_count >= 0),
  opening_float_yen  integer NOT NULL CHECK (opening_float_yen >= 0),
  cash_sales_yen     bigint NOT NULL CHECK (cash_sales_yen >= 0),
  expected_cash_yen  bigint NOT NULL,
  counted_cash_yen   bigint NOT NULL CHECK (counted_cash_yen BETWEEN 0 AND 1000000000),
  discrepancy_yen    bigint NOT NULL,
  discrepancy_reason text CHECK (char_length(btrim(discrepancy_reason)) BETWEEN 1 AND 500),
  report             jsonb NOT NULL,
  closed_by          uuid NOT NULL REFERENCES app.users (id),
  closed_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (discrepancy_yen = counted_cash_yen - expected_cash_yen),
  CHECK (discrepancy_yen = 0 OR discrepancy_reason IS NOT NULL),
  UNIQUE (business_day_id, close_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, business_day_id) REFERENCES app.business_days (tenant_id, id)
);
CREATE INDEX business_day_closes_location_date_idx ON app.business_day_closes (location_id, business_date DESC);

CREATE TABLE app.business_day_reopens (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       uuid NOT NULL,
  location_id     uuid NOT NULL,
  business_day_id uuid NOT NULL,
  close_id        uuid NOT NULL UNIQUE,
  reason          text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  reopened_by     uuid NOT NULL REFERENCES app.users (id),
  reopened_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, business_day_id) REFERENCES app.business_days (tenant_id, id),
  FOREIGN KEY (tenant_id, close_id) REFERENCES app.business_day_closes (tenant_id, id)
);

-- Report queries by business-day window (payments already have payments_location_time_idx).
CREATE INDEX order_items_voided_location_time_idx ON app.order_items (location_id, voided_at)
  WHERE status = 'voided';
CREATE INDEX online_orders_location_scheduled_idx ON app.online_orders (location_id, scheduled_for);
CREATE INDEX table_sessions_location_opened_idx ON app.table_sessions (location_id, opened_at)
  WHERE status <> 'closed';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['business_days', 'cash_movements', 'business_day_closes', 'business_day_reopens']
  LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON app.%I USING (tenant_id = app.current_tenant_id())
                    WITH CHECK (tenant_id = app.current_tenant_id())', t);
  END LOOP;
END $$;

-- History is append-only for the runtime role: closes, reopens and cash entries are never edited or removed.
REVOKE UPDATE, DELETE ON app.cash_movements, app.business_day_closes, app.business_day_reopens FROM ${app};
REVOKE DELETE ON app.business_days FROM ${app};
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(
    new Error("Forward-only migrations: restore from backup or write a new migration."),
  );
}

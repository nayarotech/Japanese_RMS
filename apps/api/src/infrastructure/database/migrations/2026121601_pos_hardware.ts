/**
 * POS hardware: registered terminals, cash drawer operations and receipt print records.
 *
 * - `pos_terminals`: a device (tablet / PC) registered as a register of one branch. It proves itself with a secret
 *   kept on the device (only its SHA-256 is stored). Each terminal has its own receipt printer and drawer settings,
 *   so registers of the same branch never share or cross their hardware.
 * - `drawer_operations`: every request to open a cash drawer, with its reason and outcome. A sale opens the drawer at
 *   most ONCE per payment (partial unique index), whatever the retries, double taps or reloads. Cloud printers carry
 *   the command as a `drawer` print job (no image); other channels are executed by the terminal and reported back.
 * - `receipt_prints`: every print of an issued receipt (the receipt itself stays immutable). The first one that did
 *   not fail is the original; later ones are reprints, numbered, and printed with a reprint mark. At most one
 *   automatic print per receipt.
 * - `print_jobs` gains `drawer` jobs (no raster, a DK pin instead), the `unknown` state (handed over, never
 *   confirmed) and a link to the receipt print it carries.
 *
 * Ownership: printing (hardware).
 */
import { type Kysely, sql } from "kysely";
import { roleNames } from "./roles.js";

export async function up(db: Kysely<unknown>): Promise<void> {
  const { app } = roleNames();
  await sql
    .raw(
      `
CREATE TABLE app.pos_terminals (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          uuid NOT NULL,
  location_id        uuid NOT NULL,
  name               text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  secret_hash        bytea NOT NULL CHECK (octet_length(secret_hash) = 32),
  receipt_printer_id uuid,
  auto_print         boolean NOT NULL DEFAULT true,
  auto_drawer        boolean NOT NULL DEFAULT true,
  drawer_connection  text NOT NULL DEFAULT 'printer' CHECK (drawer_connection IN ('none', 'printer')),
  drawer_pin         text NOT NULL DEFAULT 'pin2' CHECK (drawer_pin IN ('pin2', 'pin5')),
  refund_drawer      boolean NOT NULL DEFAULT false,
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_seen_at       timestamptz,
  revoked_at         timestamptz,
  created_by         uuid REFERENCES app.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_printer_id) REFERENCES app.printers (tenant_id, id)
    ON DELETE SET NULL (receipt_printer_id)
);
CREATE INDEX pos_terminals_location_idx ON app.pos_terminals (location_id) WHERE revoked_at IS NULL;

ALTER TABLE app.print_jobs DROP CONSTRAINT print_jobs_kind_check;
ALTER TABLE app.print_jobs DROP CONSTRAINT print_jobs_status_check;
ALTER TABLE app.print_jobs
  ALTER COLUMN raster DROP NOT NULL,
  ALTER COLUMN width_dots DROP NOT NULL,
  ALTER COLUMN height_dots DROP NOT NULL,
  ADD COLUMN drawer_pin text CHECK (drawer_pin IN ('pin2', 'pin5')),
  ADD COLUMN receipt_print_id uuid,
  ADD CONSTRAINT print_jobs_kind_check CHECK (kind IN ('receipt', 'test', 'drawer')),
  ADD CONSTRAINT print_jobs_status_check CHECK (status IN ('queued', 'sent', 'printed', 'failed', 'unknown')),
  -- A drawer job carries a pin and nothing to print; every other job carries an image and never a pin. So a receipt
  -- (or reprint) job can never open a drawer.
  ADD CONSTRAINT print_jobs_drawer_shape_check CHECK (
    (kind = 'drawer' AND drawer_pin IS NOT NULL AND raster IS NULL AND width_dots IS NULL AND height_dots IS NULL)
    OR (kind <> 'drawer' AND drawer_pin IS NULL AND raster IS NOT NULL AND width_dots IS NOT NULL AND height_dots IS NOT NULL)
  );

CREATE TABLE app.drawer_operations (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  location_id   uuid NOT NULL,
  terminal_id   uuid NOT NULL,
  printer_id    uuid,
  reason        text NOT NULL CHECK (reason IN ('sale', 'manual', 'refund', 'test', 'recovery')),
  payment_id    uuid,
  recovery_of   uuid REFERENCES app.drawer_operations (id),
  channel       text NOT NULL CHECK (channel IN ('cloud', 'device_app', 'serial')),
  pin           text NOT NULL CHECK (pin IN ('pin2', 'pin5')),
  -- Cloud operations follow their print job (updated as the printer collects and reports it).
  state         text NOT NULL DEFAULT 'queued'
                  CHECK (state IN ('queued', 'processing', 'sent', 'confirmed', 'failed', 'unknown')),
  print_job_id  uuid,
  note          text CHECK (char_length(note) <= 200),
  error         text CHECK (char_length(error) <= 200),
  requested_by  uuid REFERENCES app.users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((reason = 'sale') = (payment_id IS NOT NULL)),
  CHECK ((reason = 'recovery') = (recovery_of IS NOT NULL)),
  CHECK (channel = 'cloud' OR print_job_id IS NULL),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, terminal_id) REFERENCES app.pos_terminals (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES app.payments (tenant_id, id),
  FOREIGN KEY (tenant_id, printer_id) REFERENCES app.printers (tenant_id, id) ON DELETE SET NULL (printer_id),
  FOREIGN KEY (tenant_id, print_job_id) REFERENCES app.print_jobs (tenant_id, id) ON DELETE SET NULL (print_job_id)
);
-- The core duplicate guard: one automatic drawer opening per payment, ever.
CREATE UNIQUE INDEX drawer_operations_one_per_sale_uq ON app.drawer_operations (payment_id) WHERE reason = 'sale';
CREATE INDEX drawer_operations_terminal_idx ON app.drawer_operations (terminal_id, created_at DESC);

CREATE TABLE app.receipt_prints (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  location_id   uuid NOT NULL,
  receipt_id    uuid NOT NULL REFERENCES app.receipts (id),
  kind          text NOT NULL CHECK (kind IN ('original', 'reprint')),
  copy_no       integer NOT NULL CHECK (copy_no >= 0),
  auto          boolean NOT NULL DEFAULT false,
  channel       text NOT NULL CHECK (channel IN ('cloud', 'device_app', 'serial', 'dialog')),
  terminal_id   uuid,
  printer_id    uuid,
  state         text NOT NULL DEFAULT 'queued'
                  CHECK (state IN ('queued', 'processing', 'sent', 'confirmed', 'failed', 'unknown')),
  error         text CHECK (char_length(error) <= 200),
  requested_by  uuid REFERENCES app.users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'original') = (copy_no = 0)),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  FOREIGN KEY (tenant_id, terminal_id) REFERENCES app.pos_terminals (tenant_id, id),
  FOREIGN KEY (tenant_id, printer_id) REFERENCES app.printers (tenant_id, id) ON DELETE SET NULL (printer_id)
);
CREATE INDEX receipt_prints_receipt_idx ON app.receipt_prints (receipt_id, created_at);
-- At most one automatic print per receipt (a reload of the receipt screen after payment never prints it again).
CREATE UNIQUE INDEX receipt_prints_one_auto_uq ON app.receipt_prints (receipt_id) WHERE auto;
-- Reprint numbers are never reused.
CREATE UNIQUE INDEX receipt_prints_copy_uq ON app.receipt_prints (receipt_id, copy_no) WHERE kind = 'reprint';

ALTER TABLE app.print_jobs
  ADD CONSTRAINT print_jobs_receipt_print_fk FOREIGN KEY (tenant_id, receipt_print_id)
    REFERENCES app.receipt_prints (tenant_id, id);
CREATE UNIQUE INDEX print_jobs_one_per_receipt_print_uq ON app.print_jobs (receipt_print_id)
  WHERE receipt_print_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_terminals', 'drawer_operations', 'receipt_prints']
  LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON app.%I USING (tenant_id = app.current_tenant_id())
                    WITH CHECK (tenant_id = app.current_tenant_id())', t);
  END LOOP;
END $$;

-- Operation history is evidence: the runtime role updates states but never deletes it. Terminals are revoked, not
-- deleted (their operations keep pointing at them).
REVOKE DELETE ON app.drawer_operations, app.receipt_prints, app.pos_terminals FROM ${app};
`,
    )
    .execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(new Error("Forward-only migration."));
}

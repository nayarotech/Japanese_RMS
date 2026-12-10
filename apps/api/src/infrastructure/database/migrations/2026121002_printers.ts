/**
 * Cloud receipt printers (per branch), chosen inside the app by model.
 *
 * - `printers`: a branch's printers. `model` is a code from the catalogue in packages/contracts (PRINTER_MODELS); the
 *   model decides how the printer is reached: Epson "Server Direct Print", Star "CloudPRNT" (the printer itself polls
 *   this server over HTTPS, so printing works from any device and browser), or the device's own print dialog for
 *   models without cloud printing. At most one default printer per branch.
 * - `printer_tokens`: the secret in the URL a printer polls. Resolved BEFORE any tenant is known (like table QR tokens),
 *   so this lookup table has no RLS; possession only lets a printer fetch its own queued jobs and report results.
 * - `print_jobs`: the queue. The receipt is rendered by the app into a 1-bit raster (width in printer dots, rows packed
 *   MSB-first, 1 = black), so Japanese text prints identically on every brand. Status: queued -> sent -> printed |
 *   failed (printer error, or not collected within 10 minutes).
 *
 * Ownership: printing.
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
CREATE TABLE app.printers (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     uuid NOT NULL,
  location_id   uuid NOT NULL,
  name          text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  model         text NOT NULL CHECK (model ~ '^[a-z0-9_]{1,40}$'),
  paper_mm      integer NOT NULL CHECK (paper_mm BETWEEN 30 AND 120),
  is_default    boolean NOT NULL DEFAULT false,
  last_seen_at  timestamptz,
  last_status   text CHECK (char_length(last_status) <= 200),
  version       integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id)
);
CREATE UNIQUE INDEX printers_one_default_uq ON app.printers (location_id) WHERE is_default;
CREATE INDEX printers_location_idx ON app.printers (location_id);

CREATE TABLE app.printer_tokens (
  token       text PRIMARY KEY CHECK (token ~ '^[A-Za-z0-9_-]{22,64}$'),
  tenant_id   uuid NOT NULL,
  location_id uuid NOT NULL,
  printer_id  uuid NOT NULL,
  issued_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  FOREIGN KEY (tenant_id, printer_id) REFERENCES app.printers (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX printer_tokens_active_uq ON app.printer_tokens (printer_id) WHERE revoked_at IS NULL;

CREATE TABLE app.print_jobs (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    uuid NOT NULL,
  location_id  uuid NOT NULL,
  printer_id   uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('receipt', 'test')),
  receipt_id   uuid,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'printed', 'failed')),
  width_dots   integer NOT NULL CHECK (width_dots BETWEEN 8 AND 1024 AND width_dots % 8 = 0),
  height_dots  integer NOT NULL CHECK (height_dots BETWEEN 1 AND 20000),
  raster       bytea NOT NULL CHECK (octet_length(raster) <= 2560000),
  error        text CHECK (char_length(error) <= 200),
  created_by   uuid REFERENCES app.users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  finished_at  timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, printer_id) REFERENCES app.printers (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX print_jobs_pending_idx ON app.print_jobs (printer_id, created_at) WHERE status IN ('queued', 'sent');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['printers', 'print_jobs']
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

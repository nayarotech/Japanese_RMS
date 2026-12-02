/**
 * FORRES platform administration foundation (Phase 2A; audit B-02, B-03, B-04; spec 04-platform-admin-spec.md).
 *
 * Tables
 * - platform_operators / platform_operator_setup_tokens / platform_recovery_codes / platform_sessions: operator
 *   identity with mandatory TOTP. Operators are CREATED only by the bootstrap CLI under the migrator role; the
 *   platform role cannot insert operators or change their email/role (no operator management through the API yet).
 * - platform_audit_events: append-only (a trigger rejects UPDATE/DELETE/TRUNCATE for every role, owner included).
 * - platform_idempotency_records: create-restaurant / create-branch retries, keyed by operator.
 * - user_invitations / password_reset_tokens: restaurant-side one-time links. Like staff_sessions and the other
 *   token tables they are looked up by token HASH before any tenant context exists, so they have no RLS; every
 *   query filters by the ids the token resolves to. Only SHA-256 hashes of tokens are stored.
 *
 * Role rp_platform (NOBYPASSRLS, not the owner). Cross-tenant access is limited to this allow-list:
 *   read+write  tenants, locations, subscriptions (provisioning, plan changes, suspension)
 *   insert      tax_rates, menus (default setup of a NEW branch only)
 *   read        location_memberships, entitlement_overrides, plans*, brands, users (no password_hash)
 *   revoke      staff_sessions.revoked_at (suspension)
 *   own tables  platform_*, user_invitations, password_reset_tokens
 * It has NO privileges on orders, order items, kitchen, payments, receipts, online orders or customer contacts,
 * menu items, images or the tenant audit trail. Tenant RLS policies stay as they are; the platform role gets its own
 * permissive policy on the allow-listed tables only.
 */
import { type Kysely, sql } from "kysely";
import { roleNames } from "./roles.js";

export async function up(db: Kysely<unknown>): Promise<void> {
  const { app, platform } = roleNames();
  await sql
    .raw(
      `
-- ---------------------------------------------------------------- restaurant profile fields
ALTER TABLE app.tenants
  ADD COLUMN legal_name             text CHECK (char_length(btrim(legal_name)) BETWEEN 1 AND 200),
  ADD COLUMN contact_name           text CHECK (char_length(btrim(contact_name)) BETWEEN 1 AND 80),
  ADD COLUMN contact_email          text CHECK (char_length(contact_email) BETWEEN 3 AND 254),
  ADD COLUMN contact_phone          text CHECK (char_length(contact_phone) BETWEEN 6 AND 30),
  ADD COLUMN notes                  text CHECK (char_length(notes) <= 2000),
  ADD COLUMN suspended_at           timestamptz,
  ADD COLUMN suspended_reason       text CHECK (char_length(suspended_reason) BETWEEN 3 AND 500),
  ADD COLUMN created_by_operator_id uuid,
  ADD COLUMN updated_at             timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN version                integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD CONSTRAINT tenants_suspension_ck CHECK ((status = 'suspended') = (suspended_at IS NOT NULL));

ALTER TABLE app.locations
  ADD COLUMN address text CHECK (char_length(address) <= 300),
  ADD COLUMN phone   text CHECK (char_length(phone) BETWEEN 6 AND 30);

ALTER TABLE app.subscriptions
  ADD COLUMN created_by_operator_id uuid,
  ADD COLUMN note                   text CHECK (char_length(note) <= 500);

ALTER TABLE app.entitlement_overrides ADD COLUMN granted_by_operator_id uuid;

-- ---------------------------------------------------------------- platform operators
CREATE TABLE app.platform_operators (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  email              text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  display_name       text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80),
  role               text NOT NULL CHECK (role IN ('super_admin', 'operations_admin', 'support')),
  status             text NOT NULL DEFAULT 'pending_setup' CHECK (status IN ('pending_setup', 'active', 'disabled')),
  password_hash      text,
  -- AES-256-GCM (iv | tag | ciphertext) under PLATFORM_MFA_KEY, bound to the operator id as associated data.
  mfa_secret_enc     bytea,
  mfa_enrolled_at    timestamptz,
  -- Last accepted TOTP time step: a code can never be used twice (replay protection).
  mfa_last_used_step bigint,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until       timestamptz,
  created_by         text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 200),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  -- An active operator always has BOTH a password and an enrolled TOTP factor (no password-only state).
  CHECK (status <> 'active' OR (password_hash IS NOT NULL AND mfa_secret_enc IS NOT NULL AND mfa_enrolled_at IS NOT NULL))
);
CREATE UNIQUE INDEX platform_operators_email_uq ON app.platform_operators (lower(email));

-- One-time setup links (first enrolment and the CLI recovery procedure). Token hash only.
CREATE TABLE app.platform_operator_setup_tokens (
  id                     uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash             bytea NOT NULL UNIQUE,
  operator_id            uuid NOT NULL REFERENCES app.platform_operators(id),
  purpose                text NOT NULL CHECK (purpose IN ('initial_setup', 'recovery')),
  -- TOTP secret offered during setup, confirmed by a valid code before it becomes the operator's factor.
  pending_mfa_secret_enc bytea,
  expires_at             timestamptz NOT NULL,
  used_at                timestamptz,
  revoked_at             timestamptz,
  created_by             text NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX platform_setup_tokens_open_uq ON app.platform_operator_setup_tokens (operator_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;

CREATE TABLE app.platform_recovery_codes (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  operator_id uuid NOT NULL REFERENCES app.platform_operators(id),
  code_hash   bytea NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (operator_id, code_hash)
);

-- Separate from staff_sessions by design: a staff session can never authenticate a platform request.
CREATE TABLE app.platform_sessions (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash          bytea NOT NULL UNIQUE,
  operator_id         uuid NOT NULL REFERENCES app.platform_operators(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  -- NULL = password accepted, second factor still required (the session can do nothing else).
  mfa_verified_at     timestamptz,
  mfa_failed_attempts integer NOT NULL DEFAULT 0,
  -- Last password + TOTP re-authentication (step-up for sensitive actions).
  reauth_at           timestamptz,
  revoked_at          timestamptz,
  ip                  inet,
  user_agent          text CHECK (char_length(user_agent) <= 300)
);
CREATE INDEX platform_sessions_operator_idx ON app.platform_sessions (operator_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------- platform audit (append-only)
CREATE TABLE app.platform_audit_events (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  actor_type  text NOT NULL CHECK (actor_type IN ('operator', 'cli', 'restaurant_user', 'system')),
  operator_id uuid REFERENCES app.platform_operators(id),
  -- CLI actor: the OS account that ran the command. Never a credential.
  actor_label text CHECK (char_length(actor_label) <= 200),
  action      text NOT NULL CHECK (char_length(action) BETWEEN 3 AND 100),
  outcome     text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failure')),
  target_type text,
  target_id   uuid,
  tenant_id   uuid,
  location_id uuid,
  before      jsonb,
  after       jsonb,
  reason      text CHECK (char_length(reason) <= 500),
  request_id  text,
  ip          inet,
  user_agent  text CHECK (char_length(user_agent) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_time_idx ON app.platform_audit_events (created_at DESC);
CREATE INDEX platform_audit_tenant_idx ON app.platform_audit_events (tenant_id, created_at DESC);
CREATE INDEX platform_audit_operator_idx ON app.platform_audit_events (operator_id, created_at DESC);

CREATE FUNCTION app.reject_platform_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform_audit_events is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER platform_audit_no_update BEFORE UPDATE OR DELETE ON app.platform_audit_events
  FOR EACH ROW EXECUTE FUNCTION app.reject_platform_audit_change();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON app.platform_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_platform_audit_change();

CREATE TABLE app.platform_idempotency_records (
  operator_id     uuid NOT NULL REFERENCES app.platform_operators(id),
  scope           text NOT NULL,
  key             text NOT NULL CHECK (char_length(key) BETWEEN 8 AND 100),
  request_hash    text NOT NULL,
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (operator_id, scope, key)
);

-- ---------------------------------------------------------------- restaurant-side one-time links
CREATE TABLE app.user_invitations (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash       bytea NOT NULL UNIQUE,
  tenant_id        uuid NOT NULL,
  location_id      uuid NOT NULL,
  email            text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  role             text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier', 'waiter', 'kitchen')),
  display_name     text CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80),
  issued_by_kind   text NOT NULL CHECK (issued_by_kind IN ('platform', 'staff')),
  issued_by_id     uuid NOT NULL,
  expires_at       timestamptz NOT NULL,
  accepted_at      timestamptz,
  accepted_user_id uuid REFERENCES app.users(id),
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, location_id) REFERENCES app.locations (tenant_id, id),
  CHECK (accepted_at IS NULL OR accepted_user_id IS NOT NULL),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
-- One open invitation per branch and email: issuing a new one revokes the previous one first.
CREATE UNIQUE INDEX user_invitations_open_uq ON app.user_invitations (location_id, lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX user_invitations_tenant_idx ON app.user_invitations (tenant_id, created_at DESC);

CREATE TABLE app.password_reset_tokens (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash     bytea NOT NULL UNIQUE,
  user_id        uuid NOT NULL REFERENCES app.users(id),
  -- Restaurant the link was issued for (audit context); NULL for future self-service resets.
  tenant_id      uuid REFERENCES app.tenants(id),
  issued_by_kind text NOT NULL CHECK (issued_by_kind IN ('platform', 'staff', 'self')),
  issued_by_id   uuid,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_tokens_user_idx ON app.password_reset_tokens (user_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- ---------------------------------------------------------------- runtime (restaurant) role
-- Default privileges gave the app role full DML on every new table: take the platform tables back entirely.
REVOKE ALL ON app.platform_operators, app.platform_operator_setup_tokens, app.platform_recovery_codes,
  app.platform_sessions, app.platform_audit_events, app.platform_idempotency_records FROM ${app};
-- Invitations and resets are redeemed by the app role; their history is never deleted.
REVOKE DELETE ON app.user_invitations, app.password_reset_tokens FROM ${app};

-- ---------------------------------------------------------------- platform role
GRANT USAGE ON SCHEMA app TO ${platform};

GRANT SELECT ON app.platform_operators TO ${platform};
-- Identity columns stay under the migrator (CLI): the platform role cannot rename an operator or change a role.
GRANT UPDATE (status, password_hash, mfa_secret_enc, mfa_enrolled_at, mfa_last_used_step, failed_login_count,
              locked_until, updated_at) ON app.platform_operators TO ${platform};
GRANT SELECT, UPDATE ON app.platform_operator_setup_tokens TO ${platform};
GRANT SELECT, INSERT, UPDATE, DELETE ON app.platform_recovery_codes TO ${platform};
GRANT SELECT, INSERT, UPDATE ON app.platform_sessions TO ${platform};
GRANT SELECT, INSERT ON app.platform_audit_events TO ${platform};
GRANT SELECT, INSERT, UPDATE ON app.platform_idempotency_records TO ${platform};
GRANT SELECT, INSERT, UPDATE ON app.user_invitations, app.password_reset_tokens TO ${platform};

GRANT SELECT ON app.plans, app.plan_versions, app.plan_version_features, app.brands TO ${platform};
GRANT SELECT (id, email, display_name, status, created_at) ON app.users TO ${platform};
GRANT SELECT (id, tenant_id, user_id, revoked_at), UPDATE (revoked_at) ON app.staff_sessions TO ${platform};

GRANT SELECT, INSERT, UPDATE ON app.tenants, app.locations, app.subscriptions TO ${platform};
GRANT INSERT ON app.tax_rates, app.menus TO ${platform};
GRANT SELECT ON app.location_memberships, app.entitlement_overrides TO ${platform};

-- Cross-tenant policies for the platform role ONLY, and only on the allow-listed tables above. Existing
-- tenant_isolation policies are untouched; privileges (not these policies) decide which operations are possible.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenants', 'locations', 'subscriptions', 'tax_rates', 'menus',
                           'location_memberships', 'entitlement_overrides']
  LOOP
    EXECUTE format('CREATE POLICY platform_access ON app.%I TO ${platform} USING (true) WITH CHECK (true)', t);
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

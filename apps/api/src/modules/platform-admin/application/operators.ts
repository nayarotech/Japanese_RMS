/**
 * Operator lifecycle for the bootstrap CLI (spec: "operators are created with a CLI under the migrator role" until
 * the operator-management UI exists). Runs with the MIGRATOR connection, i.e. the same infrastructure trust root that
 * already runs migrations; the platform role cannot create operators or change roles at all.
 *
 * No credential is ever chosen here. Each command produces a one-time SETUP LINK (24 h): the operator sets their own
 * password and enrols TOTP through it. Recovery (lost phone / lost recovery codes) is the same: a new setup link,
 * the old factors and sessions are cancelled. Everything is written to the platform audit trail.
 */
import type { Kysely } from "kysely";
import type { Database, PlatformRole } from "../../../infrastructure/database/schema.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import { linkTokenHash, newLinkToken } from "../security/secrets.js";
import { recordPlatformAudit } from "./audit.js";

export const SETUP_LINK_TTL_HOURS = 24;

export interface CliActor {
  kind: "cli";
  /** OS account that ran the command (for the audit trail). */
  label: string;
  requestId: string;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

async function issueSetupToken(
  tx: Kysely<Database>,
  operatorId: string,
  purpose: "initial_setup" | "recovery",
  actor: CliActor,
): Promise<{ token: string; expiresAt: Date }> {
  const now = new Date();
  await tx
    .updateTable("platform_operator_setup_tokens")
    .set({ revoked_at: now })
    .where("operator_id", "=", operatorId)
    .where("used_at", "is", null)
    .where("revoked_at", "is", null)
    .execute();
  const token = newLinkToken();
  const expiresAt = new Date(now.getTime() + SETUP_LINK_TTL_HOURS * 3_600_000);
  await tx
    .insertInto("platform_operator_setup_tokens")
    .values({
      token_hash: linkTokenHash(token),
      operator_id: operatorId,
      purpose,
      expires_at: expiresAt,
      created_by: actor.label,
    })
    .execute();
  return { token, expiresAt };
}

export async function createOperator(
  migratorDb: Kysely<Database>,
  input: { email: string; displayName: string; role: PlatformRole },
  actor: CliActor,
): Promise<{ operatorId: string; setupToken: string; expiresAt: Date }> {
  const email = input.email.trim();
  if (!EMAIL_RE.test(email)) throw Errors.validation({ email: "invalid email" });
  const displayName = input.displayName.trim();
  if (displayName.length < 1 || displayName.length > 80)
    throw Errors.validation({ displayName: "1-80 characters" });
  return migratorDb.transaction().execute(async (tx) => {
    const exists = await tx
      .selectFrom("platform_operators")
      .select("id")
      .where((eb) => eb(eb.fn("lower", ["email"]), "=", email.toLowerCase()))
      .executeTakeFirst();
    if (exists)
      throw Errors.conflict("operator_exists", "An operator with this email already exists");
    const op = await tx
      .insertInto("platform_operators")
      .values({ email, display_name: displayName, role: input.role, created_by: actor.label })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { token, expiresAt } = await issueSetupToken(tx, op.id, "initial_setup", actor);
    await recordPlatformAudit(tx, actor, {
      action: "platform.operator.created",
      operatorId: op.id,
      targetType: "platform_operator",
      targetId: op.id,
      after: { email, displayName, role: input.role, status: "pending_setup" },
    });
    return { operatorId: op.id, setupToken: token, expiresAt };
  });
}

async function findOperator(tx: Kysely<Database>, email: string) {
  const op = await tx
    .selectFrom("platform_operators")
    .select(["id", "email", "role", "status"])
    .where((eb) => eb(eb.fn("lower", ["email"]), "=", email.trim().toLowerCase()))
    .forUpdate()
    .executeTakeFirst();
  if (!op) throw Errors.notFound("operator");
  return op;
}

/**
 * Recovery procedure (lost authenticator / recovery codes, or suspected compromise): cancels the password, TOTP
 * factor, recovery codes and every session, and issues a new one-time setup link. Requires a written reason.
 */
export async function resetOperatorCredentials(
  migratorDb: Kysely<Database>,
  input: { email: string; reason: string },
  actor: CliActor,
): Promise<{ operatorId: string; setupToken: string; expiresAt: Date }> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    throw Errors.validation({ reason: "3-500 characters" });
  return migratorDb.transaction().execute(async (tx) => {
    const op = await findOperator(tx, input.email);
    if (op.status === "disabled")
      throw new AppError(
        409,
        "operator_disabled",
        "Re-enable is not supported for disabled operators",
      );
    const now = new Date();
    await tx
      .updateTable("platform_operators")
      .set({
        status: "pending_setup",
        password_hash: null,
        mfa_secret_enc: null,
        mfa_enrolled_at: null,
        mfa_last_used_step: null,
        failed_login_count: 0,
        locked_until: null,
        updated_at: now,
      })
      .where("id", "=", op.id)
      .execute();
    await tx.deleteFrom("platform_recovery_codes").where("operator_id", "=", op.id).execute();
    await tx
      .updateTable("platform_sessions")
      .set({ revoked_at: now })
      .where("operator_id", "=", op.id)
      .where("revoked_at", "is", null)
      .execute();
    const { token, expiresAt } = await issueSetupToken(tx, op.id, "recovery", actor);
    await recordPlatformAudit(tx, actor, {
      action: "platform.operator.credentials_reset",
      operatorId: op.id,
      targetType: "platform_operator",
      targetId: op.id,
      before: { status: op.status },
      after: { status: "pending_setup" },
      reason,
    });
    return { operatorId: op.id, setupToken: token, expiresAt };
  });
}

export async function disableOperator(
  migratorDb: Kysely<Database>,
  input: { email: string; reason: string },
  actor: CliActor,
): Promise<{ operatorId: string }> {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    throw Errors.validation({ reason: "3-500 characters" });
  return migratorDb.transaction().execute(async (tx) => {
    const op = await findOperator(tx, input.email);
    const now = new Date();
    if (op.role === "super_admin" && op.status === "active") {
      const others = await tx
        .selectFrom("platform_operators")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("role", "=", "super_admin")
        .where("status", "=", "active")
        .where("id", "<>", op.id)
        .executeTakeFirstOrThrow();
      if (Number(others.n) === 0)
        throw Errors.conflict(
          "last_super_admin",
          "Refusing to disable the last active super admin (create another one first)",
        );
    }
    await tx
      .updateTable("platform_operators")
      .set({ status: "disabled", updated_at: now })
      .where("id", "=", op.id)
      .execute();
    await tx
      .updateTable("platform_sessions")
      .set({ revoked_at: now })
      .where("operator_id", "=", op.id)
      .where("revoked_at", "is", null)
      .execute();
    await tx
      .updateTable("platform_operator_setup_tokens")
      .set({ revoked_at: now })
      .where("operator_id", "=", op.id)
      .where("used_at", "is", null)
      .where("revoked_at", "is", null)
      .execute();
    await recordPlatformAudit(tx, actor, {
      action: "platform.operator.disabled",
      operatorId: op.id,
      targetType: "platform_operator",
      targetId: op.id,
      before: { status: op.status },
      after: { status: "disabled" },
      reason,
    });
    return { operatorId: op.id };
  });
}

/** White-label brand for provisioned restaurants (brand rows are platform configuration, migrator-only). */
export async function createBrand(
  migratorDb: Kysely<Database>,
  input: { displayName: string; shortMark: string; primaryColor: string; hosts: string[] },
  actor: CliActor,
): Promise<{ brandId: string }> {
  const displayName = input.displayName.trim();
  if (displayName.length < 1 || displayName.length > 80)
    throw Errors.validation({ displayName: "1-80 characters" });
  const shortMark = input.shortMark.trim();
  const graphemes = Array.from(
    new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(shortMark),
  );
  if (graphemes.length < 1 || graphemes.length > 2)
    throw Errors.validation({ shortMark: "1-2 characters" });
  if (!/^#[0-9a-fA-F]{6}$/.test(input.primaryColor))
    throw Errors.validation({ primaryColor: "#RRGGBB" });
  const hosts = input.hosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (hosts.some((h) => !/^[a-z0-9.-]{1,253}$/.test(h)))
    throw Errors.validation({ hosts: "host names only (no scheme or path)" });
  return migratorDb.transaction().execute(async (tx) => {
    const brand = await tx
      .insertInto("brands")
      .values({
        display_name: displayName,
        short_mark: shortMark,
        primary_color: input.primaryColor,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (hosts.length > 0)
      await tx
        .insertInto("brand_domains")
        .values(hosts.map((host) => ({ host, brand_id: brand.id })))
        .execute();
    await recordPlatformAudit(tx, actor, {
      action: "platform.brand.created",
      targetType: "brand",
      targetId: brand.id,
      after: { displayName, shortMark, primaryColor: input.primaryColor, hosts },
    });
    return { brandId: brand.id };
  });
}

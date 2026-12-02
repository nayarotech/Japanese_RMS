/**
 * Platform audit trail (append-only; a database trigger rejects UPDATE/DELETE/TRUNCATE for every role).
 * Written in the SAME transaction as the audited change. Entries carry allow-listed before/after values only:
 * NEVER tokens, links, password hashes, TOTP secrets or recovery codes.
 */
import type { Kysely, Transaction } from "kysely";
import type { Database } from "../../../infrastructure/database/schema.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";

export type PlatformTx = Kysely<Database> | Transaction<Database>;

/** Who performed the action: an authenticated operator, the bootstrap CLI (OS account), or the system. */
export type PlatformActor =
  | PlatformContext
  | { kind: "cli"; label: string; requestId: string }
  | { kind: "restaurant_user"; userId: string; requestId: string; ip: string | null }
  | { kind: "system"; requestId: string };

export interface PlatformAuditEntry {
  action: string;
  outcome?: "success" | "denied" | "failure";
  targetType?: string;
  targetId?: string | null;
  tenantId?: string | null;
  locationId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  /** For failed logins before an operator is known. */
  operatorId?: string | null;
}

export async function recordPlatformAudit(
  tx: PlatformTx,
  actor: PlatformActor,
  entry: PlatformAuditEntry,
): Promise<void> {
  const base =
    actor.kind === "platform"
      ? {
          actor_type: "operator" as const,
          operator_id: actor.operatorId,
          actor_label: actor.channel === "cli" ? "cli" : null,
          ip: actor.ip,
          user_agent: actor.userAgent?.slice(0, 300) ?? null,
        }
      : actor.kind === "cli"
        ? {
            actor_type: "cli" as const,
            operator_id: entry.operatorId ?? null,
            actor_label: actor.label.slice(0, 200),
            ip: null,
            user_agent: null,
          }
        : actor.kind === "restaurant_user"
          ? {
              actor_type: "restaurant_user" as const,
              operator_id: null,
              actor_label: `user:${actor.userId}`,
              ip: actor.ip,
              user_agent: null,
            }
          : {
              actor_type: "system" as const,
              operator_id: entry.operatorId ?? null,
              actor_label: null,
              ip: null,
              user_agent: null,
            };
  await tx
    .insertInto("platform_audit_events")
    .values({
      ...base,
      action: entry.action,
      outcome: entry.outcome ?? "success",
      target_type: entry.targetType ?? null,
      target_id: entry.targetId ?? null,
      tenant_id: entry.tenantId ?? null,
      location_id: entry.locationId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
      request_id: actor.requestId,
    })
    .execute();
}

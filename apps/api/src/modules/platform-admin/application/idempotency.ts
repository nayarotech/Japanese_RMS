/**
 * Idempotency for platform creates (restaurant, branch), keyed by OPERATOR + scope + key. Same mechanism as the
 * tenant-scoped helper: the record is inserted in the SAME transaction as the business change, so a concurrent
 * duplicate blocks on the primary key until the first commits, then replays the stored response. Same key with a
 * different payload => 409. A rolled-back attempt leaves no record, so a retry runs again.
 *
 * The stored response never contains one-time secrets (activation links): replays return them as null.
 */
import { sql } from "kysely";
import { requestHash } from "../../../infrastructure/security/tokens.js";
import { Errors } from "../../../shared/errors/app-error.js";
import type { PlatformTx } from "./audit.js";

export async function platformIdempotent<T>(
  tx: PlatformTx,
  args: { operatorId: string; scope: string; key: string; request: unknown },
  fn: () => Promise<{ status: number; stored: T; returned: T }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  const hash = requestHash(args.request);
  const inserted = await tx
    .insertInto("platform_idempotency_records")
    .values({
      operator_id: args.operatorId,
      scope: args.scope,
      key: args.key,
      request_hash: hash,
      response_status: null,
      response_body: null,
    })
    .onConflict((oc) => oc.columns(["operator_id", "scope", "key"]).doNothing())
    .returning("key")
    .executeTakeFirst();
  if (!inserted) {
    const existing = await tx
      .selectFrom("platform_idempotency_records")
      .select(["request_hash", "response_status", "response_body"])
      .where("operator_id", "=", args.operatorId)
      .where("scope", "=", args.scope)
      .where("key", "=", args.key)
      .executeTakeFirstOrThrow();
    if (existing.request_hash !== hash)
      throw Errors.conflict(
        "idempotency_key_reused",
        "Idempotency-Key was already used with a different request",
      );
    if (existing.response_status === null)
      throw Errors.conflict(
        "idempotency_in_progress",
        "A request with this Idempotency-Key is still in progress",
      );
    return { status: existing.response_status, body: existing.response_body as T, replayed: true };
  }
  const result = await fn();
  await tx
    .updateTable("platform_idempotency_records")
    .set({
      response_status: result.status,
      response_body: sql`${JSON.stringify(result.stored)}::jsonb`,
    })
    .where("operator_id", "=", args.operatorId)
    .where("scope", "=", args.scope)
    .where("key", "=", args.key)
    .execute();
  return { status: result.status, body: result.returned, replayed: false };
}

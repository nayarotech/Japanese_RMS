/** Authorization guards shared by every platform use case (HTTP and CLI call the same functions). */
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import type { PlatformContext } from "../../../shared/types/access-context.js";
import type { PlatformPermission } from "../domain/permissions.js";

/** MFA must be complete, and the operator must hold the permission. Checked in the use case, not only the route. */
export function requirePlatformPermission(
  ctx: PlatformContext,
  permission: PlatformPermission,
): void {
  if (!ctx.mfaVerified)
    throw new AppError(401, "mfa_required", "Complete two-factor authentication");
  if (!ctx.permissions.has(permission)) throw Errors.forbidden(permission);
}

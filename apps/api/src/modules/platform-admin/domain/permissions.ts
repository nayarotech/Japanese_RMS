/**
 * Platform RBAC (04-platform-admin-spec.md "Roles and permissions"). Code checks PERMISSIONS, never role names,
 * mirroring modules/authorization for restaurant staff. Step-up (password + TOTP within REAUTH_WINDOW) is a separate
 * requirement on the most sensitive actions.
 */
export const PLATFORM_ROLES = ["super_admin", "operations_admin", "support"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_PERMISSIONS = [
  "platform.view", // restaurants, branches, plans, accounts (no PII/payments), platform audit
  "restaurants.create", // provisioning: restaurant + first branch, additional branches
  "restaurants.edit", // profile fields (not implemented in Phase 2A)
  "restaurants.suspend", // suspend / reactivate a restaurant (+ step-up)
  "restaurants.close", // terminal close (not implemented: needs FORRES policy)
  "subscriptions.manage", // assign / change plan, dates (+ step-up)
  "accounts.invite", // issue / resend / revoke owner invitations
  "accounts.manage", // owner password-reset links, disable / enable (+ step-up)
  "entitlements.override", // grant / revoke feature overrides (not implemented in Phase 2A)
  "operators.manage", // platform operators (CLI only in Phase 2A)
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const PLATFORM_ROLE_PERMISSIONS: Record<PlatformRole, readonly PlatformPermission[]> = {
  super_admin: PLATFORM_PERMISSIONS,
  operations_admin: [
    "platform.view",
    "restaurants.create",
    "restaurants.edit",
    "restaurants.suspend",
    "subscriptions.manage",
    "accounts.invite",
    "accounts.manage",
  ],
  support: ["platform.view", "accounts.invite"],
};

/** Step-up window: sensitive actions need password + TOTP re-entered within this many minutes. */
export const REAUTH_WINDOW_MINUTES = 10;

export function platformPermissionsFor(role: PlatformRole): ReadonlySet<PlatformPermission> {
  return new Set(PLATFORM_ROLE_PERMISSIONS[role]);
}

/**
 * authorization: what a staff member may do. Code checks PERMISSIONS, never role names.
 * Entitlements (what the subscription includes) are a separate check in modules/entitlements.
 */
import type { StaffRole } from "../../infrastructure/database/schema.js";
import { Errors } from "../../shared/errors/app-error.js";
import type { StaffContext } from "../../shared/types/access-context.js";

export const PERMISSIONS = [
  "tables.view",
  "tables.manage",
  "sessions.manage",
  "menu.view",
  "menu.manage",
  "orders.create",
  "orders.edit",
  "orders.void_prepared",
  "kitchen.view",
  "kitchen.update",
  "floor.view",
  "floor.serve",
  "checkout.perform",
  "receipts.view",
  // Online ordering (pickup/delivery)
  "online_orders.view", // see incoming and active online orders
  "online_orders.manage", // accept / reject
  "online_orders.fulfill", // hand over a pickup, dispatch and deliver
  "online_orders.cancel", // cancel an accepted order (manager decision)
  "online_orders.contact_view", // customer name, phone and delivery address
  "online_settings.manage", // ordering hours, delivery area, pause/resume, storefront link
  // Restaurant-level customer presentation (within the partner brand): name, description, logo, cover, featured items
  "storefront.manage",
  // Staff management (Phase 2C): invite staff, change roles and branches, disable/enable access, issue reset links.
  // OWNER ONLY until FORRES approves a manager policy (production-readiness Q-list): no role definition granted
  // managers staff rights before, so they keep everything they had and do not gain this.
  "staff.manage",
  // Restaurant settings (Phase 3A): restaurant and branch information, opening hours, tax rates, receipt display,
  // operational preferences. Managers may VIEW; only owners change them (business identity, tax and receipt content
  // are the owner's responsibility) until FORRES approves another policy.
  "settings.view",
  "settings.manage",
  // Sales & business-day close (Phase 3B.1): the daily report (cashiers too), opening cash and closing the day
  // (owners and managers), and reopening a closed day (owners only, with re-authentication and a reason).
  "sales.view",
  "business_day.close",
  "business_day.reopen",
  // POS hardware: opening a cash drawer by hand (no sale, change, refund, test, recovering a failed/unknown opening).
  // Owners and managers; NOT cashiers until FORRES decides (a sale's own opening needs only checkout.perform).
  "cash_drawer.open",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Permission[] = PERMISSIONS;
/** Owner-only permissions: everything a manager does NOT get. */
const OWNER_ONLY: ReadonlySet<Permission> = new Set([
  "staff.manage",
  "settings.manage",
  "business_day.reopen",
]);

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  owner: ALL,
  manager: ALL.filter((p) => !OWNER_ONLY.has(p)),
  cashier: [
    "tables.view",
    "sessions.manage",
    "menu.view",
    "orders.create",
    "orders.edit",
    "floor.view",
    "checkout.perform",
    "receipts.view",
    "online_orders.view",
    "online_orders.manage",
    "online_orders.fulfill",
    "online_orders.contact_view",
    "sales.view",
  ],
  waiter: [
    "tables.view",
    "sessions.manage",
    "menu.view",
    "orders.create",
    "orders.edit",
    "floor.view",
    "floor.serve",
    "online_orders.view",
    "online_orders.fulfill",
    "online_orders.contact_view",
  ],
  kitchen: ["kitchen.view", "kitchen.update", "menu.view"],
};

export function permissionsFor(role: StaffRole): ReadonlySet<Permission> {
  return new Set(ROLE_PERMISSIONS[role]);
}

/**
 * True when `holder` has every permission of `role`. Staff management uses it so nobody can hand out a role that
 * is more powerful than their own (no privilege escalation through role assignment).
 */
export function coversRole(holder: ReadonlySet<string>, role: StaffRole): boolean {
  return ROLE_PERMISSIONS[role].every((p) => holder.has(p));
}

export function can(ctx: StaffContext, permission: Permission): boolean {
  return ctx.permissions.has(permission);
}

export function requirePermission(ctx: StaffContext, permission: Permission): void {
  if (!can(ctx, permission)) throw Errors.forbidden(permission);
}

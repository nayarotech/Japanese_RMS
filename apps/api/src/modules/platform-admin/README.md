# platform-admin

**Purpose:** Workflows for the Japanese partner's platform operators that span many tenants.

**Owns**

- Restaurant onboarding workflow (create tenant, first location, owner invitation, initial plan) by orchestrating other modules.
- **Support access grants**: time-boxed, reason-required, scope-limited (read-only by default) access to a tenant. No unrestricted impersonation.
- **High-impact change confirmation** (for example bulk plan changes, brand changes): preview, explicit confirmation, optional second approver.
- Cross-tenant operational views (tenant status, subscription overview) via other modules' services.

**Does not own**

- Plans (`subscriptions`), brands (`branding`), tenants (`tenants`). It orchestrates them.

**Security:** Requires platform roles, MFA, recent re-authentication for destructive or high-impact actions, and full audit. Separate route prefix (`/api/v1/platform/...`).

## Status (Phase 2A, 2026-12-01)

Implemented: operator identity (setup links, password + mandatory TOTP, recovery codes, step-up), platform sessions,
RBAC (`domain/permissions.ts`), append-only platform audit, `rp_platform` DB role, transactional + idempotent
provisioning, branches, plan changes, owner invitations and reset links, immediate restaurant suspension, and the
platform CLI (`src/cli/platform-admin.ts`). See
[phase-2a-platform-foundation.md](../../../../../docs/production-implementation/phase-2a-platform-foundation.md).
Not yet: admin UI, dashboard counts, profile edit, account disable/enable, subscription-level suspend, overrides,
operator management API, support access grants.

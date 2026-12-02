# 04 — FORRES Platform Admin specification

## Current state (verified)

| Area                          | Exists today                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platform-admin module         | README only ([platform-admin/README.md](../../apps/api/src/modules/platform-admin/README.md)), which already sets the right principles: MFA, separate route prefix, no unrestricted impersonation |
| Tenant / branch data model    | `tenants` (status `active / suspended / closed`), `locations`, `location_memberships`, `brands`, `brand_domains`                                                                                  |
| Plans and subscriptions       | `plans` → `plan_versions` → `plan_version_features`; `subscriptions` per **location** (one current per location, status, `starts_at` / `ends_at`)                                                 |
| Feature overrides             | `entitlement_overrides` (grant/revoke, reason, `granted_by` text, start/expiry, revocation). The runtime role cannot write it.                                                                    |
| Entitlement resolution        | [entitlements/index.ts](../../apps/api/src/modules/entitlements/index.ts): registry ∩ (plan ∪ grants − revokes), status policy, fail-closed                                                       |
| Audit                         | `audit_events`, tenant-scoped, append-only for the runtime role; cannot record platform actors                                                                                                    |
| Platform users, sessions, MFA | None                                                                                                                                                                                              |
| Cross-tenant DB access        | None (runtime role is tenant-RLS bound, relay role is outbox-only)                                                                                                                                |

**Reuse, don't rebuild:**

- tenant, location, subscription, plan and override tables
- `resolveEntitlements` (to show "effective features")
- `FEATURE_REGISTRY` (the only list of implemented features)
- Argon2id hashing and the session/token helpers (`infrastructure/security/tokens.ts`)
- rate limiters
- the Zod validation and error model
- the `DEFAULT_MENU_BACKFILL_SQL` for a new branch's All-Day menu
- the web design system (`apps/web/src/components/ui`)

## Feature scope

### MVP (needed before FORRES operates on its own; the backend is needed for the first pilot)

1. Operator sign-in with mandatory TOTP MFA, plus recovery codes.
2. Dashboard overview with counts only (see [Dashboard](#a-dashboard-overview)).
3. Restaurants: list, search, filter, and detail.
4. Create-restaurant wizard: tenant + first branch + plan + owner invitation, in one transaction.
5. Add a branch to an existing restaurant, including its subscription.
6. Subscriptions:
   - assign or change the plan
   - set start and end dates
   - renew (extend the end date)
   - suspend or reactivate
   - view history
7. Effective features per branch (read-only). Plan features and overrides are shown separately.
8. Owner accounts:
   - view owners and invitation status
   - resend or revoke an invitation
   - issue a password-reset link
   - disable or re-enable an account (revokes sessions)
9. Restaurant (tenant) suspension and reactivation, with a required reason and confirmation.
10. Audit log: per restaurant and global.
11. Onboarding progress, derived from data (see [Onboarding](#c-onboarding-flow)).

### Later

- Entitlement override editor, super admin only (P1).
- Operator management UI (P1). Until it exists, operators are created with a CLI under the migrator role.
- Plan catalogue editor that publishes a new plan version (P2). Until then, plan changes ship as migrations.
- Usage limits (P2).
- Email delivery of invitations and resets (P1).
- Support access grants (P2+): time-boxed, owner-approved read-only access. This needs a separate security design.
  **No impersonation in the MVP.**
- Revenue/MRR reporting. **Unavailable**: no subscription charges are stored, and none are shown.
- Self-service sign-up and automatic billing. These are future work and out of scope.

## Roles and permissions

| Permission                                      | Super Admin | Operations Admin | Support |
| ----------------------------------------------- | :---------: | :--------------: | :-----: |
| View dashboard, restaurants, branches, audit    |      ✓      |        ✓         |    ✓    |
| Create restaurant / branch                      |      ✓      |        ✓         |         |
| Edit restaurant profile (allowed fields)        |      ✓      |        ✓         |         |
| Assign / change plan, set dates, renew          |      ✓      |        ✓         |         |
| Suspend / reactivate subscription or restaurant |      ✓      |      ✓ (¹)       |         |
| Close restaurant (terminal)                     |      ✓      |                  |         |
| Resend / revoke owner invitation                |      ✓      |        ✓         |    ✓    |
| Issue owner password-reset link                 |      ✓      |        ✓         |         |
| Disable / enable owner account                  |      ✓      |        ✓         |         |
| Grant / revoke entitlement override             |      ✓      |                  |         |
| Manage platform operators and their roles       |      ✓      |                  |         |

(¹) Requires step-up re-authentication: password + TOTP within the last 10 minutes.

**Rules:**

- Permissions are checked in the backend on every route, by permission name and never by role name. This mirrors
  `authorization/index.ts`.
- At least two super admins should exist, so that one person's lockout is recoverable. Super admins should be few.
- Operators cannot see restaurant customer PII (online order contacts), payments or order lines. The platform DB role
  has no grants on those tables.

## User journeys

### Create a restaurant (Operations Admin)

1. Opens **Restaurants → New restaurant**.
2. Enters the business information:
   - restaurant name (JA, required)
   - legal/company name
   - contact person, phone and email
   - internal notes
3. Enters the first branch:
   - branch name
   - address text
   - phone
   - time zone (default `Asia/Tokyo`)
   - pricing mode (tax-inclusive by default, pending the tax spec)
4. Chooses the plan (Basic / Standard) and the start date (default today, JST). The end date is optional.
5. Enters the authorized owner's name and email.
6. Reviews the summary and confirms.
7. The server runs **one transaction** that creates:
   - the tenant (brand = FORRES brand)
   - the branch
   - the default tax rates (standard 10%, reduced 8%, pending sign-off)
   - the default All-Day menu
   - the subscription
   - the pending owner invitation
   - one platform audit event per entity

   The request carries an `Idempotency-Key`, so a double-submit returns the same restaurant.

8. The screen shows the invitation link **once**, with a copy button and an expiry. Email delivery is P1. FORRES sends
   the link to the owner through an agreed channel.
9. The restaurant detail page shows onboarding at "Invitation sent".

### Owner activation

1. The owner opens the link, sees the restaurant name, sets a password (minimum 12 characters) and accepts the terms
   once FORRES provides them.
2. The token is consumed, the `users` row and the owner membership are created, and the owner is signed in on
   `app.insyokuten.jp`.
3. The owner configures the restaurant:
   - settings
   - menu
   - tables (QR)
   - staff invitations
   - storefront, if on Standard
4. FORRES watches the onboarding status move forward.

### Suspend a restaurant

1. The operator presses **Suspend**. A dialog states the effects (see policy), requires a reason (3–500 characters),
   requires typing the restaurant name, and requires step-up MFA.
2. The tenant status becomes `suspended` and all staff sessions are revoked. The QR menu and storefront refuse new
   orders. The action is audited.
3. **Reactivate** reverses this, also with a reason and audit. Staff sign in again.

### Owner locked out or compromised

The support or ops operator finds the owner on the restaurant's **Accounts** tab. The available actions are:

- **Disable account**: immediate session revocation.
- **Issue reset link**: shown once, 30-minute expiry.

Passwords are never visible. There is no "set password for user" action.

## Suspension policy

This is proposed and needs FORRES confirmation (Q10).

| Area                         | When a **restaurant** (tenant) is suspended                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Staff access                 | All sessions revoked; login returns `tenant_inactive`                                                               |
| Open dining sessions         | Kept as data (nothing deleted); cannot be modified until reactivation                                               |
| QR ordering                  | Menu view shows "ordering unavailable"; joins and orders refused                                                    |
| Online ordering              | Storefront shows "unavailable"; new orders refused                                                                  |
| Already placed online orders | Customer tracking keeps working; staff cannot act until reactivation, so FORRES should contact the restaurant first |
| Data                         | Retained; never deleted by suspension                                                                               |

A **subscription** suspension (a single branch) uses the existing entitlement policy: gated features off. This should
be tightened so that every dine-in mutation is gated, or so that suspension is enforced centrally (B-14).

Recommendation: a "suspend at end of business day" option is safer than immediate suspension during service. Use
immediate suspension only for abuse or security incidents.

## Screens

| Screen                      | Key content                                                                                                                       | States                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Sign in + MFA               | email, password → TOTP or recovery code; first-login TOTP enrolment (QR + manual key)                                             | error, locked, rate-limited                                            |
| Dashboard                   | count tiles, expirations table, onboarding-stalled table, recent admin activity                                                   | loading skeleton, empty ("No restaurants yet → Create")                |
| Restaurants list            | search (name, owner email, branch), filters (status, plan, onboarding stage, expiring ≤ 30 days), sortable table, pagination      | empty, no-results, error                                               |
| Create restaurant (wizard)  | 4 steps: Business → First branch → Plan → Owner; review; result with one-time link                                                | validation per step, duplicate warning (same name/email), submit error |
| Restaurant detail           | header: name, status badge, plan badge(s); tabs **Overview / Branches / Subscription & features / Accounts / Onboarding / Audit** | suspended banner                                                       |
| Branch detail               | profile, current subscription, history timeline, effective features (✓ / — with source: plan or override)                         |                                                                        |
| Change plan / renew dialog  | plan, start date, end date, reason; preview of features gained/lost                                                               | confirm                                                                |
| Suspend / reactivate dialog | effects list, reason, type-to-confirm, step-up MFA                                                                                | destructive styling                                                    |
| Audit log                   | filter by restaurant, operator, action, date; before/after diff                                                                   | empty                                                                  |
| Operators (super admin, P1) | list, invite operator, role, disable, reset MFA                                                                                   |                                                                        |

Design:

- Reuse the existing design system and palette.
- Desktop-first tables with responsive collapse.
- Japanese first, English toggle (same `next-intl` setup).
- Accessible forms (labels, error text tied to fields, keyboard navigation in dialogs).
- No decorative charts.

### A. Dashboard overview

All of these are computable from existing or added data:

| Tile / table                      | Source                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------- |
| Registered restaurants            | `count(tenants)`                                                                 |
| Active / suspended / closed       | `tenants.status`                                                                 |
| Trial                             | subscriptions with `status='trial'` (shown only if trials are used)              |
| Restaurants (branches) by plan    | current subscription per location → plan code                                    |
| Active branches                   | locations with a current subscription whose status grants access                 |
| New restaurants (last 30 days)    | `tenants.created_at`                                                             |
| Subscriptions ending in ≤ 30 days | `subscriptions.ends_at`                                                          |
| Onboarding stalled                | invitation pending > 7 days, or activated but no menu items/tables after 14 days |
| Recent administrative activity    | `platform_audit_events` (latest 20)                                              |
| **Revenue / MRR**                 | **Not shown**: no charge data exists                                             |

### C. Onboarding flow

Status is derived, not stored, so it cannot drift:

`Invitation sent` → `Owner activated` → `Menu created` (≥ 1 active item) → `Tables created` (≥ 1 table) →
`Staff invited` (≥ 1 non-owner member or invitation) → `First order` (≥ 1 order) → `First checkout`.

The counts are read through the platform role with **aggregate-only** helper functions (`SECURITY DEFINER` functions
that return counts per tenant), so the role does not need SELECT on order tables.

## Data-model implications

New migration(s), forward-only:

```text
platform_operators        id, email (unique lower), display_name, password_hash, role (super_admin|operations|support),
                          status (active|disabled), mfa_secret_enc (bytea, AES-GCM with PLATFORM_MFA_KEY), mfa_enrolled_at,
                          recovery_codes_hash (text[]), failed_login_count, locked_until, created_at, created_by
platform_sessions         like staff_sessions + mfa_verified_at, reauth_at; token hash only; idle 15 min, absolute 8 h
platform_audit_events     id, operator_id, action, target_type, target_id, tenant_id NULL, location_id NULL,
                          before jsonb, after jsonb, reason, request_id, ip, user_agent, created_at   -- append-only
user_invitations          id, token_hash UNIQUE, tenant_id, location_id, email, role, display_name,
                          issued_by_kind (platform|staff), issued_by_id, expires_at, accepted_at, revoked_at, created_at
                          -- partial unique: one open invitation per (location, lower(email))
password_reset_tokens     id, token_hash UNIQUE, user_id, issued_by_kind (self|platform|staff), issued_by_id,
                          expires_at, used_at, created_at
tenants (alter)           + legal_name, contact_name, contact_email, contact_phone, notes, suspended_at,
                            suspended_reason, updated_at
subscriptions (alter)     + created_by_operator_id, note   (history = rows; current = existing partial unique index)
entitlement_overrides     granted_by stays text for compatibility; add granted_by_operator_id uuid
plans data                approved plans seeded by migration (B-01)
```

**DB role `rp_platform`** (new, least privilege):

- `SELECT, INSERT, UPDATE` on `tenants`, `locations`, `subscriptions`, `entitlement_overrides`, `user_invitations`,
  `password_reset_tokens`.
- `SELECT, UPDATE (status)` on `users`; `SELECT, INSERT, DELETE` on `location_memberships`.
- `INSERT` on `tax_rates`, `menus`, `menu_item_assignments` (default branch setup only).
- `UPDATE (revoked_at)` on `staff_sessions`.
- `INSERT, SELECT` on `platform_audit_events`; the platform tables.
- RLS: add `FOR ALL TO rp_platform USING (true) WITH CHECK (true)` policies **only** on the tables above.
- **No grants** on orders, order items, payments, receipts, online orders/contacts, kitchen tables or images.
- `NOBYPASSRLS`, not the table owner.

## Required APIs

All routes sit under `/api/v1/platform`:

- Mounted only when `PLATFORM_ADMIN_ENABLED=true`.
- Rejected unless the `Host` is in `PLATFORM_ADMIN_HOSTS`.
- Cookie `__Host-rp_psid` (host-only, so it is never sent to `app.insyokuten.jp`).
- CSRF and Origin checks as for staff.
- Separate rate limits.
- Mutations require an `Idempotency-Key` where they create entities.

| Method & path                                                    | Permission                       |
| ---------------------------------------------------------------- | -------------------------------- |
| `POST /platform/auth/login` → `POST /platform/auth/mfa`          | —                                |
| `POST /platform/auth/mfa/enroll`, `POST /platform/auth/reauth`   | authenticated                    |
| `POST /platform/auth/logout`, `GET /platform/auth/me`            | authenticated                    |
| `GET /platform/dashboard`                                        | `platform.view`                  |
| `GET /platform/restaurants?q=&status=&plan=&stage=&expiring=`    | `platform.view`                  |
| `POST /platform/restaurants` (provisioning)                      | `restaurants.create`             |
| `GET /platform/restaurants/:id`                                  | `platform.view`                  |
| `PATCH /platform/restaurants/:id` `{…, version}`                 | `restaurants.edit`               |
| `POST /platform/restaurants/:id/suspend` / `/reactivate`         | `restaurants.suspend` + reauth   |
| `POST /platform/restaurants/:id/branches`                        | `restaurants.create`             |
| `GET /platform/branches/:id`                                     | `platform.view`                  |
| `POST /platform/branches/:id/subscription` (assign/change/renew) | `subscriptions.manage`           |
| `POST /platform/subscriptions/:id/suspend` / `/reactivate`       | `subscriptions.manage` + reauth  |
| `GET /platform/branches/:id/features`                            | `platform.view`                  |
| `POST /platform/branches/:id/overrides`, `DELETE …/:overrideId`  | `entitlements.override` + reauth |
| `GET /platform/restaurants/:id/accounts`                         | `platform.view`                  |
| `POST /platform/restaurants/:id/invitations` (resend/new)        | `accounts.invite`                |
| `DELETE /platform/invitations/:id`                               | `accounts.invite`                |
| `POST /platform/users/:id/password-reset-link`                   | `accounts.manage`                |
| `POST /platform/users/:id/disable` / `/enable`                   | `accounts.manage` + reauth       |
| `GET /platform/audit?tenantId=&operatorId=&action=&from=&to=`    | `platform.view`                  |
| `GET /platform/plans` (read-only catalogue)                      | `platform.view`                  |

Public, restaurant side (shared with B-04 and B-05):

- `GET /public/invitations/:token`
- `POST /public/invitations/:token/accept`
- `POST /public/password-reset/:token`
- Staff: `GET/POST /staff`, `PATCH /staff/:userId`, `POST /staff/:userId/deactivate`, `POST /staff/:userId/reset-link`

## Security requirements

1. **MFA mandatory** for every operator (TOTP, RFC 6238, ±1 step). The secret is encrypted at rest with a key from the
   secret manager. Recovery codes are single-use and hashed. WebAuthn is a later enhancement.
2. **Separate sessions:**
   - separate cookie name, host-only
   - idle 15 min, absolute 8 h
   - no shared session table with staff
   - a staff session is never valid on `/platform`, and an operator session is never valid on staff routes
3. **Step-up re-authentication** (password + TOTP within 10 min) for:
   - suspend and reactivate
   - plan changes
   - overrides
   - account disable
   - operator management
4. **Least privilege** at the DB role and permission level. Operators never see customer PII or payments.
5. **Audit every mutation** in the same transaction:
   - actor, action, target
   - tenant and location
   - before/after (allow-listed fields only)
   - reason, request id, IP and user agent

   Never record tokens, password hashes, MFA secrets or invitation links.

6. **No password viewing, no "set user's password", no impersonation.** Support impersonation needs a separate
   design: explicit owner approval, time-boxed, read-only by default, banner in the restaurant UI, full audit.
7. **Network.** Optionally restrict `admin.insyokuten.jp` to FORRES office IPs or VPN at the load balancer, in addition
   to MFA.
8. **Rate limits.** Platform login per IP and per email, MFA attempts per session (5), and reset-link issuance per
   user (5/hour).
9. **Idempotency** for create-restaurant and create-branch. Optimistic `version` for profile edits.
10. **Tests:**
    - RBAC matrix (each permission × role)
    - staff cookie rejected on `/platform`
    - host gating
    - provisioning atomicity (failure injection)
    - idempotent retry
    - audit row per mutation
    - suspension effects (B-14)
    - invitation single-use and expiry
    - `rp_platform` cannot read orders, payments or contacts (RLS/privilege test like the existing ones)

## Implementation order (inside the roadmap)

1. Migrations: platform tables, `rp_platform` role and policies, tenant fields, plan seed.
2. Platform identity: login, TOTP, sessions, step-up. Operator CLI (create the first super admin).
3. Provisioning service and restaurant/branch/subscription APIs, with tests.
4. Invitations and reset (shared with the restaurant side) and staff management.
5. Central suspension enforcement.
6. Admin UI: list → detail → create wizard → subscription dialogs → accounts tab → audit → dashboard.

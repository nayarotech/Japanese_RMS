# Phase 2A — FORRES platform admin foundation, secure authentication and restaurant provisioning

**Date:** 2026-12-01 · **Builds on:** [Phase 1](phase-1-foundation.md) and the
[production-readiness audit](../production-readiness/README.md) (both unchanged) · **State:** implemented and verified
locally. **Not committed, not deployed.** Phase 1 changes are still uncommitted too and were preserved.

## 1. Summary

A FORRES operator can now onboard a real restaurant without touching the database:

1. A super admin is bootstrapped with a one-time setup code. The operator then sets a password and enrols TOTP
   together, so an operator never exists with a password alone.
2. Operators sign in with password **and** TOTP. A recovery code can replace TOTP, and each code works once.
3. A single authorised operation creates the restaurant: tenant, first branch, default tax rates, All-Day menu,
   Basic/Standard subscription, owner invitation and audit events. It is atomic and idempotent.
4. The owner opens the one-time link, sets a password and signs in on the **existing** restaurant login.
5. Further operations:
   - FORRES can re-issue invitations and owner password-reset links.
   - FORRES can add branches and change plans (with step-up re-authentication).
   - FORRES can suspend or reactivate a restaurant (with step-up). Suspension is now enforced centrally.
6. Every platform action runs on a narrowly privileged database role and is written to an append-only audit trail.

Everything is available through an HTTP API (`/api/v1/platform`) for the future admin UI. It is also available through
a CLI that calls **the same** use cases with the same sign-in and permissions, so the pilot does not wait for the UI.

| Metric                | Before (Phase 1) | After                 |
| --------------------- | ---------------- | --------------------- |
| API tests             | 395              | **589** (all passing) |
| Test files            | 28               | 36                    |
| Migrations            | 9                | 10                    |
| Production advisories | 0                | 0                     |

**Acceptance criteria: all 16 are met** ([§12](#12-test-results)). The limits of what is met are listed in
[§13](#13-remaining-risks) and [§14](#14-unresolved-forres-decisions).

## 2. Audit blockers addressed

| ID              | Blocker                                             | Status after 2A                                                                                            |
| --------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| B-02 / A-7      | Production provisioning of restaurants and branches | **Done**: transactional, idempotent, audited (API + CLI)                                                   |
| B-03 / A-5, A-6 | Platform identity, MFA, RBAC, audit, `rp_platform`  | **Done** for the backend. The admin UI is the next phase.                                                  |
| B-04 / A-8      | Invitations, activation, password recovery          | **Done** for owners (copy-link delivery). Self-service "forgot password" waits for an email provider (Q8). |
| B-14 / A-10     | Central tenant-suspension enforcement               | **Primitive done**: immediate suspension enforced everywhere. Timing policy open (Q10).                    |
| S-H1, S-H5      | No platform plane; no MFA                           | **Done** for platform operators                                                                            |
| S-H2            | No account recovery                                 | Owners: reset links. Account disable/enable and staff management: next phase.                              |
| S-M2            | Suspension only at login                            | **Done**                                                                                                   |

## 3. Files changed

New:

| Path                                                                                                                                                                                                            | Purpose                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [migrations/2026120201_platform_foundation.ts](../../apps/api/src/infrastructure/database/migrations/2026120201_platform_foundation.ts)                                                                         | Platform schema, `rp_platform` grants and policies                   |
| [platform-admin/domain/permissions.ts](../../apps/api/src/modules/platform-admin/domain/permissions.ts)                                                                                                         | Roles → permissions matrix                                           |
| [platform-admin/security/totp.ts](../../apps/api/src/modules/platform-admin/security/totp.ts)                                                                                                                   | RFC 6238 TOTP, base32, otpauth URI (`node:crypto` only)              |
| [platform-admin/security/secrets.ts](../../apps/api/src/modules/platform-admin/security/secrets.ts)                                                                                                             | AES-256-GCM sealing, recovery codes, one-time link tokens            |
| [platform-admin/application/auth.ts](../../apps/api/src/modules/platform-admin/application/auth.ts)                                                                                                             | Setup, password + TOTP login, sessions, step-up, logout              |
| [platform-admin/application/operators.ts](../../apps/api/src/modules/platform-admin/application/operators.ts)                                                                                                   | Bootstrap: create / reset / disable operator, create brand           |
| [platform-admin/application/provisioning.ts](../../apps/api/src/modules/platform-admin/application/provisioning.ts)                                                                                             | Provision restaurant, add branch, change plan                        |
| [platform-admin/application/invitations.ts](../../apps/api/src/modules/platform-admin/application/invitations.ts)                                                                                               | Owner invitations (issue, supersede, revoke)                         |
| [platform-admin/application/lifecycle.ts](../../apps/api/src/modules/platform-admin/application/lifecycle.ts)                                                                                                   | Suspend / reactivate, owner reset links                              |
| [platform-admin/application/queries.ts](../../apps/api/src/modules/platform-admin/application/queries.ts)                                                                                                       | Plans, restaurant list/detail, platform audit                        |
| [platform-admin/application/{audit,guards,idempotency}.ts](../../apps/api/src/modules/platform-admin/application/)                                                                                              | Append-only audit writer, permission guard, per-operator idempotency |
| [platform-admin/http/routes.ts](../../apps/api/src/modules/platform-admin/http/routes.ts)                                                                                                                       | `/api/v1/platform/*`                                                 |
| [platform-admin/cli/commands.ts](../../apps/api/src/modules/platform-admin/cli/commands.ts), [src/cli/platform-admin.ts](../../apps/api/src/cli/platform-admin.ts)                                              | CLI                                                                  |
| [identity/application/onboarding.ts](../../apps/api/src/modules/identity/application/onboarding.ts)                                                                                                             | Restaurant-side invitation acceptance and password reset             |
| [tenants/index.ts](../../apps/api/src/modules/tenants/index.ts)                                                                                                                                                 | Tenant-status enforcement primitive                                  |
| [web/src/app/invite/](../../apps/web/src/app/invite/page.tsx), [web/src/app/reset-password/](../../apps/web/src/app/reset-password/page.tsx), [web/src/lib/link-token.ts](../../apps/web/src/lib/link-token.ts) | Activation and reset pages                                           |
| [test/platform/](../../apps/api/test/platform/) (8 files), [test/helpers/platform.ts](../../apps/api/test/helpers/platform.ts)                                                                                  | Tests                                                                |

Modified:

- **Configuration:** [packages/config](../../packages/config/src/index.ts) adds the platform settings and their
  guards. Also [.env.example](../../.env.example) and [CI env](../../.github/workflows/ci.yml).
- **Wiring:** [app.ts](../../apps/api/src/app.ts) mounts the platform router before the staff guard.
  [server.ts](../../apps/api/src/server.ts) creates the platform pool, and [deps.ts](../../apps/api/src/app/deps.ts)
  carries it.
- **Database and types:** [schema.ts](../../apps/api/src/infrastructure/database/schema.ts),
  [migrator.ts](../../apps/api/src/infrastructure/database/migrator.ts) and
  [roles.ts](../../apps/api/src/infrastructure/database/migrations/roles.ts).
- **Role creation:** [bootstrap.ts](../../apps/api/src/infrastructure/database/bootstrap.ts),
  [reset-dev.ts](../../apps/api/src/infrastructure/database/reset-dev.ts),
  [01-roles.sh](../../infra/compose/postgres/init/01-roles.sh) and
  [compose.yaml](../../infra/compose/compose.yaml) create `rp_platform`.
- **Security infrastructure:** [cookies.ts](../../apps/api/src/infrastructure/security/cookies.ts),
  [rate-limit.ts](../../apps/api/src/infrastructure/security/rate-limit.ts),
  [access-context.ts](../../apps/api/src/shared/types/access-context.ts) and
  [express-augment.ts](../../apps/api/src/shared/http/express-augment.ts).
- **Suspension enforcement:** [sessions.ts](../../apps/api/src/modules/identity/application/sessions.ts) (staff),
  [qr-ordering](../../apps/api/src/modules/qr-ordering/index.ts) and
  [qr-ordering/sessions.ts](../../apps/api/src/modules/qr-ordering/sessions.ts) (guests), and
  [storefront.ts](../../apps/api/src/modules/online-orders/application/storefront.ts).
- **Identity:** [passwords.ts](../../apps/api/src/modules/identity/application/passwords.ts) adds a shared password
  policy, and [identity routes](../../apps/api/src/modules/identity/http/routes.ts) add the public link endpoints.
- **Tooling and i18n:** `package.json` (`platform` script), the test harness, `vitest.config.ts`,
  `global-setup.ts`, and the i18n catalogues (+33 keys each).

Not modified: the marketing app, the design system, the audit, and the Phase 1 report.

## 4. Database migrations

**`2026120201_platform_foundation`** (forward-only). It adds:

| Object                           | Notes                                                                                                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenants` + columns              | `legal_name`, contact name/email/phone, `notes`, `suspended_at`/`suspended_reason` (CHECK: set iff suspended), `created_by_operator_id`, `updated_at`, `version`              |
| `locations` + columns            | `address`, `phone`                                                                                                                                                            |
| `subscriptions` + columns        | `created_by_operator_id`, `note` (history = rows, as before)                                                                                                                  |
| `platform_operators`             | role, status `pending_setup / active / disabled`, Argon2id hash, sealed TOTP secret, last TOTP step, lockout. CHECK: **active ⇒ password AND TOTP**.                          |
| `platform_operator_setup_tokens` | One-time setup or recovery links (hash only, 24 h, one open per operator)                                                                                                     |
| `platform_recovery_codes`        | SHA-256 hashes, single use                                                                                                                                                    |
| `platform_sessions`              | Separate from `staff_sessions`. Pending/verified MFA, step-up time, attempt counter.                                                                                          |
| `platform_audit_events`          | actor, operator, action, outcome, target, tenant/branch, before/after, reason, request id, IP, UA. **Trigger rejects UPDATE/DELETE/TRUNCATE for every role, owner included.** |
| `platform_idempotency_records`   | per operator + scope + key                                                                                                                                                    |
| `user_invitations`               | tenant + branch + email + role, hash only, expiry, accept/revoke. One open invitation per branch+email.                                                                       |
| `password_reset_tokens`          | user, issuing context, hash only, expiry, used/revoked                                                                                                                        |

**`rp_platform` role.** `NOBYPASSRLS`, not the owner, `statement_timeout` 5 s.

- **Read and write across tenants:** `tenants`, `locations`, `subscriptions`.
- **Insert only:** `tax_rates`, `menus`.
- **Read only:**
  - `location_memberships`, `entitlement_overrides`, plans, brands
  - `users` columns `id`, `email`, `display_name`, `status`, `created_at` (no `password_hash`)
- **`staff_sessions.revoked_at` only** (for suspension).
- **Its own tables:** the platform tables, invitations and reset tokens.
- **Nothing else:** no orders, order items, kitchen, payments, receipts, online orders, customer contacts, menu
  items/images, QR or storefront tokens, or the tenant audit trail.
- **Operator records:** it cannot insert operators or change an operator's email or role.

A permissive `platform_access` RLS policy is added **only** on the allow-listed tables. Existing tenant policies are
unchanged.

**Restaurant runtime role.** All privileges on the new `platform_*` tables are revoked (default privileges had granted
them). It cannot delete invitation or reset history.

**Migration testing:** every test run applies all 10 migrations to a fresh database. The suite passes.

**Existing local databases:** the migration needs the `rp_platform` role to exist. A fresh `db:reset` creates it if
`DATABASE_PLATFORM_PASSWORD` is set in `.env`. An existing compose volume needs it created once by a superuser:

```sql
CREATE ROLE rp_platform LOGIN PASSWORD '…' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
GRANT CONNECT ON DATABASE restaurant_platform TO rp_platform;
```

## 5. Platform authentication design

- **Where:** `/api/v1/platform/*`, mounted only when `PLATFORM_ADMIN_ENABLED=true`. It answers only when the
  `Host` header is in `PLATFORM_ADMIN_HOSTS` (e.g. `admin.insyokuten.jp`); on every other host it is 404. Gating
  uses the proxy-set `Host`, **not** `X-Forwarded-Host`.
  - A spoofing bypass of this gate was found during this phase and fixed. A regression test covers it.
- **Cookie:**
  - `__Host-rp_psid`: HttpOnly, Secure, SameSite=Strict, host-only.
  - Its own session table and its own CSRF derivation.
  - A staff cookie is never read on platform routes, and a platform cookie is never read on restaurant routes. Both
    directions are tested.
- **Sign-in:**
  1. `POST /auth/login` (email, password) creates a **pending** session (5 min) that can only do MFA or log out.
  2. `POST /auth/mfa` (TOTP code or recovery code) **rotates** the token and starts the verified session (idle
     15 min, absolute 8 h).
- **Lockout:**
  - 5 failures (password **or** second factor) lock the operator for 15 minutes.
  - 5 wrong codes revoke the pending session.
  - Rate limits: login 20/10 min per IP and 5/5 min per email; MFA 5/5 min per session; setup 10/10 min per IP;
    mutations 60/min per session.
- **Step-up:** `POST /auth/reauth` (password + TOTP) opens a 10-minute window. It is required for suspend,
  reactivate and plan changes. Login counts as fresh authentication.
- **Mutations:** each requires an Origin in `PLATFORM_ADMIN_ORIGINS` plus `X-CSRF-Token`.
- **Errors:** unknown email, wrong password and locked account give the same answer, with dummy Argon2 work for
  unknown emails.
- **Audit:**
  - Logins, MFA (success and failure), step-up, logout and denied permission checks are recorded.
  - Secrets are never recorded: no passwords, tokens, links, TOTP secrets or recovery codes.

## 6. MFA implementation

- **TOTP:** RFC 6238, SHA-1, 30 s, 6 digits, ±1 step. It is verified against the RFC 6238 and RFC 4226 test vectors.
  - **Replay protection:** the last accepted step is stored, and that code or any earlier one is refused.
- **Secrets at rest:** AES-256-GCM under `PLATFORM_MFA_KEY` (32 bytes, from the secret manager).
  - The operator id is associated data, so a secret copied onto another row does not decrypt.
  - Tampering, a wrong key and a wrong owner are all rejected (tested).
- **Enrolment happens in the one-time setup.** Steps:
  1. `setup/begin` offers a fresh secret and otpauth URI.
  2. `setup/complete` needs a valid code from that secret plus the new password.
  3. Both factors activate together, all old sessions are revoked, and 10 recovery codes are returned **once**.
- **Recovery codes:** 10 × 12 characters (60 bits each), stored as SHA-256 hashes, consumed atomically.
- **Recovery procedure:** if an operator loses their authenticator, an infrastructure holder runs `operator:reset`
  (migrator credential, environment confirmation, written reason). It cancels the password, TOTP, recovery codes
  and sessions and issues a new setup link. This is the "break-glass" path. It lives outside the application, so
  there is no in-app backdoor.
  - The last active super admin cannot be disabled.
  - The spec recommends at least two super admins.

## 7. Role and permission enforcement

| Permission                                                                           | Super Admin | Operations Admin | Support | Routes (2A)                                 |
| ------------------------------------------------------------------------------------ | :---------: | :--------------: | :-----: | ------------------------------------------- |
| `platform.view`                                                                      |      ✓      |        ✓         |    ✓    | plans, restaurants list/detail, audit       |
| `restaurants.create`                                                                 |      ✓      |        ✓         |         | create restaurant, add branch               |
| `restaurants.suspend`                                                                |      ✓      |   ✓ (+step-up)   |         | suspend, reactivate                         |
| `subscriptions.manage`                                                               |      ✓      |   ✓ (+step-up)   |         | change plan                                 |
| `accounts.invite`                                                                    |      ✓      |        ✓         |    ✓    | issue / re-issue / revoke owner invitations |
| `accounts.manage`                                                                    |      ✓      |        ✓         |         | owner password-reset link                   |
| `restaurants.edit`, `restaurants.close`, `entitlements.override`, `operators.manage` |  per spec   |     per spec     |    —    | defined, no routes yet                      |

- Each route checks a **permission** at the edge, and the use case checks again, so the CLI is covered too.
- MFA must be complete before any permission applies.
- Denials (403) are written to the platform audit trail.
- The full **route × role matrix** is tested: 36 cells.

## 8. Provisioning transaction design

**Input**, validated by one Zod schema shared by the API and the CLI:

- **restaurant:** display name (required); legal name, contact person/email/phone and notes (optional).
- **branch:** name; optional address and phone; IANA time zone (default `Asia/Tokyo`).
- **subscription:** plan `basic` | `standard` only; status `active` | `trial`; optional start/end; note.
- **owner:** email; optional name.
- **brandId:** optional when exactly one brand exists.

**One transaction on `rp_platform`**:

1. Idempotency record.
2. Tenant.
3. Branch.
4. Tax rates: standard 10%, reduced 8%. These match all existing branches and are pending tax sign-off.
5. All-Day menu, the same shape the menu-scheduling migration uses.
6. Subscription on the latest version of the chosen catalogue plan.
7. Owner invitation.
8. Audit events: restaurant created, branch created, subscription assigned, invitation issued.

**Atomicity:** a fault injected after any step leaves **no** rows anywhere, including audit rows. This was tested
step by step against superuser counts.

**Idempotency:**

- Keyed by operator + scope + `Idempotency-Key`.
- A retry returns the same ids with `Idempotent-Replayed: true`.
- A concurrent duplicate waits on the key and then replays.
- The same key with a different body gets 409.
- The **stored response never contains the activation link**: a replay returns `activationUrl: null`. A lost link
  is replaced by issuing a new invitation.

**Plans:** only the Phase 1 catalogue. Premium and any legacy dev-only plan rows are refused, and fixtures are not used.

**Brand:** a fresh production database has no brand row. FORRES creates its white-label brand once with
`brand:create` (bootstrap CLI, audited). No hand-written SQL is needed.

**Additional branches:** `POST /restaurants/:id/branches` (idempotent) creates the branch, its own subscription and an
optional owner invitation. Subscriptions remain **per branch**.

**Plan change:** requires step-up.

1. The current subscription is ended (`cancelled`, ends now).
2. A new row starts.
3. History is kept and audited with before/after values and the reason.

## 9. Invitation and activation flow

1. **Delivery.** The link is returned **once** to the issuing operator in the API response or the CLI terminal. It
   is never stored, logged, audited or listed. The token is in the **URL fragment**
   (`https://app…/invite#<token>`), so browsers never send it to any server or access log.
2. **The page.** `/invite` reads the fragment, removes it from the address bar and history, and posts it in a JSON
   body to `POST /public/invitations/lookup` and `/accept`. The page is `noindex` and `no-referrer`.
3. **New email.** The owner chooses a password: minimum 12 characters, not the email, Argon2id. The user and the
   branch membership with the invited role are created.
4. **Existing account** (e.g. an owner of another restaurant). The person must enter that account's **current
   password**. Only the membership is added; the password is never overwritten. A wrong password does not consume
   the link.
5. **Single use.** The open invitation row is locked (`FOR UPDATE`), and acceptance is written once with its user.
   Five concurrent redemptions result in exactly one success, one account and one membership (tested).
6. **Neutral errors.** Expired, revoked, superseded, unknown and malformed links all return the same 404
   `link_invalid`. Lookups and redemptions are rate limited per IP.
7. **Supersession.** Issuing a new invitation for the same branch + email revokes the old one. Inviting an existing
   member is refused (409).
8. **Binding.** An invitation fixes tenant, branch, email and role. The request body is strict, so a redeemer cannot
   change any of these, and an invitation cannot be issued for another restaurant's branch.
9. **Sign-in.** The owner then signs in on the **existing** `/login` and lands in the provisioned branch, with
   entitlements resolved for it. Tested end to end, including creating tables and seeing the All-Day menu.

## 10. Password recovery flow

1. An authorised operator (`accounts.manage`, i.e. not Support) issues a reset link for a **restaurant owner**.
   - Limited to 5 per user per hour.
   - Previous open links for that user are revoked.
   - Expires in 30 minutes, single use, shown once.
2. The owner opens `/reset-password#<token>`. The page shows a masked email and asks for a new password.
3. On success:
   - a new Argon2id hash is stored and lockout is cleared;
   - **every staff session of that user is revoked**, and their sockets are dropped;
   - any other open reset link is revoked;
   - the reset is written to the restaurant's audit trail.
4. Operators never see or set passwords. There is no "set password" action.
5. **Self-service "forgot password"** (the owner asking for a link) is **not** offered. Without an email provider
   it could only be a no-op. It depends on Q8.

## 11. CLI operation

**Run.** Locally: `pnpm --filter @restaurant-platform/api platform <command>`. Deployed: an **interactive** one-off
task in the API image, `node dist/cli/platform-admin.js <command>` (e.g. `ecs execute-command … --interactive`).

**Environment.** The CLI needs the same environment as the API:

- `APP_ENV`
- `PLATFORM_MFA_KEY`
- `DATABASE_PLATFORM_*`
- `RESTAURANT_APP_URL`
- for bootstrap commands, additionally `DATABASE_MIGRATOR_*`

**Safety rules built in:**

- Bootstrap commands need `--confirm-env <APP_ENV>` and a typed `yes`.
- Operator commands sign in with email + password + TOTP and apply the operator's permissions, exactly like the API.
  They log out at the end.
- One-time secrets are printed **once** to an interactive terminal. If stdout is not a TTY the command refuses
  **before changing anything**. Do not wrap the CLI in anything that captures output to logs.
- Unexpected errors print only an error class, never connection strings.

**Pilot onboarding, step by step:**

1. Apply migrations (`db:migrate`) with `APP_ENV=production` and `DATABASE_SSL_MODE=verify-full`.
2. Create the brand once:

   ```
   brand:create --name "<FORRES brand>" --mark "<1-2 chars>" --color "#RRGGBB" --host app.insyokuten.jp --confirm-env production
   ```

3. Create two super admins:

   ```
   operator:create --email … --name … --role super_admin --confirm-env production
   ```

   Hand each setup code to its operator over a trusted channel.

4. Each operator runs `operator:setup`. They add the shown secret to an authenticator app, choose a password and
   store the 10 recovery codes offline.
5. Write the restaurant file. Example `restaurant.json`:

   ```json
   {
     "restaurant": {
       "name": "…食堂",
       "legalName": "株式会社…",
       "contactName": "…",
       "contactEmail": "…"
     },
     "branch": { "name": "本店", "address": "…", "timeZone": "Asia/Tokyo" },
     "subscription": { "planCode": "basic" },
     "owner": { "email": "owner@…", "displayName": "…" }
   }
   ```

6. Provision it:

   ```
   restaurant:create --input restaurant.json
   ```

   The CLI prints an idempotency key; after a network error, re-run with `--idempotency-key <same>`.

7. Send the printed activation link to the owner through the agreed channel. It is valid for 72 hours.
8. **Afterwards:**
   - `restaurant:show --tenant <id>` shows status, branches, plans, effective features, owners and invitation
     status.
   - A lost link: `invitation:create`.
   - A lost owner password: `password-reset:create --user <id>`.
   - Suspend or reactivate: `restaurant:suspend` / `restaurant:reactivate`.
   - A lost authenticator: `operator:reset` (infrastructure holder).

## 12. Test results

Run locally against PostgreSQL 18 and Redis 8 (Docker).

| Check                                      | Result                                                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phase 1 baseline before changes            | 395 / 395                                                                                                                                                                                        |
| `pnpm test`                                | **API 589 / 589 (36 files)**, marketing 13 / 13. The full API suite ran 3× (the last after the host-gate fix); all green.                                                                        |
| New tests                                  | 194 in total: `mfa-primitives` 16, `platform-auth` 27, `platform-db-role` 31, `platform-rbac` 40, `provisioning` 30, `owner-onboarding` 17, `suspension` 12, `cli` 9, platform config guards +12 |
| Regression suites (unchanged, passing)     | tenant isolation, branch isolation (45), POS/dine-in flow, QR ordering, kitchen, Floor, cash checkout, entitlements, menu scheduling, online pickup/delivery, WebSocket, Redis outage            |
| Migrations on a fresh database             | All 10 applied by the test bootstrap on every run                                                                                                                                                |
| `pnpm typecheck` / `lint` / `format:check` | Pass (all 6 packages)                                                                                                                                                                            |
| i18n parity (`check:i18n`)                 | Pass: 782 keys (+66)                                                                                                                                                                             |
| `pnpm build`                               | Pass (contracts, config, marketing, web incl. `/invite` and `/reset-password`, api incl. `dist/cli`, worker)                                                                                     |
| `pnpm audit --prod`                        | **No known vulnerabilities**                                                                                                                                                                     |
| `pnpm audit` (incl. dev)                   | 1 critical + 2 moderate, **dev-only** (eslint → `cross-spawn`, `minimatch`). Unchanged from Phase 1; waits for the 14-day release-age window.                                                    |
| Compiled artifacts                         | `dist/cli/platform-admin.js` runs, refuses non-TTY secret output before acting; `dist/server.js` refuses `PLATFORM_ADMIN_ENABLED=true` without key/hosts/origins/password                        |

Acceptance criteria:

| #   | Criterion                                 | Evidence                                                                                 |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | Super admin securely bootstrapped         | `cli.test.ts` (env confirmation, yes, one-time code, setup), `platform-auth` setup tests |
| 2   | Login requires MFA                        | Pending session refused everywhere; wrong/replayed codes refused                         |
| 3   | Unauthorised access rejected              | Host gating, staff cookie, CSRF/Origin, spoofed host, disabled plane                     |
| 4   | Permissions follow the role matrix        | 36-cell route × role matrix; step-up checks                                              |
| 5   | Narrow DB privileges                      | 31 direct-SQL boundary tests                                                             |
| 6   | Creation atomic and idempotent            | Fault injection at 6 steps; replay; 4 concurrent duplicates; key reuse                   |
| 7   | Correct plan assigned                     | Basic/Standard entitlements resolved; Premium refused                                    |
| 8   | Invitations secure, expiring, single-use  | Single use, expiry, revocation, supersession, 5-way concurrency, hash-only storage       |
| 9   | Owner activates and uses the existing RMS | End-to-end test (owner login, tables, menus)                                             |
| 10  | Owner password recovery                   | Reset, old sessions revoked, reuse/expiry/supersession refused, Support refused          |
| 11  | Platform administration audited           | Per-entity events, denials, failures; append-only even for the owner                     |
| 12  | Tenant and branch isolation intact        | Existing suites green; cross-tenant invitation tests                                     |
| 13  | Existing restaurant workflows functional  | All 395 pre-existing tests green                                                         |
| 14  | No demo credentials or manual SQL         | Brand, operators, restaurants, owners all via audited services/CLI                       |
| 15  | Tests and builds pass                     | Above                                                                                    |
| 16  | Open decisions documented                 | [§14](#14-unresolved-forres-decisions)                                                   |

**Not done:**

- **Browser testing.** No browser tests exist in the repository. The two pages are verified by typecheck, lint, i18n
  parity and the production build only, and their API calls are covered by integration tests.
- **CLI against the local development database.** The CLI was not run there, because that would have mutated the
  developer's data. It was tested through its real command runner against the test database, and the compiled entry
  point was smoke-tested.

## 13. Remaining risks

- **Copy-link delivery is an insider risk.** The operator who issues an activation or reset link could use it
  themselves. Every issuance is audited, and email delivery to the owner removes this risk (Q8).
- **No admin UI yet.** The CLI is the operator interface for the pilot. Platform login/MFA screens are not built,
  because the CLI covers the flow.
- **Not implemented from the MVP spec:**
  - dashboard counts
  - restaurant profile edit
  - owner account disable/enable
  - subscription-level suspend/reactivate
  - entitlement overrides
  - restaurant close
  - operator-management API (operators are CLI-only)
  - WebAuthn
- **Suspension timing.** Only _immediate_ suspension exists. When the CLI suspends, staff HTTP access stops
  immediately; open sockets drop at the next 30-second revalidation, since the CLI has no socket server.
- **No owner self-service password recovery.** A locked-out owner must contact FORRES.
- **Default tax rates (10% / 8%) are unconfirmed.** They are assumptions pending the tax sign-off (Q6). Owners can
  add rates.
- **`PLATFORM_MFA_KEY` rotation.** No rotation tooling exists. Rotating the key needs a re-encryption job; until
  then, rotation = reset each operator via `operator:reset`.
- **Network restriction.** The admin host IP/VPN restriction (spec security §7) is an infrastructure task.
- **Dev-only advisory.** CI's full `pnpm audit --audit-level=high` still fails on the dev-only `cross-spawn`
  advisory until about 2026-12-12 (Phase 1 note).
- **Existing local databases** need the `rp_platform` role once (see [§4](#4-database-migrations)).

## 14. Unresolved FORRES decisions

| #   | Decision                                                                                                         | Affects                                           |
| --- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Q8  | Copy-link delivery acceptable for the pilot, or system email (provider, sender domain)?                          | Invitation/reset delivery, self-service reset     |
| Q10 | Suspend immediately or at business-day close? Grace period for expired subscriptions? Behaviour for open tables? | Scheduled suspension on top of the primitive      |
| Q11 | Which FORRES staff get which platform role? Restrict `admin.insyokuten.jp` to office IPs/VPN?                    | First `operator:create` runs; load balancer       |
| Q12 | Plan matrix confirmation; Premium contents                                                                       | Catalogue (Premium still not created)             |
| —   | Brand values: display name, 1–2 character mark, colour, restaurant app host(s)                                   | `brand:create` before the first restaurant        |
| —   | Required restaurant fields (is legal name / contact mandatory?) and terms acceptance at activation               | Provisioning input, activation page               |
| Q6  | Default tax rates and receipt fields                                                                             | Provisioned tax rates                             |
| Q9  | Hosting ownership                                                                                                | Secret manager for `PLATFORM_MFA_KEY`, deployment |

## 15. Readiness for the FORRES Admin UI

**Ready to start.** The APIs behind the core screens exist and are tested:

- sign-in + MFA + step-up
- restaurant list and detail (branches, plans, effective features, owners, invitation status)
- create-restaurant wizard (idempotent)
- add branch
- change plan
- issue/revoke invitations
- reset links
- suspend/reactivate
- audit log

Before or alongside the UI, small APIs are still needed for:

- dashboard counts
- profile edit (`version`)
- owner disable/enable
- subscription-level suspend

The UI also needs a host and a deploy target for `admin.insyokuten.jp`, which depends on infrastructure (Q9).

## 16. Recommended next phase (2B)

1. **Staging dry run of the pilot onboarding** with the CLI. This requires the infrastructure track (I-1…I-3: hosting,
   managed PostgreSQL/Redis, secret manager for `PLATFORM_MFA_KEY` and DB credentials).
2. **Remaining platform MVP APIs:** dashboard counts, profile edit, owner disable/enable, subscription suspend.
   Then the **FORRES Admin UI** on these APIs (Japanese first).
3. **Staff management for owners (B-05).** It reuses the invitation and reset services (`issued_by_kind = 'staff'` is
   already in the schema).
4. **Restaurant settings (B-06) → daily close (B-07) → settled-bill void → receipt template** (after Q6).
5. **Email delivery** of invitations and resets once Q8 is decided. This also enables owner self-service reset.
6. **Housekeeping:**
   - Remove the `engine.io` release-age exclusion (after 2026-12-03).
   - Refresh `cross-spawn` (after 2026-12-12).

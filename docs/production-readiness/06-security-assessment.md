# 06 — Security assessment

Scope:

- code review of `apps/api`, `apps/worker`, `packages/config`, the migrations and the web login/realtime clients
- the existing security test suite ([security.test.ts](../../apps/api/test/security/security.test.ts)), run and passing
- `pnpm audit --prod`

No penetration test and no browser-based testing was performed. An external penetration test is listed as a
pre-launch item in the project's own roadmap.

## Verified controls (strengths)

| Control                  | Evidence                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant isolation         | FORCE RLS on every tenant table; context set transaction-locally (`set_config(..., true)`); fails closed without context. Tested over HTTP and directly in SQL.       |
| Least-privilege DB roles | migrator (owner), app (no DDL / no BYPASSRLS / cannot UPDATE payments, receipts or audit; cannot write plans, brands or overrides), relay (outbox only). Tested.      |
| Passwords                | Argon2id (m=19 MiB, t=2); dummy verification for unknown emails (no account enumeration by timing). Tested.                                                           |
| Sessions                 | 256-bit random tokens, SHA-256 stored, idle + absolute expiry, server-side revocation, role re-read on every request, socket disconnect on logout. Tested.            |
| Lockout and rate limits  | 10 failures → 15 min lock; login per IP/email; Redis limiter with in-memory fallback.                                                                                 |
| CSRF                     | HMAC(session) token + Origin allow-list on every unsafe method; `SameSite=Lax`, `HttpOnly`, `__Host-` cookies when secure. Tested.                                    |
| Input validation         | Zod strict objects everywhere reviewed; unknown fields rejected; 64 KB JSON limit.                                                                                    |
| SQL injection            | Kysely parameterized queries; raw SQL only in migrations with validated role identifiers.                                                                             |
| Order / price tampering  | Server prices, tax, availability and fees; reviewed-total comparison. Tested.                                                                                         |
| Payment idempotency      | Idempotency records in the same transaction; partial unique indexes for one settlement. Concurrency tested.                                                           |
| QR security              | Session-bound guest tokens, revocation at checkout, 4 h expiry, QR reissue. Tested.                                                                                   |
| File uploads             | Magic-byte detection, pixel limit, `failOn: warning`, always re-encoded to WebP, metadata stripped, tenant-prefixed opaque keys enforced by CHECK constraint. Tested. |
| Audit                    | Append-only for the runtime role; written in the same transaction; contact-data views audited.                                                                        |
| Logging                  | Pino redaction of cookies, auth, CSRF, password and token fields.                                                                                                     |
| Production config guards | Refuse insecure cookies, non-TLS DB/Redis, `static_demo`, non-S3 storage in staging/prod (**untested**, see S-H4).                                                    |
| Secret scanning          | gitleaks in CI; `.env` is git-ignored (verified not tracked).                                                                                                         |
| Supply chain             | `minimumReleaseAge` 14 days; allow-listed install scripts; Dependabot.                                                                                                |

## Findings

### High

| ID   | Finding                                                                                                                                                                                                                                | Evidence                                                                                                                     | Recommendation                                                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-H1 | **No platform-admin plane.** Onboarding and support would require direct database access with migrator/superuser credentials. This bypasses RLS, least privilege and auditing, and has no MFA.                                         | platform-admin README only; provisioning only in fixtures                                                                    | Build the admin MVP with MFA, `rp_platform` role and platform audit ([04](04-platform-admin-spec.md)). Until then, any manual provisioning is a documented, two-person, logged procedure. |
| S-H2 | **No account recovery or deactivation path.** A compromised or departed employee's account cannot be disabled, and sessions cannot be revoked, without DB access.                                                                      | no staff/identity routes beyond login/logout/me                                                                              | B-04, B-05: deactivate (revokes sessions + sockets), reset links                                                                                                                          |
| S-H3 | **Known high-severity DoS** in `engine.io` < 6.6.12 (GHSA-v775-f652-7rv6) via `socket.io`.                                                                                                                                             | `pnpm audit --prod`                                                                                                          | Upgrade; re-run WebSocket tests (B-11)                                                                                                                                                    |
| S-H4 | **Guards depend on `APP_ENV`, which defaults to `development`.** A deployment that omits it runs with every staging/production guard off. The dev seed (published demo password) would also run against whatever DB the env points to. | [packages/config](../../packages/config/src/index.ts), [seed-dev.ts](../../apps/api/src/infrastructure/database/seed-dev.ts) | Require explicit `APP_ENV` when `NODE_ENV=production`; seed requires explicit opt-in + local host; unit-test every guard (B-10)                                                           |
| S-H5 | **No MFA for anyone.** It is mandatory for platform admins before production.                                                                                                                                                          | —                                                                                                                            | TOTP for operators (P0); optional for owners (P2)                                                                                                                                         |

### Medium

| ID   | Finding                                                                                                                                                                     | Evidence                                                                   | Recommendation                                                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| S-M1 | **Branch isolation is application-enforced and untested.** RLS is tenant-level only. Review found consistent `location_id` checks at entry points, but no two-branch tests. | all policies `tenant_id = current_tenant_id()`; fixtures have one location | Two-branch HTTP + socket test suite (B-12). Optionally add `location_id` to the RLS context later.        |
| S-M2 | **Tenant suspension enforced only at login.** Existing sessions (≤ 12 h), sockets, QR and storefront continue. Some dine-in mutations are not entitlement-gated.            | `tenant_inactive` only in `sessions.ts`                                    | Central enforcement (B-14)                                                                                |
| S-M3 | **Delivery cost abuse** once a paid provider is enabled: re-geocoding per quote, per-IP limits only, no bot protection, postal-code precision accepted.                     | [05](05-delivery-validation.md)                                            | D-02…D-04                                                                                                 |
| S-M4 | **QR remote ordering is an accepted risk** (ADR-0008). Anyone with a photo of a table QR can add items to that table's bill until checkout.                                 | [qr-ordering.md](../security/qr-ordering.md)                               | Confirm FORRES accepts this for the pilot. Optional future mode: staff confirms a table's first QR order. |
| S-M5 | **Customer PII retention undefined**: online contacts and coordinates are kept indefinitely; no purge job (APPI).                                                           | `online_order_contacts`                                                    | FORRES retention policy → purge job (P1 for Milestone B)                                                  |
| S-M6 | **Login with several memberships silently selects the lowest location id.** Not a leak, but it can put a multi-branch user on the wrong branch's screens.                   | `sessions.ts` membership selection                                         | Branch selector (B-12)                                                                                    |
| S-M7 | **No security event alerting**: login-failure spikes and lockouts are only logged.                                                                                          | `logger.warn("login failed")`                                              | Alert rule on log-based metric ([07](07-infrastructure-assessment.md))                                    |

### Low

| ID   | Finding                                                                                                                                        | Recommendation                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| S-L1 | Outbox, idempotency records, expired staff/guest sessions and tracking tokens are never pruned (growth; old IP addresses retained).            | Scheduled cleanup in the worker (P2)                                            |
| S-L2 | `DATABASE_IDLE_IN_TX_TIMEOUT_MS` appears in `.env.example` but is not part of the config schema. It has no effect.                             | Wire it into the pool (`idle_in_transaction_session_timeout`) or remove it      |
| S-L3 | Public OSM tile server used by default for the staff map.                                                                                      | Production tile provider via `NEXT_PUBLIC_MAP_TILE_URL`                         |
| S-L4 | Brand-leak check is skipped locally when `BRAND_DENYLIST` is unset; effectiveness depends on a CI repository variable not visible in the repo. | Confirm the CI variable is set; fail the CI job if it is empty on `main`        |
| S-L5 | Session absolute timeout (12 h) and idle (30 min) are shared by personal and shared devices.                                                   | Separate device-session policy later; tune absolute timeout for kitchen screens |

## Cross-tenant and cross-branch manipulation test status

| Scenario                                                                             | Status                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Tenant B owner uses tenant A session/order IDs over HTTP                             | **Tested, passes** (404/blocked)                  |
| Tenant B context cannot read or write tenant A rows in PostgreSQL                    | **Tested, passes**                                |
| Guest bound to one dining session; previous party's phone cannot order on next party | **Tested, passes**                                |
| Branch B staff uses branch A IDs (same tenant)                                       | **Not tested**. Code review suggests blocked.     |
| Platform operator vs staff session separation                                        | Not applicable yet (no platform plane)            |
| Socket room join is server-assigned (no client-chosen rooms)                         | Code reviewed; realtime tests cover authorization |

## Pre-launch security tasks

1. S-H3 (upgrade), S-H4 (APP_ENV + guard tests) — immediate, S.
2. S-H1/S-H5 platform admin with MFA; S-H2 account lifecycle.
3. S-M1 two-branch tests; S-M2 suspension.
4. External penetration test of the pilot environment (scope: staff app, QR, storefront, admin), plus an OWASP ASVS
   L2 self-review. The project's roadmap already lists both.
5. Incident runbook: account compromise, data exposure, provider key leak.

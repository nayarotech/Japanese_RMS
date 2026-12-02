# Phase 1 — Production foundation and security

**Date:** 2026-12-01 · **Baseline:** [production-readiness audit](../production-readiness/README.md) (unchanged, kept as
the historical baseline) · **State:** implemented and verified locally; **not committed, not deployed**.

Phase 1 closes the immediate security and production-foundation blockers from the audit. It does **not** make the
RMS ready for a paying restaurant on its own. Provisioning, platform admin, account lifecycle, daily close and
hosting remain (see [§10](#10-remaining-production-blockers)).

## Summary

| Item                                                 | Audit ref           | Result                                                                                                       |
| ---------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Socket.IO / engine.io advisory                       | B-11, S-H3, A-1     | **Fixed.** A second high advisory (`ws`) appeared after the audit; also fixed. `pnpm audit --prod` is clean. |
| `APP_ENV` default and production configuration       | B-10, S-H4, A-2     | **Fixed.** `APP_ENV` is required; unsafe combinations fail at startup (44 tests).                            |
| Development seed / fixtures reaching a real database | B-10, S-H4          | **Fixed.** Seed, reset, fixtures and migrations have explicit guards (tested, plus live script checks).      |
| Production plan catalogue                            | B-01, A-3           | **Done.** Forward-only migration ships Basic and Standard. Premium is not created (unapproved).              |
| Branch isolation                                     | B-12, S-M1, A-4     | **Tested (45 tests). Two isolation defects found and fixed.** Branch switcher documented, not built.         |
| Redis outage takes the API down                      | R-1, R-3, A-16      | **Fixed.** Readiness is DB-only; rate limits stay enforced in memory; POS works without Redis.               |
| Entitlement bypass on dine-in writes                 | A-20, S-M2 (partly) | **Fixed** for 11 routes, using the existing policy. Tenant-suspension enforcement (B-14) remains.            |

Test suite: **267 → 395 API tests, all passing** (three full runs), plus typecheck, lint, format and every production
build.

---

## 1. Audit findings addressed

| Finding                 | What was wrong                                                                                                                          | What changed                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| B-11 / S-H3             | `engine.io` 6.6.11 (GHSA-v775-f652-7rv6, high)                                                                                          | Upgraded to 6.6.12 ([§4](#4-dependency-updates))                                                                             |
| _new since audit_       | `ws` 8.21.3 (GHSA-37g9-w4hg-h9qr, high), in the API **and** the web app's production tree                                               | Upgraded to 8.23.0                                                                                                           |
| B-10 / S-H4             | `APP_ENV` defaulted to `development`, which silently disabled every production guard                                                    | `APP_ENV` required; `NODE_ENV=production` must pair with staging/production; extra guards ([§5](#5-configuration-hardening)) |
| B-10                    | Seed defaulted to development and could write demo accounts (published password) to any database                                        | Seed/reset require explicit `APP_ENV=development`, a loopback host, no TLS and (seed) no real accounts                       |
| B-01                    | Plans existed only in dev fixtures → a fresh production DB denies every feature                                                         | Migration `2026120101_plan_catalogue` ([§3](#3-database-migrations))                                                         |
| B-12 / S-M1             | No two-branch test existed                                                                                                              | 45-test suite with one tenant and three branches ([§6](#6-branch-isolation-tests))                                           |
| B-12 (found by Phase 1) | Another branch's table/menu-item update returned `409 version_conflict`, not 404; table deactivation revealed occupancy across branches | Branch-scoped existence check → 404                                                                                          |
| R-1                     | `/health/ready` failed when Redis was down → a Redis blip removes every API replica from the load balancer                              | Readiness = PostgreSQL only; new `/health/deps` for alerting                                                                 |
| R-3                     | Rate-limited requests waited on Redis reconnects: **login took ≈12 s** during an outage                                                 | Limiters go straight to the in-memory insurance limiter while Redis is not connected                                         |
| A-20 / S-M2             | 11 dine-in writes/reads skipped the entitlement check their sibling routes perform                                                      | Same feature key as siblings ([§7](#7-reliability-and-enforcement-fixes))                                                    |
| 07 "dev defaults" table | No guard for `http://`/localhost public origins; template secrets accepted in production                                                | Both guarded                                                                                                                 |

## 2. Exact files changed

Application code:

| File                                                                                                                                                                     | Change                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [packages/config/src/index.ts](../../packages/config/src/index.ts)                                                                                                       | `APP_ENV` required; NODE_ENV consistency rule; new deployed-environment guards; `deployedEnvProblems()` exported for tests                 |
| [apps/api/src/infrastructure/database/environment-guard.ts](../../apps/api/src/infrastructure/database/environment-guard.ts) (new)                                       | Guards for seed/reset (local dev DB only), fixtures (dev/test only) and migrations (explicit env, TLS when deployed)                       |
| [apps/api/src/infrastructure/database/migrations/2026120101_plan_catalogue.ts](../../apps/api/src/infrastructure/database/migrations/2026120101_plan_catalogue.ts) (new) | Production plan catalogue                                                                                                                  |
| [apps/api/src/infrastructure/database/migrator.ts](../../apps/api/src/infrastructure/database/migrator.ts)                                                               | Registers the new migration                                                                                                                |
| [apps/api/src/infrastructure/database/migrate-cli.ts](../../apps/api/src/infrastructure/database/migrate-cli.ts)                                                         | Uses the migration guard                                                                                                                   |
| [apps/api/src/infrastructure/database/seed-dev.ts](../../apps/api/src/infrastructure/database/seed-dev.ts)                                                               | Local-DB guard; refuses a database with non-fixture accounts                                                                               |
| [apps/api/src/infrastructure/database/reset-dev.ts](../../apps/api/src/infrastructure/database/reset-dev.ts)                                                             | Local-DB guard (this script drops the database)                                                                                            |
| [apps/api/src/infrastructure/database/fixtures.ts](../../apps/api/src/infrastructure/database/fixtures.ts)                                                               | No longer writes plans (the migration owns them; dev-only "premium" removed); environment guard; `addBranchFixture` for multi-branch tests |
| [apps/api/src/app.ts](../../apps/api/src/app.ts)                                                                                                                         | `/health/ready` = DB only; new `/health/deps`                                                                                              |
| [apps/api/src/infrastructure/security/rate-limit.ts](../../apps/api/src/infrastructure/security/rate-limit.ts)                                                           | `rejectIfRedisNotReady: true` (insurance limiter engages immediately)                                                                      |
| [apps/api/src/modules/tables/index.ts](../../apps/api/src/modules/tables/index.ts)                                                                                       | `updateTable`: branch-scoped existence check first                                                                                         |
| [apps/api/src/modules/menus/index.ts](../../apps/api/src/modules/menus/index.ts)                                                                                         | `updateMenuItem`: branch-scoped existence check first                                                                                      |
| [apps/api/src/modules/orders/http/routes.ts](../../apps/api/src/modules/orders/http/routes.ts)                                                                           | Entitlement on item edit/void                                                                                                              |
| [apps/api/src/modules/tables/http/routes.ts](../../apps/api/src/modules/tables/http/routes.ts)                                                                           | Entitlement on session view, request-bill, reopen, table list, QR read/rotate                                                              |
| [apps/api/src/modules/menus/http/routes.ts](../../apps/api/src/modules/menus/http/routes.ts)                                                                             | Entitlement on item update, sold-out toggle, photo upload/delete                                                                           |
| [apps/api/src/modules/storefront/http/routes.ts](../../apps/api/src/modules/storefront/http/routes.ts)                                                                   | Entitlement on logo/cover upload/delete                                                                                                    |
| [apps/api/src/modules/payments/http/routes.ts](../../apps/api/src/modules/payments/http/routes.ts)                                                                       | Comments only (documents why close-empty and receipts stay ungated)                                                                        |
| [pnpm-workspace.yaml](../../pnpm-workspace.yaml), [pnpm-lock.yaml](../../pnpm-lock.yaml)                                                                                 | Security overrides and one release-age exception ([§4](#4-dependency-updates))                                                             |
| [.env.example](../../.env.example)                                                                                                                                       | Notes that `APP_ENV` is required                                                                                                           |

Tests:

| File                                                                                                                                 | Tests | Purpose                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----- | -------------------------------------------------------------------------- |
| [test/config/production-config.test.ts](../../apps/api/test/config/production-config.test.ts) (new)                                  | 44    | Every unsafe configuration fails closed; errors never contain secrets      |
| [test/security/branch-isolation.test.ts](../../apps/api/test/security/branch-isolation.test.ts) (new)                                | 45    | One tenant, three branches: HTTP, lists, references, sockets, plans, login |
| [test/integration/plan-catalogue.test.ts](../../apps/api/test/integration/plan-catalogue.test.ts) (new)                              | 17    | Migration on a brand-new DB, idempotency, history, entitlement resolution  |
| [test/security/entitlement-enforcement.test.ts](../../apps/api/test/security/entitlement-enforcement.test.ts) (new)                  | 17    | Newly gated routes refuse when suspended; wind-down routes stay available  |
| [test/reliability/redis-outage.test.ts](../../apps/api/test/reliability/redis-outage.test.ts) (new)                                  | 5     | API with Redis unreachable                                                 |
| [test/helpers/harness.ts](../../apps/api/test/helpers/harness.ts), [test/helpers/clients.ts](../../apps/api/test/helpers/clients.ts) | —     | Injectable Redis client; `locationId` at login; DELETE with body           |

Not modified: the marketing app, the web app, the design system and branding, and the audit reports.

## 3. Database migrations

**`2026120101_plan_catalogue`** (forward-only, runs as the migrator role):

| Plan code  | Name     | Version | Feature keys                                                                                |
| ---------- | -------- | ------- | ------------------------------------------------------------------------------------------- |
| `basic`    | Basic    | 1       | `table_management`, `dine_in_pos`, `table_qr_ordering`, `kitchen_workflow`, `cash_checkout` |
| `standard` | Standard | 1       | everything in Basic + `online_ordering`, `pickup_ordering`, `delivery_management`           |

- Menu management, lunch/dinner scheduling and the waiter Floor screen are not separate keys. They are gated by
  `dine_in_pos` and `kitchen_workflow`, so both plans include them.
- **Premium is not created.** Its contents are unapproved and would be identical to Standard (audit Q12). Hot Pepper
  is deferred and has no key. No prices are stored; the schema has no price columns.
- **Stable key:** `plans.code`. A plan row is inserted only if the code is missing. Version 1 and its features are
  created only for a plan that has **no** version, so existing history, names and subscriptions are never changed.
  Re-running is a no-op.
- Feature keys are a frozen copy inside the migration. A test asserts each one exists in `FEATURE_REGISTRY`.
- Existing local databases seeded with the old fixtures already have `basic`, `standard` and `premium` with versions,
  so the migration leaves them untouched. The old dev-only `premium` row stays there; it is absent from fresh databases.
- No existing restaurant subscription is changed.

## 4. Dependency updates

| Package     | Before | After  | Advisory                                      | How                                     |
| ----------- | ------ | ------ | --------------------------------------------- | --------------------------------------- |
| `engine.io` | 6.6.11 | 6.6.12 | GHSA-v775-f652-7rv6 (high, DoS)               | `overrides: engine.io@<6.6.12: 6.6.12`  |
| `ws`        | 8.21.3 | 8.23.0 | GHSA-37g9-w4hg-h9qr (high, memory exhaustion) | `overrides: ws@>=8.0.0 <8.23.0: 8.23.0` |

- No direct dependency changed. `socket.io`, `socket.io-client` (4.8.4), `@socket.io/redis-adapter` (8.3.0) and
  `@socket.io/redis-emitter` (5.1.0) are already the latest releases. Lockfile change: 2 packages.
- **Override needed for `ws`:** every in-range parent (`engine.io`, `socket.io-adapter`, `engine.io-client`) still
  declares `ws ~8.21.0`. Upstream moved to `^8.23.0` in engine.io 6.6.13 and socket.io-adapter 2.5.9.
- **Release-age exception.** The repository only installs versions ≥ 14 days old. `engine.io@6.6.12` was 12 days
  old, so `minimumReleaseAgeExclude` lists **that exact version only**. Before allowing it, its package diff against
  6.6.11 was reviewed. It contains only the upgrade-error fix and a middleware refactor, with no new dependencies or
  install scripts. It was published by GitHub Actions with trusted publishing. `ws@8.23.0` passes the policy without
  an exception.
  **Action:** remove the exclusion on or after **2026-12-03**, when 6.6.12 reaches 14 days.
- WebSocket compatibility was verified by the existing suites: multi-instance fan-out through the Redis adapter and
  emitter, staff/guest/customer authentication, kitchen, Floor and POS events, reconnection and reconciliation. All
  23 tests pass, as does the new branch socket test.

## 5. Configuration hardening

[packages/config](../../packages/config/src/index.ts) now enforces:

| Rule                                                                                                                                    | Applies to          |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `APP_ENV` must be set (no default); unknown values rejected                                                                             | every process       |
| `NODE_ENV=production` (set by the Docker images) requires `APP_ENV=staging` or `production`                                             | every process       |
| `COOKIE_SECURE=true`, `DATABASE_SSL_MODE=verify-full`, `REDIS_TLS=true`, `LOG_PRETTY=false`                                             | staging, production |
| Redis authentication (`REDIS_PASSWORD` or a password in `REDIS_URL`)                                                                    | staging, production |
| `GEOCODER_PROVIDER≠static_demo`; `STORAGE_DRIVER=s3` with a bucket; `https` for `STORAGE_PUBLIC_BASE_URL`/`STORAGE_ENDPOINT`            | staging, production |
| `APP_PUBLIC_ORIGINS`: https only, no localhost/loopback, origin only (no path)                                                          | staging, production |
| Template secrets from `.env.example` refused for `SESSION_SECRET`, `DATABASE_APP_PASSWORD`, `DATABASE_RELAY_PASSWORD`, `REDIS_PASSWORD` | staging, production |

All problems are reported together. Messages name the variable and the rule, **never the value**. A test checks this
for every secret.

Database tooling ([environment-guard.ts](../../apps/api/src/infrastructure/database/environment-guard.ts)):

| Script                          | Refuses unless                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db:seed` (demo accounts)       | `APP_ENV` is explicitly `development`, `NODE_ENV≠production`, `POSTGRES_HOST` ∈ {localhost, 127.0.0.1, ::1}, no DB TLS, **and** the DB holds no non-`*.example.test` accounts |
| `db:reset` (drops the database) | same environment checks                                                                                                                                                       |
| fixtures (any caller)           | `APP_ENV` is `development` or `test` and `NODE_ENV≠production`                                                                                                                |
| `db:migrate`                    | `APP_ENV` is set; staging/production require `DATABASE_SSL_MODE=verify-full`                                                                                                  |

Local development is unchanged: the developer `.env` (`APP_ENV=development`, local storage, demo geocoder) still loads.
The Compose `apps` profile passes `.env` (with `NODE_ENV=development`) into the images, so it still starts.

## 6. Branch-isolation tests

[branch-isolation.test.ts](../../apps/api/test/security/branch-isolation.test.ts) uses **one tenant with three
branches**. Each branch has its own staff, tables, menu, default menu and subscription:

- A: Standard + online (the victim)
- B: Standard + online (the attacker, using B's **owner**, who has every permission at B)
- C: Basic

A's owner is also a waiter at B. Every A resource is created through the real API:

- an open table with an order and its kitchen ticket
- a settled bill with a receipt
- menus
- a pending online order with customer contact data

| Requirement                            | Coverage                                                                                                                                                                                                                                                                                                                  | Result             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1. B cannot view/modify A orders       | 14 routes on A's session/items/tickets (view, bill, request-bill, reopen, guest revoke, close, item edit/void, kitchen ready ×2, serve ×2, pickup/serve batches) → 404; ordering onto A's session → 404; B's floor/kitchen/ready/board lists exclude A; a full A snapshot is unchanged afterwards                         | Pass               |
| 2. B cannot modify A tables            | Edit, deactivate an occupied table, QR read, QR rotate, open session → 404; A's table, version and printed QR unchanged; B's table list excludes A                                                                                                                                                                        | Pass **after fix** |
| 3. B cannot alter A menus              | A item update, sold-out, photo delete, menu update/delete → 404; B cannot reference A's category, tax rate (dine-in or takeout) or items in its own item, menu or storefront writes; A's items refused on B's POS and QR (422); B's menu lists contain no A ids                                                           | Pass **after fix** |
| 4. B cannot access A receipts/payments | Receipt read, cash checkout → 404; online order detail, contact, accept, reject, cancel, complete, cash payment → 404 with no contact data in the response; A's online order still pending and absent from B's list                                                                                                       | Pass               |
| 5. B sockets receive no A events       | B's owner, cashier, kitchen and waiter sockets, plus A's owner signed in **at B**, receive nothing. The A flow covers POS order, kitchen ready and online order; A's POS, KDS and Floor sockets receive their events                                                                                                      | Pass               |
| 6. Entitlements resolve per branch     | A/B resolve Standard, C resolves Basic; C refused online ordering (403); suspending B's subscription refuses B and leaves A working                                                                                                                                                                                       | Pass               |
| 7. Login / branch selection            | Selecting a branch without membership → 403 with no cookie; random id → 403; a multi-branch user gets **exactly** the selected branch's role (waiter at B gets no owner rights there and cannot see A); no selection → one of the user's own memberships, deterministically; membership removal → 401 on the next request | Pass               |

**Defects found and fixed.**

1. `PATCH /tables/:id` and `PUT /menu/items/:id` for another branch's ID changed nothing, but answered
   `409 version_conflict` instead of 404.
2. `PATCH /tables/:id {isActive:false}` checked for an active session **before** the branch filter. Staff of one
   branch could therefore learn whether another branch's table was occupied.

Both functions now check that the row belongs to the caller's branch first. The tests fail on the old code and pass
on the new code.

**Branch switcher (documented, not built).** The server already accepts `locationId` at login and validates it
against the user's own memberships (tested above). Without it, a multi-branch user is placed at the lowest location
id. That grants nothing beyond their own membership, but it may open the wrong branch's screens (audit S-M6). The
current login page never sends `locationId`.

Requirements for when the first multi-branch user exists (FORRES Q2):

1. After the password is verified, if the user has more than one membership and none was chosen, return
   `409 location_selection_required` with only the user's own branches (id, branch name, restaurant name, role).
2. The login page shows the list and resubmits with `locationId`.
3. A "switch branch" action logs out and logs in again with the new `locationId`. Sessions stay bound to one branch;
   no in-session switching, so socket rooms and CSRF stay simple.
4. Branch name always visible in the staff header.
5. Tests: selection required, foreign id refused, role follows the selected membership.

This was not built in Phase 1. Changing login responses without the matching UI would lock multi-branch users out,
and no multi-branch tenant can exist until provisioning (Phase 2) is built.

## 7. Reliability and enforcement fixes

**Redis outage.** [redis-outage.test.ts](../../apps/api/test/reliability/redis-outage.test.ts) points the API and its
rate limiters at a closed port.

| Behaviour with Redis down           | Before Phase 1                         | After                                    |
| ----------------------------------- | -------------------------------------- | ---------------------------------------- |
| `/health/ready`                     | 503: every replica removed from the LB | 200 (DB only)                            |
| `/health/deps`                      | did not exist                          | 503 `{redis:"unavailable"}` within 1 s   |
| Staff login                         | ≈ 12 s                                 | < 1.5 s (asserted)                       |
| Seat → order → bill → cash checkout | each request delayed by Redis retries  | all succeed, each < 1.5 s                |
| Login rate limit                    | eventually enforced after the delay    | enforced immediately (4th attempt → 429) |

Rate limits are **never skipped**. While Redis is unavailable each replica enforces them in memory, so the effective
limit is per replica. Real-time hints pause; clients already reconcile from the API when they reconnect. The
orchestrator should route on `/health/ready` and alert on `/health/deps`. This needs to be configured in Phase 2
infrastructure.

**Entitlement enforcement (A-20).** These routes now require the same feature as their sibling routes:

| Route(s)                                                                                                                                    | Feature key        |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `PATCH /order-items/:id`, `POST /order-items/:id/void`, `GET /sessions/:id`, `POST /sessions/:id/request-bill`, `POST /sessions/:id/reopen` | `dine_in_pos`      |
| `PUT /menu/items/:id`, `PATCH /menu/items/:id/availability`, `PUT/DELETE /menu/items/:id/image`, `PUT/DELETE /storefront/images/:kind`      | `dine_in_pos`      |
| `GET /tables`, `GET /tables/:id/qr`, `POST /tables/:id/qr/rotate`                                                                           | `table_management` |

Both plans include these keys, so active Basic and Standard restaurants see no change. Only a missing, suspended,
cancelled or expired subscription is refused, which is the policy already in `modules/entitlements`. Photo-upload
checks run before the body is read.

These stay **deliberately ungated** because they only reduce access or are the restaurant's records:

- revoking guest phones
- closing an empty session
- reading issued receipts

Read-only menu views (`GET /menu`, `/menus`, `/menu/orderable`, `/storefront`) are also unchanged. No new business
rule was introduced.

## 8. Actual test results

All runs were local against PostgreSQL 18 and Redis 8 (Docker), Node 24.22.1, pnpm 10.34.9.

| Check                                                            | Result                                                                                                                                                |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline before changes                                          | 267 / 267 API tests, 23 files (audit figure confirmed)                                                                                                |
| `pnpm test` (all packages)                                       | **API 395 / 395 (28 files)**, marketing 13 / 13. The API suite was run three times in full; all passed                                                |
| New tests                                                        | 128: config 44, branch isolation 45, plan catalogue 17, entitlement enforcement 17, Redis outage 5                                                    |
| WebSocket + relay suites                                         | 23 / 23 after the dependency upgrade                                                                                                                  |
| Migration on a clean database                                    | The test suite builds a fresh database for every run. `plan-catalogue.test.ts` also creates, migrates, checks and drops a separate brand-new database |
| Regression proof                                                 | Against the original code, the Redis-outage tests fail (login 12 s; rate-limit test hits the 30 s timeout) and two branch tests fail (409)            |
| `pnpm typecheck`                                                 | Pass (contracts, config, marketing, web, api, worker)                                                                                                 |
| `pnpm lint`                                                      | Pass                                                                                                                                                  |
| `pnpm format:check`                                              | Pass                                                                                                                                                  |
| `pnpm build`                                                     | Pass (contracts, config, marketing, web, api, worker)                                                                                                 |
| `pnpm audit --prod`                                              | **No known vulnerabilities found** (before: 2 high)                                                                                                   |
| `pnpm audit --audit-level=high` (as CI)                          | **Fails:** 1 critical + 2 moderate, all dev-only ([§9](#9-remaining-vulnerabilities))                                                                 |
| Built API startup (`node dist/server.js`, `NODE_ENV=production`) | Refuses without `APP_ENV`, with `APP_ENV=development`, and with unsafe production settings; exit 1; no secret in output                               |
| Built migration task                                             | Refuses `APP_ENV=production` without verified TLS                                                                                                     |
| Live script guards                                               | `db:seed`/`db:reset` refuse `APP_ENV=production`, a remote host and DB TLS; `db:seed` refuses a database containing a real account (nothing written)  |

Not run, and why:

- **Docker image builds:** deployment is out of scope, and no registry or hosting environment exists.
- **Browser or device tests:** none exist in the repository. The UI was not changed.
- **Stopping the shared Redis container:** an unreachable client was used instead, so other test files are not
  disturbed. The real outage drill is checklist X-4 on staging.
- **TLS connections to managed PostgreSQL/Redis:** no such environment exists yet.

## 9. Remaining vulnerabilities

| Package       | Severity | Advisory            | Path           | Production? | Status                                                                                                                                                                                                                                                                                       |
| ------------- | -------- | ------------------- | -------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cross-spawn` | critical | GHSA-ghv9-86vm-4v8m | `eslint` (dev) | No          | Command injection **on Windows** when spawning batch files. The only fix (7.1.0) is 3 days old: three releases within 9 hours from a personal account, not trusted publishing. Not exempted from the 14-day policy. In range for eslint, so a lockfile refresh fixes it from **2026-12-12**. |
| `minimatch`   | moderate | GHSA-g3hv-75wg-m249 | `eslint` (dev) | No          | Fix needs minimatch ≥ 11, outside eslint 10.12's range; wait for an eslint release                                                                                                                                                                                                           |
| `minimatch`   | moderate | GHSA-c859-jr93-m5j4 | `eslint` (dev) | No          | Same                                                                                                                                                                                                                                                                                         |

**CI impact:** the `security` job runs `pnpm audit --audit-level=high` over all dependencies, so it fails on the
dev-only `cross-spawn` advisory until 2026-12-12. Production dependencies are clean.

Other findings remain open as recorded in the audit:

- no MFA (S-H5)
- no platform plane (S-H1)
- no account recovery or deactivation (S-H2)
- tenant suspension checked only at login (S-M2 / B-14)
- PII retention (S-M5)
- no security alerting (S-M7)
- low findings S-L1…S-L5

## 10. Remaining production blockers

From [03-production-blockers.md](../production-readiness/03-production-blockers.md):

| ID        | Blocker                                              | Status after Phase 1                                                              |
| --------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| B-01      | Plan catalogue                                       | **Closed** (pending FORRES confirmation of the matrix, Q12)                       |
| B-02      | Provisioning (tenant, branch, owner, subscription)   | Open: the critical path                                                           |
| B-03      | FORRES Platform Admin (identity, MFA, RBAC, audit)   | Open                                                                              |
| B-04      | Invitations, activation, password recovery           | Open                                                                              |
| B-05      | Staff management                                     | Open                                                                              |
| B-06      | Restaurant settings screen                           | Open                                                                              |
| B-07      | Daily close, sales summary, settled-bill void        | Open                                                                              |
| B-08      | Tax/receipt spec                                     | Open: waiting on FORRES / tax professional                                        |
| B-09      | Hosting, backups, monitoring                         | Open                                                                              |
| B-10      | `APP_ENV` default                                    | **Closed**                                                                        |
| B-11      | Dependency advisory                                  | **Closed** for production; CI dev-dependency audit open until 2026-12-12          |
| B-12      | Branch isolation untested                            | **Closed** (tests + 2 fixes); branch selector deferred until multi-branch exists  |
| B-13      | Pilot hardware                                       | Open: waiting on FORRES                                                           |
| B-14      | Central tenant-suspension enforcement                | Open: needs FORRES suspension policy (Q10) and the platform plane                 |
| D-01…D-05 | Delivery (address validation, quotes, cost controls) | Open (Milestone B). Delivery still fails closed with `GEOCODER_PROVIDER=disabled` |

## 11. Decisions still required from FORRES

1. **Plan matrix (Q12).** Please confirm that the shipped catalogue is correct:
   - Basic = dine-in (POS, tables, QR, kitchen, Floor, menus and schedules, cash).
   - Standard = Basic + online pickup and delivery.
   - Subscriptions are per branch.

   Also: should Premium exist, and what does it add? Until then it is not created.

2. **Suspension policy (Q10).** Immediate or at day close? Should expired subscriptions get a grace period? Is it
   acceptable that guest revocation, closing empty tables and reading receipts stay available while suspended?
3. **Branches (Q2).** How many does the pilot have, and does anyone work at more than one? A "yes" moves the branch
   selector into Phase 2.
4. **Hosting ownership (Q9).** This blocks all infrastructure work, including wiring `/health/ready` and `/health/deps`.
5. **Dependency policy.** Approve the one-version `engine.io` release-age exception, which expires on its own after
   2026-12-03. Then choose between:
   - keeping CI's full `audit --audit-level=high`, which fails on the dev-only `cross-spawn` advisory until 2026-12-12, or
   - limiting the failing gate to production dependencies.

## 12. Recommended Phase 2 implementation order

Follows [09-implementation-roadmap.md](../production-readiness/09-implementation-roadmap.md). The critical path is
A-5 → A-6 → A-7.

1. **A-5 Platform migrations.** Operators, platform sessions, platform audit, invitation/reset token tables, tenant
   fields, `rp_platform` role and policies.
2. **A-6 Platform identity.** Login, mandatory TOTP MFA, RBAC, and a CLI to create the first super admin.
3. **A-7 Provisioning service.** Transactional and idempotent: tenant + first branch + tax rates + default menu +
   subscription from the new catalogue + owner invitation. Add a CLI so the pilot can be onboarded before the admin
   UI exists.
4. **A-8 Invitations and password reset**, with copy-link delivery. Then **A-9 staff management**.
5. **A-10 Central tenant-suspension enforcement** (B-14), once FORRES answers Q10.
6. **A-11 Settings → A-12 daily close → A-13 settled-bill void → A-14 receipt template** (after the tax spec).
7. **A-15 FORRES admin UI**, once the A-7 APIs are stable.
8. **Infrastructure track (parallel, from day one once Q9 is answered).** I-1…I-9:
   - route the LB on `/health/ready`; alert on `/health/deps`
   - worker readiness and outbox lag (R-2)
   - restore drill
9. **Housekeeping.**
   - Remove the `engine.io` release-age exclusion after 2026-12-03.
   - Refresh `cross-spawn` after 2026-12-12 and re-run `pnpm audit`.
   - Tune the session absolute timeout for kitchen screens (A-17).
   - Build the branch selector if Q2 says multi-branch.

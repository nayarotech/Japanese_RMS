# 03 — Production blockers

Verified P0 items, ordered by dependency and impact. Each one blocks the **dine-in pilot (Milestone A)** unless it is
marked **[B]**, which means it blocks delivery only (Milestone B).

---

## B-01 Production plan catalogue does not exist

- **Problem.** Plans and plan features are inserted only by test/dev fixtures. A fresh production database has no
  plans, so every branch would resolve to "no subscription" and every gated feature would be denied.
- **Evidence.**
  - `ensurePlans` in [fixtures.ts](../../apps/api/src/infrastructure/database/fixtures.ts).
  - None of the 8 migrations insert plans.
  - The runtime role is `REVOKE INSERT … ON app.plans` (foundation migration).
- **Impact.** Nothing works in production.
- **Solution.** A forward-only migration that inserts the approved plans (`basic`, `standard`) and their
  `plan_version_features`, using the same keys as `FEATURE_REGISTRY`. `premium` should be added only once FORRES
  approves its contents. Today it is identical to `standard`.
- **Dependencies.** FORRES confirms the plan matrix (Basic = dine-in features; Standard = + online).
- **Acceptance criteria.**
  1. After `db:migrate` on an empty database, `plans` and `plan_version_features` contain exactly the approved rows.
  2. A test asserts that every plan feature key exists in `FEATURE_REGISTRY`.
- **Effort:** S.

## B-02 No production provisioning of restaurants, branches, owners and subscriptions

- **Problem.** No code path outside fixtures creates tenants, locations, users, memberships or subscriptions.
- **Evidence.**
  - `grep insertInto("tenants"|"locations"|"users"|"subscriptions")` matches only `fixtures.ts`.
  - [seed-dev.ts](../../apps/api/src/infrastructure/database/seed-dev.ts) throws outside development.
  - [platform-admin](../../apps/api/src/modules/platform-admin/README.md) is a README.
- **Impact.** The first restaurant would be onboarded by hand-written SQL with migrator or superuser credentials.
  That process is unaudited, error-prone, and bypasses RLS and least privilege.
- **Solution.** A provisioning service that is transactional and idempotent:
  1. Create the tenant, its first branch, the default tax rates and the default All-Day menu.
  2. Create the subscription.
  3. Create a pending owner invitation.

  It runs under a dedicated platform DB role and is called by the FORRES admin API. A thin CLI wrapper can be used for
  the very first pilot if the admin UI is not finished. See [04](04-platform-admin-spec.md).

- **Dependencies.** B-01; platform admin foundation (B-03).
- **Acceptance criteria.**
  1. One call creates all rows or none (a test injects a failure after the branch insert and finds no orphan rows).
  2. Retrying with the same idempotency key returns the same tenant.
  3. Every creation writes a platform audit event.
- **Effort:** M.

## B-03 No FORRES Platform Admin (identity, MFA, RBAC, audit)

- **Problem.** No platform-operator identity, no MFA, no platform roles, no cross-tenant API and no platform audit
  trail exist.
- **Evidence.**
  - `audit_events.tenant_id` is `NOT NULL` and `actor_type` is limited to `staff | guest | system`.
  - There are no platform tables or routes.
- **Impact.** FORRES cannot operate the business. Every support action would need developer database access.
- **Solution.** The MVP in [04](04-platform-admin-spec.md):
  - `platform_operators` and `platform_sessions`, with mandatory TOTP MFA.
  - Three platform roles.
  - An `rp_platform` DB role with narrow RLS policies.
  - Append-only `platform_audit_events`.
  - Routes under `/api/v1/platform/*`, served on the admin host only.
- **Dependencies.** Hosting and domain decisions (`admin.insyokuten.jp`).
- **Acceptance criteria.**
  1. A platform operator cannot sign in without MFA.
  2. A restaurant staff cookie is rejected on every `/platform/*` route.
  3. A support-role operator receives 403 on suspend and plan change.
  4. Every mutation produces exactly one platform audit row with actor, before/after and request id.
- **Effort:** L (backend) + L (UI).

## B-04 No invitations, activation or password recovery

- **Problem.** Owners and staff cannot be invited, cannot activate an account and cannot recover a password.
- **Evidence.** There is no token table or route. The README lists this under "Not yet included".
- **Impact.** Credentials would have to be set by developers and shared. Lost passwords block service.
- **Solution.** `user_invitations` and `password_reset_tokens`:
  - 256-bit random tokens, stored as SHA-256 hashes only.
  - Single use, expiring (invitation 72 h, reset 30 min).
  - Revoked when a newer token is issued.
  - Rate-limited.

  An activation page sets the password (Argon2id, as today). For the pilot, FORRES or the owner copies a one-time link
  shown once in the admin screen, so no email provider is needed. Email delivery follows in P1.

- **Dependencies.** B-03 for platform-issued links; B-05 for owner-issued links.
- **Acceptance criteria.**
  1. A link works once.
  2. An expired or reused link fails with a neutral message.
  3. A reset revokes all existing sessions of that user.
  4. Tokens never appear in logs or audit metadata.
- **Effort:** M.

## B-05 No staff management for restaurant owners

- **Problem.** Owners cannot add, change or remove cashier, waiter, kitchen or manager accounts.
- **Evidence.** [staff/README.md](../../apps/api/src/modules/staff/README.md) only; no routes or screens.
- **Impact.** The restaurant cannot run without developer help. A departed employee keeps access.
- **Solution.**
  - Owner/manager screen and API: list staff, invite (B-04), change role, assign branch, deactivate, issue reset link.
  - Deactivation sets `users.status='disabled'` or removes the membership, revokes sessions, and disconnects sockets.
    `disconnectStaffSession` already exists.
  - Managers cannot create owners or modify owners.
- **Dependencies.** B-04.
- **Acceptance criteria.**
  1. A deactivated user's open POS tab gets 401 on its next request and its socket closes within the revalidation
     interval.
  2. A manager cannot promote anyone to owner (tested).
- **Effort:** M.

## B-06 Restaurant settings are database-only

- **Problem.** None of the following can be edited:
  - Store name
  - Tax-inclusive / exclusive pricing
  - Tax rounding
  - Receipt header and footer
  - Time zone
  - Business-day cutoff
- **Evidence.** [restaurants/index.ts](../../apps/api/src/modules/restaurants/index.ts) only reads; there is no
  `updateTable("locations")`.
- **Impact.** Every receipt and tax change needs a developer. Configuring the pilot needs DB access.
- **Solution.** A settings API and screen for the owner, audited with before/after values. Add a structured
  `invoice_registration_no` (pattern `^T\d{13}$`, nullable) for B-08. Changes to tax mode or rounding apply only to
  orders created afterwards, because order lines already snapshot `tax_rate_bp`.
- **Dependencies.** B-08 answer for receipt fields.
- **Acceptance criteria.**
  1. A changed receipt footer appears on the next receipt and not on reprints of old ones (snapshots are immutable).
  2. A cashier gets 403.
- **Effort:** M.

## B-07 No daily close, sales summary, cash reconciliation or settled-bill correction

- **Problem.** A cash-only restaurant has no end-of-day totals and no way to fix a checkout mistake.
- **Evidence.**
  - Reporting is README-only.
  - `payments` and `receipts` are immutable (`REVOKE UPDATE, DELETE`), and no reversal model exists.
  - `locations.business_day_cutoff` is unused.
- **Impact.** Owners cannot reconcile the drawer. A wrong checkout (wrong table or amount) stays wrong.
- **Solution (minimal).**
  1. A **daily close report** by business date (honouring the cutoff) with:
     - gross sales
     - tax by rate
     - receipts count
     - cash expected
     - voided items count and amount
     - online orders (if enabled)
     - counted cash and difference, entered by the manager and stored with an audit entry
  2. **Void a settled bill.** The manager supplies a reason. The void is a new reversal record (negative payment or
     `payment_voids` row) plus a "取消" receipt state. The original rows are never updated. Optionally the session is
     reopened for re-checkout.
  3. A **receipt history** list with reprint.
- **Dependencies.** Tax spec (B-08) for the report's tax presentation.
- **Acceptance criteria.**
  1. The report totals equal the sum of receipt snapshots for the business date in a fixture test.
  2. A voided receipt is excluded from net sales and shown in a "voids" line.
  3. Cashiers cannot void a settled bill.
- **Effort:** L.
- **Status (2026-12-04): partly resolved.** Implemented in Phase 3B.1, not committed or deployed; see
  [phase-3b-daily-close.md](../production-implementation/phase-3b-daily-close.md).
  - **Done: solution 1, the daily close.**
    - Business date by branch time zone and cutoff.
    - Report contents: gross, net and tax; tax per rate from frozen breakdowns; receipts; channels; payment methods;
      voids; online cancellations; outstanding tables and online orders.
    - An audited opening float.
    - Expected cash, counted cash and the over/short, with a reason required when they differ.
    - An immutable close snapshot and an owner-only reopen (password re-entry and a reason, audited).
    - Every write to a closed day is refused.
    - Acceptance criterion 1 is covered: a test asserts the report total equals `SUM(payments)` for the business date,
      and the tax per rate equals the frozen breakdowns.
  - **Still open.**
    - Solution 2, voiding a settled bill: no reversal record yet. Acceptance criteria 2 and 3 are not met.
    - Solution 3, receipt history and reprint.
    - Refunds of paid-then-cancelled online orders: listed as 要返金 only.
    - The tax presentation still depends on B-08 / Q6.

## B-08 Tax and receipt rules unapproved **[external]**

- **Problem.** The tax rules are explicitly marked "assumptions pending partner/accountant approval". These rules are:
  - per-rate-per-bill rounding
  - floor rounding
  - inclusive pricing
  - the delivery fee taxed at the standard rate

  The receipt lacks qualified-invoice fields (registration number, reduced-rate marker).

- **Evidence.** [pricing.ts](../../apps/api/src/modules/orders/domain/pricing.ts) header;
  [online pricing](../../apps/api/src/modules/online-orders/application/pricing.ts) `deliveryFeeTaxRateBp`; the receipt
  page comment "Layout pending the approved receipt spec".
- **Impact.** Possible non-compliant receipts.
- **Solution.** FORRES and its tax professional answer the questions in [11](11-open-questions.md) (Q6). Then implement
  B-06's registration field and adjust the receipt template. The engine already supports the needed calculations.
- **Acceptance criteria.** A written sign-off on a sample receipt printed from the pilot printer.
- **Effort:** S–M after the spec arrives.

## B-09 No production infrastructure, backups or monitoring

- **Problem.** No hosting, TLS, DNS, image registry, deployment pipeline, managed Postgres/Redis, S3 bucket, secrets
  manager, backups, restore drill, error tracking, uptime checks or alerting exist.
- **Evidence.**
  - [infra/deployment](../../infra/deployment/README.md) says "Nothing here is deployed".
  - [infra/monitoring](../../infra/monitoring/README.md) says "Nothing is configured yet".
  - The Dockerfiles say "TEMPLATE (Phase 0)".
  - CI does not build images.
- **Impact.** The system cannot run, and an outage or data loss would go unnoticed and be unrecoverable.
- **Solution.** See [07](07-infrastructure-assessment.md): a small managed setup in a Tokyo region with PITR backups,
  a restore drill, error tracking and five alerts.
- **Dependencies.** FORRES decision on hosting account ownership (Q9).
- **Acceptance criteria.** A restore drill completed and timed. A synthetic outage triggers an alert to a named person.
  A deploy and rollback each succeed once on staging.
- **Effort:** L–XL (can run in parallel with B-01…B-07).

## B-10 `APP_ENV` defaults to `development`

- **Problem.** `loadConfig` defaults `APP_ENV` to `development`. All staging/production guards (Secure cookies, DB TLS,
  Redis TLS, no `static_demo`, S3 storage) run only when `APP_ENV` is `staging` or `production`.
  [seed-dev.ts](../../apps/api/src/infrastructure/database/seed-dev.ts) uses the same default, and it would seed demo
  accounts with a password published in the repository.
- **Evidence.** [packages/config/src/index.ts](../../packages/config/src/index.ts). No test covers the guards.
- **Impact.** One missing environment variable silently disables every production safety check.
- **Solution.** Require `APP_ENV` explicitly when `NODE_ENV=production` (the Dockerfiles set `NODE_ENV=production`).
  Make the seed script require an explicit `APP_ENV=development` plus a local-host database check. Add unit tests for
  every guard.
- **Acceptance criteria.**
  1. Starting the API image without `APP_ENV` fails fast.
  2. Each guard has a test.
- **Effort:** S.

## B-11 High-severity dependency advisory

- **Problem.** `engine.io < 6.6.12` (GHSA-v775-f652-7rv6, DoS via unhandled upgrade error), pulled in via `socket.io`.
- **Evidence.** `pnpm audit --prod` (this audit). CI runs `pnpm audit --audit-level=high`, so CI on `main` would fail.
- **Solution.** Upgrade `socket.io` (or override `engine.io` ≥ 6.6.12) and re-run the WebSocket tests.
- **Acceptance criteria.** `pnpm audit --prod` reports no high/critical advisories, and the WebSocket tests pass.
- **Effort:** S.

## B-12 Branch isolation is untested

- **Problem.** RLS isolates **tenants** only. Branch (location) isolation relies on application code adding
  `location_id`. A review found that entry points consistently verify `location_id` before internal helpers act on IDs,
  but no test uses a tenant with two branches. Login with several memberships silently picks the lowest location id,
  and there is no branch switcher.
- **Evidence.** All RLS policies are `tenant_id = app.current_tenant_id()`. The test fixtures create one location per
  tenant.
- **Impact.** A regression could expose branch A's orders or customer contacts to branch B staff. This becomes a
  blocker as soon as any tenant has two branches, which platform admin will allow.
- **Solution.** A two-branch fixture and an HTTP test suite mirroring the cross-tenant suite:
  - every `:id` route
  - list endpoints
  - sockets
  - online contacts

  Add a branch selector at login (`locationId` is already accepted by `POST /auth/login`).

- **Acceptance criteria.** Branch B's staff get 404 on every branch-A resource ID across all route files.
- **Effort:** M.

## B-13 Pilot hardware not validated **[external]**

- **Problem.** Printing uses the browser's `window.print()`. Nothing has been tested on a thermal printer, tablet or
  phone. There is no cash drawer integration.
- **Impact.** Unknown receipt layout and device behaviour on day one.
- **Solution.** FORRES names the hardware (Q7). Validate the receipt print CSS on that printer (58/80 mm) and run the
  acceptance checklist on the actual devices. Any drawer kick or kitchen printer requires a separate integration
  decision.
- **Acceptance criteria.** Checklist items H-1…H-6 in [10](10-pilot-acceptance-checklist.md) pass.
- **Effort:** S–M.

## B-14 Tenant suspension not enforced centrally

- **Problem.** `tenants.status` is checked only at login. Existing staff sessions (up to 12 h), sockets, QR joins and
  online orders continue. Subscription suspension disables gated features, but some dine-in mutations are not gated.
- **Evidence.** The `tenant_inactive` check appears only in `identity/application/sessions.ts`.
- **Impact.** A FORRES suspension does not actually take effect.
- **Solution.** Check tenant status in:
  - `authenticateStaff` (cache acceptable ≤ 60 s)
  - QR token resolution
  - storefront link resolution
  - socket revalidation

  Revoke sessions on suspension. Write down the suspension policy for in-service orders in
  [04](04-platform-admin-spec.md#suspension-policy).

- **Acceptance criteria.** Within 60 s of suspension, a logged-in POS gets 403 `tenant_inactive`, the QR menu refuses
  orders, the storefront shows "unavailable", and pickup tracking still works for already-placed orders.
- **Effort:** S–M.

---

## Milestone B (delivery) blockers

| ID   | Blocker                                                              | Details                                                             | Effort                |
| ---- | -------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------- |
| D-01 | No real address-validation / geocoding provider                      | [05](05-delivery-validation.md#missing-production-integrations)     | L                     |
| D-02 | `postal_code` precision accepted for delivery                        | [05](05-delivery-validation.md#security-weaknesses)                 | S                     |
| D-03 | No server-issued delivery quote; every quote and submit re-geocodes  | [05](05-delivery-validation.md#recommended-production-architecture) | M                     |
| D-04 | No bot protection / per-session caps / billing alerts for paid calls | [05](05-delivery-validation.md#api-cost-controls)                   | M                     |
| D-05 | Real-address acceptance tests near the pilot store                   | [05](05-delivery-validation.md#test-plan)                           | S (+FORRES addresses) |

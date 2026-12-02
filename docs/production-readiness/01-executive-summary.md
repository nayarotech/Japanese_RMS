# 01 — Executive summary

## Overall assessment

**The restaurant-facing core is strong. The platform around it does not exist yet.**

Dine-in operations are implemented with unusual care for transaction integrity and are covered by 267 passing
integration tests against real PostgreSQL and Redis. The product also includes Japanese-market menu scheduling and
online pickup. These include:

- QR scan-to-order
- POS
- the kitchen display
- the waiter Floor screen
- cash checkout with change
- receipts
- lunch/dinner/overnight menu schedules
- online pickup

However, **a paying restaurant cannot be onboarded or operated safely today.** The reasons are:

1. **No production provisioning.** Tenants, branches, users, staff roles, plans and subscriptions are created only by
   development/test fixtures ([fixtures.ts](../../apps/api/src/infrastructure/database/fixtures.ts)). The seed script
   refuses to run outside development. The plan catalogue (Basic/Standard/Premium) exists only in fixtures, not in a
   migration, so a production database would have no plans at all.
2. **No account lifecycle.** The product has no invitations, password recovery, staff management screens or account
   deactivation. A restaurant owner cannot add a cashier.
3. **No FORRES Platform Admin.** [modules/platform-admin](../../apps/api/src/modules/platform-admin/README.md) is a
   README only. The same is true of `tenants`, `staff`, `reporting` and `notifications`.
4. **No end-of-day operations.** There is no daily sales summary, cash reconciliation, day close or correction of a
   settled bill. A cash-only restaurant needs these from day one.
5. **No production environment.** Hosting, TLS, domains, backups, restore drills, error tracking and alerting are all
   missing. [infra/monitoring](../../infra/monitoring/README.md) is a plan, and the Dockerfiles are marked templates.
6. **Receipt and tax rules are unapproved.** The code labels them "pending partner/accountant approval". The receipt
   has no structured qualified-invoice registration number (T + 13 digits) and no reduced-rate marker.

## Existing strengths (verified)

- **Tenant isolation in depth.** PostgreSQL FORCE row-level security on every tenant table, a least-privilege
  runtime role (no DDL, no BYPASSRLS, cannot update payments/receipts/audit), and cross-tenant HTTP + RLS tests.
- **Financial integrity.**
  - Integer-yen BigInt tax math.
  - Idempotency keys on order creation, checkout and online orders.
  - `bill_changed` protection: the cashier must confirm the reviewed total.
  - A database-enforced single settlement per dining session and per online order.
  - Concurrency tests.
- **Server authority.** Prices, tax, availability, menu-time rules and delivery fees are all computed on the server.
  Request bodies are strict, and unknown fields are rejected.
- **Reliable real-time.** A transactional outbox with LISTEN/NOTIFY relays events through a Socket.IO Redis emitter.
  Clients reconcile from the API on reconnect.
- **Security basics are done well.**
  - Argon2id passwords.
  - Hashed, revocable sessions with idle and absolute expiry.
  - Account lockout.
  - HMAC CSRF tokens plus Origin checks.
  - Redis rate limits with an in-memory fallback.
  - Audited privileged actions.
  - Re-encoded image uploads.
  - Config guards that refuse unsafe staging/production settings.
- **Entitlements.** One registry is resolved server-side per branch, fails closed, and is separate from role permissions.
- **Lunch/dinner menus already exist.** Named menus run on weekly and overnight windows and are enforced in the POS,
  QR ordering and online ordering ([19-menu-scheduling.md](../architecture/19-menu-scheduling.md)).

## Critical risks

| Risk                                                               | Why it matters                                                                        |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Onboarding by hand-written SQL with migrator/superuser credentials | Unaudited, error-prone, risks orphaned or mis-scoped tenants                          |
| No way to disable an account or reset a password from the product  | A compromised or departed employee's account cannot be handled without DB access      |
| No daily close, sales summary or post-payment correction           | The restaurant cannot reconcile cash or fix a cashier mistake                         |
| No backups/monitoring/error tracking                               | Data loss or silent outage during service                                             |
| `APP_ENV` defaults to `development`                                | If unset in a deployment, every production safety guard is silently skipped           |
| High-severity engine.io advisory                                   | Remote DoS of the real-time layer; CI's `audit --audit-level=high` step fails         |
| Tenant suspension is checked only at login                         | A suspended restaurant keeps working on existing sessions (up to 12 h)                |
| Receipt/tax not approved                                           | Possible non-compliant receipts if the pilot restaurant is a qualified-invoice issuer |

## Biggest missing capabilities

1. FORRES Platform Admin: provisioning, subscriptions, suspension, owner accounts, MFA, audit.
2. Account lifecycle: invitations, password reset, staff management, deactivation.
3. Restaurant settings screen: store name, tax mode, rounding, receipt fields.
4. Daily sales / cash close report and settled-bill correction.
5. Production infrastructure and operations.
6. A real Japanese address-validation provider. **This blocks delivery only.** Delivery currently fails closed
   (`GEOCODER_PROVIDER=disabled`), and pickup is unaffected.

## Recommended launch strategy

- **Milestone A: dine-in pilot.** One restaurant with QR, POS, kitchen, Floor and cash. Build in this order:
  1. The provisioning and account-lifecycle backend.
  2. A minimal FORRES admin UI.
  3. Staff management.
  4. The settings screen.
  5. The daily close and corrections.
  6. Production infrastructure, as a parallel track.

  Receipt changes wait on FORRES's tax answer. Pickup can be included at almost no extra cost if FORRES wants it,
  because it already works.

- **Milestone B: online expansion.** Production address validation and delivery quotes, expanded reporting, the
  marketing site go-live and email notifications.

Planning estimate for Milestone A: **about 12–14 dev-weeks in total**. That is roughly 9–10 for the application and
3–4 for infrastructure ([09](09-implementation-roadmap.md)). In calendar time this is:

- **about 6 calendar weeks** with two application engineers plus one person part-time on infrastructure, or
- **about 3 months** with one engineer.

The estimate assumes timely FORRES answers to [11-open-questions.md](11-open-questions.md) and no printer integration
beyond browser printing. It is an estimate, not a schedule. Pilot day can come earlier if the first restaurant is
provisioned through the audited provisioning service via a CLI while the FORRES admin UI is finished.

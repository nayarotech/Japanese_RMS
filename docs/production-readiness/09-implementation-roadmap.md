# 09 — Prioritized implementation roadmap

Effort bands are defined in [README](README.md#effort-bands-used-throughout). Type codes:

| Code  | Meaning             |
| ----- | ------------------- |
| BUG   | bug                 |
| FEAT  | missing feature     |
| INFRA | infrastructure task |
| EXT   | external dependency |
| TEST  | test gap            |

## Milestone A — first dine-in pilot

### Track 1: application (in dependency order)

| #    | Task                                                                                                                                       | Pri | Type      | Effort | Depends on        | Risk if skipped                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | --- | --------- | ------ | ----------------- | --------------------------------------------- |
| A-1  | Upgrade socket.io / engine.io (B-11)                                                                                                       | P0  | BUG       | S      | —                 | Remote DoS; CI audit fails                    |
| A-2  | Explicit `APP_ENV` in production + seed hardening + guard unit tests (B-10)                                                                | P0  | BUG/TEST  | S      | —                 | All production guards silently off            |
| A-3  | Plan catalogue migration (Basic, Standard) (B-01)                                                                                          | P0  | FEAT      | S      | Q12 (plan matrix) | Every feature denied in prod                  |
| A-4  | Two-branch isolation test suite + login branch selector (B-12)                                                                             | P0  | TEST/FEAT | M      | —                 | Undetected cross-branch leak                  |
| A-5  | Platform migrations: operators, platform sessions, platform audit, invitations, reset tokens, tenant fields, `rp_platform` role + policies | P0  | FEAT      | M      | —                 | No safe admin plane                           |
| A-6  | Platform identity: login, TOTP MFA, step-up, RBAC, operator CLI (first super admin)                                                        | P0  | FEAT      | M      | A-5               | Unprotected admin                             |
| A-7  | Provisioning service + restaurant/branch/subscription APIs (transactional, idempotent, audited) (B-02)                                     | P0  | FEAT      | M      | A-3, A-5, A-6     | Manual SQL onboarding                         |
| A-8  | Invitations, activation page, password-reset links (copy-link delivery) (B-04)                                                             | P0  | FEAT      | M      | A-5               | Developers handle credentials                 |
| A-9  | Staff management (owner/manager): invite, role, branch, deactivate, reset (B-05)                                                           | P0  | FEAT      | M      | A-8               | Restaurant cannot manage staff; no revocation |
| A-10 | Central tenant-suspension enforcement + session revocation (B-14)                                                                          | P0  | FEAT      | S–M    | A-7               | Suspension ineffective                        |
| A-11 | Restaurant settings API + screen (name, tax mode, rounding, receipt header/footer, registration no., cutoff) (B-06)                        | P0  | FEAT      | M      | Q6 (fields)       | DB edits for every change                     |
| A-12 | Daily close report + counted-cash entry + receipt history/reprint (B-07)                                                                   | P0  | FEAT      | M      | A-11              | No cash reconciliation                        |
| A-13 | Void a settled bill (reversal record, manager only, audited) (B-07)                                                                        | P0  | FEAT      | M      | A-12              | Checkout mistakes are permanent               |
| A-14 | Receipt template per approved spec (B-08)                                                                                                  | P0  | EXT/FEAT  | S–M    | Q6 answer         | Non-compliant receipts                        |
| A-15 | FORRES admin UI MVP: list, detail, create wizard, subscription dialogs, accounts, audit, dashboard                                         | P0* | FEAT      | L      | A-7…A-10          | FORRES depends on developers                  |
| A-16 | Readiness = DB only; Redis as degraded dependency (R-1)                                                                                    | P0  | BUG       | S      | —                 | Redis blip = full outage                      |
| A-17 | Session absolute timeout tuned for service hours (R-5)                                                                                     | P1  | CONFIG    | S      | Q7 (hours)        | KDS logged out mid-service                    |
| A-18 | Browser E2E smoke suite (login → seat → QR order → kitchen → serve → checkout → receipt → close)                                           | P1  | TEST      | M      | —                 | UI regressions undetected                     |
| A-19 | Japanese copy review by FORRES; apply corrections                                                                                          | P0  | EXT       | S      | FORRES            | Unprofessional or incorrect wording           |
| A-20 | Gate remaining dine-in mutations by entitlement (edit/void item, request bill, reopen, tables)                                             | P1  | BUG       | S      | —                 | Suspended plan still allows some writes       |

\* **A-15 timing:** the first pilot can be provisioned through the A-7 service via a CLI (audited, run by the developer
with FORRES watching), so the UI does not block pilot day. **The UI must be complete before FORRES onboards a second
restaurant or operates independently.**

### Track 2: infrastructure (parallel with Track 1 from day 1)

| #    | Task                                                                                                 | Pri                              | Type  | Effort | Depends on   |
| ---- | ---------------------------------------------------------------------------------------------------- | -------------------------------- | ----- | ------ | ------------ |
| I-1  | Hosting decision + cloud account (Tokyo region), IaC skeleton                                        | P0                               | EXT   | S      | Q9           |
| I-2  | Managed PostgreSQL (TLS `verify-full`, PITR, private), Redis (TLS), S3 bucket + CDN                  | P0                               | INFRA | M      | I-1          |
| I-3  | Secrets manager; app/relay/migrator/platform credentials; `SESSION_SECRET`, MFA key                  | P0                               | INFRA | S      | I-1          |
| I-4  | CI: build, scan and push images by SHA; pin base images by digest                                    | P0                               | INFRA | M      | —            |
| I-5  | Deploy pipeline: migrate task → rolling deploy → readiness; rollback by digest                       | P0                               | INFRA | M      | I-2, I-4     |
| I-6  | DNS + TLS: `app.`, `admin.` (platform host gating), optionally `order.`; LB stickiness for Socket.IO | P0                               | INFRA | S–M    | I-1, domains |
| I-7  | Error tracking (API, worker, web), log aggregation, uptime checks, 5 core alerts, on-call contact    | P0                               | INFRA | M      | I-5          |
| I-8  | Backup verification + **restore drill** (timed) + runbooks (deploy, rollback, restore, incident)     | P0                               | INFRA | M      | I-2          |
| I-9  | Staging environment mirroring production; pilot acceptance runs here first                           | P0                               | INFRA | S      | I-5          |
| I-10 | Outbox-lag metric + worker readiness (R-2)                                                           | P1                               | INFRA | S      | I-7          |
| I-11 | Pilot load test                                                                                      | P1                               | TEST  | S–M    | I-9          |
| I-12 | External penetration test (scope: staff app, QR, admin)                                              | P1 (P0 before second restaurant) | EXT   | —      | I-9          |

### Track 3: pilot readiness (FORRES + developer)

| #   | Task                                                                                               | Pri | Depends on       |
| --- | -------------------------------------------------------------------------------------------------- | --- | ---------------- |
| P-1 | FORRES answers [11-open-questions.md](11-open-questions.md) (especially Q1–Q7, Q9)                 | P0  | —                |
| P-2 | Hardware procured; receipt layout validated on the actual printer (B-13)                           | P0  | Q7, A-14         |
| P-3 | Pilot menu entered (lunch/dinner via separate items if Q3 accepts the workaround)                  | P0  | A-9 (owner live) |
| P-4 | Acceptance checklist executed on staging, then production ([10](10-pilot-acceptance-checklist.md)) | P0  | all above        |
| P-5 | Day-one support plan: who is on call during the first services; paper fallback                     | P0  | —                |

### Recommended order and parallelism

```text
Week 1  ── A-1, A-2, A-16 (quick fixes) │ A-3 │ A-4                │ I-1, I-3, I-4      │ P-1 questions sent
Week 2  ── A-5 → A-6                    │ A-8                     │ I-2, I-5           │
Week 3  ── A-7, A-10                    │ A-9                     │ I-6, I-7           │
Week 4  ── A-11 → A-12                  │ A-15 (UI starts)        │ I-8, I-9           │ P-2 hardware
Week 5  ── A-13, A-14 (spec permitting) │ A-15 continues          │ I-11               │ P-3 menu entry
Week 6  ── A-18, A-19 fixes             │ A-15 finishes           │ pen test booked    │ P-4 acceptance → go-live
```

The sum of the estimates is about 9–10 dev-weeks for Track 1 and 3–4 dev-weeks for Track 2. The six-week plan above
therefore assumes **two application engineers** (the two columns of Track 1) plus one person part-time on
infrastructure. It also assumes FORRES answers in week 1. With a single engineer doing everything, expect about three
months. Items that can be done fully in parallel:

- Track 2 throughout.
- A-4 alongside A-5…A-8.
- A-8 alongside A-6.
- A-11 alongside A-9.
- A-15 once the A-7 APIs are stable.

**Critical path:** A-5 → A-6 → A-7 → A-15, and FORRES's tax answer (Q6) → A-14.

## Milestone B — online ordering and commercial expansion

| #    | Task                                                                                                      | Pri   | Type      | Effort | Depends on            |
| ---- | --------------------------------------------------------------------------------------------------------- | ----- | --------- | ------ | --------------------- |
| B-1  | Provider decision + account, keys, quotas, billing alerts                                                 | P0-B  | EXT       | S      | Q13                   |
| B-2  | Postal-code autofill table (Japan Post data)                                                              | P1    | FEAT      | S–M    | —                     |
| B-3  | Provider adapter + precision policy (D-01, D-02)                                                          | P0-B  | FEAT      | M      | B-1                   |
| B-4  | `delivery_quotes` + validate endpoint + submission revalidation (D-03)                                    | P0-B  | FEAT      | M      | B-3                   |
| B-5  | Bot protection, per-session/per-store caps, circuit breaker, usage metrics (D-04)                         | P0-B  | FEAT      | M      | B-4                   |
| B-6  | Real-address acceptance run (D-05)                                                                        | P0-B  | TEST/EXT  | S      | B-5, FORRES addresses |
| B-7  | Customer PII retention policy + purge job                                                                 | P1    | FEAT/EXT  | S–M    | Q14                   |
| B-8  | Online-order receipts                                                                                     | P1    | FEAT      | M      | A-14                  |
| B-9  | Email notifications (invitations, resets, order confirmations) via a provider with a FORRES sender domain | P1    | FEAT      | M      | Q8                    |
| B-10 | Marketing site go-live (pending FORRES content approvals; inquiry webhook)                                | P1    | EXT/INFRA | S–M    | FORRES content        |
| B-11 | Expanded reporting (by item, by hour, by channel, CSV export)                                             | P1    | FEAT      | M–L    | A-12                  |
| B-12 | Per-menu price override (lunch/dinner prices without duplicate items)                                     | P1    | FEAT      | M      | —                     |
| B-13 | Options/modifiers and configurable sets                                                                   | P1    | FEAT      | L      | Q3                    |
| B-14 | Discounts, split bill                                                                                     | P1/P2 | FEAT      | M each | Q5                    |
| B-15 | Entitlement override editor, operator management UI, plan version editor                                  | P1/P2 | FEAT      | M each | A-15                  |
| B-16 | Cleanup jobs (outbox, idempotency, sessions, tokens)                                                      | P2    | INFRA     | S      | —                     |
| B-17 | Owner MFA (optional)                                                                                      | P2    | FEAT      | S      | A-6                   |

## Deferred / out of scope

- **Hot Pepper integration**: deferred by FORRES. It is not in the feature registry and must not be shown as available.
- Card / e-money / QR payment providers.
- Self-service restaurant sign-up and automatic subscription billing.
- Revenue/MRR reporting (no charge data).
- Offline POS mode.
- Support impersonation (requires a separate security design).
- Microservices, Kafka, Kubernetes. They are not justified at pilot scale.

# Production readiness audit (2026-12-01)

Evidence-based audit of the repository at commit `8f401f9` (branch `main`, clean working tree), performed before
launching the first paying restaurant. No features were implemented, nothing was committed, pushed or deployed.

| #   | Report                                                                     | For                     |
| --- | -------------------------------------------------------------------------- | ----------------------- |
| 01  | [Executive summary](01-executive-summary.md)                               | Everyone                |
| 02  | [Feature inventory](02-feature-inventory.md)                               | Engineering, product    |
| 03  | [Production blockers](03-production-blockers.md)                           | Engineering, product    |
| 04  | [FORRES Platform Admin specification](04-platform-admin-spec.md)           | Engineering, FORRES     |
| 05  | [Delivery address validation assessment](05-delivery-validation.md)        | Engineering, FORRES     |
| 06  | [Security assessment](06-security-assessment.md)                           | Engineering             |
| 07  | [Infrastructure assessment](07-infrastructure-assessment.md)               | Engineering, operations |
| 08  | [Japanese restaurant requirements](08-japanese-restaurant-requirements.md) | Product, FORRES         |
| 09  | [Prioritized implementation roadmap](09-implementation-roadmap.md)         | Engineering, product    |
| 10  | [Pilot acceptance checklist](10-pilot-acceptance-checklist.md)             | FORRES, QA              |
| 11  | [Open questions for FORRES](11-open-questions.md)                          | FORRES                  |

## What was verified, and how

| Check                                   | Command                                             | Result                                                                                  |
| --------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| API unit + integration + security tests | `pnpm --filter @restaurant-platform/api test`       | **PASS**: 23 files, 267 tests, against real PostgreSQL 18 + Redis 8 (local Docker)      |
| Marketing site tests                    | `pnpm --filter @restaurant-platform/marketing test` | **PASS**: 1 file, 13 tests                                                              |
| TypeScript                              | `pnpm typecheck`                                    | **PASS** (api, worker, web, marketing, config, contracts)                               |
| Lint                                    | `pnpm lint`                                         | **PASS**                                                                                |
| Formatting                              | `pnpm format:check`                                 | **PASS**                                                                                |
| i18n key parity                         | `pnpm --filter @restaurant-platform/web check:i18n` | **PASS**: 749 keys; Japanese marked "draft, pending partner review"                     |
| Production builds                       | `pnpm build`                                        | **PASS** (all packages, including Next.js web and marketing)                            |
| Dependency audit (production deps)      | `pnpm audit --prod`                                 | **FAIL**: 1 high (engine.io < 6.6.12, GHSA-v775-f652-7rv6, via socket.io)               |
| White-label brand leak check            | `pnpm check:brand`                                  | **NOT EFFECTIVE LOCALLY**: `BRAND_DENYLIST` unset, script skipped (CI reads a repo var) |

**Not verified in this audit:**

- The web UI in a real browser or on real tablets/phones. There are **no frontend or end-to-end tests** in the repository.
- Docker images (`--profile apps`). The images were not built or run.
- Any production environment. None exists.
- Printers, cash drawers or any other hardware.
- Real Japanese addresses. No geocoding provider is integrated.

Everything marked "verified" in these reports was established by reading the code and by the automated tests listed
above. Where only the code was read, the reports say so.

## Effort bands used throughout

| Band | Meaning (one engineer who knows this codebase, including tests) |
| ---- | --------------------------------------------------------------- |
| S    | ≤ 1 dev-day                                                     |
| M    | 2–4 dev-days                                                    |
| L    | 1–2 dev-weeks                                                   |
| XL   | > 2 dev-weeks                                                   |

These are planning estimates, not schedules. They exclude FORRES response times, provider account setup, legal/tax
review and hardware procurement lead times.

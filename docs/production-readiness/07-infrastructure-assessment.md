# 07 — Infrastructure assessment

## What exists (verified)

| Item                | State                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dockerfiles         | `api`, `worker`, `web`, `marketing` in [infra/docker](../../infra/docker). Multi-stage, non-root runtime, `NODE_ENV=production`, liveness HEALTHCHECK. Header says "TEMPLATE (Phase 0)"; base images not pinned by digest. **Not built in this audit.**      |
| Local compose       | Postgres 18 + Redis 8 (127.0.0.1 only, healthchecks, least-privilege roles via init script); `apps` profile adds api/worker/web/nginx with read-only FS, `cap_drop: ALL`, `no-new-privileges`.                                                               |
| Reverse proxy       | [nginx.conf](../../infra/proxy/nginx.conf): `/api`, `/socket.io` (upgrade), `/` → web; same-origin (no CORS needed); `ip_hash` stickiness; security headers; 6 MB only on the image upload route. Documented as the contract for a production load balancer. |
| Replica example     | [compose.replicas.example.yaml](../../infra/deployment/compose.replicas.example.yaml): illustrative only                                                                                                                                                     |
| Health              | API `/health/live`; `/health/ready` checks DB **and Redis**; returns 503 while draining. Worker: `/health/live` only.                                                                                                                                        |
| Graceful shutdown   | API: not-ready → close sockets → finish HTTP → close pools, with forced exit after `SHUTDOWN_GRACE_PERIOD_MS`. Worker: stops loop, releases LISTEN client.                                                                                                   |
| Migrations          | Kysely, static provider, forward-only, run as the migrator role; `migrate-cli.ts` compiles into `dist/` (so it can run from the API image as a one-off task; no npm script for that yet).                                                                    |
| Outbox / worker     | LISTEN/NOTIFY + 1 s poll fallback, `FOR UPDATE SKIP LOCKED`, safe to scale; events are refresh hints, state lives in PostgreSQL.                                                                                                                             |
| WebSocket scale-out | `@socket.io/redis-adapter` in API, Redis emitter in worker; tested in `test/websocket`.                                                                                                                                                                      |
| DB pool             | `DATABASE_POOL_MAX` (default 10), 5 s connect timeout, `statement_timeout` 5 s, TLS modes incl. `verify-full`.                                                                                                                                               |
| Config validation   | Zod, fail-fast, production guards (see S-H4 for the `APP_ENV` default problem).                                                                                                                                                                              |
| CI                  | format, lint, typecheck, i18n, tests with PG/Redis services, build, brand check, `pnpm audit --audit-level=high` (currently **fails**: B-11), gitleaks. **No image build, no deploy.**                                                                       |
| Object storage      | S3 driver required in staging/prod by config; local driver for development.                                                                                                                                                                                  |

## What is missing

| Area                          | Gap                                                                                                       | Priority            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------- |
| Hosting / environments        | No staging or production environment; no IaC                                                              | P0                  |
| DNS / TLS / domains           | `app.`, `admin.`, `api.`, `order.` not configured; certificate automation absent                          | P0                  |
| Managed PostgreSQL            | Needed: Tokyo region, TLS (`verify-full`), automated backups + **PITR**, private network                  | P0                  |
| Backups and restore           | No backup job or **restore drill**; RPO/RTO proposed (≤ 5 min / ≤ 4 h) but not agreed                     | P0                  |
| Managed Redis                 | TLS + auth, private; can be small (non-durable by design)                                                 | P0                  |
| S3 bucket                     | Private bucket, lifecycle for retired images, IAM role for the API                                        | P0                  |
| Secrets                       | Secret manager for DB/Redis creds, `SESSION_SECRET`, MFA key, provider keys; rotation notes               | P0                  |
| Image pipeline                | CI builds and scans images tagged by git SHA, pushes to a registry                                        | P0                  |
| Deploy + migration step       | Ordered: run migrator task → roll out API/worker/web → readiness → drain old. Rollback = previous digest. | P0                  |
| Error tracking                | No Sentry (or equivalent) in API, worker, web                                                             | P0                  |
| Uptime and alerting           | No external uptime check; no alert routing to a named on-call person                                      | P0                  |
| Log aggregation               | JSON logs to stdout only; need collection + 30-day retention + search                                     | P0                  |
| Metrics / tracing             | OpenTelemetry plan only                                                                                   | P1                  |
| Worker readiness / outbox lag | No metric for "oldest unprocessed outbox event age"                                                       | P1                  |
| Runbooks                      | Deploy, rollback, restore, incident, key rotation, account compromise                                     | P0 (short versions) |
| Data cleanup jobs             | outbox, idempotency, expired sessions/tokens, image sweeper schedule                                      | P2                  |
| Load test                     | Pilot-scale test (e.g. 30 tables, 3 staff devices, 1 KDS, 100 orders/h)                                   | P1                  |

## Development defaults that must not reach production

| Setting (`.env.example` / defaults)        | Dev value                | Production requirement        | Guarded today?                                                                         |
| ------------------------------------------ | ------------------------ | ----------------------------- | -------------------------------------------------------------------------------------- |
| `APP_ENV`                                  | `development` (default!) | `production`                  | **No.** This is what enables every other guard (B-10).                                 |
| `COOKIE_SECURE`                            | `false`                  | `true`                        | Yes, if `APP_ENV` is set                                                               |
| `DATABASE_SSL_MODE`                        | `disable`                | `verify-full`                 | Yes, if `APP_ENV` is set                                                               |
| `REDIS_TLS`                                | `false`                  | `true`                        | Yes, if `APP_ENV` is set                                                               |
| `LOG_PRETTY`                               | `true`                   | `false`                       | Yes, if `APP_ENV` is set                                                               |
| `GEOCODER_PROVIDER`                        | `static_demo`            | `disabled` or a real provider | Yes, if `APP_ENV` is set                                                               |
| `STORAGE_DRIVER`                           | `local`                  | `s3`                          | Yes, if `APP_ENV` is set                                                               |
| Demo seed accounts (`*@demo.example.test`) | seeded locally           | never                         | Seed refuses unless `APP_ENV` resolves to `development`, which is also the default     |
| `APP_PUBLIC_ORIGINS`                       | `http://localhost:3000`  | exact production origins      | **No** guard for `http://` or localhost in prod                                        |
| `NEXT_PUBLIC_MAP_TILE_URL`                 | public OSM               | commercial/self-hosted        | No                                                                                     |
| Development authentication bypass          | none found               | —                             | n/a (none exists; verified)                                                            |
| Unsafe logging                             | redaction configured     | —                             | Partial: customer names/phones are not in the redact list (not logged by current code) |

## Reliability findings

| ID  | Finding                                                                                                                                                                                                                                                                                                | Recommendation                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| R-1 | **`/health/ready` fails when Redis is down.** If the orchestrator uses it, a Redis outage removes **all** API replicas from the load balancer, so POS, checkout and kitchen HTTP stop. The architecture docs say core POS must keep working without Redis. Rate limiting already falls back to memory. | Readiness = DB only. Report Redis as degraded in a separate `/health/deps` endpoint plus an alert. Real-time degrades; HTTP works. |
| R-2 | Worker has liveness only; a stuck relay (DB reachable but loop failing) is invisible.                                                                                                                                                                                                                  | Expose outbox lag and alert at > 30 s. Readiness fails when lag exceeds a threshold.                                               |
| R-3 | Redis client `enableOfflineQueue: true`, `maxRetriesPerRequest: 2`: requests that touch Redis (rate limits) may wait during an outage.                                                                                                                                                                 | Verify the insurance limiter engages promptly; add an integration test with Redis stopped.                                         |
| R-4 | Single business-day close does not exist, so "end of day" operational recovery (e.g. stuck open sessions) has no tool.                                                                                                                                                                                 | Daily close (B-07) lists open sessions and unpaid deliveries.                                                                      |
| R-5 | Session absolute timeout 12 h can end a kitchen display's session during a long service day.                                                                                                                                                                                                           | Set `SESSION_ABSOLUTE_TIMEOUT_HOURS` to cover opening hours (max 72 allowed) for the pilot; device sessions later.                 |
| R-6 | No offline mode (documented as out of scope). Internet loss stops ordering; clients reconnect and reconcile.                                                                                                                                                                                           | Pilot procedure: restaurant keeps paper order pads; recommend a mobile-hotspot backup line. Test the reconnect path on devices.    |

## Behaviour under the requested failure scenarios

| Scenario                                 | Current behaviour (evidence)                                                                       | Verdict                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Cashier submits the same order twice     | Idempotency key replays the first response (`Idempotent-Replayed`)                                 | Safe (tested)                                                                     |
| Two staff modify the same order item     | `version` check → 409 `version_conflict`                                                           | Safe (tested)                                                                     |
| Two customers order on one table at once | Session row lock serializes; both orders land on the same bill                                     | Safe (tested)                                                                     |
| Kitchen / POS reconnect after outage     | Client reconciles via API on reconnect; events are hints                                           | Safe by design; **device test pending**                                           |
| Redis temporarily unavailable            | Rate limits fall back to memory; real-time stops; **readiness fails → possible full outage (R-1)** | **Needs fix**                                                                     |
| Worker crashes mid-batch                 | Batch transaction rolls back; rows re-relayed (at-least-once); clients de-duplicate by state       | Safe                                                                              |
| Payment operation retried                | Idempotency + unique settlement index                                                              | Safe (tested)                                                                     |
| Menu changes during checkout             | Prices snapshot at order time; availability re-checked at submission; stale cart lines flagged     | Safe (tested)                                                                     |
| Subscription expires during service      | Resolved per request via `ends_at` → gated actions denied mid-service                              | Works, but abrupt: recommend grace until business-day close (policy question Q10) |
| Delivery provider times out              | 503 `geocoding_unavailable`; pickup unaffected                                                     | Safe (code); add test                                                             |

## Recommended pilot topology (smallest safe)

- **Hosting:** one cloud account in a Tokyo region. The account owner is to be decided (Q9).
- **App:** a managed container service runs:
  - `web` × 2
  - `api` × 2 (Socket.IO with LB cookie stickiness)
  - `worker` × 1
  - `migrate` as a one-off task
- **Managed PostgreSQL:**
  - single-AZ is acceptable for a one-restaurant pilot
  - PITR, 7–14 day retention
  - daily snapshot copied to a second region or account
- **Managed Redis:** smallest TLS instance.
- **Edge:** S3 + CDN for images; managed TLS certificates; WAF with basic rate rules.
- **Monitoring:**
  - error tracking
  - external uptime check on `/health/ready` and the login page
  - log aggregation
  - five alerts: 5xx rate, readiness down, outbox lag, DB CPU/connections, backup failure
- **No Kubernetes, Kafka or microservices.** The modular monolith and current scale-out design are sufficient at pilot
  scale.

## Disaster recovery

| Item           | Required before pilot                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| Backups        | Automated PITR + daily snapshot, retention agreed with FORRES                                                 |
| Restore drill  | Restore to a new instance, run migrations check + smoke test, record the elapsed time (must meet RTO)         |
| Object storage | Versioning on the image bucket                                                                                |
| Secrets        | Documented rotation for `SESSION_SECRET` (rotating invalidates CSRF tokens only), DB passwords, provider keys |
| Runbook        | Who is called, how to roll back, how to restore, how to suspend a compromised account                         |

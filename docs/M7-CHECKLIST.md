# M7 — Ops, Hardening & Launch Readiness · Historical Completion Snapshot

- **Milestone:** M7 (`T7.1`–`T7.6`, §14.1–§14.3, §18 Q1–Q20, §19, §22 Acceptance Checklist)
- **Status:** Historical snapshot (superseded by the Commercial BYOK App Shell & Security Audit; see `docs/ALICE_RECAP_FULL_AUDIT_AND_SPEC.md` and current CI output)
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note:** AI/pipeline tests run offline with `AI_MOCK=true` plus unit-tested provider fallbacks and `fetchImpl` stubs; full load/IDOR suites run against `mock-db`. CI runs Vitest/IDOR/build/secret-scan and `db:push` (not `prisma migrate deploy`, Playwright E2E, or live k6 load testing).

## Current Source Alignment Notes (vs. Historical 2026-11-16 Checklist)

- **UI Locales:** Currently **2 locales (`my`, `en`)** with parity tested in `packages/core/tests/i18n-parity.test.ts` (Thai is not currently included).
- **Job Modes:** Currently **5 modes (`AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING`)**.
- **Billing & BYOK:** Shifted to **Commercial BYOK App Shell** (`30-Day Pass` / `Lifetime` admin-managed licenses + `2-Device Lock` + browser-local `localStorage` Two-Tier API Key Vault with zero server DB key storage). Legacy credit-order and Stripe checkout mutations are retired (`410`).
- **Verification Boundaries:** Playwright (`pnpm e2e`) and k6 (`load/smoke.js`) are manual/opt-in checks not executed by `.github/workflows/ci.yml`. Mocked concurrency Vitest tests are not deployed 50-VU load tests.

## Definition of Done (Historical M7 Record, plan §17 M7)

| Task | Scope & Evidence | Historical Result |
|---|---|---|
| **T7.1** All 9 Admin screens (§14.1) | `apps/web/components/AdminPanel.tsx` (`overview`, `users`, `jobs`, `orders`, `plans`, `payments`, `system`, `funnel`, `audit`) | ✅ (2026-11-16) |
| **T7.2** System Ops & Test-as-User | `GET /api/admin/system`, `POST /api/admin/system/disk-sweep`, `POST /api/admin/system/{test-as-user,restore-admin}` | ✅ (2026-11-16) |
| **T7.3** Funnel + Audit Log | `POST /api/funnel`, `GET /api/admin/funnel`, audit logs on admin mutations | ✅ (2026-11-16) |
| **T7.4** Retention & Ledger Audit Crons | `packages/pipeline/src/ops.ts`, `apps/worker/src/index.ts`, CLI `pnpm ledger:audit` | ✅ (2026-11-16) |
| **T7.5** Security, IDOR, i18n, Secret Scan & Mocked Concurrency | `tests/idor/admin.spec.ts`, `tests/ops/{m7-ops,load-concurrency}.spec.ts` (mocked DB), `packages/core/tests/i18n-parity.test.ts` (`my`/`en`), `load/smoke.js` (opt-in k6), `pnpm secret:scan` | ✅ (2026-11-16) |
| **T7.6** Deploy, OpenAPI & Runbook | `Dockerfile` (`web` standalone + built `worker` target), `docker-compose.prod.yml` (`COMPOSE_DATABASE_URL`), `Caddyfile`, `scripts/openapi.ts`, `docs/RUNBOOK.md`, updated `README.md` | ✅ (updated) |

---

## QA Matrix Coverage (Historical Record, plan §18 Q1–Q20)

| # | Check | Suite / Evidence | Status |
|---|---|---|
| Q1–Q3 | Email auth, Google PKCE, missing CSRF → 403 | `tests/api/auth.spec.ts` | ✅ (historical) |
| Q4–Q6 | Job IDOR 404, body `userId` ignored, non-admin `/api/admin/*` → 403 | `tests/idor/{jobs,admin}.spec.ts` | ✅ (historical) |
| Q7–Q9 | 10 MB chunked resume (3 interruptions), 409 offset, 400 incomplete | `tests/upload/resume.spec.ts` | ✅ (historical) |
| Q10–Q12 | Credit ledger unit paths (retired in favor of BYOK licenses for job admission) | `tests/ledger/ledger.spec.ts`, `tests/pipeline/pipeline.spec.ts` | Historical |
| Q13–Q14 | Legacy payment replay/approval tests (Stripe/credit orders retired `410`) | `tests/payments/orders.spec.ts` | Historical |
| Q15 | AI primary provider failure → fallback adapter | `packages/ai/tests/registry.test.ts`, `tests/pipeline/pipeline.spec.ts` | ✅ (historical) |
| Q16 | Browser render failure → `renderPath=server` ladder contract | `tests/render/ladder.spec.ts` | ✅ (historical) |
| Q17 | Expiry retention sweep → `EXPIRED` + artifacts freed | `tests/ops/m7-ops.spec.ts`, `packages/core/tests/ops.test.ts` | ✅ (historical) |
| Q18 | 2-locale i18n parity (`my` / `en`), all error codes mapped | `packages/core/tests/i18n-parity.test.ts` | ✅ (updated) |
| Q19 | Zero secrets in production static bundle & source | `pnpm secret:scan` | ✅ (historical) |
| Q20 | Mocked 50 concurrent operations in Vitest (not a live 50-VU k6 run) | `tests/ops/load-concurrency.spec.ts` (`load/smoke.js` opt-in) | Historical |

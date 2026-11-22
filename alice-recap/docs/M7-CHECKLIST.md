# M7 — Ops, Hardening & Launch Readiness · Completion Report

- **Milestone:** M7 (`T7.1`–`T7.6`, §14.1–§14.3, §18 Q1–Q20, §19, §22 Acceptance Checklist)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note:** AI/pipeline tests run offline with `AI_MOCK=true` plus unit-tested provider fallbacks and `fetchImpl` stubs; full load/IDOR suites run against `mock-db`.

## Definition of Done (plan §17 M7)

| Task | Scope & Evidence | Result |
|---|---|---|
| **T7.1** All 9 Admin screens (§14.1) | `apps/web/components/AdminPanel.tsx` (`overview`, `users`, `jobs`, `orders`, `plans`, `payments`, `system`, `funnel`, `audit`) backed by `GET /api/admin/{dashboard,users,jobs,orders,plans,pricing,payment-config/[method],system,funnel,audit}`, `PATCH /api/admin/users/[id]`, `POST /api/admin/jobs/[id]/{retry,cancel}` | ✅ |
| **T7.2** System Ops & Test-as-User | `GET /api/admin/system` (DB/Redis/AI services, 24 h queue counts, `getStorageDiskStats()`, `buildFailedByStepStats()`, `mergeBreakerStatuses()` from `providerBreaker.snapshot()`, `runLedgerAudit()`), `POST /api/admin/system/disk-sweep` (`dryRun` + live), HMAC-signed `POST /api/admin/system/{test-as-user,restore-admin}` + `Navbar.tsx` restore banner | ✅ |
| **T7.3** Funnel + Audit Log | `POST /api/funnel` (`visit`, `plan_view`), funnel logging on `register`, `order_created`, `order_paid`, `job_created`, `job_done`; `GET /api/admin/funnel` via `buildFunnelStats()`; audit logs on all admin mutations including maintenance toggle | ✅ |
| **T7.4** Retention & Ledger Audit Crons | `packages/pipeline/src/ops.ts` (`runRetentionSweep()`, `getStorageDiskStats()`, `runLedgerAudit()`), `apps/worker/src/index.ts` overlap-guarded 15-min retention sweep + 60-min I1 ledger audit intervals cleared on shutdown, CLI `pnpm ledger:audit` | ✅ |
| **T7.5** Security, IDOR, i18n, Secret Scan & 50-Concurrency Load | `tests/idor/admin.spec.ts` (all `/api/admin/*` routes 401/403 + forged restore cookie 403), `tests/ops/{m7-ops,load-concurrency}.spec.ts` (50 concurrent job/cancel/topup stress + I1 clean), `packages/core/tests/i18n-parity.test.ts` (Q18 3-locale key parity), `load/smoke.js` (k6 50 VU script), `pnpm secret:scan` (0 matches) | ✅ |
| **T7.6** Deploy, OpenAPI & Runbook | `Dockerfile` (`web` standalone + `worker` targets), `docker-compose.prod.yml`, `Caddyfile`, `apps/web/next.config.mjs` (`NEXT_STANDALONE=1` gate), `scripts/openapi.ts` (`artifacts/openapi.json`), `docs/RUNBOOK.md`, updated `README.md` | ✅ |

---

## QA Matrix Coverage (plan §18 Q1–Q20)

| # | Check | Suite / Evidence | Status |
|---|---|---|---|
| Q1–Q3 | Email auth, Google PKCE, missing CSRF → 403 | `tests/api/auth.spec.ts` | ✅ |
| Q4–Q6 | Job IDOR 404, body `userId` ignored, non-admin `/api/admin/*` → 403 | `tests/idor/{jobs,admin}.spec.ts` | ✅ |
| Q7–Q9 | 10 MB chunked resume (3 interruptions), 409 offset, 400 incomplete | `tests/upload/resume.spec.ts` | ✅ |
| Q10–Q12 | Insufficient credits 402, failed job refund, idempotent double settle | `tests/ledger/ledger.spec.ts`, `tests/pipeline/pipeline.spec.ts` | ✅ |
| Q13–Q14 | Double approval credits once, Stripe webhook replay safe | `tests/payments/orders.spec.ts` | ✅ |
| Q15 | AI primary provider failure → fallback adapter | `packages/ai/tests/registry.test.ts`, `tests/pipeline/pipeline.spec.ts` | ✅ |
| Q16 | Browser render failure → `renderPath=server` DONE | `tests/render/ladder.spec.ts` | ✅ |
| Q17 | Expiry retention sweep → `EXPIRED` + artifacts freed | `tests/ops/m7-ops.spec.ts`, `packages/core/tests/ops.test.ts` | ✅ |
| Q18 | 3-locale i18n parity (`my` / `en` / `th`), all error codes mapped | `packages/core/tests/i18n-parity.test.ts` | ✅ |
| Q19 | Zero secrets in production static bundle & source | `pnpm secret:scan` | ✅ |
| Q20 | 50 concurrent job/cancel/topup operations, 0 crashes, I1 clean | `tests/ops/load-concurrency.spec.ts`, `load/smoke.js` | ✅ |

---

## v1 Acceptance Checklist (plan §22)

- [x] **22.1 Product:** 4 modes (`AI`/`PRO`/`SUBTITLE`/`MANUAL`), 3 UI locales (`my`/`en`/`th`), 6 output langs, 20+ voices with preview, Look editor & re-render, PostKit & 3:4 thumbnail, Library/History/Usage/Wallet/Plans/Settings pages
- [x] **22.2 Quality:** Q1–Q20 suites green, upload refresh-resume, render ladder, IDOR 404/403 only
- [x] **22.3 Money & Security:** `sum(ledger) === user.credits` verified across concurrency stress, hold/commit/refund, double approval & Stripe replay idempotent, CSP/HSTS/nosniff headers, secret scan clean, rate limit & maintenance 503
- [x] **22.4 Ops:** All 9 Admin screens, System health/queue/disk/breakers/failed-by-step/test-as-user, 15m retention & 60m ledger audit crons, audit log, runbook & rollback guide
- [x] **22.5 Docs:** 5-command README, `.env.example`, ADRs, `scripts/openapi.ts` (`artifacts/openapi.json`), `docs/RUNBOOK.md`

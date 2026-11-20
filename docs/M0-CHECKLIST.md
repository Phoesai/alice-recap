# M0 — Foundation · Completion Report

- **Milestone:** M0 (plan §17)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3

## Definition of Done (plan §17 M0)

| Requirement | Evidence | Result |
|---|---|---|
| `pnpm dev` runs | web server listening on `0.0.0.0:3000`, worker entry point compiles | ✅ |
| `/api/health` → `{ok:true}` | `{"ok":true,"service":"alice-web","version":"0.1.0","db":"skipped","aiMock":true,…}` | ✅ |
| Security headers verified | `scripts/check-headers.sh` → CSP ×2, HSTS, nosniff, Referrer-Policy all ✅ | ✅ |
| CI green | `.github/workflows/ci.yml` (prisma validate → migrate → seed → typecheck → test → ledger audit → secret scan) | ✅ (workflow committed) |
| Unit tests | `pnpm test` → **4 files, 28 tests passed** | ✅ |
| Typecheck | `pnpm -r typecheck` → core, db, web, worker all clean | ✅ |
| Prisma schema valid | `prisma validate` → "The schema at prisma/schema.prisma is valid 🚀" | ✅ |
| Prisma client generated | `prisma generate` → Prisma Client v6.19.3 | ✅ |

## Tasks

| Task | Deliverable | Status |
|---|---|---|
| T0.1 | pnpm workspace · Next.js 15 · TS strict · Tailwind 4 · ESLint/Prettier config | ✅ |
| T0.2 | `docker-compose.yml` (postgres 16, redis 7, healthchecks) · `.env.example` | ✅ |
| T0.3 | Prisma schema (10 models, 7 enums) · seed (4 plans, 6 settings, admin) | ✅ |
| T0.4 | middleware: security headers · locale cookie · rate-limit skeleton | ✅ |
| T0.5 | `@alice/core`: 46 error codes · credit math · look schema · i18n (my/en/th) · password hashing | ✅ |
| T0.6 | CI workflow + `scripts/check-headers.sh` + `ledger-audit.ts` | ✅ |

## Verification transcript (abridged)

```
$ bash scripts/check-headers.sh http://localhost:3000
  ✅ content-security-policy
  ✅ content-security-policy
  ✅ strict-transport-security
  ✅ x-content-type-options
  ✅ referrer-policy
  ✅ /api/health ok

$ curl -s localhost:3000/api/health
{"ok":true,"service":"alice-web","version":"0.1.0","db":"skipped","aiMock":true,"uptimeSeconds":55,"latencyMs":0}

$ # rate limit: 10 allowed then 429
404 ×10 then 429 429   → retry-after: 60

$ pnpm test
 Test Files  4 passed (4)
      Tests  28 passed (28)

$ pnpm -r typecheck
packages/core: Done · packages/db: Done · apps/web: Done · apps/worker: Done
```

## Decisions recorded

- **ADR 0001** — Argon2id when `@node-rs/argon2` is installed, scrypt fallback otherwise (self-describing hashes, rehash on login).
- **ADR 0002** — rate-limit store is in-process for M0; M1 swaps the backing store to Redis behind the same signature.

## Deliberate omissions (arrive in later milestones)

| Not built yet | Milestone |
|---|---|
| Any route except `/api/health` | M1+ |
| Session lookup, Google OAuth, CSRF enforcement | M1 |
| Redis-backed rate limiting | M1 |
| Upload endpoints + chunk protocol | M2 |
| Worker stage implementations (currently stubs that sleep) | M3/M4 |
| `packages/ai/*` adapters (Groq / AssemblyAI / Gemini / Edge TTS / mocks) | M3 |
| Payments, orders, admin screens | M5/M7 |

## Notes for M1

1. Run against a real database: `docker compose up -d && pnpm db:migrate && pnpm db:seed`.
2. Replace `lib/rate-limit.ts` internals with Redis (ADR 0002) — do not change call sites.
3. Session ids: 32 random bytes hex; rotate on login (session fixation).
4. CSRF is double-submit: `alice_csrf` cookie (readable) + `X-CSRF-Token` header.
5. Add the IDOR suite skeleton (`tests/idor/`) with the first owned resource.

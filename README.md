# ALICE Recap — v1

Burmese / English **video recap + subtitle** studio.
Turn a video into a recap video, or into captions you can burn in — with a
**Commercial BYOK App Shell** (`30-Day Pass` / `Lifetime` license + `2-Device Lock`
+ local-only browser `localStorage` Two-Tier API Key Vault) and three render paths.

- **Specification (authoritative):** [`docs/ALICE-RECAP-V1-PLAN-EN.md`](docs/ALICE-RECAP-V1-PLAN-EN.md)
- **Burmese edition:** [`docs/ALICE-RECAP-V1-PLAN.md`](docs/ALICE-RECAP-V1-PLAN.md)
- **Architecture decisions:** [`docs/adr/`](docs/adr/)
- **Ops & Incident Runbook:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- **Historical M7 snapshot:** [`docs/M7-CHECKLIST.md`](docs/M7-CHECKLIST.md) (historical record; verify against live CI/deployment checks)

---

> 🧪 **Testing on your own machine?** Follow the step-by-step guide:
> [`docs/LOCAL-TEST-GUIDE.md`](docs/LOCAL-TEST-GUIDE.md) (Burmese, Windows + macOS/Linux, includes a no-Docker path).

## Quick start (5 commands)

```bash
cp .env.example .env          # defaults work for local dev
docker compose up -d          # postgres 16 + redis 7
pnpm install
pnpm db:generate && pnpm db:push && pnpm db:seed
pnpm dev:web                  # web on :3000 (use `pnpm dev` for web + worker)
```

No Docker? Point `DATABASE_URL` at a free Neon/Supabase database and run `pnpm dev:web` —
the M0 checks do not need Redis.

Verify M0:

```bash
bash scripts/check-headers.sh http://localhost:3000   # security headers + /api/health
pnpm test                                             # Vitest unit/route suite
pnpm -r typecheck                                     # all workspaces
```

> No API keys needed: `AI_MOCK=true` in `.env` keeps every AI adapter on deterministic
> mocks, so the product is buildable and testable for $0 (plan §3.4).

---

## Repo map

```
apps/web        Next.js 15 app (App Router) — UI + route handlers + middleware
apps/worker     BullMQ worker — pipeline stages (probe → extract → STT → translate → captions)
packages/ai     AI adapter layer (Groq, AssemblyAI, Gemini, mocks, circuit breaker, cache)
packages/pipeline  Shared media tools, storage & job pipeline stage runner
packages/core   error codes · look schema · i18n (`my` / `en`) · password hashing · upload · pipeline rules
packages/db     Prisma schema, client, seed
scripts         check-headers.sh · ledger-audit.ts · seed-admin.ts · openapi.ts
docs            the plan (EN + MY), ADRs, runbook & audit reports
```

**Import rule:** `apps/web/app/api/**` never talks to Prisma directly — it calls
service functions in `packages/*`. Keeps route handlers thin and testable.

---

## Milestones

| # | Scope | Status |
|---|---|---|
| **M0** | Foundation: workspace, DB schema, security headers, i18n (`my` / `en`), CI | ✅ done |
| **M1** | Auth & session (scrypt/Argon2id, Google OAuth PKCE, CSRF, rate limit, admin guard) | ✅ done |
| **M2** | Resumable 10 MB upload + audio-only extract | ✅ done |
| **M3** | Pipeline: probe → extract → transcribe → translate → SRT | ✅ done |
| **M4** | Three render paths (WebCodecs → wasm → server) + fallback ladder | ✅ done |
| **M5** | Legacy credit-order and Stripe checkout routes retired (`410`) in favor of BYOK licenses | ✅ updated |
| **M6** | Studio 5-step wizard, Look live preview, re-render, local-only BYOK Vault & retention | ✅ updated |
| **M7** | Admin screens, ops & funnel, retention/ledger crons, Docker/Caddy deploy & hardening | ✅ historical snapshot |

Each milestone has a Definition of Done and a verification command in plan §17.

## Production Deploy & Verification (M7)

```bash
# Production Docker Compose (Caddy TLS + Next.js standalone web + BullMQ worker + Postgres + Redis)
docker compose -f docker-compose.prod.yml up -d --build

# Automated unit/route/IDOR suite, OpenAPI 3.1 doc, secret scan & opt-in k6 load script
pnpm test:all
pnpm openapi                              # -> artifacts/openapi.json
k6 run -e BASE_URL=http://127.0.0.1:3000 load/smoke.js
```

> Note: `.github/workflows/ci.yml` runs Prisma validate/generate, `db:push`, seed, typecheck, Vitest/IDOR tests, web build, ledger audit, and secret scan. Playwright E2E (`pnpm e2e`) and k6 (`load/smoke.js`) are manual/opt-in checks not executed in CI.

See [`docs/RUNBOOK.md`](docs/RUNBOOK.md) for nightly backups, incident playbooks, and safe rollback.

---

## What M0 already guarantees

| Guarantee | Where |
|---|---|
| CSP / HSTS / nosniff / COOP / Permissions-Policy on every response | `apps/web/lib/security-headers.ts` + `middleware.ts` |
| COEP `credentialless` only on `/studio` (ffmpeg.wasm) | `headersForPath()` |
| Locale cookie (`my` / `en`) auto-detected from `Accept-Language` | `middleware.ts` |
| 46 API error codes, each with an HTTP status and 2 UI locale translations (`my` / `en`) | `packages/core/src/errors.ts` + `i18n/{my,en}.json` |
| 5 job modes (`AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING`) | `packages/core/src/*` |
| Admission rules (active license, concurrency, max duration, Render capability guards) | `checkJobAdmission()` |
| One Zod look schema shared by client and server | `packages/core/src/look.ts` |
| Rate limiting skeleton (auth 10/min · job 6/min · upload 60/min) | `apps/web/lib/rate-limit.ts` |
| Prisma schema with ledger/idempotency invariants | `packages/db/prisma/schema.prisma` |
| Seed: 4 plans/settings; admin bootstrap requires explicit `SEED_ADMIN_EMAIL` + `SEED_ADMIN_PASSWORD` | `packages/db/src/seed.ts` |
| Ledger audit (invariant I1) | `pnpm ledger:audit` |
| CI: prisma validate → `db:push` → seed → typecheck → vitest/IDOR → build → audit → secret scan | `.github/workflows/ci.yml` |

---

## Useful commands

```bash
pnpm dev                 # web + worker
pnpm test                # vitest
pnpm e2e                 # playwright (manual/opt-in, not run in CI)
pnpm -r typecheck
pnpm db:push             # sync schema (used in dev & current CI; no migration history)
pnpm db:migrate          # prisma migrate dev (real migration history)
pnpm db:migrate:init     # first migration named "init"
pnpm db:seed
pnpm ledger:audit        # I1: sum(ledger) == user.credits
pnpm seed:admin          # SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… pnpm seed:admin
bash scripts/check-headers.sh
```

---

## Free-tier notes (builder constraint)

This repo is designed to ship on free plans only:

| Need | Free path in this repo |
|---|---|
| AI during development | `AI_MOCK=true` — no keys, no quota |
| STT | Groq Whisper free tier (adapter `packages/ai/stt/groq.ts`, M3) |
| Translate | Gemini Flash-Lite free tier, batched 50 segments/request |
| TTS | Edge TTS — no key, no cost |
| DB / queue | Docker on one always-free VM (Postgres + Redis) or Render `INLINE_QUEUE=true` |
| Storage | Cloudflare R2 free 10 GB (`STORAGE_DRIVER=r2`), or local disk in dev |
| Licensing & BYOK | Admin-managed **30-Day Pass** / **Lifetime** BYOK licenses (`2-Device Lock`), local-only browser `localStorage` Two-Tier API Key Vault (zero server DB key storage); legacy credit-order and Stripe checkout mutation routes return `410` |

Upgrade triggers live in plan §24.4 — pay only when a real limit is hit.

---

## Security ground rules (non-negotiable)

1. Authorization comes from the session only — never from `userId` in a body/query.
2. Session token in an httpOnly cookie; never in `localStorage`.
3. User BYOK keys live in browser `localStorage` only — never persisted in the server database.
4. Uploads are resumable; never a single 500 MB POST.
5. No deploy without the security headers wired in middleware and explicit admin bootstrap credentials.

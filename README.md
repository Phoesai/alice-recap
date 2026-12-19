# ALICE Recap — v1

Burmese / English **video recap + subtitle + dubbing** studio.
Turn a video into a recap video, dubbed voiceover, or burned-in captions — with a
**Commercial BYOK App Shell** (`30-Day Pass` / `Lifetime` license + `2-Device Lock`
+ local-only browser `localStorage` Two-Tier API Key Vault), Cloudflare R2 direct uploads,
and a browser-first three-tier render ladder.

- **Latest audit & handoff report:** [`HANDOFF_REPORT.md`](HANDOFF_REPORT.md) (`2026-12-19`)
- **Specification (authoritative):** [`docs/ALICE-RECAP-V1-PLAN-EN.md`](docs/ALICE-RECAP-V1-PLAN-EN.md)
- **Burmese edition:** [`docs/ALICE-RECAP-V1-PLAN.md`](docs/ALICE-RECAP-V1-PLAN.md)
- **Cloudflare R2 CORS setup:** [`docs/CLOUDFLARE-R2-CORS.md`](docs/CLOUDFLARE-R2-CORS.md)
- **Stream Relay Worker:** [`infra/cloudflare-worker/README.md`](infra/cloudflare-worker/README.md)
- **Architecture decisions:** [`docs/adr/`](docs/adr/)
- **Ops & Incident Runbook:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- **Historical M7 snapshot:** [`docs/M7-CHECKLIST.md`](docs/M7-CHECKLIST.md) (historical record; verify against live CI/deployment checks)

---

> Testing on your own machine? Follow the step-by-step guide:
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
inline queue mode (`INLINE_QUEUE=true` or `REDIS_URL` unset) does not require Redis.

Verify locally:

```bash
bash scripts/check-headers.sh http://localhost:3000   # security headers + /api/health
pnpm test                                             # Vitest unit/route suite
pnpm -r typecheck                                     # all workspaces
```

---

## Repo map

```
apps/web                 Next.js 15 app (App Router) — UI + 33 API domains + Cloudflare OpenNext config
apps/worker              BullMQ worker — pipeline stages + repeatable retention/ledger crons
packages/ai              AI adapter layer (Groq, AssemblyAI, Gemini, OpenAI, DeepSeek, OpenRouter, mocks, cache)
packages/pipeline        Shared media tools, R2 SigV4 client, storage, server render & stage runner
packages/core            error codes · look/render schema · i18n (`my` / `en`) · password hashing · upload · pipeline rules
packages/db              Prisma schema (12 models, 9 enums), 2 migrations, client, seed
infra/cloudflare-worker  Zero-dependency Cloudflare Worker stream relay (`stream-relay.js`)
scripts                  render-build.mjs · render-start.mjs · check-headers.sh · ledger-audit.ts · seed-admin.ts · openapi.ts · secret-scan.mjs · start-local-worker.ps1
docs                     plan (EN + MY), ADRs, R2 CORS guide, runbook & audit reports
```

**Import rule:** `apps/web/app/api/**` never talks to Prisma directly — it calls
service functions in `packages/*`. Client (`"use client"`) components must import browser-safe leaf modules from `@alice/core/*` rather than the root `@alice/core` barrel (see `AGENTS.md`).

---

## Milestones

| # | Scope | Status |
|---|---|---|
| **M0** | Foundation: workspace, DB schema, security headers, i18n (`my` / `en`), CI | ✅ done |
| **M1** | Auth & session (scrypt/Argon2id, Google OAuth PKCE, CSRF, rate limit, admin guard) | ✅ done |
| **M2** | Direct browser-to-R2 presigned upload + resumable 10 MB chunked fallback + audio extract | ✅ updated |
| **M3** | Pipeline: probe → extract → transcribe → translate → SRT (5 modes incl. `DUBBING`) | ✅ updated |
| **M4** | Browser-first 3-tier render ladder (WebCodecs → `ffmpeg.wasm` with CDN fallback → guarded server fallback) | ✅ updated |
| **M5** | Legacy credit-order and Stripe checkout routes retired (`410`) in favor of BYOK licenses (`PASS_30D` / `LIFETIME`, `2-Device Lock`) | ✅ updated |
| **M6** | Studio 5-step wizard, Look live preview, re-render, local-only browser `localStorage` BYOK Vault & retention | ✅ updated |
| **M7** | Admin screens, ops & funnel, retention/ledger crons, multi-topology deploy & hardening | ✅ historical snapshot |

Each milestone has a Definition of Done and a verification command in plan §17.

## Deployment Topologies

1. **Render Free (`512 MB RAM`)** — `render.yaml` + `Dockerfile.render` + `scripts/render-start.mjs` with `INLINE_QUEUE=true`, `ENABLE_SERVER_FFMPEG=false`, `WORKER_CONCURRENCY=1`, and `NODE_OPTIONS=--max-old-space-size=256`. Heavy rendering runs in the browser; large media persists in Cloudflare R2.
2. **Cloudflare OpenNext** — `apps/web/wrangler.jsonc` + `apps/web/open-next.config.ts` (`pnpm --filter @alice/web build:cf` / `deploy:cf`), delegating worker traffic to `RENDER_WORKER_URL` and skipping oversized `>25 MiB` `ffmpeg-core.wasm` in favor of the pinned CDN fallback.
3. **Production Docker Compose** — `docker-compose.prod.yml` + `Caddyfile` (`caddy`, `web`, `worker`, `postgres`, `redis`):
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   ```
   *(Note: standard `Dockerfile` omits `edge-tts`/`python3` and Myanmar/Unicode fonts that are present in `Dockerfile.render`; see `HANDOFF_REPORT.md`.)*
4. **Local PC Worker** — Windows launcher `scripts/start-local-worker.ps1` (optional `cloudflared` tunnel for mobile/cloud bridge workflows).

## Automated Checks & CI

```bash
pnpm test:all          # typecheck + unit/IDOR tests + openapi + web build + secret scan
pnpm openapi           # -> artifacts/openapi.json
k6 run -e BASE_URL=http://127.0.0.1:3000 load/smoke.js
```

> Note: `.github/workflows/ci.yml` runs Prisma validate/generate, `db:push`, seed, typecheck, Vitest/IDOR tests, web build, ledger audit, and secret scan. `.github/workflows/keep-alive.yml` pings `/api/health` every 10 minutes during `0-17` UTC. Playwright E2E (`pnpm e2e`) and k6 (`load/smoke.js`) are manual/opt-in checks not executed in CI.

---

## Current Architecture Guarantees

| Guarantee | Where |
|---|---|
| CSP / HSTS / nosniff / COOP / Permissions-Policy on every response | `apps/web/lib/security-headers.ts` + `middleware.ts` |
| COEP `credentialless` only on `/studio` (`ffmpeg.wasm`) | `headersForPath()` |
| Locale cookie (`my` / `en`) auto-detected from `Accept-Language` | `middleware.ts` |
| 2 UI locales (`my`, `en`) with parity checks | `packages/core/tests/i18n-parity.test.ts` |
| 5 job modes (`AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING`) | `packages/core/src/*` & `packages/db/prisma/schema.prisma` |
| Direct browser-to-R2 presigned `PUT` uploads (`STORAGE_DRIVER=auto \| r2 \| local`) | `packages/pipeline/src/r2-client.ts` + `docs/CLOUDFLARE-R2-CORS.md` |
| Browser-first 3-tier render ladder (`WebCodecs` → `ffmpeg.wasm` w/ CDN fallback → guarded server fallback) | `apps/web/lib/render/` + `apps/web/scripts/copy-ffmpeg-assets.mjs` |
| Commercial BYOK licensing (`PASS_30D` / `LIFETIME` + `2-Device Lock`) | `packages/db/prisma/schema.prisma` + `apps/web/app/api/admin/licenses/` |
| Local-only browser `localStorage` BYOK Vault (`UserKey` DB table removed) | `packages/db/prisma/migrations/20261209010000_remove_user_keys/` |
| Edge media stream resolution (`100k req/day` free tier) | `infra/cloudflare-worker/stream-relay.js` |
| Rate limiting (auth / job / upload) | `apps/web/lib/rate-limit.ts` |
| Admin bootstrap requires explicit `SEED_ADMIN_EMAIL` + `SEED_ADMIN_PASSWORD` | `packages/db/src/seed.ts` + `scripts/render-start.mjs` |
| Ledger audit (invariant I1, retained for historical records) | `pnpm ledger:audit` |

---

## Useful commands

```bash
pnpm dev                 # web + worker
pnpm test                # vitest
pnpm e2e                 # playwright (manual/opt-in, not run in CI)
pnpm -r typecheck
pnpm db:push             # sync schema (used in dev, CI & render-start.mjs)
pnpm db:migrate          # prisma migrate dev (2 migrations exist under packages/db/prisma/migrations/)
pnpm db:seed
pnpm ledger:audit        # I1: sum(ledger) == user.credits
pnpm seed:admin          # SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… pnpm seed:admin
bash scripts/check-headers.sh
```

> **Prisma migrations note:** `packages/db/prisma/migrations/` now contains `2` migrations (`20261209000000_commercial_license_devices` and `20261209010000_remove_user_keys`), while `.github/workflows/ci.yml` and `scripts/render-start.mjs` still run `prisma db push`. See [`HANDOFF_REPORT.md`](HANDOFF_REPORT.md) for details.

---

## Free-tier notes (builder constraint)

This repo is designed to ship on free plans:

| Need | Free path in this repo |
|---|---|
| AI during development | `AI_MOCK=true` — no keys, no quota |
| STT | Groq Whisper free tier (`packages/ai/src/stt/groq.ts`) |
| Translate | Gemini Flash-Lite free tier, batched requests |
| TTS | Edge TTS — no key, no cost |
| DB / queue | Neon/Postgres + Render Free (`INLINE_QUEUE=true`) or self-hosted Docker Compose |
| Storage | Cloudflare R2 free 10 GB (`STORAGE_DRIVER=auto \| r2`), or local disk in dev |
| Link extraction | Standalone `yt-dlp` + optional Cloudflare Worker Stream Relay (`infra/cloudflare-worker/stream-relay.js`) |
| Licensing & BYOK | Admin-managed **30-Day Pass** / **Lifetime** BYOK licenses (`2-Device Lock`), local-only browser `localStorage` Two-Tier API Key Vault (zero server DB key storage); legacy credit-order and Stripe checkout mutation routes return `410` |

Upgrade triggers live in plan §24.4 — pay only when a real limit is hit.

---

## Security ground rules (non-negotiable)

1. Authorization comes from the session only — never from `userId` in a body/query.
2. Session token in an httpOnly cookie; never in `localStorage`.
3. User BYOK keys live in browser `localStorage` only — never persisted in the server database (`UserKey` removed).
4. Uploads use direct browser-to-R2 presigned `PUT` (or resumable chunked fallback); never buffer >=200 MB raw videos through server memory.
5. No deploy without security headers wired in middleware and explicit admin bootstrap credentials (`SESSION_SECRET` >=32 chars, distinct `ENCRYPTION_KEY`, 12+ char `SEED_ADMIN_PASSWORD`).

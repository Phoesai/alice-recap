# ALICE Recap — End-to-End Repository & Workflow Audit (`handout.md`)

- **Audit Date:** 2026-12-19
- **Repository:** `Phoesai/alice-recap` (base branch `main` @ `21e8ac5c`)
- **Note on File Name:** `handout.md` did not previously exist in the repository root. The closest legacy audit file is `HANDOFF_REPORT.md` (dated `2026-11-16`), which is preserved untouched as a historical snapshot.
- **Audit Scope:** Directory structure, `.github/workflows/`, deployment configs (`render.yaml`, `Dockerfile`, `Dockerfile.render`, `docker-compose*.yml`, `Caddyfile`, `wrangler.jsonc`, `open-next.config.ts`), `scripts/`, `infra/cloudflare-worker/`, `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/`, `apps/web/`, `apps/worker/`, `packages/core/`, `packages/ai/`, `packages/pipeline/`, `docs/`, and `.env.example`.
- **Execution Note:** This audit was performed via static source inspection through the GitHub repository tools; shell commands (`vitest`, `typecheck`, `build`, `prisma validate`, `ledger:audit`) were not executed in this environment.

---

## 1. Repository Overview

ALICE Recap is a pnpm monorepo (`pnpm@12.21.0`, Node `>=20`) for a Burmese/English (`my` / `en`) video recap, subtitle, dubbing, and voiceover studio.

| Area | Path | Role |
|---|---|---|
| **Web App** | `apps/web` | Next.js 15 App Router frontend + API route handlers (`33` API domains under `apps/web/app/api/`) + Cloudflare OpenNext config (`wrangler.jsonc`, `open-next.config.ts`) |
| **Worker** | `apps/worker` | Standalone BullMQ worker (`dist/index.mjs`) + repeatable retention/ledger crons |
| **Core** | `packages/core` | Shared schemas, errors, i18n, look/render/pipeline rules, theme, subtitle splitting, AI gateway helpers |
| **Database** | `packages/db` | Prisma 6 schema (`12` models, `9` enums), `2` migrations, client (`createRequire` pattern), seed & admin bootstrap |
| **AI Layer** | `packages/ai` | Multi-provider STT/translate/TTS/recap/dubbing adapters, `key-pool.ts`, `gemini-models.ts`, `video-analyzer.ts`, circuit breaker, 30-day cache |
| **Pipeline** | `packages/pipeline` | `runner.ts`, `render-server.ts`, `media.ts`, `r2-client.ts`, `storage.ts`, `ops.ts`, `chunk-planner.ts`, `telegram.ts`, `voiceover.ts`, `byok-transfer.ts` |
| **Edge Relay** | `infra/cloudflare-worker` | Zero-dependency `stream-relay.js` Worker for edge media stream resolution |
| **Scripts** | `scripts/` | Build/start (`render-build.mjs`, `render-start.mjs`), `secret-scan.mjs`, `ledger-audit.ts`, `openapi.ts`, `seed-admin.ts`, `check-headers.sh`, `start-local-worker.ps1`, `generate-archify-map.mjs` |
| **Tests** | `tests/` & `apps/web/tests/` | Integration/IDOR/pipeline suites in `tests/` (`15` subdirs) + `44` focused Vitest suites in `apps/web/tests/` |
| **Guardrails** | `AGENTS.md` / `CLAUDE.md` | Persistent engineering invariants (512 MB Render limits, 4-tab `LookEditor` contract, 4 themes, Prisma static `createRequire`, no `@alice/core` root barrel in client components) |

---

## 2. Old / Legacy Workflows vs. New / Current Workflows

The repository has evolved significantly beyond the `2026-11-16` snapshot in `HANDOFF_REPORT.md` and some older docs.

| Workflow / Area | Old / Legacy Workflow (Historical) | New / Current Workflow (Verified in Repo) |
|---|---|---|
| **Monetization & Billing** | Credit ledger (`HOLD` / `COMMIT` / `REFUND` / `TOPUP`), manual transfer orders (`KPAY`, `WAVEPAY`, `THAIQR`), and `STRIPE` checkout/webhooks | **Commercial BYOK App Shell:** Admin-managed `30-Day Pass` (`PASS_30D`) / `Lifetime` (`LIFETIME`) licenses with `2-Device Lock` (`registeredDevices`, `POST /api/admin/licenses`). Legacy credit-order creation (`POST /api/orders`) and Stripe checkout routes are retired (`410 Gone`). `LedgerEntry`, `Order`, `Plan` remain in schema for historical/read-only records. |
| **BYOK Key Storage** | Server-side DB table `UserKey` (AES-256-GCM encrypted keys per user) | **Local-Only Browser Key Vault:** `UserKey` model removed via migration `20261209010000_remove_user_keys`; user BYOK keys live in browser `localStorage` only (`apps/web/app/api/byok/health`, `packages/pipeline/src/byok-transfer.ts`). |
| **Job Modes & Locales** | `4` modes (`AI`, `PRO`, `SUBTITLE`, `MANUAL`); `3` locales (`my`, `th`, `en`) | **`5` modes** (`AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING`) and **`2` UI locales (`my`, `en`)** verified via `packages/core/tests/i18n-parity.test.ts`. |
| **Storage & Upload** | Local ephemeral disk only (`/data/storage`); chunked upload through web server RAM | **Cloudflare R2 First (`STORAGE_DRIVER=auto \| r2 \| local`):** Direct browser-to-R2 SigV4 presigned `PUT` (`packages/pipeline/src/r2-client.ts`, `/api/sources/upload/presign`, CORS guide in `docs/CLOUDFLARE-R2-CORS.md`), keeping >=200 MB videos off the 512 MB Render server, with guarded fallback to resumable chunked uploads (`/api/sources/upload`). |
| **Rendering Pipeline** | WebCodecs (silent video-only) → missing `ffmpeg.wasm` assets → Server FFmpeg | **Browser-First 3-Tier Render Ladder (`apps/web/lib/render/`):** `copy-ffmpeg-assets.mjs` copies `@ffmpeg/core@0.12.10` (`ffmpeg-core.js` + `.wasm`) to `public/vendor/ffmpeg/` for non-Cloudflare builds; Cloudflare builds skip oversized >25 MiB `.wasm` and use pinned CDN fallback (`prune-cloudflare-assets.mjs`). `ladder.ts` routes FFmpeg-only Looks & sidechain-audio jobs directly to WASM, with >50 MB server-fallback guard and `ENABLE_SERVER_FFMPEG=false` default on Render. |
| **Queue & Hosting** | Paid Render `starter` + 10 GB disk, or always-on Docker Compose (`web` + `worker` + `postgres` + `redis`) | **Multi-Topology Support:** (1) **Render Free (`512 MB RAM`)** via `Dockerfile.render` + `render.yaml` (`INLINE_QUEUE=true`, `ENABLE_SERVER_FFMPEG=false`, `WORKER_CONCURRENCY=1`, `NODE_OPTIONS=--max-old-space-size=256`, startup `render-start.mjs` secret validation + `yt-dlp` auto-update + optional embedded worker when `REDIS_URL` set & `INLINE_QUEUE!=true`). (2) **Cloudflare OpenNext** (`apps/web/wrangler.jsonc`, `build:cf`, `deploy:cf`) pointing `RENDER_WORKER_URL` to Render. (3) **Self-hosted Docker Compose** (`docker-compose.prod.yml` + `Caddyfile`). (4) **Local PC Worker** (`scripts/start-local-worker.ps1`, `/api/sources/bridge`). |
| **Link Extraction** | Local `yt-dlp` subprocess only (frequently blocked on datacenter IPs) | **Multi-Layer Link Extraction:** Standalone `yt-dlp` installed/updated by `render-build.mjs` & `render-start.mjs` + **Cloudflare Worker Stream Relay** (`infra/cloudflare-worker/stream-relay.js`, `100k req/day` free tier) + optional platform Base64 cookies (`YOUTUBE_COOKIES_B64`, `TIKTOK_COOKIES_B64`, etc.), proxies, `COBALT_API_URL`, and `TIKTOK_FALLBACK_API_URL`. |
| **Prisma Migrations** | No `migrations/` directory (`prisma db push` only) | `2` migrations now exist under `packages/db/prisma/migrations/` (`20261209000000_commercial_license_devices`, `20261209010000_remove_user_keys`), **though CI and `render-start.mjs` still invoke `prisma db push`**. |
| **GitHub Actions** | Single `ci.yml` only | **2 Workflows:** `.github/workflows/ci.yml` (push to `main`, PR, `workflow_dispatch`) and `.github/workflows/keep-alive.yml` (cron `*/10 0-17 * * *` pinging Render `/api/health` + `workflow_dispatch`). |

---

## 3. Audited GitHub Actions & Runtime Workflows

### `.github/workflows/ci.yml` (`CI`)
- **Triggers:** `push` (`main`), `pull_request`, `workflow_dispatch`.
- **Services:** `postgres:16-alpine`, `redis:7-alpine`.
- **Environment:** `DATABASE_URL=postgresql://alice:alice@localhost:5432/alice`, `REDIS_URL=redis://localhost:6379`, `SESSION_SECRET=ci-only-session-secret-value`, `AI_MOCK="true"`.
- **Steps:**
  1. `actions/checkout@v5`, `pnpm/action-setup@v4`, `actions/setup-node@v5` (`node-version: 22`, pnpm cache).
  2. `pnpm install --frozen-lockfile || pnpm install`.
  3. `prisma validate` + `pnpm db:generate`.
  4. `pnpm db:push` (no `prisma migrate deploy`).
  5. `pnpm db:seed`.
  6. `pnpm -r typecheck`.
  7. `pnpm test` + `pnpm idor`.
  8. `pnpm --filter @alice/web build`.
  9. `pnpm ledger:audit`.
  10. `pnpm secret:scan`.

### `.github/workflows/keep-alive.yml` (`Keep Render Warm`)
- **Triggers:** `schedule: "*/10 0-17 * * *"` (every 10 minutes, ~06:30–00:00 MMT) and `workflow_dispatch`.
- **Action:** `curl -fsS -m 60 https://alice-recap.onrender.com/api/health || true`.

### `scripts/render-start.mjs` (Production Container Supervisor)
- Strictly validates production secrets (`assertProductionSecrets`): blocks `LOCAL_SOLO_MODE=true`, requires valid `SEED_ADMIN_EMAIL` + 12+ char `SEED_ADMIN_PASSWORD` (3+ character classes, non-placeholder), requires 32+ char `SESSION_SECRET`, requires distinct non-default `ENCRYPTION_KEY`.
- Checks/refreshes standalone `yt-dlp` (background atomic update if older than `YTDLP_STARTUP_MAX_AGE_HOURS`, default `6h`).
- On `DATABASE_URL`: runs `prisma db push --skip-generate` (warn-only on non-zero) and `packages/db/src/seed.ts`.
- Spawns `next start -H 0.0.0.0 -p $PORT` with heap sizing (`256 MB` on <=1.5 GB RAM, `768 MB` on >=2 GB RAM).
- Embedded `@alice/worker` is spawned **only** when `REDIS_URL` is set, `DISABLE_EMBEDDED_WORKER != true`, and `INLINE_QUEUE != true` (exponential backoff restart `[2s, 5s, 10s, 30s]`).

---

## 4. Audit Findings & Discrepancies

| # | Severity | Finding / Discrepancy | Exact Locations |
|---|---|---|---|
| **1** | **HIGH** | **Missing `prisma migrate deploy` in CI & Startup:** `packages/db/prisma/migrations/` now contains `2` migrations, yet both `.github/workflows/ci.yml` and `scripts/render-start.mjs` still run `prisma db push`. Schema drift or unapplied migration issues will not be caught before deploy. | `.github/workflows/ci.yml`, `scripts/render-start.mjs`, `packages/db/prisma/migrations/` |
| **2** | **HIGH** | **Stale `HANDOFF_REPORT.md` & `docs/RUNBOOK.md` Contradictions:** `HANDOFF_REPORT.md` (`2026-11-16`) still describes the old credit-only/UserKey/no-R2/no-ffmpeg-wasm/paid-Render-starter architecture, while `docs/RUNBOOK.md` still centers on Oracle ARM VM + `docker-compose.prod.yml` and retains legacy `ledger:audit` instructions alongside a note that credit orders are retired (`410`). | `HANDOFF_REPORT.md`, `docs/RUNBOOK.md`, `README.md` |
| **3** | **MEDIUM** | **`Dockerfile` vs. `Dockerfile.render` Drift:** `Dockerfile.render` installs `python3`, `python3-pip`, `edge-tts`, `yt-dlp[default]`, `curl_cffi`, `fonts-noto-core`, `fonts-sil-padauk`, `fonts-liberation`, `fonts-dejavu-core`, and runs `copy-prisma-assets.mjs`. Standard `Dockerfile` (`docker-compose.prod.yml`) only installs `ffmpeg`, `ca-certificates`, `curl` + `render-build.mjs --yt-dlp-only`, omitting `edge-tts` and Myanmar/Unicode fonts. | `Dockerfile`, `Dockerfile.render`, `docker-compose.prod.yml` |
| **4** | **MEDIUM** | **CI Secret Scan & Encoding/Step Hygiene:** (a) `.github/workflows/ci.yml` has a mojibake character (`plan Â§15.3 #8`). (b) `pnpm install --frozen-lockfile \|\| pnpm install` silently masks lockfile drift. (c) `scripts/secret-scan.mjs` scans only `sk-`, `AIza`, `gsk_` patterns and excludes `dist/` and `.env*` files. (d) `ci.yml` uses hardcoded `SESSION_SECRET` without `ENCRYPTION_KEY` (works because `NODE_ENV` is not `production`, though `render-start.mjs` rejects missing `ENCRYPTION_KEY` in prod). | `.github/workflows/ci.yml`, `scripts/secret-scan.mjs` |
| **5** | **MEDIUM** | **Env Var Naming Drift Across Docs & Config:** `infra/cloudflare-worker/README.md` documents `STREAM_RESOLVER_URL` / `STREAM_RELAY_SECRET`, while `.env.example` documents `COBALT_API_URL`, `TIKTOK_FALLBACK_API_URL`, `YTDLP_*`, and `R2_*`—but omits `STREAM_RESOLVER_URL`, `STREAM_RELAY_SECRET`, `INLINE_QUEUE`, `ENABLE_SERVER_FFMPEG`, `RENDER_WORKER_SECRET`, `MAX_LINK_DOWNLOAD_BYTES`, and `AI_MOCK=false` (`.env.example` sets `AI_MOCK=0`). | `.env.example`, `render.yaml`, `infra/cloudflare-worker/README.md` |
| **6** | **MEDIUM** | **Minor `AI_MOCK` Convention Difference:** `.env.example` uses `AI_MOCK=0`, whereas `ci.yml` uses `AI_MOCK="true"` and `render.yaml` uses `AI_MOCK="false"`. Ensure runtime checks handle `"0"` and `"false"` consistently. | `.env.example`, `.github/workflows/ci.yml`, `render.yaml` |
| **7** | **MEDIUM** | **Browser-Render Parity Limits (Documented in `docs/FULL_APP_AUDIT_REPORT.md`):** On `2026-12-07`, FFmpeg-only Looks (`collage_3stack`, logo masks, frame borders, `subOverBlur`, custom TTF/OTF fonts, BGM, sidechain ducking) were routed to WASM/server fallback rather than WebCodecs, and live in-browser audio/visual inspection remains pending. | `docs/FULL_APP_AUDIT_REPORT.md`, `apps/web/lib/render/ladder.ts`, `AGENTS.md` |
| **8** | **LOW** | **Stub Lint Scripts & Missing Automated E2E:** `apps/worker/package.json` still has `echo "(add eslint in M1)"` for `lint`, and `package.json` still lists `"e2e": "playwright test"` without Playwright configured in CI. | `package.json`, `apps/worker/package.json`, `.github/workflows/ci.yml` |
| **9** | **LOW** | **`keep-alive.yml` Silently Swallows Failures:** `curl -fsS -m 60 https://alice-recap.onrender.com/api/health \|\| true` keeps Render warm but masks prolonged downtime from GitHub Actions notifications, and only runs during `0-17` UTC. | `.github/workflows/keep-alive.yml` |
| **10** | **LOW** | **Legacy Payment/Ledger Env Vars Still Present:** `render.yaml` and `.env.example` still expose `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYMENTS_MOCK`, and `CREDITS_PER_MINUTE` even though credit-pack purchases and Stripe checkout are retired (`410`). | `render.yaml`, `.env.example`, `apps/web/app/api/orders/route.ts` |

---

## 5. Prioritized Recommendations

### P0 — Alignment & Reliability
1. **Standardize DB migrations:** Decide whether `packages/db/prisma/migrations/` is authoritative; if so, switch `.github/workflows/ci.yml` to test `prisma migrate deploy` against the clean CI Postgres service (and keep `db:push` only for rapid local dev).
2. **Enforce lockfile integrity in CI:** Change `pnpm install --frozen-lockfile || pnpm install` in `.github/workflows/ci.yml` to strict `pnpm install --frozen-lockfile`, and fix the mojibake step name (`plan Â§15.3 #8` → `plan §15.3 #8`).
3. **Sync `.env.example` with `render.yaml` & Cloudflare Worker docs:** Add missing active variables (`INLINE_QUEUE`, `ENABLE_SERVER_FFMPEG`, `RENDER_WORKER_SECRET`, `STREAM_RESOLVER_URL`, `STREAM_RELAY_SECRET`, `MAX_LINK_DOWNLOAD_BYTES`), standardize `AI_MOCK=false`, and clearly label retired Stripe/credit vars as legacy.

### P1 — Deployment Parity & Documentation Hygiene
4. **Update `Dockerfile` to match `Dockerfile.render` runtime deps** (add `edge-tts`, `python3`, `fonts-noto-core`, `fonts-sil-padauk`, `fonts-dejavu-core`) if `docker-compose.prod.yml` is still supported for production.
5. **Mark `HANDOFF_REPORT.md` as archived/historical** (or add a banner linking to this `handout.md` and `docs/ALICE_RECAP_FULL_AUDIT_AND_SPEC.md`) so contributors do not follow outdated credit-ledger / `UserKey` / paid-Render instructions.
6. **Re-run the `AGENTS.md` PR verification checklist** in a networked environment with Prisma engine access (`vitest` baseline, `@alice/{core,db,pipeline,web}` typecheck, `@alice/web` build, `git diff --check`) and verify live browser rendering (`WebCodecs` + `ffmpeg.wasm` + R2 CORS).

### P2 — Hardening & Maintainability
7. **Expand `scripts/secret-scan.mjs`** to cover additional provider key formats (e.g., R2/AWS `AKIA`, Telegram bot tokens, generic Bearer/webhook secrets) and optionally run it on `apps/web/.next/server` or with `gitleaks`.
8. **Improve `keep-alive.yml` observability:** Log HTTP status codes and optionally fail or notify if health check fails consecutively.
9. **Add ESLint config for `@alice/web` and replace `apps/worker` stub lint script** so `pnpm -r lint` passes cleanly in CI.
10. **Prune or clearly isolate retired legacy code** (`Stripe` / `Order` / `LedgerEntry` mutations returning `410`) once historical read-only audit requirements are confirmed.

# ALICE Recap — Project Handoff & Technical Audit Report

- **Audit Date:** 2026-11-16 (workspace snapshot inspected directly on disk)
- **Repository Root:** `/home/user/alice-recap`
- **Target Stack:** pnpm Monorepo · Next.js 15 (`15.5.29`) · React 19 · Prisma 6 (`PostgreSQL`) · BullMQ / Redis (optional) · FFmpeg / `edge-tts` / `yt-dlp` · Multi-Provider AI (`Groq`, `AssemblyAI`, `OpenAI`, `Gemini`, `DeepSeek`, `OpenRouter`, `Edge TTS`)
- **Audit Standard:** Every status, endpoint, bug, and verification result below is strictly based on direct source inspection and command execution against `/home/user/alice-recap`. No `.env` secret values were read or printed.

---

## 1. App Overview (Docs vs. Reality)

### What ALICE Recap Is
ALICE Recap is a multilingual (**Burmese `my`**, **Thai `th`**, **English `en`**) AI video recap, subtitle, and voiceover web studio designed around a **free-first / zero-cost (`$0`)** operational model alongside optional paid credit top-ups:

- **4 Job Modes:**
  - `MANUAL` (Free tier / BYOK — uses user-supplied encrypted keys or manual Gemini copy-paste for translation; produces `.srt` + PostKit `.txt` at `0` credits).
  - `SUBTITLE` (`0.5` credits/min, min `1` — managed STT + translation -> `.srt` + PostKit `.txt`).
  - `AI` (`1` credit/min — managed STT + translation + recap plan + TTS voiceover + burned-in captions -> MP4 + `.srt` + thumbnail + PostKit).
  - `PRO` (`1` credit/min — priority queue flag + full recap & TTS pipeline -> MP4 + `.srt` + thumbnail + PostKit).
- **3-Path Render Ladder (`AI` / `PRO`):** Client attempts Path 1 (`WebCodecs` + Canvas), falls back to Path 2 (`ffmpeg.wasm`), and falls back to Path 3 (`POST /api/jobs/[id]/render/fallback` -> Server FFmpeg).
- **Double-Entry Credit Ledger & Payments:** PostgreSQL ledger (`HOLD`, `COMMIT`, `REFUND`, `TOPUP`, `ADMIN_ADJUST`), manual transfer orders (`KPAY`, `WAVEPAY`, `THAIQR`) with magic-byte slip upload + admin approval, plus gated `STRIPE` checkout/webhook and dev-only mock checkout.
- **9-Tab Admin & Ops Console:** Overview, Users (ban/beta/role/credits/ledger), Jobs, Orders, Plans & Pricing, Payment Config, System Health (Disk, Circuit Breakers, I1 Ledger Audit, Disk Sweep, Test-as-User), Conversion Funnel, and Audit Log.

### Documentation vs. Actual Codebase Reality

| Documented Claim (`README.md`, `docs/M0–M7-CHECKLIST.md`, `render.yaml`) | Actual Implementation Reality | Impact |
|---|---|---|
| **"All M0–M7 milestones complete & verified"** (`docs/M7-CHECKLIST.md`) | Core APIs, UI, auth, upload, pipeline, ledger, and admin endpoints exist and pass `95` Vitest tests, **but** all 11 integration test suites in `tests/` run against an in-memory Prisma mock (`tests/helpers/mock-db.ts`) and `AI_MOCK=true`, not live PostgreSQL/Redis/AI providers. | True end-to-end persistence and live provider behavior require verification against a real Postgres DB and `AI_MOCK=false`. |
| **Playwright E2E tests (`"e2e": "playwright test"` in `package.json`, mentioned in M7 docs)** | **No `e2e/` directory, no `playwright.config.*`, and no Playwright dependency** exist anywhere in the repo. | Browser E2E flows (upload, canvas render, login redirect) are untested in automation. |
| **Linting (`pnpm -r lint`)** | Workspace subpackages use stub `echo "(add eslint in M1)"` / `echo "(ok)"` scripts, while `@alice/web` runs `next lint` with **no `.eslintrc.*` config**, causing interactive prompt failure (`exit code 1`). | Automated linting cannot pass cleanly in CI without adding ESLint config. |
| **3-Path Browser Render (`WebCodecs → ffmpeg.wasm → Server FFmpeg`)** | **Path 1** (`apps/web/lib/render/browser-hw.ts`) only encodes silent video-only frames (`muxMp4`) and ignores `input.audioUrl`. **Path 2** (`browser-wasm.ts`) checks `/vendor/ffmpeg/ffmpeg-core.js`, which is **missing** (`apps/web/public/` has only `.gitkeep`), so browsers immediately fall back to **Path 3** (Server FFmpeg). | Client-side browser rendering either produces silent MP4s (Path 1) or skips straight to Server FFmpeg (Path 3). |
| **Production Dockerfiles (`Dockerfile` vs `Dockerfile.render`)** | `Dockerfile` (`docker-compose.prod.yml`) installs `ffmpeg` only—**omitting `python3`, `edge-tts`, `yt-dlp`, and Myanmar/Thai fonts**. `Dockerfile.render` (single-container Render) installs all of them (`fonts-noto-core`, `fonts-sil-padauk`, `fonts-thai-tlwg`, `edge-tts`, `yt-dlp`, `ffmpeg`). | Standard `docker-compose.prod.yml` cannot run `edge-tts`, `yt-dlp` links, or MY/TH subtitle rendering when `AI_MOCK=false`. |
| **Render Blueprint (`render.yaml`)** | `render.yaml` specifies paid **`plan: starter`** and a **10 GB persistent `disk`**, which conflicts with `$0` free-tier usage. | Must deploy manually on Render's **Free** tier (`Dockerfile Path = ./Dockerfile.render`) with external `$0` Postgres (e.g., Neon), noting ephemeral local disk resets on redeploy/sleep. |
| **S3/R2 & Env Configuration (`.env.example`)** | `.env.example` lists `STORAGE_DRIVER`, `S3_*`, `STT_PROVIDER`, `TTS_PROVIDER`, `API_URL`, and `RENDER_PRESET=1080p`. Only local disk storage is implemented (`packages/pipeline/src/storage.ts`), `STT_PROVIDER`/`TTS_PROVIDER`/`API_URL` are unused, and `1080p` is invalid as an FFmpeg x264 `-preset`. | Confusing `.env.example` values; no S3/R2 persistence exists yet. |
| **Password Hashing (`Argon2id`)** | `packages/core/src/passwords.ts` attempts dynamic import of `@node-rs/argon2`, which is not in any `package.json`, so all hashing runs via Node `scrypt` fallback (`scrypt$1$...`). | Functional and constant-time (`ADR 0001`), though not Argon2id unless `@node-rs/argon2` is installed. |
| **Payment QR Codes (`KPAY`, `WAVEPAY`, `THAIQR`)** | `buildPaymentQrSvgDataUrl()` (`packages/core/src/payments.ts`) generates a decorative SVG card displaying phone & account name—not a scannable EMVCo / PromptPay / MMQR barcode. | Users must manually copy the phone number and account name (or admin must store a `data:` URI in `qrPath`). |
| **Prisma Migrations** | `packages/db/prisma/migrations/` does not exist; CI/setup uses `prisma db push`. | Running `prisma migrate deploy` fails until an initial migration baseline is created. |

---

## 2. Verified Capabilities & Feature Audit Table

**Classification Legend:**
- `WORKING` — Fully implemented end-to-end (frontend + backend + DB/pipeline/validation) with verified logic.
- `PARTIAL` — Core feature works, but has missing pieces, ignored UI options, or edge-case defects.
- `MOCK` — Only operates via stubs/simulated data or fails without external assets/services not yet present.
- `BROKEN` — Concrete bug causes errors, 500 crashes, or guaranteed failures when invoked.

| Area / Feature | Status | Evidence (Files & Routes) | Notes |
|---|---|---|---|
| **Home / Landing (`/`)** | `WORKING` | `apps/web/app/page.tsx`, `components/FunnelPing.tsx`, `POST /api/funnel` | Renders 4 mode cards, 5-step strip, preview showcase, locale switch, and records `"visit"` funnel event. |
| **Email/Password Auth & Sessions** | `WORKING` | `apps/web/app/api/auth/{register,login,logout,me,password/change}/route.ts`, `lib/{auth,session,csrf}.ts`, `packages/core/src/passwords.ts` | Cookie `alice_session` (DB-backed, rotated on login), double-submit `alice_csrf` + `X-CSRF-Token`, `scrypt` hashing, password change revokes other sessions, banned-user check. |
| **Google OAuth PKCE** | `WORKING` *(Config-gated)* | `apps/web/app/api/auth/google/{start,callback}/route.ts` | Implements `S256` PKCE + HMAC-signed `alice_oauth` state + `email_verified` check + open-redirect sanitization. Returns `501 NOT_IMPLEMENTED` when `GOOGLE_CLIENT_ID`/`SECRET` are empty. |
| **Account Page (`/account`)** | `WORKING` | `apps/web/app/account/page.tsx`, `components/AccountPanel.tsx` | Shows user email, plan, credits, role, link to `/admin` if `ADMIN`, and Change Password form. |
| **Navbar & Locale Switcher (`my`/`th`/`en`)** | `WORKING` | `apps/web/components/Navbar.tsx`, `packages/core/i18n/{my,th,en}.json`, `middleware.ts` | Responsive desktop/mobile nav, maintenance banner, `Test-as-User` restore banner, credit badge, and cookie-based i18n (`100%` key parity tested). |
| **Resumable Chunked Upload** | `WORKING` | `apps/web/lib/upload.ts`, `PUT|GET /api/jobs/[id]/source`, `POST /api/jobs/[id]/source/complete`, `packages/core/src/upload.ts` | 10 MB chunks, `localStorage` resume key, 409 offset resync, magic-byte container validation (`mp4/mov/webm/wav/ogg/mp3/aac`), size verification. |
| **Browser Audio-Only Extraction** | `WORKING` *(Browser-dependent)* | `apps/web/lib/audio-extract.ts` | Extracts 16 kHz mono WAV in browser via `AudioContext` (`offlineAudioContext`) to reduce upload size in `MANUAL`/`SUBTITLE` modes; falls back to full video if browser decode fails. |
| **Studio 5-Step Wizard (`/studio`)** | `PARTIAL` | `apps/web/components/StudioWizard.tsx`, `POST /api/jobs`, `GET /api/jobs/[id]/events` | Step 1–5 UI, live 2s event polling, download/cancel/retry work. **Caveat:** keeping `"Extract audio first"` checked while choosing `AI`/`PRO` mode creates `sourceKind="AUDIO"` which breaks server video FFmpeg render (`[0:v]` missing). |
| **Live Look Editor & Re-render** | `PARTIAL` | `apps/web/components/LookEditor.tsx`, `POST /api/jobs/[id]/rerender`, `packages/core/src/render.ts`, `packages/pipeline/src/render-server.ts` | CSS Live Preview works; `ratio`, `quality`, `zoom`, `mirror`, `speed`, `fontId`, `captionStyle`, `introText`, `originalAudio` apply in FFmpeg/ASS. **Caveat:** `bgm`, `logo` (watermark), `outroText`, and randomized `randCropPx` offset are ignored by server FFmpeg render. |
| **Voice Catalog & Preview** | `WORKING` | `GET /api/voices`, `POST /api/voices/preview`, `GET /api/fonts`, `packages/core/src/render.ts` | 20 Edge voices (MY/TH/EN) + 6 fonts; preview synthesizes via `edge-tts -> gemini` (or mock WAV). |
| **Pipeline: `SUBTITLE` & `MANUAL` STT** | `WORKING` | `packages/pipeline/src/runner.ts`, `packages/ai/src/registry.ts`, `packages/ai/src/stt/{groq,assemblyai,openai,gemini}.ts` | `probe -> extract -> transcribe -> translate -> captions` produces UTF-8 SRT + PostKit + ASS (`MANUAL` pauses at `AWAITING_TRANSLATION`). Supports live Gemini Audio STT (`inlineData` <=15 MB, `/upload/v1beta/files` >15 MB). |
| **Pipeline: `AI` & `PRO` Recap + TTS + Server Render** | `PARTIAL` | `packages/pipeline/src/runner.ts`, `packages/ai/src/recap/script.ts`, `packages/ai/src/tts/{edge,gemini}.ts`, `packages/pipeline/src/render-server.ts` | End-to-end audio/TTS/subtitle burn-in/MP4/1080×1440 thumb works (`edge-tts` MP3 or `gemini` WAV). **Caveat:** `planRecap()` generates `keep[]` clip intervals, but `renderServerVideo()` renders the full video without cutting/concatenating `plan.keep` segments. |
| **Link / URL Download Mode** | `WORKING` *(Requires `yt-dlp`)* | `packages/pipeline/src/media.ts` (`downloadLink`), `packages/core/src/upload.ts` (`isAllowedSourceUrl`) | SSRF allowlist (`youtube.com`, `youtu.be`, `tiktok.com`, `facebook.com`, `fb.watch`), `yt-dlp` execution with `LINK_IP_BLOCKED` error mapping. Installed in `Dockerfile.render`, missing in `Dockerfile`. |
| **Browser Render Path 1 (`WebCodecs`)** | `PARTIAL` | `apps/web/lib/render/browser-hw.ts`, `apps/web/lib/render/mp4-muxer-lite.ts` | Encodes Canvas + H.264 `VideoEncoder` + ISO-BMFF MP4 with Page Visibility pause & `7200`-frame cap, **but** ignores `audioUrl` (outputs silent MP4s). |
| **Browser Render Path 2 (`ffmpeg.wasm`)** | `MOCK` / Unavailable | `apps/web/lib/render/browser-wasm.ts`, `apps/web/public/` | Requires `window.__ALICE_FFMPEG_WASM__` or `HEAD /vendor/ffmpeg/ffmpeg-core.js`, which is absent from `apps/web/public/`. Always falls through to Path 3. |
| **Browser Render Path 3 (Server Fallback)** | `WORKING` | `POST /api/jobs/[id]/render/fallback`, `POST /api/jobs/[id]/browser-render/{upload,complete}` | Verifies uploaded browser MP4 (`SHA-256`, bytes, `ftyp`/`moov`) and auto-triggers server FFmpeg on `422` failure or user request. |
| **Manual BYOK Workspace (`/manual`)** | `WORKING` | `apps/web/components/ManualWorkspace.tsx`, `POST /api/jobs/[id]/manual/{translate-with-key,translation}`, `GET /api/manual/{quote,usage}` | Quote estimator, monthly usage stats, copyable Gemini JSON prompt, paste-back JSON translation parser, and `"Run with saved key"` execution. |
| **Settings & BYOK Key Vault (`/settings`)** | `WORKING` | `apps/web/components/SettingsPanel.tsx`, `GET|PUT|DELETE /api/keys`, `POST /api/keys/[provider]/test`, `GET|PUT /api/me/preferences` | AES-256-GCM encrypted per-user keys (`GROQ`, `ASSEMBLYAI`, `GEMINI`, `OPENROUTER`) isolated to `MANUAL` mode (Invariant I2); 10s provider validation; preference persistence. |
| **Library (`/library`, `/jobs`) & Usage (`/usage`)** | `WORKING` | `apps/web/components/{LibraryPanel,UsagePanel}.tsx`, `GET|DELETE /api/jobs/[id]`, `GET /api/storage`, `POST /api/storage/cleanup` | Job filtering, signed artifact downloads (`download-url` -> `download`), retention countdown (`Deletes in …`), delete, and manual storage cleanup. |
| **Plans, Checkout & Wallet (`/plans`, `/wallet`)** | `PARTIAL` | `apps/web/components/{PlansCheckout,WalletPanel}.tsx`, `apps/web/lib/payments.ts`, `apps/web/app/api/{plans,orders,wallet,ledger,webhooks/stripe}/route.ts` | Plan display (MMK/THB/USD), order creation, slip upload (`JPG/PNG/PDF <= 5 MB`), atomic top-up ledger, Stripe Checkout/Webhook HMAC replay guard work. **Caveat:** `KPAY/WAVEPAY/THAIQR` QR image is a stylized non-scannable SVG card unless admin sets a `data:` QR URI. |
| **Admin Panel (`/admin`) — Overview, Users, Orders, Plans, Payments, System, Funnel, Audit** | `PARTIAL` | `apps/web/components/AdminPanel.tsx`, `apps/web/app/api/admin/**` | User ban/beta/role/credits/ledger, order approve/reject, plan & payment-method editing, disk sweep, I1 ledger audit, circuit breakers, funnel, audit log, and `Test-as-User` impersonation work. **Caveats:** `dashboard.queue.workers` hardcoded `0`; `PUT /api/admin/pricing` saves `creditsPerMinute` which `POST /api/jobs` ignores. |
| **Admin Panel — Jobs Status Filter** | `BROKEN` | `apps/web/components/AdminPanel.tsx:701`, `GET /api/admin/jobs` | Dropdown sends `"UPLOADING"` and `"AWAITING_RENDER"`, which do not exist in Prisma `JobStatus` (`AWAITING_VIDEO`, `AWAITING_BROWSER_RENDER`), throwing a `500` Prisma validation error when selected. |
| **Retry After Job Cancel** | `BROKEN` | `apps/web/app/api/jobs/[id]/cancel/route.ts:95`, `apps/web/app/api/jobs/[id]/retry/route.ts` | Cancelling deletes `jobs/<id>/` on disk without clearing `job.sourcePath`, so clicking Retry charges `HOLD` credits and immediately fails at `probe` (`SOURCE_UNSUPPORTED`) before refunding. |
| **Worker Queue & Cron Sweeps** | `WORKING` | `apps/worker/src/{index,queue}.ts`, `apps/web/lib/queue.ts`, `packages/pipeline/src/ops.ts` | BullMQ worker (`alice-jobs`) + 15m retention sweep cron + 60m I1 ledger audit cron when `REDIS_URL` is set; web automatically runs pipeline inline via `setImmediate` when `REDIS_URL` is empty. |
| **Security Headers, CSP & Rate Limiter** | `WORKING` | `apps/web/middleware.ts`, `apps/web/lib/{security-headers,rate-limit}.ts` | Per-request CSP nonce, HSTS, `COOP: same-origin`, `COEP: credentialless`, `nosniff`, sliding-window rate limits (Upstash REST + in-memory fallback). |

---

## 3. Project & Folder Structure

```text
/home/user/alice-recap
├── apps/
│   ├── web/                          # Next.js 15 App Router frontend + 68 API route handlers
│   │   ├── app/
│   │   │   ├── api/                  # REST endpoints (auth, jobs, manual, keys, orders, webhooks, admin, health)
│   │   │   ├── {account,admin,jobs,library,login,manual,plans,register,settings,studio,usage,wallet}/page.tsx
│   │   │   ├── globals.css           # Tailwind v4 dark theme + studio utility classes
│   │   │   ├── layout.tsx            # Root layout, Navbar, footer, locale cookie read
│   │   │   └── page.tsx              # Public landing page
│   │   ├── components/               # Client UI panels (StudioWizard, LookEditor, ManualWorkspace, AdminPanel, etc.)
│   │   ├── lib/
│   │   │   ├── render/               # 3-path ladder (browser-hw, browser-wasm, ladder, mp4-muxer-lite)
│   │   │   └── {audio-extract,auth,client-api,csrf,download-token,env,http,i18n,jobs,keys,payments,queue,rate-limit,security-headers,session,storage,upload}.ts
│   │   ├── public/                   # Only .gitkeep (missing vendor ffmpeg.wasm assets)
│   │   ├── tests/                    # security-headers.test.ts (11 tests)
│   │   ├── middleware.ts             # Rate limiter, CSP nonce, locale & CSRF cookie bootstrap
│   │   └── next.config.mjs           # COOP/COEP headers, monorepo Prisma output tracing, env loader
│   └── worker/                       # Standalone BullMQ worker + retention & ledger audit crons
│       └── src/{index,queue}.ts
├── packages/
│   ├── core/                         # Zero-I/O domain logic, Zod schemas, catalogs, i18n JSON (en/my/th)
│   │   ├── i18n/{en,my,th}.json
│   │   ├── src/{credit,crypto,errors,i18n,index,look,manual,ops,passwords,payments,pipeline,render,upload}.ts
│   │   └── tests/                    # 12 unit test files
│   ├── db/                           # Prisma Client singleton & database schema/seed
│   │   ├── prisma/schema.prisma      # 10 models, 7 enums (no migrations/ directory)
│   │   └── src/{client,index,seed}.ts
│   ├── ai/                           # Multi-provider AI adapters, circuit breaker & 30d translation/TTS cache
│   │   ├── src/stt/{groq,assemblyai,openai,gemini}.ts
│   │   ├── src/translate/{gemini,groq,openai,deepseek,openrouter,common}.ts
│   │   ├── src/tts/{edge,gemini}.ts
│   │   ├── src/recap/script.ts
│   │   ├── src/{circuit-breaker,index,mock,registry,translate-cache,types}.ts
│   │   └── tests/registry.test.ts
│   └── pipeline/                     # Stage runner, media probing, FFmpeg server render, disk ops & storage
│       └── src/{index,media,ops,render-server,runner,storage}.ts
├── scripts/                          # CLI tooling (render-start.mjs, openapi.ts, secret-scan.mjs, ledger-audit.ts, seed-admin.ts, run-with-env.mjs, check-headers.sh)
├── tests/                            # Integration, IDOR, concurrency & mock DB test harness
│   ├── helpers/mock-db.ts            # In-memory Prisma mock used by Vitest integration specs
│   ├── {api,idor,ledger,manual,ops,payments,pipeline,render,upload}/
├── artifacts/openapi.json            # Generated OpenAPI 3.1 spec (68 paths, 79 operations)
├── docs/                             # Plan docs, M0–M7 checklists, RUNBOOK.md, LOCAL-TEST-GUIDE.md, ADRs
├── Dockerfile                        # Multi-stage split web+worker image (missing edge-tts/yt-dlp/MY-TH fonts)
├── Dockerfile.render                 # Single-container Render image (ffmpeg + edge-tts + yt-dlp + MY/TH fonts)
├── render.yaml                       # Render Blueprint (uses paid starter + disk — see §1 & §6)
├── docker-compose.yml                # Local Postgres 16 + Redis 7 dev containers
├── docker-compose.prod.yml           # Full prod stack (Caddy + Web + Worker + Postgres + Redis)
├── Caddyfile                         # Reverse proxy (25 MB request body cap — note: uploads use 10 MB chunks)
├── .env.example                      # Environment template
├── .github/workflows/ci.yml          # GitHub Actions CI pipeline
└── package.json                      # Root scripts & devDependencies
```

---

## 4. Backend Plan, Architecture, Endpoints, Workflows & Env Vars

### Execution & Deployment Architecture
The codebase supports two runtime topologies via `apps/web/lib/queue.ts` and `scripts/render-start.mjs`:
1. **Inline Single-Container Mode (`REDIS_URL` unset — ideal for `$0` Free Render):**
   - `enqueuePipelineStart()` executes `setImmediate(() => runJobPipeline(jobId, { startStage }))` inside the Next.js Node.js process (`apps/web`).
   - Requires no Redis server or separate worker service; `render-start.mjs` boots only `next start`.
   - Trade-off: in-flight jobs do not survive container restarts, and background retention/ledger crons from `apps/worker` do not run automatically (use Admin System **Disk Sweep** manually or an external free cron ping).
2. **Distributed Queue Mode (`REDIS_URL` set):**
   - `enqueuePipelineStart()` dynamically imports `bullmq` from `apps/worker` and enqueues `pipeline` jobs onto Redis queue `alice-jobs`.
   - `apps/worker/src/index.ts` processes `pipeline` jobs (concurrency via `WORKER_CONCURRENCY`, default `2`), plus repeatable crons: `retention` (every `15m`) and `ledger_audit` (every `60m`).
   - In `Dockerfile.render`, `scripts/render-start.mjs` spawns both `next start` and `apps/worker` in the same container sharing `/data/storage`. In `docker-compose.prod.yml`, `web` and `worker` share Docker volume `storage_data`.

### Database Schema (`packages/db/prisma/schema.prisma`)
- **Models (10):** `User`, `Session`, `Plan`, `Job`, `JobEvent`, `Order`, `LedgerEntry`, `UserKey`, `Setting`, `FunnelEvent`.
- **Enums (7):** `Role` (`USER`, `ADMIN`), `JobMode` (`AI`, `PRO`, `SUBTITLE`, `MANUAL`), `JobStatus` (`QUEUED`, `AWAITING_VIDEO`, `RUNNING`, `AWAITING_TRANSLATION`, `AWAITING_REVIEW`, `AWAITING_BROWSER_RENDER`, `DONE`, `FAILED`, `CANCELLED`, `EXPIRED`), `SourceKind` (`VIDEO`, `AUDIO`, `LINK`), `PayMethod` (`KPAY`, `WAVEPAY`, `THAIQR`, `STRIPE`), `OrderStatus` (`PENDING`, `PROOF_UPLOADED`, `APPROVED`, `REJECTED`, `EXPIRED`), `LedgerType` (`TOPUP`, `HOLD`, `COMMIT`, `REFUND`, `ADMIN_ADJUST`).
- **Ledger Invariant (I1):** For every user, `User.credits === SUM(LedgerEntry.amount)` enforced via atomic PostgreSQL transactions and unique `LedgerEntry.idempotencyKey` (`hold:<jobId>`, `settle:<jobId>`, `topup:<orderId>`, `adj:<uuid>`).

### Complete API Endpoint Inventory (68 Routes / 79 Operations)

| Domain | Endpoints & Methods | Auth / Guards |
|---|---|---|
| **Health & Funnel** | `GET /api/health` · `POST /api/funnel` | Public (`no-store`) |
| **Auth** | `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` · `POST /api/auth/password/change` · `GET /api/auth/google/start` · `GET /api/auth/google/callback` | CSRF on mutations; `me` bootstraps CSRF; `google/*` uses PKCE |
| **User Prefs & BYOK** | `GET|PUT /api/me/preferences` · `GET /api/keys` · `PUT|DELETE /api/keys/[provider]` · `POST /api/keys/[provider]/test` | `requireAuth` + CSRF on write; keys AES-256-GCM encrypted |
| **Catalogs & Voice** | `GET /api/fonts` · `GET /api/voices` · `POST /api/voices/preview` | Catalogs public; `preview` requires auth + CSRF |
| **Jobs & Upload** | `GET|POST /api/jobs` · `GET|DELETE /api/jobs/[id]` · `GET|PUT /api/jobs/[id]/source` · `POST /api/jobs/[id]/source/complete` · `POST /api/jobs/[id]/process` · `GET /api/jobs/[id]/events` · `POST /api/jobs/[id]/cancel` · `POST /api/jobs/[id]/retry` | `requireAuth`, owner IDOR check, maintenance guard, atomic credit `HOLD`/`REFUND` |
| **Browser Render & Downloads** | `GET /api/jobs/[id]/source-url` · `GET /api/jobs/[id]/source-media` · `POST|PUT /api/jobs/[id]/browser-render/upload` · `POST /api/jobs/[id]/browser-render/complete` · `POST /api/jobs/[id]/render/fallback` · `POST /api/jobs/[id]/rerender` · `GET /api/jobs/[id]/download-url` · `GET /api/jobs/[id]/download` | `requireAuth` + short-TTL HMAC `token` bound to `(jobId, userId, kind)` |
| **Manual Mode** | `GET /api/manual/quote` · `GET /api/manual/usage` · `POST /api/manual/translate-with-key` · `POST /api/jobs/[id]/manual/translate-with-key` · `POST /api/jobs/[id]/manual/translation` | `requireAuth` + CSRF; strict BYOK isolation (`mode === "MANUAL"`) |
| **Storage** | `GET /api/storage` · `POST /api/storage/cleanup` | `requireAuth` |
| **Plans, Wallet & Orders** | `GET /api/plans` · `GET /api/payment-config` · `GET /api/wallet` · `GET /api/ledger` · `GET|POST /api/orders` · `GET|POST /api/orders/[id]/proof` · `POST /api/orders/[id]/stripe-session` · `POST /api/orders/[id]/card-mock` · `POST /api/webhooks/stripe` | Auth + owner checks; `proof` allows `ADMIN`; `webhooks/stripe` verifies `Stripe-Signature` HMAC; `card-mock` blocked in `production` |
| **Admin & Ops (17 routes)** | `GET /api/admin/dashboard` · `GET /api/admin/system` · `POST /api/admin/system/disk-sweep` · `POST /api/admin/system/test-as-user` · `POST /api/admin/system/restore-admin` · `POST /api/admin/maintenance` · `GET /api/admin/users` · `PATCH /api/admin/users/[id]` · `POST /api/admin/users/[id]/credits` · `GET /api/admin/users/[id]/ledger` · `GET /api/admin/jobs` · `POST /api/admin/jobs/[id]/{cancel,retry}` · `GET /api/admin/orders` · `POST /api/admin/orders/[id]/resolve` · `GET|PUT /api/admin/plans` · `GET|PUT /api/admin/pricing` · `GET|PUT /api/admin/payment-config/[method]` · `GET /api/admin/funnel` · `GET /api/admin/audit` | `requireAdmin` (`role === "ADMIN"` + not banned) + CSRF; `restore-admin` uses signed HMAC `alice_admin_restore` cookie |

### Core End-to-End Workflows
1. **Job Creation & Pipeline (`packages/pipeline/src/runner.ts`):**
   - `POST /api/jobs` validates plan limits, daily free quota (`free` plan -> `MANUAL` only, max `3/day`), concurrent jobs (`<= 2`), and atomically debits `HOLD` credits (if not `MANUAL`).
   - Upload streams 10 MB slices to `STORAGE_ROOT/jobs/<id>/source.bin`; `complete` sets `QUEUED` and triggers `enqueuePipelineStart(id, "probe")`.
   - Stages:
     1. `probe`: Magic bytes + `ffprobe` (or `yt-dlp` for `LINK`), verifies audio stream & length.
     2. `extract`: `ffmpeg` -> 16 kHz mono `audio.wav` (copied directly if `AUDIO`).
     3. `transcribe`: `AI_MOCK=false` tries managed chain **`Groq -> AssemblyAI -> OpenAI -> Gemini`** (or user BYOK chain `Groq -> AssemblyAI -> Gemini` in `MANUAL` mode, halting on `AWAITING_TRANSLATION` + draft `.srt`).
     4. `translate`: 30-day hash cache (`alice:tr:v1:...`), batched `50` segments/call with Zod + contiguous index validation + 2 retries; chain **`Gemini -> Groq -> OpenAI -> DeepSeek -> OpenRouter`** (or user BYOK `Gemini -> OpenRouter`).
     5. `recap-script` (`AI`/`PRO` only): Gemini `gemini-2.5-flash-lite` or deterministic fallback plan (`buildFallbackRecapPlan`).
     6. `tts` (`AI`/`PRO` only): 30-day cache (`alice:tts:<sha256>`), chain **`edge-tts -> Gemini TTS`** (`gemini-2.5-flash-preview-tts`), saved to `narration.wav`.
     7. `captions`: Writes `subtitles.srt`, `captions.ass`, `postkit.txt`. `SUBTITLE`/`MANUAL` settle `DONE` (`COMMIT 0` credits); `AI`/`PRO` enter `AWAITING_BROWSER_RENDER`.
     8. `render`: Client runs WebCodecs -> WASM -> `/render/fallback`. Server runs `ffmpeg` + ASS burn-in -> `output.mp4` + `thumb.jpg` and settles `DONE`.
2. **Error Handling & Credit Safety:** Any non-retryable or exhausted stage error triggers `settleJobFailure()`, transitioning to `FAILED`/`CANCELLED` and atomically issuing a `REFUND` ledger entry for `creditsHeld`.

### Required & Optional Environment Variables (Names Only)

| Category | Variable Names | Runtime Usage Notes |
|---|---|---|
| **Core & DB** | `NODE_ENV`, `APP_URL`, `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `STORAGE_ROOT` | `SESSION_SECRET` (>=16 chars, mandatory in prod); `ENCRYPTION_KEY` falls back to `SESSION_SECRET`; `STORAGE_ROOT` defaults `./.storage` (`/data/storage` in Docker). |
| **Queue & Rate Limit** | `REDIS_URL`, `WORKER_CONCURRENCY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | All optional for `$0` single-instance deploys (`REDIS_URL` empty -> inline pipeline; Upstash empty -> in-memory rate limit). |
| **AI Providers** | `AI_MOCK`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `ASSEMBLYAI_API_KEY`, `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` | **Critical:** `AI_MOCK` defaults to `true` unless explicitly `"false"` (`process.env.AI_MOCK !== "false"`). With `AI_MOCK=false`, `GEMINI_API_KEY` alone covers STT, Translate, Recap, and TTS fallback (`edge-tts` handles free primary TTS). |
| **Auth & Payments** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PAYMENTS_MOCK`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | All optional unless enabling Google login or Stripe cards. `PAYMENTS_MOCK` is blocked when `NODE_ENV=production`. |
| **Limits & Render** | `RENDER_PRESET`, `CREDITS_PER_MINUTE`, `FREE_JOBS_PER_DAY`, `CONCURRENT_JOBS_PER_USER`, `MAX_UPLOAD_MB`, `MAX_VIDEO_MINUTES`, `FREE_MAX_VIDEO_MINUTES`, `RETENTION_HOURS_FREE`, `RETENTION_HOURS_PAID` | `RENDER_PRESET` must be an x264 preset (`veryfast`, `fast`, etc.—NOT `1080p`). |
| **Seed & Deploy** | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `NEXT_STANDALONE`, `DOMAIN` | Used by `packages/db/src/seed.ts`, `apps/web/next.config.mjs`, and `Caddyfile`. |
| **Dead / Unimplemented in `.env.example`** | `API_URL`, `STORAGE_DRIVER`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`, `S3_REGION`, `STT_PROVIDER`, `TTS_PROVIDER` | Present in `.env.example`, **never read** by runtime code. |

---

## 5. Code Verification & Bug Report

### Verification Command Results (Run Directly in `/home/user/alice-recap`)

| Command | Exit Status | Exact Result |
|---|---|---|
| `pnpm -r typecheck` | `0` (PASS) | All 6 packages passed (`@alice/core`, `@alice/ai`, `@alice/db`, `@alice/pipeline`, `@alice/web`, `@alice/worker`). |
| `pnpm test` | `0` (PASS) | **25 test files, 95 tests passed** in `13.17s` (`tests/helpers/mock-db.ts` + `AI_MOCK=true` + mocked `fetchImpl`). |
| `pnpm idor` | `0` (PASS) | **2 test files, 2 tests passed** (`tests/idor/admin.spec.ts`, `tests/idor/jobs.spec.ts`). |
| `pnpm openapi` | `0` (PASS) | Generated `artifacts/openapi.json` (**68 paths, 79 operations**). |
| `pnpm secret:scan` | `0` (PASS) | `0 secrets found in build & source`. |
| `pnpm --filter @alice/web build` | `0` (PASS) | Next.js `15.5.29` production build succeeded cleanly (82 routes/pages compiled, `Middleware 35.8 kB`). |
| `DATABASE_URL=... pnpm --filter @alice/db exec prisma validate` | `0` (PASS) | `schema.prisma` valid (note: requires `DATABASE_URL` env var present even for syntax validation). |
| `pnpm -r lint` | `1` (FAIL) | Fails at `@alice/web`: `next lint` prompts interactively because no ESLint config exists; other 5 packages run placeholder `echo` scripts. |
| `pnpm e2e` | N/A | Not runnable — no `playwright.config.*`, no `e2e/` folder, and Playwright is not installed. |
| `pnpm ledger:audit` | Not Run | No local PostgreSQL service active in sandbox. |

### Concrete Bugs, Mismatches & Risks Found in Source

1. **[HIGH · BROKEN] Admin Jobs Status Filter Sends Invalid Prisma Enum Values -> 500 Crash**
   - **Location:** `apps/web/components/AdminPanel.tsx:701`, `apps/web/app/api/admin/jobs/route.ts:27`
   - **Detail:** `AdminPanel.tsx` renders `<option>` values `"UPLOADING"` and `"AWAITING_RENDER"`. Neither exists in Prisma `enum JobStatus` (`AWAITING_VIDEO`, `AWAITING_BROWSER_RENDER`, `EXPIRED`). Selecting either sends `where.status = "UPLOADING"`, throwing a Prisma validation error (`500`).

2. **[HIGH · BROKEN] Retrying a Cancelled File/Audio Job Always Fails**
   - **Location:** `apps/web/app/api/jobs/[id]/cancel/route.ts:95`, `apps/web/app/api/admin/jobs/[id]/cancel/route.ts:95`, `apps/web/app/api/jobs/[id]/retry/route.ts:32`
   - **Detail:** Both cancel endpoints delete the entire job storage folder (`await storage.removeJobDir(job.id)`), removing `source.bin`, **without** setting `sourcePath: null` in DB. Both `StudioWizard.tsx` and `AdminPanel.tsx` display a Retry button on `CANCELLED` jobs; clicking Retry passes `retry/route.ts`, debits credits (`HOLD`), and immediately fails at `probe` with `SOURCE_UNSUPPORTED` (then refunds).

3. **[HIGH · BROKEN Edge Case] Checking "Extract audio first" in `AI` / `PRO` Mode Breaks Server FFmpeg Render**
   - **Location:** `apps/web/components/StudioWizard.tsx:295`, `packages/pipeline/src/render-server.ts:95`, `packages/core/src/render.ts:241`
   - **Detail:** `StudioWizard.tsx` unchecks `preferAudio` when switching to `AI`/`PRO`, but still allows the user to re-check it on Step 1. That uploads an audio-only `.wav` (`sourceKind: "AUDIO"`), and server `renderServerVideo()` later runs `[0:v]` on `source.bin`, causing FFmpeg to fail with `RENDER_FAILED`.

4. **[HIGH · PARTIAL] Look Editor Controls & Recap Clip Cutting Not Wired into Server FFmpeg Render**
   - **Location:** `apps/web/components/LookEditor.tsx`, `packages/core/src/render.ts:154-252`, `packages/pipeline/src/runner.ts:525,650`, `packages/pipeline/src/render-server.ts`
   - **Detail:** `LookEditor.tsx` lets users configure `bgm` (`calm`/`emotional`/`suspense` + volume), `logo` (`enabled`/`text`/`corner`/`opacity`), `watermark`, `outroText`, and `randCropPx`, and stage `recap-script` computes `plan.keep[]` clip intervals. However, `segmentsToAss` and `buildServerFfmpegFilter` never render BGM, logo/watermark overlays, or `outroText`, `randCropPx` performs a centered crop rather than random offset, and `renderServerVideo` renders the whole source without trimming `plan.keep[]`.

5. **[MEDIUM · PARTIAL] Browser Render Path 1 Outputs Silent MP4s; Path 2 Missing Vendor Assets**
   - **Location:** `apps/web/lib/render/browser-hw.ts:138`, `apps/web/lib/render/browser-wasm.ts:28`, `apps/web/public/`
   - **Detail:** `renderWithBrowserWebCodecs()` ignores `input.audioUrl` and muxes video-only frames (capped at `7200` frames / `300s` @ `24fps`). `renderWithBrowserWasm()` probes `/vendor/ffmpeg/ffmpeg-core.js`, which is not in `apps/web/public/`, causing automatic fallback to Path 3 (server FFmpeg).

6. **[MEDIUM · PARTIAL] Admin Pricing Setting Ignored by Job Billing**
   - **Location:** `apps/web/app/api/admin/pricing/route.ts`, `apps/web/app/api/jobs/route.ts:77,94`, `packages/core/src/credit.ts:15`
   - **Detail:** `PUT /api/admin/pricing` saves `creditsPerMinute` and `freeJobsPerDay` in `Setting("pricing")`, yet `POST /api/jobs` and `POST /api/jobs/[id]/retry` use hardcoded `creditsForJob()` (`1` or `0.5` credits/min) and `plan.perDay ?? cfg.FREE_JOBS_PER_DAY`.

7. **[MEDIUM · CONFIG] `.env.example` Has Invalid `RENDER_PRESET=1080p` & Dead Variables**
   - **Location:** `.env.example:18-38`, `packages/pipeline/src/render-server.ts:84-87`
   - **Detail:** `RENDER_PRESET=1080p` is not a valid FFmpeg x264 preset (`render-server.ts` silently falls back to `"veryfast"`). `STORAGE_DRIVER`, `S3_*`, `STT_PROVIDER`, `TTS_PROVIDER`, and `API_URL` are dead template variables.

8. **[MEDIUM · INFRA] `Dockerfile` Missing Runtime Binaries & Fonts Present in `Dockerfile.render`**
   - **Location:** `Dockerfile`, `Dockerfile.render`
   - **Detail:** `Dockerfile` (`docker-compose.prod.yml`) does not install `python3`, `edge-tts`, `yt-dlp`, `fonts-noto-core`, `fonts-sil-padauk`, or `fonts-thai-tlwg`, whereas `Dockerfile.render` includes all of them.

9. **[LOW] Minor Validation & Diagnostic Quirks**
   - `apps/web/app/api/jobs/[id]/manual/translate-with-key/route.ts:33`: direct `JSON.parse(raw)` returns `500` on malformed JSON instead of `400 VALIDATION_FAILED`.
   - `apps/web/app/api/admin/dashboard/route.ts:39`: hardcodes `queue.workers: 0`.
   - `packages/ai/src/tts/edge.ts` writes MP3 bytes to `jobs/<id>/narration.wav` (FFmpeg handles it, but `/api/jobs/[id]/source-media` sets `Content-Type: audio/wav`).
   - `apps/web/components/StudioWizard.tsx:176`: `[lang, voiceId]` dependency array triggers an extra `/api/voices` request on voice change.
   - `packages/core/src/payments.ts:95`: `buildPaymentQrSvgDataUrl` produces a non-scannable SVG card rather than a standard PromptPay/MMQR matrix.

---

## 6. Prioritized Actionable Next Steps (P0 / P1 / P2)

### P0 — Must Fix Before Production / `$0` Free Deployment
1. **`$0` Free-Tier Hosting Setup (Without Paid Render Plans):**
   - **Database (`$0`):** Create a free PostgreSQL database (e.g., Neon `0.5 GB` free tier) -> set `DATABASE_URL` with `?sslmode=require`.
   - **Web Service (`$0`):** In Render Dashboard -> New Web Service -> connect repo -> leave **Root Directory blank**, Runtime **Docker**, **Dockerfile Path = `./Dockerfile.render`**, Plan **Free ($0/month)** -> set `AI_MOCK=false`, `PAYMENTS_MOCK=false`, `NODE_ENV=production`, `APP_URL=https://<your-app>.onrender.com`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `GEMINI_API_KEY` (Google AI Studio `$0` free tier), and optionally leave `REDIS_URL` empty (inline pipeline) or connect free Upstash Redis (`UPSTASH_REDIS_REST_URL` / `TOKEN`).
   - **First-Time DB Setup:** Run `DATABASE_URL="..." pnpm db:push && DATABASE_URL="..." SEED_ADMIN_PASSWORD="<strong-password>" pnpm db:seed` from local/CI once against Neon Postgres before login/testing.
   - **Important `$0` Storage Caveat:** Render Free instances have ephemeral disks (files in `/data/storage` are wiped on redeploy or spin-down). Keep `RETENTION_HOURS_FREE` low and advise users to download outputs promptly, or add an S3/R2 driver (P2) using Cloudflare R2's `10 GB/month` free tier.
2. **Fix `AdminPanel.tsx` Job Status Filter (`500` crash):** Replace `"UPLOADING"` and `"AWAITING_RENDER"` in `apps/web/components/AdminPanel.tsx` with `"AWAITING_VIDEO"`, `"AWAITING_BROWSER_RENDER"`, and `"EXPIRED"`.
3. **Fix Cancel + Retry Consistency:** Either set `sourcePath: null` in `POST /api/jobs/[id]/cancel` and `POST /api/admin/jobs/[id]/cancel` (and ensure `retry/route.ts` rejects missing `sourcePath` cleanly with `UPLOAD_INCOMPLETE`), or defer deleting `source.bin` until the retention sweep runs.
4. **Guard `AUDIO` Upload in `AI`/`PRO` Modes:** Force `sourceKind !== "AUDIO"` (or generate a static cover/waveform video frame in `renderServerVideo` when `sourceKind === "AUDIO"`) so users checking `"Extract audio first"` in `AI`/`PRO` mode cannot trigger an FFmpeg `[0:v]` failure.

### P1 — High-Priority Engineering Fixes
1. **Honour `Setting("pricing")` in Billing:** Pass `pricing.creditsPerMinute` and `pricing.freeJobsPerDay` into `POST /api/jobs` and `POST /api/jobs/[id]/retry` so admin pricing edits take real effect.
2. **Align Browser Render Ladder (`browser-hw` / `browser-wasm`) with Audio:** Either implement WebCodecs AAC/Opus audio encoding (`AudioEncoder` + `mp4-muxer-lite` audio track) and vendor `ffmpeg-core.js` under `apps/web/public/vendor/ffmpeg/`, OR route `AI`/`PRO` directly to server FFmpeg until browser audio muxing is complete so users never download silent MP4s.
3. **Align `LookEditor` vs Server FFmpeg Render:** Implement FFmpeg filters for `logo` (`drawtext` / overlay), `outroText` in `segmentsToAss`, `bgm` mixing (bundled CC0 preset tracks), randomized `randCropPx` offsets, and `plan.keep[]` clip trimming/concatenation in `renderServerVideo` — or hide unimplemented controls in `LookEditor.tsx`.
4. **Sync `Dockerfile` & `.env.example`:** Add `python3`, `edge-tts`, `yt-dlp`, `fonts-noto-core`, `fonts-sil-padauk`, and `fonts-thai-tlwg` to `Dockerfile` (`docker-compose.prod.yml`); fix `RENDER_PRESET=veryfast` and remove/document dead variables in `.env.example`.
5. **Fix `pnpm -r lint` & Minor API Validation:** Add `apps/web/.eslintrc.json` (extending `next/core-web-vitals`) and wrap `manual/translate-with-key/route.ts` body parsing with `parseJson` / safe JSON try-catch.

### P2 — Persistence, Compliance & Test Hardening
1. **Add Free Cloudflare R2 (`S3`) Storage Adapter:** Implement `STORAGE_DRIVER=s3` in `packages/pipeline/src/storage.ts` using the already-listed `S3_*` env vars so uploads/outputs survive container restarts on Render `$0` Free tier.
2. **Generate Prisma Migration Baseline & Real DB CI Tests:** Run `pnpm db:migrate:init` and add an integration test suite verifying real PostgreSQL + Redis + FFmpeg (`AI_MOCK=true` and optional live smoke).
3. **Add Playwright E2E Suite:** Install `@playwright/test`, add `playwright.config.ts`, and automate the 5-step studio, BYOK manual flow, payment slip upload, and admin tabs.
4. **Scannable Payment QR & Real Worker Count:** Replace the decorative SVG card in `buildPaymentQrSvgDataUrl()` with a real EMVCo/PromptPay/MMQR generator, and query BullMQ `queue.getWorkers()` in `/api/admin/dashboard`.

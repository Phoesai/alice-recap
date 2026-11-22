# ALICE RECAP — v1 Project Plan (English · Zero-Cost Build Path)

> **Document type** — an execution-ready specification. An AI agent or a developer team should be able to read this file and finish ALICE Recap v1 without asking for anything else.
> **Baseline** — derived from `projects/MASTER-COMPARISON.md` (**v2 Blueprint** + the **MVP → v1 seven-step** plan).
> **Builder profile** — solo builder using **free tools and free plans only**. Every paid dependency has a free substitute (see §3, §24) and an explicit upgrade trigger.
> **Version** — 1.0 (EN) · 2026-11-16 · Read time ~45 min · Build time ≈ 26–35 days solo

---

## 0. How to read this document

### 0.1 Reading order (mandatory)
```
§1 Product      → what you are building
§2 Non-negotiables (N1–N12) → rules that must never break
§3–5 Stack / Architecture / Repo → how to build it (free-tool choices here)
§6–16 Contracts → data · API · upload · pipeline · render · AI · credit · payment · admin · security · i18n
§17 Milestones  → ★ the actual work plan (START HERE when coding)
§18 QA · §19 Deploy · §20 Risk · §21 Agent Protocol · §22 Acceptance · §24 Cost
```

### 0.2 Authority order (when two statements conflict)
```
1. §22 Acceptance Checklist
2. §2 Non-negotiables
3. §6–16 Contracts
4. §17 Milestones
5. Everything else (advisory)
```

### 0.3 Out of scope of this document
Visual design (you decide, but §16 i18n/state requirements are binding), legal/copyright advice, marketing.

---

## 1. Product Definition

### 1.1 What ALICE Recap is
A web app that turns a video into a **recap video + subtitles** in **Burmese, Thai and English**.
Upload a file (or paste a link) → AI transcribes → translates → produces a narrated/edited recap or a subtitle track.

### 1.2 Four modes (all required in v1)
| Mode | What it does | Cost |
|---|---|---|
| **AI Recap** | Cut the source, add captions + AI narration → one recap video | credits |
| **Pro Recap** | AI Recap + your own script/opinion, BGM, logo, richer controls | credits |
| **Subtitle** | Subtitles only (no cutting) | credits × 0.5 |
| **Manual (BYOK)** | User supplies their own STT/LLM key + renders in the browser | **free** (the only path for free accounts) |

### 1.3 In scope / out of scope for v1
| ✅ In v1 | ❌ Not in v1 (backlog) |
|---|---|
| 4 modes · 3 UI languages · 6 output languages | Voice cloning |
| Resumable upload · audio-only extract | CapCut-style multi-track editor |
| 3 render paths (WebCodecs / wasm / server) | Telegram Mini App |
| Credit ledger (hold/commit/refund) | Native mobile apps |
| KPay · WavePay · Thai QR (+ Stripe, off by default) | Auto-posting to TikTok/YouTube |
| Admin: users · jobs · orders · ops · funnel | Team/agency seats |
| BYOK manual mode | AI thumbnail generation (v1: plain thumbnail) |

### 1.4 v1 success metrics
| Metric | Target |
|---|---|
| 10-minute video completes end-to-end | ≥ 95% |
| Upload survives interruption (incl. page refresh) | 100% |
| Credit discrepancies | **0** (`sum(ledger) == balance`, audited daily) |
| Authorization violations | **0** (IDOR suite green) |
| p95 read API latency | < 300 ms |
| Server cost per 10-minute video | < $0.05 (free tier: $0) |

### 1.5 Three user personas
| Persona | Need | Must be delighted by |
|---|---|---|
| **Recap creator (primary)** | 1–3 videos/day, on a phone | Upload/render from phone, cheap, accurate Burmese |
| **Channel owner** | 10+/week, on desktop | Fewer repeat steps, Post Kit, recut without redoing |
| **Free trier** | Has not paid yet | Can finish a whole video in manual mode |

---

## 2. Non-negotiables (N1–N12)

| # | Rule | If broken |
|---|---|---|
| N1 | **Authorization is derived from the session only.** Never accept `userId`, `user_id`, `requester_id` from body/query. | IDOR — unrecoverable |
| N2 | Session token lives in an **httpOnly + Secure + SameSite=Lax cookie**. Never in `localStorage` or a URL. | XSS → account theft |
| N3 | **All credit changes go through the server-side ledger.** Never trust client-reported amounts. | Revenue loss |
| N4 | Credits are **hold → commit / refund**. Failed/cancelled jobs **must auto-refund**. | User complaints |
| N5 | **Resumable upload is mandatory.** No single 500 MB POST. | Fails on mobile networks |
| N6 | Rendering has an **automatic fallback ladder** (WebCodecs → wasm → server). | Product doesn't deliver |
| N7 | Every AI provider sits behind an **adapter interface**. No provider SDK calls in route code. | Cannot switch providers |
| N8 | Never deploy without **CSP + HSTS + nosniff + frame-ancestors**. | XSS / clickjacking |
| N9 | **Idempotency** for job create, payment resolve, credit adjust. | Double charges |
| N10 | **Error contract** `{ error, code, details? }`; the frontend translates by `code`. | Users can't understand errors |
| N11 | **i18n mandatory** — my/en/th. No hard-coded UI strings. | Loses the Thai market |
| N12 | **Definition of Done (§17) must pass** before a task counts as finished. | Quality collapse |

---

## 3. Stack & Environment (free-first)

### 3.1 Technology (versions fixed — do not change unilaterally)
| Layer | Choice | Free-tier note |
|---|---|---|
| Frontend | **Next.js 15 (App Router) + TypeScript 5 + Tailwind CSS 4** | free |
| Data/state | **TanStack Query v5** + Zustand (editor state) | free |
| i18n | **next-intl** (cookie-based locale) — `my` default, `en`, `th` | free |
| API | **Next.js Route Handlers** (`app/api/**`) | free |
| Worker | **Node 22 process + BullMQ** (`apps/worker`) | free |
| Queue/broker | **Redis 7** — self-hosted in Docker on the free VM | $0 (no quota) |
| Database | **PostgreSQL 16 + Prisma 6** — Supabase Free or self-hosted in Docker | $0 (500 MB free tier) |
| Storage | **Local disk on the VM** (default) · **Cloudflare R2** adapter optional | $0 (R2: 10 GB free, zero egress) |
| Render (browser) | **WebCodecs + mp4-muxer** · fallback **ffmpeg.wasm** (single-thread core) | free |
| Render (server) | **FFmpeg 7** (`libx264`, `aac`) on the free VM | $0 |
| STT | **Groq Whisper Large v3 Turbo** (free tier) → AssemblyAI (optional/BYOK) | free tier: 20 RPM · 2,000 req/day · 28,800 audio-sec/day · 25 MB/file |
| Translate | **Gemini Flash-Lite** (free tier) → Groq LLM fallback → BYOK | free tier: ~500 req/day (Flash ~20/day — check AI Studio) |
| TTS | **Edge TTS** (no key, no cost) → Gemini TTS (optional) | **$0 always** |
| Payments | **KPay / WavePay / Thai QR + admin approval** (Stripe off by default) | $0 |
| Auth | **Email+password (Argon2id)** + **Google OAuth 2.0 (PKCE)** | free |
| Hosting | **Oracle Cloud Always Free ARM VM (up to 4 OCPU / 24 GB)** running Docker: web + worker + Redis (+ Postgres optional) behind **Caddy + Cloudflare Tunnel** | **$0 forever** |
| Preview/deploy help | Vercel Hobby (preview only) — ⚠️ Hobby is **non-commercial**; not for production | $0 |
| Email (optional) | Brevo free tier (~300/day) for password reset | $0 |
| Monitoring (optional) | Sentry free, UptimeRobot free, Grafana Cloud free | $0 |
| CI | **GitHub Actions** free minutes | $0 |
| Tests | **Vitest** (unit) · **Playwright** (e2e) · **supertest** (API) | $0 |

> **Why Oracle Always Free instead of Vercel:** server FFmpeg rendering needs a long-lived CPU process, and BullMQ needs a persistent Redis. Serverless timeouts and non-commercial Hobby terms both break the model. One always-free ARM VM removes every hosting bill.

### 3.2 Environment variables (`.env.example` — copy exactly)
```bash
# --- core ---
NODE_ENV=development
APP_URL=http://localhost:3000
API_URL=http://localhost:3000
DATABASE_URL=postgresql://alice:alice@localhost:5432/alice
REDIS_URL=redis://localhost:6379
SESSION_SECRET=change-me-32chars-min
ENCRYPTION_KEY=change-me-32-bytes-base64      # BYOK key encryption
# --- auth ---
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
# --- storage ---
STORAGE_DRIVER=local            # local | s3
S3_ENDPOINT=
S3_BUCKET=
S3_KEY=
S3_SECRET=
S3_REGION=auto
# --- ai (free-first order) ---
STT_PROVIDER=groq               # groq | assemblyai | mock
GROQ_API_KEY=                   # free tier: Whisper + LLM fallback
ASSEMBLYAI_API_KEY=             # optional / BYOK fallback
GEMINI_API_KEY=                 # free tier translate
OPENROUTER_API_KEY=             # optional fallback
TTS_PROVIDER=edge              # edge | gemini
AI_MOCK=false                   # true → deterministic mock adapters (no keys needed)
# --- render / pipeline ---
RENDER_PRESET=1080p            # 720p | 1080p
WORKER_CONCURRENCY=2
MAX_UPLOAD_MB=1024
MAX_VIDEO_MINUTES=15
FREE_MAX_VIDEO_MINUTES=10
# --- credit ---
CREDITS_PER_MINUTE=1
FREE_JOBS_PER_DAY=3
CONCURRENT_JOBS_PER_USER=2
# --- payments ---
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
PAYMENTS_MOCK=false
# --- retention ---
RETENTION_HOURS_FREE=12
RETENTION_HOURS_PAID=168
```

### 3.3 Local dev (must run with one command set)
```bash
pnpm install
docker compose up -d          # postgres + redis
pnpm db:migrate && pnpm db:seed
pnpm dev                      # next dev + worker
pnpm test                     # vitest
pnpm e2e                      # playwright
```

### 3.4 Running with **no API keys at all** (day-1 requirement)
`AI_MOCK=true` makes `packages/ai/*/mock.ts` return deterministic segments/audio. Everything except real transcript quality works — so the whole product can be built and tested **before** any account is created. Flip to real providers later by setting keys only.

---

## 4. Architecture (v2 Blueprint)

```
┌──────────────────────── Frontend — Next.js 15 (client-heavy) ─────────────────────┐
│ Studio wizard : Source → Mode → Voice/Lang → Look → Export                        │
│ Upload        : 10 MB resumable chunks · localStorage resume key · audio extract   │
│ Render        : WebCodecs(HW) → ffmpeg.wasm → server                              │
│ Library/History · Plans · Wallet · Settings · Manual(BYOK) · Admin (role-gated)   │
│ i18n MM/EN/TH · PWA · in-app browser detection                                    │
└───────────────────────────────┬───────────────────────────────────────────────────┘
                                │ HTTPS · httpOnly cookie · CSRF token · JSON
┌───────────────────────────────▼───────────────────────────────────────────────────┐
│ API (Next route handlers)                                                          │
│ · session → user (N1) · Zod validation · error envelope (N10) · rate limit         │
│ · jobs · wallet · orders · admin · upload · download · SSE                         │
└──────┬──────────────────────────────────────────┬─────────────────────────────────┘
       │ enqueue                                   │ presigned upload / local writes
┌──────▼──────────────────────┐        ┌───────────▼──────────────────────────────┐
│ Worker (BullMQ, Node)        │        │ Storage (local disk / R2 adapter)        │
│ stages: probe → extract →    │        │ sources/ outputs/ work/ proofs/ logos/   │
│ transcribe → translate →     │        │ thumbs/ postkit/                         │
│ recap-script → tts →         │        └──────────────────────────────────────────┘
│ captions → render            │
│ FFmpeg · retries · breaker   │
└──────┬───────────────────────┘
       │ adapters (N7)
┌──────▼────────────────────────────────────────────────────────────────────────────┐
│ AI adapters:  Stt(Groq|AssemblyAI|BYOK) · Translate(Gemini|Groq|BYOK)              │
│               Tts(Edge|Gemini)                                                     │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Canonical data flow
```
1. POST /api/jobs                → job(QUEUED), credit HOLD
2. PUT  /api/jobs/{id}/source    → 10 MB chunks × N (resumable)
3. POST /api/jobs/{id}/source/complete → verify received == size
4. Worker: probe → extract → transcribe → translate
   →  [MANUAL] status=AWAITING_TRANSLATION (client uploads its own translation)
5. Worker: recap-script → tts → captions → render (server)
   or       status=AWAITING_BROWSER_RENDER
6. Client render (WebCodecs/wasm) → POST /api/jobs/{id}/browser-render/complete {sha256,seconds}
   (server cannot verify → fall back to server render)
7. Worker/API: credit COMMIT · persist artifacts · set expiresAt
8. GET /api/jobs/{id}/download-url → 30-minute signed URL (or local blob)
```

---

## 5. Repository Layout

```
alice-recap/
├─ apps/
│  ├─ web/                       # Next.js 15
│  │  ├─ app/
│  │  │  ├─ (marketing)/page.tsx
│  │  │  ├─ (app)/studio/page.tsx
│  │  │  ├─ (app)/jobs/page.tsx
│  │  │  ├─ (app)/library/page.tsx
│  │  │  ├─ (app)/plans/page.tsx
│  │  │  ├─ (app)/wallet/page.tsx
│  │  │  ├─ (app)/settings/page.tsx        # BYOK keys, preferences
│  │  │  ├─ (app)/usage/page.tsx
│  │  │  ├─ (app)/manual/page.tsx
│  │  │  ├─ (admin)/admin/{dashboard,users,jobs,orders,plans,pricing,system,funnel}/page.tsx
│  │  │  ├─ api/…                          # route handlers (§7)
│  │  │  └─ layout.tsx · globals.css
│  │  ├─ components/  ui/ · studio/ · editor/ · admin/
│  │  ├─ lib/  api-client.ts · upload.ts · render-browser.ts · render-wasm.ts · cost.ts
│  │  └─ i18n/  my.json · en.json · th.json
│  └─ worker/
│     ├─ src/index.ts · queue.ts
│     ├─ src/stages/{probe,extract,transcribe,translate,recap,tts,captions,render}.ts
│     └─ src/pipeline.ts · breaker.ts · retention.ts
├─ packages/
│  ├─ ai/                       # ★ adapter layer (N7)
│  │  ├─ stt/{index.ts,groq.ts,assemblyai.ts,user-key.ts,mock.ts}
│  │  ├─ translate/{index.ts,gemini.ts,groq.ts,user-key.ts,mock.ts}
│  │  ├─ tts/{index.ts,edge.ts,gemini.ts,mock.ts}
│  │  └─ types.ts
│  ├─ db/                       # prisma schema + client + seed
│  ├─ core/                     # types, error codes, zod schemas, i18n keys, credit math
│  └─ storage/                  # local + s3 adapters
├─ docker-compose.yml · Dockerfile · Caddyfile · pnpm-workspace.yaml
├─ scripts/{openapi.ts,retention-cron.ts,ledger-audit.ts,seed-admin.ts}
└─ tests/{api,e2e,idor,upload,ledger,render}/
```

**Rule** — `apps/web/app/api/**` must not contain DB queries; call service functions from `packages/core` / `packages/db` (keeps tests fast and portable).

---

## 6. Data Model (Prisma — use exactly this)

```prisma
generator client { provider = "prisma-client-js" }
datasource db { provider = "postgresql"; url = env("DATABASE_URL") }

enum Role       { USER ADMIN }
enum JobMode    { AI PRO SUBTITLE MANUAL }
enum JobStatus  { QUEUED AWAITING_VIDEO RUNNING AWAITING_TRANSLATION AWAITING_REVIEW
                  AWAITING_BROWSER_RENDER DONE FAILED CANCELLED EXPIRED }
enum LedgerType { HOLD COMMIT REFUND TOPUP ADMIN_ADJUST BETA_GRANT }
enum OrderStatus{ PENDING PROOF_UPLOADED APPROVED REJECTED EXPIRED }
enum PayMethod  { KPAY WAVEPAY THAIQR STRIPE }
enum KeyProvider{ GROQ ASSEMBLYAI GEMINI OPENROUTER }

model User {
  id            String   @id @default(cuid())
  email         String   @unique
  emailVerified DateTime?
  passwordHash  String?
  name          String?
  avatarUrl     String?
  role          Role     @default(USER)
  planId        String   @default("free")
  planSince     DateTime?
  credits       Int      @default(0)        // ★ must equal sum(ledger)
  banned        Boolean  @default(false)
  beta          Boolean  @default(false)
  locale        String   @default("my")
  prefs         Json     @default("{}")
  deviceId      String?
  deviceFp      String?
  signupIp      String?
  dailyJobsDate DateTime?
  dailyJobsCount Int     @default(0)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  sessions Session[]
  jobs     Job[]
  ledger   LedgerEntry[]
  orders   Order[]
  keys     UserKey[]

  @@index([planId]) @@index([role]) @@index([createdAt])
}

model Session {
  id        String   @id
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  ip        String?
  userAgent String?
  createdAt DateTime @default(now())
  expiresAt DateTime
  @@index([userId]) @@index([expiresAt])
}

model Plan {
  id         String  @id          // free | starter | standard | studio
  credits    Int
  priceMmk   Int
  priceThb   Int
  priceUsd   Int
  maxLenMin  Int
  priority   Boolean @default(false)
  popular    Boolean @default(false)
  manualOnly Boolean @default(false)
  perDay     Int?
  active     Boolean @default(true)
  sort       Int     @default(0)
}

model Job {
  id             String    @id @default(cuid())
  userId         String
  user           User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  mode           JobMode
  status         JobStatus @default(QUEUED)
  stage          String?
  progress       Int       @default(0)
  errorCode      String?
  errorMessage   String?

  sourceKind     String                    // FILE | AUDIO | LINK
  sourceName     String?
  sourceSize     BigInt?
  sourceReceived BigInt    @default(0)     // ★ resumable offset
  sourceSeconds  Float?
  sourcePath     String?
  sourceUrl      String?
  sourceLang     String?
  lang           String
  voiceId        String?
  fontId         String?
  look           Json      @default("{}")
  script         Json?

  creditsHeld    Int       @default(0)
  creditsCharged Int       @default(0)
  engine         String?
  renderPath     String?                   // browser-hw | browser-wasm | server

  outputPath     String?
  outputBytes    BigInt?
  srtPath        String?
  thumbPath      String?
  postKitPath    String?
  outputSeconds  Float?
  outputSha256   String?

  expiresAt      DateTime?
  createdAt      DateTime  @default(now())
  startedAt      DateTime?
  finishedAt     DateTime?

  events JobEvent[]
  ledger LedgerEntry[]

  @@index([userId, createdAt]) @@index([status]) @@index([expiresAt])
}

model JobEvent {
  id      String    @id @default(cuid())
  jobId   String
  job     Job       @relation(fields: [jobId], references: [id], onDelete: Cascade)
  stage   String?
  status  JobStatus?
  level   String    @default("info")
  message String?
  meta    Json?
  at      DateTime  @default(now())
  @@index([jobId, at])
}

model LedgerEntry {
  id             String     @id @default(cuid())
  userId         String
  user           User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  type           LedgerType
  amount         Int                        // negative for HOLD/COMMIT, positive for REFUND/TOPUP
  balanceAfter   Int
  jobId          String?
  job            Job?       @relation(fields: [jobId], references: [id])
  orderId        String?
  note           String?
  idempotencyKey String?    @unique         // ★ N9
  adminTest      Boolean    @default(false)
  createdAt      DateTime   @default(now())
  @@index([userId, createdAt]) @@index([type])
}

model Order {
  id              String      @id @default(cuid())
  userId          String
  user            User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  planId          String
  amountMmk       Int
  amountThb       Int
  currency        String
  amountMinor     Int
  method          PayMethod
  reference       String?
  senderName      String?
  senderPhone     String?
  proofPath       String?
  stripeSessionId String?     @unique
  status          OrderStatus @default(PENDING)
  resolvedBy      String?
  resolvedAt      DateTime?
  note            String?
  createdAt       DateTime    @default(now())
  @@index([userId, createdAt]) @@index([status])
}

model UserKey {
  id           String      @id @default(cuid())
  userId       String
  user         User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  provider     KeyProvider
  cipherText   String                       // AES-256-GCM (ENCRYPTION_KEY)
  last4        String
  lastTestedAt DateTime?
  createdAt    DateTime    @default(now())
  @@unique([userId, provider])
}

model Setting { key String @id · value Json · updatedAt DateTime @updatedAt }
model FunnelEvent {
  id String @id @default(cuid())
  userId String?
  anonId String?
  step String
  meta Json?
  at DateTime @default(now())
  @@index([step, at]) @@index([userId])
}
```

### 6.1 Invariants (must be enforced automatically)
| # | Invariant | Enforced by |
|---|---|---|
| I1 | `User.credits === sum(LedgerEntry.amount)` | `scripts/ledger-audit.ts` (hourly cron) |
| I2 | Exactly one HOLD per job | unique `idempotencyKey = "hold:${jobId}"` |
| I3 | Every terminal job has exactly one COMMIT **or** REFUND | unique `idempotencyKey = "settle:${jobId}"` |
| I4 | Rejected orders never add credits | order-resolve transaction guard |
| I5 | Only the transitions in §9.1 are allowed | state-machine guard in `pipeline.ts` |

---

## 7. API Contract

### 7.1 General
```
Base            : /api
Content-Type    : application/json (except upload chunks)
Auth            : Cookie alice_session=<32 hex> (httpOnly, Secure, SameSite=Lax)
CSRF            : every mutating request sends X-CSRF-Token (must match alice_csrf cookie)
Idempotency     : POSTs accept Idempotency-Key header (kept 24 h)
Pagination      : ?page=1&limit=50 (default 50, max 200)
Error envelope  : { "error": "Human readable", "code": "SOME_CODE", "details": {...} }
Success         : the resource object directly, or { items: [], total } for lists
Rate limit      : user 120 req/min · auth 10 req/min/IP · job create 6 req/min · upload chunk 60 req/min
                  → 429 RATE_LIMITED + Retry-After
```

### 7.2 Error codes (frontend translates all of these)
```
AUTH_REQUIRED  AUTH_INVALID  FORBIDDEN  NOT_FOUND  VALIDATION_FAILED  RATE_LIMITED
EMAIL_TAKEN  WEAK_PASSWORD  INVALID_CREDENTIALS  ACCOUNT_BANNED
INSUFFICIENT_CREDITS  PLAN_LIMIT_VIDEO_LENGTH  DAILY_LIMIT_REACHED  TOO_MANY_JOBS  PLAN_MANUAL_ONLY
UPLOAD_SIZE_EXCEEDED  UPLOAD_OFFSET_CONFLICT  UPLOAD_INCOMPLETE  UPLOAD_EMPTY_CHUNK
JOB_NOT_FOUND  JOB_NOT_READY  JOB_CANCELLED  JOB_EXPIRED  RERENDER_UNAVAILABLE
SOURCE_UNSUPPORTED  SOURCE_TOO_LONG  SOURCE_NO_AUDIO  LINK_UNREACHABLE  LINK_IP_BLOCKED
STT_FAILED  KEY_INVALID_GROQ  KEY_INVALID_ASSEMBLYAI  TRANSLATE_UNREACHABLE  GEMINI_KEY_NEEDED
RATE_LIMITED_PROVIDER  TTS_FAILED  RENDER_FAILED  RENDER_UNSUPPORTED_BROWSER  RENDER_OOM
PAYMENTS_DISABLED  ORDER_NOT_FOUND  ORDER_ALREADY_RESOLVED  PROOF_REQUIRED
MAINTENANCE  INTERNAL  NOT_IMPLEMENTED
```

### 7.3 Endpoints (implement exactly these)

#### Auth
| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST | `/api/auth/register` | `{email,password,name,locale?,deviceId?,deviceFp?}` | `{user}` + set cookies |
| POST | `/api/auth/login` | `{email,password,deviceId?,deviceFp?}` | `{user}` + cookies |
| POST | `/api/auth/logout` | — | `{ok:true}` |
| GET | `/api/auth/me` | — | `{user\|null, wallet, flags:{maintenance,banner}, csrf}` |
| GET | `/api/auth/google/start` | `?redirect=` | 302 → Google |
| GET | `/api/auth/google/callback` | `?code&state` | 302 → app + cookies |
| POST | `/api/auth/password/change` | `{current,next}` | `{ok}` |

#### Catalog (public, cache 60 s)
```
GET /api/plans     → { creditsPerMinute, plans:[{id,credits,price:{MMK,THB,USD},maxLenMin,priority,popular,manualOnly,perDay}],
                       payments:{kpay,wavepay,thaiqr,stripe,mock}, maintenance }
GET /api/payment-config → { kpay:{qrDataUrl,accountName,phone}, wavepay:{…}, thaiqr:{…} }
GET /api/voices    → { voices:[{id,name,gender,lang,tier,previewUrl}] }
GET /api/fonts     → { fonts:[{id,family,label,url}] }
```

#### Jobs
| Method | Path | Notes |
|---|---|---|
| POST | `/api/jobs` | `{mode,sourceKind,sourceName?,sourceSize?,sourceUrl?,lang,sourceLang?,voiceId?,fontId?,look?}` → credit HOLD → `{job, upload:{mode:'chunked',chunkSize:10485760}}` |
| PUT | `/api/jobs/{id}/source?offset=` | raw octet-stream ≤ 10 MB → `{received}`; wrong offset → 409 + `{received}` |
| GET | `/api/jobs/{id}/source` | `{received,size}` |
| POST | `/api/jobs/{id}/source/complete` | `{size,sha256?}` → `{status:'QUEUED'}` |
| POST | `/api/jobs/{id}/process` | enqueue → `{status}` |
| GET | `/api/jobs/{id}` | `{job}` |
| GET | `/api/jobs/{id}/events?after=` | `{events:[…]}` (poll every 2 s) |
| GET | `/api/jobs?status&mode&page&limit` | `{items,total}` |
| POST | `/api/jobs/{id}/retry` \| `/cancel` | retry only from FAILED/CANCELLED; cancel refunds |
| DELETE | `/api/jobs/{id}` | delete artifacts (ledger unchanged) |
| POST | `/api/jobs/{id}/browser-render/complete` | `{sha256,seconds,bytes}` → server verifies or falls back |
| GET | `/api/jobs/{id}/download-url?kind=video\|srt\|thumb\|postkit` | `{url,expiresAt}` (30 min) |
| GET | `/api/jobs/{id}/source-url` | `{url}` (15 min, for browser render) |

#### Manual / BYOK
```
GET  /api/manual/quote?seconds=      → { selfCostUsd, sttMinutes, creditsIfManaged }
GET  /api/manual/usage               → { month:{sttMinutes,translateCalls}, limits }
POST /api/jobs/{id}/manual/translation {lines:[{start,end,text}],sourceLang} → {job}
POST /api/jobs/{id}/manual/translate-with-key → {prompt, jsonSchema, input}   (user pastes into Gemini web)
```

#### Keys (BYOK)
```
GET    /api/keys              → {keys:{groq:{set,last4,lastTestedAt}, assemblyai:{…}, gemini:{…}}}
PUT    /api/keys/{provider}   {key}   → 200 (validated within 10 s, else 400)
DELETE /api/keys/{provider}   → {ok}
POST   /api/keys/{provider}/test → {ok,message}
```

#### Wallet & Orders
```
GET  /api/wallet                 → {credits,planId,planSince,maxLenMin,ledger:[…20],adminTest}
GET  /api/ledger?page            → {items,total}
POST /api/orders {planId,method,currency} → {order:{id,status,amountMinor,currency,instructions,qrDataUrl?}}
POST /api/orders/{id}/proof      multipart file + {reference,senderName,senderPhone} → {order}
POST /api/orders/{id}/stripe-session → {url}        (only if stripe enabled)
GET  /api/orders                 → {items}
POST /api/webhooks/stripe        raw body + Stripe-Signature → {ok}   (idempotent)
```

#### Preferences / storage
```
GET|PUT /api/me/preferences {locale,font,voice,quality,look} → {prefs}
GET     /api/storage        → {usedBytes,totalBytes,outputsBytes,workBytes,videos}
POST    /api/storage/cleanup → {freedBytes}
POST    /api/beta/request {note} → {ok}
```

#### Admin (403 FORBIDDEN on **every** route unless role=ADMIN)
```
GET  /api/admin/dashboard   → {kpis, queue:{running,waiting,workers}}
GET  /api/admin/users?q&page&filter | /users/{id} | /users/{id}/ledger
POST /api/admin/users/{id}/credits {amount,note}
PUT  /api/admin/users/{id}/plan | role | ban | beta
GET  /api/admin/jobs?status&q&page · POST /jobs/{id}/retry|cancel · GET /jobs/{id}/log
GET  /api/admin/orders?status · POST /api/admin/orders/{id}/resolve {action:'approve'|'reject',note}
GET|PUT /api/admin/plans · GET|PUT /api/admin/pricing
GET|PUT /api/admin/payment-config/{method}
GET  /api/admin/system · PUT /api/admin/system/maintenance {on} · PUT /api/admin/system/test-mode {on}
GET  /api/admin/funnel?days=7 · GET /api/admin/audit?page
```

### 7.4 Authorization rules (test these)
```
1. /api/jobs/*, /api/wallet, /api/orders/*, /api/keys/* → only the session user's own resources.
2. Non-owner requesting a resource by id → 404 (not 403 — never reveal existence).
3. /api/admin/* → role ADMIN and not banned.
4. Any userId in body/query must be IGNORED (N1). Using it fails a test.
```

---

## 8. Resumable Upload Protocol (exact)

### 8.1 Rules
```
CHUNK_SIZE = 10 * 1024 * 1024 (fixed; client and server must agree)
Server tracks progress in Job.sourceReceived and appends chunks to storage
offset must equal the exact number of bytes already accepted (else 409 + {received})
```

### 8.2 Server behaviour
```
PUT /api/jobs/{id}/source?offset=N
  if job.status not in (QUEUED, AWAITING_VIDEO)   -> 409 JOB_NOT_READY
  if offset !== job.sourceReceived                -> 409 UPLOAD_OFFSET_CONFLICT {received}
  if offset + body.length > MAX_UPLOAD_BYTES      -> 413 UPLOAD_SIZE_EXCEEDED
  if body.length === 0                            -> 400 UPLOAD_EMPTY_CHUNK
  storage.append(job.sourcePath, body)
  job.sourceReceived += body.length
  -> 200 { received }
POST /api/jobs/{id}/source/complete {size}
  if job.sourceReceived !== size                  -> 400 UPLOAD_INCOMPLETE {received,size}
  job.status = QUEUED; enqueue('probe')           -> 200 { status:'QUEUED' }
```

### 8.3 Client behaviour (mandatory)
```
1. resumeKey = `alice_upl:${name}:${size}:${lastModified}` → look up jobId in localStorage
2. GET /api/jobs/{id}/source → received
3. loop: slice(received, received+10MB) → PUT?offset=received
   - 409 → adopt {received} and continue
   - 5xx/timeout → backoff 800 ms × 2^n (max 8 s, 6 tries) → GET received → continue
   - other 4xx (except 408/429) → stop and surface the error
4. complete → a page refresh must resume, not restart (e2e test required)
```

### 8.4 ★ Audio-only path (preferred)
```
In the browser, pre-extract audio with ffmpeg.wasm:
  ffmpeg -i input -vn -ac 1 -ar 16000 -c:a aac -b:a 32k out.m4a
  → ~1–2 MB for 10 minutes → upload only that audio (sourceKind=AUDIO)
  → render happens in the browser using the local file; the video never reaches the server
Fallback: browser cannot do it → upload the full video with chunks (§8.3)
The UI must show which path is being used ("audio only · fast" vs "full video")
```

### 8.5 LINK mode (limited in v1)
```
Links are supported but never downloaded at job-create time.
Worker `probe` stage downloads via yt-dlp:
  - datacenter IP blocked → LINK_IP_BLOCKED (UI: "upload the file instead")
  - 10-minute timeout
Show a clear copyright notice in the UI ("only upload content you have rights to").
```

---

## 9. Pipeline Spec

### 9.1 Job state machine (allowed transitions only)
```
QUEUED ─► AWAITING_VIDEO ─► QUEUED ─► RUNNING
RUNNING ─► AWAITING_TRANSLATION ─► RUNNING      (MANUAL)
RUNNING ─► AWAITING_REVIEW ─► RUNNING           (SUBTITLE, optional human check)
RUNNING ─► AWAITING_BROWSER_RENDER ─► RUNNING|DONE
RUNNING ─► DONE | FAILED | CANCELLED
ANY (non-terminal) ─► CANCELLED
DONE ─► EXPIRED                                 (retention cron)
Everything else → 409 JOB_NOT_READY
```

### 9.2 Stages
| Stage | Work | Timeout | On failure |
|---|---|---|---|
| `probe` | ffprobe: duration, codec, audio present | 30 s | SOURCE_NO_AUDIO / SOURCE_UNSUPPORTED |
| `extract` | audio → 16 kHz mono | 120 s | INTERNAL (retry) |
| `transcribe` | STT adapter → `[{start,end,text}]` | 600 s | STT_FAILED → fallback provider |
| `translate` | translate adapter | 300 s | TRANSLATE_UNREACHABLE → fallback |
| `recap-script` | (AI/PRO) LLM decides `{keep:[{start,end}],order}` | 120 s | fallback to fixed intervals |
| `tts` | narration audio | 600 s | TTS_FAILED → fallback |
| `captions` | SRT + ASS (font/colour/look) | 30 s | INTERNAL |
| `render` | server FFmpeg **or** hand off to browser | 1800 s | RENDER_FAILED → FAILED + refund |

### 9.3 Retry & timeout
```
BullMQ attempts: probe=1, extract=2, transcribe=3, translate=3, recap-script=2, tts=3, captions=1, render=1
backoff: 5 s, 30 s, 120 s (exponential)
Job level: 3 failed attempts → FAILED + REFUND (N4)
progress weights: probe 3, extract 7, transcribe 25, translate 15, recap 5, tts 20, captions 2, render 23
```

### 9.4 Idempotency
```
enqueue: queue.add(stage, {jobId}, { jobId: `${stage}:${jobId}` })   // dedupe in Redis
settle : ledger idempotencyKey = `settle:${jobId}`                   // one COMMIT or REFUND
```

### 9.5 Cancel
```
POST /api/jobs/{id}/cancel
  if terminal → 409
  remove queued jobs, abort the running worker via AbortSignal
  → CANCELLED + REFUND; artifacts must be deleted within 30 s
```

---

## 10. Render Spec (three paths)

### 10.1 Look/settings contract (shared client ↔ server)
```json
{
  "ratio": "16:9 | 9:16 | 1:1 | 4:5 | original",
  "zoom": 1.0,
  "mirror": false,
  "randCropPx": 0,
  "speed": 1.0,
  "fontId": "noto-sans-myanmar",
  "captionStyle": { "size": 100, "color": "#FFFFFF", "strokeColor": "#000000", "strokeWidth": 3,
                    "position": "bottom", "maxLines": 2, "uppercase": false },
  "bgm": { "preset": "none | calm | emotional | suspense", "volume": 0.15 },
  "logo": { "enabled": false, "corner": "tr", "opacity": 0.8, "text": "", "imageKey": null },
  "introText": "", "outroText": "",
  "originalAudio": "keep | duck | mute",
  "quality": "720p | 1080p",
  "watermark": true
}
```
**Rule** — one Zod schema (`packages/core/look.ts`) validates both sides. No duplicate schemas.

### 10.2 Browser (WebCodecs) — preferred
```
Feature check: VideoEncoder, VideoDecoder, AudioEncoder, AudioData, VideoFrame,
               OfflineAudioContext, AudioBuffer
codec: avc1.4d0028 (H.264 main, 1080p) + mp4a.40.2 · muxer: mp4-muxer (fastStart)
Requires document visible (Page Visibility API) — hidden → pause + warn
Limits: source ≤ 10 min, device memory ≥ 2 GB if detectable
On success: POST browser-render/complete {sha256, seconds, bytes}
```

### 10.3 Browser (ffmpeg.wasm) — middle path
```
ffmpeg.wasm single-thread core (no SharedArrayBuffer → no COOP/COEP headaches)
Limit: ≤ 5 min / 720p (beyond → server)
Memory failure → RENDER_OOM → server
```

### 10.4 Server (FFmpeg) — baseline path
```
ffmpeg -i src -i tts.m4a \
  -filter_complex "[0:v]scale=…,crop=…,zoompan=…[v];[v]ass=captions.ass[vo]" \
  -map "[vo]" -map 1:a -c:v libx264 -preset $RENDER_PRESET -crf 20 \
  -c:a aac -b:a 128k -movflags +faststart out.mp4
Timeout 1800 s · 2 CPU cores · 2 GB RAM
```

### 10.5 Fallback ladder
```
browser-hw ──fail──► browser-wasm ──fail──► server
Automatic downgrade when:
  · RENDER_UNSUPPORTED_BROWSER (missing APIs/codecs)
  · RENDER_OOM
  · page hidden > 60 s
  · two consecutive browser failures
Every downgrade records JobEvent(level=warn, meta={from,to,reason}) → shown in admin/system
```

### 10.6 Output specs
```
Video : MP4 (H.264 High, AAC 128k, faststart) · 720p/1080p · ≤ 60 fps
SRT   : UTF-8, LF, ≤ 2 lines, ≤ 42 chars/line (≤ 35 for Burmese/Thai)
ASS   : embedded/URL font, outline, position
Thumb : 3:4 JPEG 1080×1440 (first frame + caption text in v1)
PostKit: .txt — 3 titles · description · 15 hashtags (MM/TH/EN)
```

---

## 11. AI Adapter Layer (N7)

### 11.1 Interfaces (use exactly these)
```ts
// packages/ai/types.ts
export type Segment = { start: number; end: number; text: string; translated?: string };

export interface SttAdapter {
  id: 'groq' | 'assemblyai' | 'user-groq' | 'user-assemblyai' | 'mock';
  transcribe(input: { audio: Buffer | Readable; languageCode?: string },
             opts?: { signal?: AbortSignal }): Promise<{ segments: Segment[]; language: string }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}

export interface TranslateAdapter {
  id: 'gemini' | 'groq' | 'user-gemini' | 'user-openrouter' | 'mock';
  translate(input: { segments: Segment[]; from: string; to: string; style?: 'recap' | 'literal' },
            opts?: { signal?: AbortSignal }): Promise<{ segments: Segment[] }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}

export interface TtsAdapter {
  id: 'edge' | 'gemini' | 'mock';
  synthesize(input: { text: string; voiceId: string; rate?: number; pitch?: number },
             opts?: { signal?: AbortSignal }): Promise<{ audio: Buffer; seconds: number }>;
}
```

### 11.2 Provider registry rules
```
1. job.mode === MANUAL → user-key adapter (missing key → GEMINI_KEY_NEEDED / KEY_INVALID_GROQ)
2. Otherwise primary → fallback:
   STT:       groq → assemblyai
   Translate: gemini → groq
   TTS:       edge → gemini
3. Both providers failing → FAILED + REFUND
4. A user's key is NEVER used for company work (verify in audit log)
5. Provider 429/quota → RATE_LIMITED_PROVIDER, wait per Retry-After, then fall back
```

### 11.3 BYOK key handling
```
· AES-256-GCM with ENCRYPTION_KEY; only last4 is returned to clients
· Logger redaction list: key, token, authorization, cookie, apiKey
· Delete = hard delete of cipherText
· Validate on PUT with healthCheck() — reject invalid keys immediately
```

### 11.4 Translate prompt contract (Burmese/Thai quality)
```
System: "You are a professional subtitle translator. Translate into {to}.
         Keep segment count and timings identical. Do not merge or split segments.
         Preserve names. Keep lines ≤ 42 characters (Burmese/Thai ≤ 35). No explanations."
Output : JSON only — { "segments": [ { "i": 0, "text": "…" } ] }
Validate: Zod parse + identical count + contiguous i → retry twice → TRANSLATE_FAILED
Batch   : 50 segments per request (keeps free-tier request counts low: 1–3 requests per job)
```

### 11.5 Recap-script prompt contract (AI/PRO)
```
Input : transcript + duration + mode + closingStyle
Output: { "keep": [{"start":12.5,"end":41.0}], "order":[0,2,1], "title":"…", "hook":"…" }
Rules : total kept duration ≤ 60% of source · each segment ≥ 2 s · no duplicates
Fallback: fixed intervals (first 40% + middle 30% + last 30%)
```

### 11.6 Free-tier guardrails (new, because provider quotas are tiny)
```
· Batch translations (50 segments/request) — never one request per line
· Cache identical (text,from,to) translations in Redis for 30 days
· Cache TTS output by sha256(text+voice) for 30 days
· On 429: exponential backoff + local-queue the job (status stays RUNNING, stage=translate)
· Never retry a rate-limited request more than 3 times per minute
```

---

## 12. Credit Ledger (N3, N4, N9)

### 12.1 Calculation
```
credits = ceil(sourceSeconds / 60) × modeMultiplier
modeMultiplier: AI=1.0 · PRO=1.0 · SUBTITLE=0.5
Minimum: 1 credit
Example: 600 s → AI = 10 credits · SUBTITLE = 5 credits
Free plan: no credits consumed, but 3 jobs/day, MANUAL only
```

### 12.2 Flow (inside a transaction)
```
1. POST /api/jobs
   tx: check credits >= cost → LedgerEntry(HOLD, -cost, key=`hold:${jobId}`)
       User.credits -= cost ; Job.creditsHeld = cost
   insufficient → 402 INSUFFICIENT_CREDITS {need, have}
2. Success (DONE)
   tx: LedgerEntry(COMMIT, 0, key=`settle:${jobId}`)  // balance unchanged; hold is finalized
       Job.creditsHeld = 0 ; Job.creditsCharged = cost
3. Failure / cancel / expiry
   tx: LedgerEntry(REFUND, +cost, key=`settle:${jobId}`) ; User.credits += cost ; Job.creditsHeld = 0
4. Admin adjust / topup
   tx: LedgerEntry(ADMIN_ADJUST|TOPUP, ±amount, balanceAfter) + AuditLog
```

### 12.3 Rules
```
· COMMIT never changes the balance again (it finalizes the hold)
· One settle idempotency key → COMMIT and REFUND cannot both exist
· NEVER update User.credits directly — only through a ledger transaction
· Hourly cron: sum(ledger) !== credits → alert the admin (I1)
· Max 2 concurrent jobs per user (CONCURRENT_JOBS_PER_USER) → else TOO_MANY_JOBS
```

---

## 13. Payments (N9)

### 13.1 Order lifecycle
```
PENDING ──proof uploaded──► PROOF_UPLOADED ──admin approve──► APPROVED (+credits)
   │                                        └─admin reject──► REJECTED (note required)
   └─ Stripe session ──webhook checkout.session.completed──► APPROVED (auto)
   └─ untouched for 48 h → EXPIRED
```

### 13.2 Methods
| Method | Flow |
|---|---|
| **KPay / WavePay** | create order → show QR + account → user transfers → uploads slip + `reference/senderName/senderPhone` → admin approves |
| **Thai QR (PromptPay)** | same as above |
| **Stripe** | `POST /orders/{id}/stripe-session` → `{url}` → webhook → APPROVED (unique `stripeSessionId`) |
| **Mock** | `PAYMENTS_MOCK=true` → `POST /orders/{id}/card-mock` → APPROVED (dev only, env-guarded) |

### 13.3 Rules
```
· Amounts are computed server-side from the plans table — never trust the client (N3)
· Record the approving admin in AuditLog (adminId, orderId, amount, at)
· Approving twice must not add credits twice (status guard + unique `topup:${orderId}`)
· Slip file: jpg/png/pdf ≤ 5 MB, magic-byte check, re-encode images
· Refunds are manual in v1 (admin deducts credits with a note)
```

---

## 14. Admin & Ops

### 14.1 Screens
| Screen | Shows |
|---|---|
| Dashboard | users · jobs today · failed 24 h · revenue · pending orders · queue (running/waiting/workers) |
| Users | search · plan · credits · jobs · last seen · ban · role · beta · credit ± (note required) · ledger |
| Jobs | filter by status/mode/user · stage · error code · retry/cancel · log |
| Orders | pending list · view slip · approve/reject (note) |
| Plans / Pricing | plan CRUD · `creditsPerMinute` · `freeJobsPerDay` (live) |
| Payment config | QR + account name + phone per method |
| System | service health · queue · disk used/free · **failed by step (24 h)** · breaker state · maintenance toggle · **test as normal user** · disk sweep (dry run) |
| Funnel | visit → signup → plan view → order → paid → job create → job done (7 days) |
| Audit | all admin actions |

### 14.2 Circuit breaker & maintenance
```
Breaker (per provider): 5 failures in 5 min → OPEN for 10 min
  While OPEN: skip that provider, go straight to the fallback
  If no provider available: 503 MAINTENANCE
Maintenance mode: blocks job creation with 503; running jobs continue
```

### 14.3 Retention (cron every 15 min)
```
expiresAt = finishedAt + (plan==='free' ? RETENTION_HOURS_FREE : RETENTION_HOURS_PAID)
Past expiry: delete output/srt/thumb/postkit/work → status=EXPIRED; delete source after 24 h
disk used > 80% → alert admin + sweep all EXPIRED artifacts
The UI shows "Deletes in {t}" (so expiresAt must be returned by the API)
```

---

## 15. Security Requirements

### 15.1 Headers (set in middleware — use this exact string)
```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:;
  connect-src 'self' blob: data:; font-src 'self' data:; worker-src 'self' blob:;
  frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Cross-Origin-Opener-Policy: same-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```
Set `Cross-Origin-Embedder-Policy: credentialless` **only** on `/studio` (needed for ffmpeg.wasm) so Google OAuth popups still work.

### 15.2 Session & CSRF
```
cookie: alice_session · httpOnly · Secure (prod) · SameSite=Lax · Max-Age 2592000 · Path=/
        plus alice_csrf (readable) — double-submit pattern
Mutating requests: X-CSRF-Token must equal the alice_csrf cookie (else 403 AUTH_INVALID)
Rotate the session id on login (prevents session fixation)
```

### 15.3 Mandatory attack tests (run in CI)
```
1. User A requests/deletes/cancels/downloads User B's job → 404
2. User A sends {userId:B} in a job-create body → B's credits untouched
3. Non-admin hits every /api/admin/* → 403
4. Unknown/random job id → 404 (never 500)
5. Upload: skipped offset / negative / oversized → 409 or 400
6. Stealing a download URL and using it as another user → 403 (short TTL + owner check)
7. Non-admin resolves an order → 403
8. Secret scan: `grep -rE "sk-|AIza|gsk_" apps/web/.next/static` → 0 matches
```

### 15.4 Other
```
· Rate limiting: Redis sliding window (§7.1), statement_timeout 15 s
· Zod validation on every input (body, query, params, file meta)
· SSRF: LINK mode allow-lists domains (tiktok, youtube, facebook) and blocks private IPs
· Uploads: magic-byte check (mp4/mov/mkv/webm), never trust the extension
· Logs: request id · userId · jobId · error code (never keys, tokens, or slip URLs)
```

---

## 16. i18n & UX State Contract

### 16.1 i18n
```
Library: next-intl · locale cookie `alice_locale` (my|en|th) · default `my`
Key naming: <area>_<key> — studio_, job_, upload_, render_, credit_, pay_, admin_, err_, common_
Example: error code INSUFFICIENT_CREDITS maps to `errors.INSUFFICIENT_CREDITS`
Rule: no hard-coded UI strings; every visible state (toast, error, empty state) is translated
```

### 16.2 Required visible states
| State | Requirement |
|---|---|
| Upload | percentage + "resumable if the connection drops" + survives refresh |
| Pipeline | per-stage status + estimated remaining |
| Browser render | "keep the screen on, don't switch apps" + warn when hidden |
| In-app browser (TikTok/FB) | "open in Chrome/Safari" + copy link |
| Credit | need/have + top-up link |
| Retention | "Deletes in 11h 20m" |
| Free tier | "Manual mode only · 3 per day" |
| Maintenance | banner + job creation disabled |

---

## 17. ★ Milestones

> Every milestone lists **tasks**, a **Definition of Done (DoD)** and a **verification command**.
> **Do not start the next milestone until the DoD passes.**

### M0 — Foundation (2 days)
| Task | Work |
|---|---|
| T0.1 | pnpm workspace + Next.js 15 + TS strict + Tailwind + ESLint/Prettier |
| T0.2 | `docker-compose.yml` (postgres 16, redis 7) + `.env.example` (§3.2) |
| T0.3 | Prisma schema (§6) + migrate + seed (4 plans, 1 admin) |
| T0.4 | middleware: security headers (§15.1) + locale cookie + rate-limit skeleton |
| T0.5 | `packages/core`: error-code enum, Zod schemas, credit math, i18n skeletons (3 locales) |
| T0.6 | CI: lint + typecheck + vitest + prisma validate |
| **DoD** | `pnpm dev` runs · `/api/health` → `{ok:true}` · headers verified · CI green |
| **Verify** | `curl -sI localhost:3000 \| grep -i content-security-policy` |

### M1 — Auth & Session (3 days)
| Task | Work |
|---|---|
| T1.1 | register/login/logout/me (Argon2id, session table, cookies, CSRF) |
| T1.2 | Google OAuth (PKCE, state) |
| T1.3 | rate limit (auth 10/min/IP) + banned/maintenance guards |
| T1.4 | `/api/auth/me` → user + wallet + flags |
| T1.5 | admin bootstrap (`scripts/seed-admin.ts`) + `requireAdmin()` helper |
| **DoD** | all three entry paths work · session fixation blocked · missing CSRF → 403 · attack test §15.3(3) passes |
| **Verify** | `pnpm test tests/api/auth.spec.ts` |

### M2 — Upload (4 days) ★ critical
| Task | Work |
|---|---|
| T2.1 | job create + credit HOLD (ledger tx) + INSUFFICIENT_CREDITS |
| T2.2 | chunk PUT/GET/complete (§8.2) + storage adapter (local + S3) |
| T2.3 | client `lib/upload.ts` — resume key, 409 recovery, backoff (§8.3) |
| T2.4 | ffmpeg.wasm audio extract + audio-only mode (§8.4) + UI indicator |
| T2.5 | upload UI: % · refresh-resume · cancel |
| **DoD** | 500 MB upload works · connection killed + refresh → resumes and completes · wrong offset recovers · free user over 10 min → PLAN_LIMIT_VIDEO_LENGTH |
| **Verify** | `pnpm test tests/upload/resume.spec.ts` (3 simulated interruptions) |

### M3 — Pipeline (5 days)
| Task | Work |
|---|---|
| T3.1 | BullMQ + worker skeleton + stage runner + JobEvent + progress |
| T3.2 | stages probe → extract → transcribe → translate (adapters) |
| T3.3 | SRT output (SUBTITLE mode usable end-to-end) |
| T3.4 | error mapping (§7.2) + retry/backoff + breaker skeleton |
| T3.5 | `/api/jobs/{id}/events` polling + history list UI |
| T3.6 | LINK mode (yt-dlp) + LINK_IP_BLOCKED UX |
| **DoD** | 10-min video → downloadable SRT · provider failure → fallback · failed job → REFUND (I3) |
| **Verify** | `pnpm test tests/pipeline/*.spec.ts && pnpm ledger:audit` |

### M4 — Three render paths (6 days) ★ hardest
| Task | Work |
|---|---|
| T4.1 | Look schema (§10.1) + ASS caption generator + font loading |
| T4.2 | server render (FFmpeg) + preset + timeout |
| T4.3 | browser-hw render (WebCodecs + mp4-muxer) + visibility/OOM handling |
| T4.4 | browser-wasm fallback (ffmpeg.wasm) |
| T4.5 | fallback ladder + JobEvent(warn) + `renderPath` recording |
| T4.6 | `browser-render/complete` verification (sha256/size) → fall back if unverifiable |
| T4.7 | download-url (signed, 30 min) + thumb + PostKit |
| **DoD** | all three paths work · disabling one falls back automatically · output verified with ffprobe |
| **Verify** | `pnpm test tests/render/ladder.spec.ts && ffprobe artifacts/out.mp4` |

### M5 — Credits & Payments (5 days) 💰
| Task | Work |
|---|---|
| T5.1 | wallet/ledger API + admin adjust + audit |
| T5.2 | plans/pricing API + live admin editing |
| T5.3 | orders: KPay/WavePay/ThaiQR + proof upload + admin resolve |
| T5.4 | Stripe Checkout + webhook (idempotent) + mock-mode guard |
| T5.5 | Wallet/Plans/Checkout UI in 3 languages + QR display + slip upload |
| **DoD** | approve twice → credits once · reject → no credits · sum(ledger)==credits · Stripe replay safe |
| **Verify** | `pnpm test tests/ledger/*.spec.ts tests/payments/*.spec.ts` |

### M6 — Editor / Look / Export + Manual mode (6 days)
| Task | Work |
|---|---|
| T6.1 | Studio wizard 5 steps (Source → Mode → Voice/Lang → Look → Export) |
| T6.2 | Look controls + live preview |
| T6.3 | voice picker + preview (`/api/voices`, tts-preview) |
| T6.4 | re-render (change look → re-render, handle RERENDER_UNAVAILABLE) |
| T6.5 | Manual mode: BYOK keys UI + Gemini copy-paste flow + quote/usage |
| T6.6 | Library/History/Usage pages + retention countdown |
| **DoD** | all 4 modes end-to-end · manual mode provably uses no company key (log evidence) · 3 languages complete |
| **Verify** | `pnpm e2e tests/e2e/all-modes.spec.ts` |

### M7 — Ops, Hardening, Launch (4 days)
| Task | Work |
|---|---|
| T7.1 | all admin screens (§14.1) |
| T7.2 | system page: services/queue/disk/failed-by-step/breaker/maintenance/test-as-user |
| T7.3 | funnel + audit log |
| T7.4 | retention cron + disk sweep + ledger audit cron + alerting |
| T7.5 | security: full IDOR suite · secret scan · rate-limit test · 50-concurrency load test |
| T7.6 | deploy (Dockerfile, migration job, backups, rollback doc) + runbook |
| **DoD** | §22 checklist all ✅ · k6 50 concurrent with < 1% errors |
| **Verify** | `pnpm test:all && pnpm e2e && pnpm idor && k6 run load/smoke.js` |

### 17.1 Dependencies
```
M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7
Two people: M5 can run parallel to M4. M6 can start once M4 lands (no need to wait for M5).
```

---

## 18. QA Matrix (CI)

| # | Test | Type | Expected |
|---|---|---|---|
| Q1 | email register/login/logout | api | 200 + cookie |
| Q2 | Google OAuth (mock token) | api | 302 + cookie |
| Q3 | mutating request without CSRF | api | 403 AUTH_INVALID |
| Q4 | user A → user B's job (GET/PUT/POST) | idor | 404 |
| Q5 | job create with userId in body | idor | ignored |
| Q6 | non-admin → /api/admin/* | idor | 403 |
| Q7 | 500 MB upload with 3 interruptions | upload | completes |
| Q8 | wrong offset | upload | 409 + received |
| Q9 | complete with wrong size | upload | 400 UPLOAD_INCOMPLETE |
| Q10 | insufficient credits | ledger | 402 |
| Q11 | failed job | ledger | REFUND, sums match |
| Q12 | double settle | ledger | once only |
| Q13 | double approval | payment | credits once |
| Q14 | Stripe webhook replay | payment | once only |
| Q15 | primary provider fails | ai | fallback works |
| Q16 | browser render fails | render | DONE with path=server |
| Q17 | expiry cron | retention | EXPIRED + artifacts deleted |
| Q18 | no hard-coded strings in 3 locales | e2e | i18n lint passes |
| Q19 | no secrets in bundle | sec | 0 matches |
| Q20 | 50 concurrent job creates | load | errors < 1% |

---

## 19. Deploy & Runbook

### 19.1 Free hosting topology (Oracle Always Free)
```
1 × ARM VM (4 OCPU / 24 GB, always free) running Docker Compose:
  · web      (Next.js standalone, port 3000)
  · worker   (Node + BullMQ)
  · redis    (7, local volume — no quota)
  · postgres (16, local volume)  ← or Supabase Free if you prefer managed
  · caddy    (TLS via Let's Encrypt, or Cloudflare Tunnel for a free hostname)
Backups: nightly pg_dump → local + optional R2 (free 10 GB)
```
**Vercel Hobby** is fine for previews only — its terms are **non-commercial**. Do not launch a paid product on it.

### 19.2 Runbook
```
Jobs stuck          : /admin/system → check workers → restart worker → retry
Provider down       : check breaker state → switch provider env → restart worker
Disk full           : /admin/system → disk sweep (dry run → run)
Payment not matching: /admin/orders → inspect slip → approve/reject (note required)
Credit mismatch     : users/{id}/ledger → admin adjust (note) → `pnpm ledger:audit`
Rollback            : redeploy previous image; never run destructive migrations in v1
```

### 19.3 Cost model per 10-minute video
| Item | Cost |
|---|---|
| STT (Groq free tier) | **$0** (inside 28,800 audio-sec/day) |
| Translate (Gemini free tier) | **$0** (1–3 requests/job, ~500/day limit) |
| TTS (Edge) | **$0** |
| Render (own VM) | **$0** (electricity only) |
| Storage/egress (local disk) | **$0** |
| **Total** | **$0.00** |
| Sell at 10 credits (5,000 Ks / 30 credits) | ≈ $0.23 → **~100% margin** |

---

## 20. Risk Register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Free-tier quota hit (Groq/Gemini daily caps) | High | High | batching + Redis cache + queue & retry + BYOK path + upgrade trigger (§24.4) |
| R2 | Link download IP-blocked | High | Medium | LINK_IP_BLOCKED + "upload the file" guidance |
| R3 | Mobile browser render fails (OOM/background) | High | High | server fallback + explicit UI warnings |
| R4 | Credit mismatch | Medium | High | ledger-only writes + hourly audit (I1) |
| R5 | Payment fraud (fake slips) | Medium | High | manual admin approval + required reference/sender |
| R6 | Copyright complaints | Medium | High | short retention + link-mode notice + takedown process |
| R7 | Free VM limits (ARM CPU) slow renders | High | Medium | prefer browser render, cap 1080p, queue with priority |
| R8 | Translation quality poor | High | Medium | prompt contract + review step before render |
| R9 | Free-tier account suspension | Low | High | provider abstraction + BYOK + local Whisper/Ollama path |

---

## 21. Agent Operating Protocol

### 21.1 Rules
```
A1. Start every task by re-reading §22 and the current milestone's DoD.
A2. Finish one milestone before starting the next (parallel only with 2 humans).
A3. New code follows this document's interfaces/schemas. Deviations require
    `docs/adr/NNN-<title>.md` first.
A4. New dependencies: state name, version, reason, and alternatives in the commit message.
    Never add more than 5 at once.
A5. No endpoint/function is "done" without a test. Fill in the §18 QA matrix.
A6. Commit format: `M3/T03: pipeline stage runner + JobEvent`
A7. Keep each commit under ~600 changed lines.
A8. Tick the §22 checkboxes as you go.
A9. Never put secrets in code, commits, or logs — `.env` only.
A10. Never touch production data; production migrations require human approval.
```

### 21.2 Blocked protocol (stop and ask)
```
B1. Decision not covered here (pricing change, new provider, major UI direction)
    → offer 2–3 options and ask; do not decide alone.
B2. External account/key needed (Google OAuth, Stripe, KPay QR, provider keys)
    → request exactly which values you need.
B3. Provider unreachable or no key yet → use mock adapters (`AI_MOCK=true`),
    keep them in packages/ai/*/mock.ts, and note in the DoD that it passed with mocks.
B4. Anything about security or money you are unsure of → stop and ask.
    Never risk N3/N4.
```

### 21.3 Do-not list
```
✗ break N1–N12
✗ update credits outside a ledger transaction
✗ call a provider SDK directly from route code (adapters only)
✗ expand scope yourself (voice cloning, timeline editor, batch API…)
✗ use a user's key for company work
✗ delete or skip tests (any skip requires an ADR)
✗ add paid services — every dependency must have a free path (§24)
```

---

## 22. v1 Acceptance Checklist

### 22.1 Product
- [ ] 4 modes (AI / PRO / SUBTITLE / MANUAL) work end-to-end
- [ ] 3 UI languages (my/en/th) — zero hard-coded strings
- [ ] 6 output languages
- [ ] 20+ voices selectable with preview
- [ ] Look controls (ratio/zoom/mirror/speed/font/caption/bgm/logo) work
- [ ] PostKit (title/description/hashtags) + 3:4 thumbnail produced
- [ ] Library/History/Usage/Wallet/Plans/Settings pages complete

### 22.2 Quality
- [ ] Q1–Q20 all pass
- [ ] 10 consecutive 10-minute videos → ≥ 9 succeed
- [ ] Upload refresh-resume e2e passes
- [ ] Render ladder verified (hw → wasm → server)
- [ ] IDOR suite returns only 404/403 (never 500)

### 22.3 Money & Security
- [ ] `sum(ledger) === user.credits` across 100 sampled users
- [ ] hold/commit/refund each exercised by real jobs
- [ ] double approval → credits once · rejection → none
- [ ] Stripe webhook replay safe
- [ ] CSP/HSTS/nosniff present · zero secrets in the bundle
- [ ] rate limiting returns 429 · maintenance returns 503

### 22.4 Ops
- [ ] 9 admin screens functional
- [ ] system page shows queue/disk/breaker/failed-by-step
- [ ] retention + disk sweep + ledger audit crons run
- [ ] audit log records every admin action
- [ ] runbook written · deploy and rollback rehearsed

### 22.5 Docs
- [ ] README: runs in ≤ 5 commands
- [ ] complete `.env.example`
- [ ] ADRs for every deviation
- [ ] API doc generated by `scripts/openapi.ts`
- [ ] Runbook + on-call checklist

---

## 23. Post-v1 Backlog (do not build in v1)

| Item | Why later |
|---|---|
| Voice cloning | GPU + legal cost |
| CapCut-style timeline | look settings already cover ~80% |
| Telegram Mini App | distribution phase 2 |
| Batch / channel API | only after demand |
| Auto-post to TikTok/YouTube | OAuth + policy complexity |
| Team seats | v1 is single-user |
| AI thumbnails | plain thumbnail suffices |
| Native mobile apps | PWA first |

---

## 24. Zero-Cost Build Path (free tools only)

> Everything below is chosen so a solo builder can ship v1 **without a paid subscription**. Verify current quotas when you sign up — free tiers change.

### 24.1 The four cost categories, and their free answer
| Category | Paid option | **Your free option** | Free limit that matters |
|---|---|---|---|
| AI coding agent | Claude Code / Cursor $20+/mo | **Gemini CLI / Qwen Code / Copilot Free / Cursor Free**, plus a free-tier chat for planning | daily/agent request caps — work milestone-by-milestone to stay under them |
| STT | AssemblyAI ~$0.12/hr | **Groq Whisper Large v3 Turbo (free plan)** | 20 RPM · 2,000 req/day · 28,800 audio-sec/day (~8 h) · 25 MB/file |
| Translate | Gemini paid tier | **Gemini Flash-Lite free tier** (or Groq LLM) | ~500 req/day on Flash-Lite; Flash may be ~20/day — batch 50 segments/request |
| TTS | Gemini/OpenAI TTS | **Edge TTS — no key, no cost** | none practical |
| Hosting + worker | Fly/Railway $5–20/mo | **Oracle Cloud Always Free ARM VM** (Docker: web + worker + Redis + Caddy) | ARM CPU (fine for 1080p queue) |
| Database | Managed Postgres $19/mo | **Self-hosted Postgres in Docker** or **Supabase Free** | 500 MB (plenty for ~50k jobs of metadata) |
| Queue | Upstash paid | **Redis in Docker on the same VM** | none |
| Storage | S3 $ | **Local disk** (200 GB free VM disk) or **Cloudflare R2** | R2: 10 GB, zero egress |
| Payments | Stripe fees + entity | **KPay / WavePay / Thai QR + admin approval** | $0, manual |
| Email | SendGrid paid | **Brevo free** (~300/day) or skip verification in v1 | — |
| Monitoring | Sentry paid | **Sentry Free / UptimeRobot Free / Grafana Cloud Free** | — |
| CI | — | **GitHub Actions free minutes** | 2,000 min/mo |
| Domain | $12/yr | free `*.duckdns.org` / Cloudflare Tunnel hostname | custom domain optional |

### 24.2 Your actual cash outlay
| Item | Cost |
|---|---|
| All tooling above | **$0** |
| Domain (optional, recommended before launch) | ~$12/year |
| **Total to build and launch v1** | **$0 – $12** |

### 24.3 Free-tier guardrails already baked into the plan
```
· AI_MOCK=true → build and test the entire product with zero accounts (§3.4)
· Translation batching (50 segments/request) → 1–3 requests per job (§11.4)
· Redis caches for translations (30 d) and TTS (30 d) → repeat jobs cost nothing (§11.6)
· Browser-first rendering → free VM stays idle instead of burning CPU (§10.2)
· Manual / BYOK mode → zero company-side AI cost for free users (§1.2)
· Local disk storage + 12 h/7 d retention → no storage bill (§14.3)
· Queue with backoff on 429 → no failed jobs when quotas run out (§9.3)
```

### 24.4 Upgrade triggers (pay only when a real limit is hit)
| Symptom | Free fix first | Then upgrade to |
|---|---|---|
| Groq `429` / > 8 audio-hours per day | queue + off-peak + BYOK path | Groq paid ($0.04/audio-hour) or AssemblyAI |
| Gemini `429` / > 500 jobs per day | batching + cache | Gemini paid tier (~$0.10/1M input tokens) |
| Renders queue longer than ~10 min | prefer browser render, lower preset to 720p | second free VM family account / €4.5 VPS |
| Postgres > 500 MB | prune artifacts, keep metadata only | Neon/Supabase paid $19 or keep self-hosted |
| Agent limits hit weekly | milestone-sized prompts, smaller context | $20/mo agent plan (biggest real productivity jump) |

### 24.5 Time is the only real cost
| Item | Estimate |
|---|---|
| Build (solo, guided by this plan) | 26–35 days |
| Human review per day (mandatory) | 1–2 hours — code review + real-device testing |
| Real device for testing | 1 Android phone (likely already owned) |
| Rework allowance | +20% |

> **Bottom line** — with free tiers only, ALICE Recap v1 can be built for **$0** in software and **~$12/year** for a custom domain. The scarce resource is your review time, not money.

---

## Appendix A — Quick-start commands

```bash
# 1. scaffold
pnpm create next-app apps/web --ts --tailwind --app
pnpm add -w -D typescript vitest @playwright/test prisma
pnpm add @prisma/client bullmq ioredis zod argon2 next-intl \
         @tanstack/react-query mp4-muxer

# 2. M0 DoD
pnpm dev & curl -sI localhost:3000 | grep -i content-security-policy

# 3. M1 DoD
pnpm test tests/api/auth.spec.ts

# 4. M2 DoD (critical)
pnpm test tests/upload/resume.spec.ts

# 5. money
pnpm ledger:audit

# 6. everything
pnpm test:all && pnpm e2e && pnpm idor
```

## Appendix B — How to track progress
```
· Tick each milestone's DoD checkbox in §17
· Fill §22 Acceptance Checklist at the end
· Any deviation → docs/adr/
· Daily: `pnpm ledger:audit && pnpm test:all` must stay green
```

---

**End of document** · ALICE Recap v1 (EN, zero-cost path) · 2026-11-16

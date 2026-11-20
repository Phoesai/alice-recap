# ALICE RECAP — v1 Project Plan (Execution-Ready)

> **စာတမ်း အမျိုးအစား** — ဤသည်မှာ "ဖတ်ပြီးတာနှင့် နားလည်ပြီး အဆုံးထိ ကိုယ်တိုင်လုပ်နိုင်သည့်" **အကောင်အထည်ဖော် စာတမ်း** ဖြစ်သည်။
> **ပန်းတိုင်** — AI agent တစ်ယောက် (သို့) developer အဖွဲ့တစ်ခုသည် ဤဖိုင်တစ်ခုတည်းဖြင့် ALICE Recap v1 ကို ဆောက်ပြီးစီးနိုင်ရမည်။
> **အခြေခံ** — `projects/MASTER-COMPARISON.md` ရှိ **v2 Blueprint** + **MVP → v1 (၇ ဆင့်)** ကို v1 သတ်မှတ်ချက်အဖြစ် ချဲ့ထွင်ထားသည်။
> **ဗားရှင်း** — 1.0 · ရက်စွဲ 2026-11-16 · ပိုင်ရှင် —
> **စာဖတ်ရန် အချိန်** — ၄၅–၆၀ မိနစ် · **လုပ်ဆောင်ရန်** — အဆင့် ၇ ခု၊ ≈ ၂၆–၃၅ ရက် (တစ်ဦးတည်း၊ အချိန်ပြည့်)

---

## 0. ဤစာတမ်းကို ဘယ်လိုဖတ်ရမည်

### 0.1 ဖတ်ရမည့် အစီအစဉ် (မဖြစ်မနေ)
```
§1 ထုတ်ကုန်      → ဘာဆောက်မည်ကို နားလည်
§2 မူ ၁၂ ချက်     → ချိုးဖောက်လို့ မရသည့် စည်းမျဉ်း
§3–5 Stack/ဗိသုကာ/Repo → ဘယ်လို ဆောက်မည်
§6–16 Contract     → ဒေတာ · API · upload · pipeline · render · AI · credit · payment · admin · security · i18n
§17 Milestones     → ★ အလုပ်လုပ်ရမည့် အစီအစဉ် (ဒီနေရာမှ စတင်)
§18 QA · §19 Deploy · §20 Risk · §21 Agent Protocol · §22 Acceptance
```

### 0.2 အာဏာ အဆင့်ဆင့် (conflict ဖြစ်လျှင် ဘယ်ဟာ အနိုင်ရမလဲ)
```
1. §22 Acceptance Checklist   (နောက်ဆုံး စစ်ဆေးချက်)
2. §2 Non-negotiables         (လုံခြုံရေး/ငွေ စည်းမျဉ်း)
3. §6–16 Contracts            (interface တိတိကျကျ)
4. §17 Milestones             (အစီအစဉ်)
5. ကျန်အားလုံး                (အကြံပြုချက်)
```

### 0.3 ဤစာတမ်းတွင် မပါဝင်သည့် အရာ
- UI အသွင်အပြင် (visual design) — ကိုယ်တိုင် ဆုံးဖြတ်နိုင်၊ သို့သော် §16 ၏ state/i18n လိုအပ်ချက် လိုက်နာရမည်
- ဥပဒေရေးရာ / မူပိုင်ခွင့် အကြံပြုချက် — ထုတ်ကုန်ပိုင်ရှိ တာဝန်
- စျေးကွက်ရှာဖွေရေး / ကြော်ငြာ — v1 ပြီးမှ

---

## 1. ထုတ်ကုန် သတ်မှတ်ချက်

### 1.1 ALICE Recap ဆိုသည်မှာ
**မြန်မာ / ထိုင်း / အင်္ဂလိပ်** ဖန်တီးရှင်များအတွက် **ဗီဒီယို → AI Recap (ဇာတ်လမ်းပြန်ပြော) + စာတန်း** ထုတ်ပေးသည့် web app။
ဗီဒီယို (ဖိုင် သို့ link) ထည့် → AI က အသံဖမ်း → စာသား → ဘာသာပြန် → အသံဖတ် → **recap ဗီဒီယို** ထုတ်။

### 1.2 Mode ၄ မျိုး (v1 တွင် အားလုံး ပါဝင်ရမည်)
| Mode | လုပ်ဆောင်ချက် | ကုန်ကျ |
|---|---|---|
| **AI Recap** | မူရင်းဗီဒီယိုကို ဖြတ်တောက် + စာတန်း + AI အသံဖတ် → recap ၁ ခု | credit |
| **Pro Recap** | အထက်ပါ + ကိုယ်ပိုင် script/opinion + BGM + logo + ပိုမို ထိန်းချုပ်မှု | credit |
| **Subtitle** | စာတန်းသာ (ဗီဒီယို မဖြတ်) | credit × 0.5 |
| **Manual (BYOK)** | ယူဇာ့ကိုယ်ပိုင် STT/LLM key + browser render | **အခမဲ့** (free tier ၏ တစ်ခုတည်းသော လမ်း) |

### 1.3 v1 တွင် ပါဝင်သည် / မပါဝင်သည်
| ✅ v1 တွင် ပါ | ❌ v1 တွင် မပါ (backlog) |
|---|---|
| ၄ mode · ၃ ဘာသာ UI · ၆ ဘာသာ ထွက်ရှိ | Voice cloning |
| Resumable upload · audio-only extract | CapCut-style multi-track timeline |
| Render ၃ လမ်း (WebCodecs / wasm / server) | Telegram Mini App |
| Credit ledger (hold/commit/refund) | Mobile native app |
| KPay · WavePay · Thai QR · Stripe | Auto-post to TikTok/YouTube |
| Admin: users · jobs · orders · ops · funnel | Team/agency multi-seat |
| BYOK manual mode | AI thumbnail generator (v1 တွင် ရိုးရိုး thumbnail သာ) |

### 1.4 အောင်မြင်မှု သတ်မှတ်ချက် (v1 အတွက်)
| မက်ထရစ် | ပန်းတိုင် |
|---|---|
| ၁၀ မိနစ် ဗီဒီယို အဆုံးထိ ထွက်ရန် အောင်မြင်မှု | ≥ 95% |
| Upload ပြတ်လျှင် ပြန်ဆက်နိုင်မှု | 100% (refresh လုပ်လည်း) |
| Credit လွဲမှားမှု | **0** (ledger sum = balance၊ တစ်ရက်လျှင် automated check) |
| Authorization ချိုးဖောက်မှု | **0** (IDOR test suite အားလုံး pass) |
| p95 API latency (read) | < 300 ms |
| Server cost / ၁၀ မိနစ် ဗီဒီယို | < $0.05 |

### 1.5 ယူဇာ ပုံစံ ၃ မျိုး
| ပုံစံ | လိုအပ်ချက် | ကျေနပ်စေရမည့် အချက် |
|---|---|---|
| **Recap ဖန်တီးရှင် (အဓိက)** | တစ်ရက် ၁–၃ ခု၊ ဖုန်းဖြင့် | ဖုန်းမှ တင်/ထုတ် ရ၊ ဈေးချို၊ မြန်မာစာသား မှန် |
| **ချန်နယ် ပိုင်ရှင်** | တစ်ပတ် ၁၀+ ခု၊ ကွန်ပျူတာ | batch၊ ထပ်ခါထပ်ခါ မလုပ်ရ၊ Post Kit |
| **Free/စမ်းသပ်သူ** | ငွေ မပေးရသေး | manual mode ဖြင့် အစအဆုံး စမ်းနိုင် |

---

## 2. မဖြစ်မနေ လိုက်နာရမည့် မူ ၁၂ ချက် (Non-negotiables)

| # | မူ | ချိုးဖောက်လျှင် |
|---|---|---|
| N1 | **Authorization ကို session မှ သာ** ဆုံးဖြတ်ရမည်။ Request body/query ထဲမှ `userId`, `user_id`, `requester_id` ကို **လုံးဝ မလက်ခံ**။ | IDOR — ပြင်လို့မရသော ချိုးဖောက်မှု |
| N2 | Session token ကို **httpOnly + Secure + SameSite=Lax cookie** ထဲသာ။ `localStorage`/URL ထဲ token မထည့်။ | XSS → အကောင့် ခိုးခံရ |
| N3 | **Credit ဖြတ်ခြင်း အားလုံး server-side ledger** ဖြင့်။ Client ပြောသည့် ပမာဏကို မယုံ။ | ငွေ ဆုံးရှုံး |
| N4 | Credit = **hold → commit / refund**။ Job မအောင်မြင်လျှင် **အလိုအလျောက် ပြန်အမ်းရမည်**။ | ယူဇာ ညည်းညူ |
| N5 | **Resumable upload** မဖြစ်မနေ — 500 MB တစ်ခါတည်း POST လုံးဝ မလုပ်။ | mobile တွင် ကျရှုံး |
| N6 | Render သည် **ကျရှုံးလျှင် အလိုအလျောက် ကျဆင်းသော လမ်း** (WebCodecs → wasm → server) ရှိရမည်။ | ထုတ်ကုန် မရ |
| N7 | AI provider အားလုံးသည် **adapter interface** နောက်တွင်။ Route code ထဲ provider SDK တိုက်ရိုက် မခေါ်ရ။ | ပြောင်းလို့မရ |
| N8 | **CSP + HSTS + nosniff + frame-ancestors** မပါဘဲ deploy မလုပ်ရ။ | XSS/clickjack |
| N9 | **Idempotency** — job create, payment resolve, credit adjust အားလုံး ထပ်ခေါ်လျှင် ရလဒ် တူရမည်။ | ငွေ နှစ်ခါ ဖြတ် |
| N10 | **Error contract** — `{ error: <human>, code: <ENUM>, details?: {} }`။ Frontend တွင် code ဖြင့် ဘာသာပြန်။ | ယူဇာ နားမလည် |
| N11 | **i18n မဖြစ်မနေ** — MM/EN/TH သုံးဘာသာ။ Hard-coded UI string မရှိရ။ | ထိုင်း စျေးကွက် မရ |
| N12 | **မည်သည့် အလုပ်မဆို "Definition of Done" (§17) မပြည့်လျှင် ပြီးသည်ဟု မမှတ်**။ | အရည်အသွေး ပျက် |

---

## 3. Stack နှင့် ပတ်ဝန်းကျင်

### 3.1 နည်းပညာ (ဗားရှင်း သတ်မှတ်ပြီး — ကိုယ်တိုင် မ​ပြောင်းရ)
| အလွှာ | ရွေးချယ်မှု | မှတ်ချက် |
|---|---|---|
| Frontend | **Next.js 15 (App Router) + TypeScript 5 + Tailwind CSS 4** | RSC ကို marketing page တွင်သာ၊ app ကို client-heavy |
| State/data | **TanStack Query v5** + Zustand (editor state) | |
| i18n | **next-intl** (route-less, cookie-based locale) | `my` (default) / `en` / `th` |
| API | **Next.js Route Handlers** (`app/api/**`) | OpenAPI ကို `scripts/openapi.ts` မှ ထုတ် |
| Worker | **Node 22 process** (သီးခြား) + **BullMQ** | `apps/worker` |
| Queue | **Redis 7** | |
| DB | **PostgreSQL 16 + Prisma 6** | |
| Storage | **S3-compatible** (Cloudflare R2) · dev တွင် local disk adapter | presigned PUT |
| Render (browser) | **WebCodecs + mp4-muxer** · fallback **ffmpeg.wasm** (single-thread core) | |
| Render (server) | **FFmpeg 7** (`libx264`, `aac`) | `RENDER_PRESET` env |
| STT | **AssemblyAI** (primary) · **Groq Whisper** (fallback) · **BYOK** | adapter |
| Translate | **Gemini 2.x Flash** (primary) → **OpenRouter** (fallback) · **BYOK** | adapter |
| TTS | **Edge TTS** (free, primary) → **Gemini TTS** (quality tier) | adapter |
| Payments | **KPay QR · WavePay QR · Thai QR (PromptPay) · Stripe Checkout** | manual resolve + webhook |
| Auth | **Email+password (Argon2id)** + **Google OAuth 2.0 (PKCE)** | httpOnly cookie session |
| Test | **Vitest** (unit) · **Playwright** (e2e) · **supertest** (API) · **k6** (load, optional) | |
| Deploy | **Docker Compose** (dev) · **Fly.io/Railway** (api+worker) · **Vercel မသုံး** (worker လိုသောကြောင့်) | |

### 3.2 Environment Variables (`.env.example` ကို ဤအတိုင်း တိတိကျကျ ဖန်တီးရမည်)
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
# --- ai ---
ASSEMBLYAI_API_KEY=
GROQ_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
TTS_PROVIDER=edge              # edge | gemini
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

### 3.3 Local dev (တစ်ကြောင်းတည်း ရပ်နိုင်ရမည်)
```bash
pnpm install
docker compose up -d          # postgres + redis
pnpm db:migrate && pnpm db:seed
pnpm dev                      # next dev + worker (concurrently)
pnpm test                     # vitest
pnpm e2e                      # playwright
```

---

## 4. ဗိသုကာ (v2 Blueprint)

```
┌──────────────────────── Frontend — Next.js 15 (client-heavy) ─────────────────────┐
│ Studio wizard : Source → Mode → Voice/Lang → Look → Export                        │
│ Upload        : 10 MB resumable chunk · localStorage resume key · audio extract    │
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
       │ enqueue                                   │ presigned upload
┌──────▼──────────────────────┐        ┌───────────▼──────────────────────────────┐
│ Worker (BullMQ, Node)        │        │ Storage (R2 / local)                     │
│ stages: probe → extract →    │        │ sources/ outputs/ work/ proofs/ logos/   │
│ transcribe → translate →     │        │ thumbs/ postkit/                         │
│ tts → captions → render      │        └──────────────────────────────────────────┘
│ FFmpeg · retries · breaker   │
└──────┬───────────────────────┘
       │ adapters (N7)
┌──────▼────────────────────────────────────────────────────────────────────────────┐
│ AI adapters:  Stt(AssemblyAI|Groq|BYOK) · Translate(Gemini|OpenRouter|BYOK)        │
│               Tts(Edge|Gemini) · (optional) Image(thumbnail)                       │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 ဒေတာ စီးဆင်းမှု (တစ်ခုတည်းသော မှန်ကန်သည့် လမ်း)
```
1. POST /api/jobs               → job(queued), credit HOLD
2. PUT  /api/jobs/{id}/source   → 10 MB chunk × N (resumable)
3. POST /api/jobs/{id}/source/complete → received = size စစ်
4. Worker: probe → extract → transcribe → translate
   →  [manual mode] status=awaiting-translation (client ဘာသာပြန် ပြန်တင်)
5. Worker: tts → captions → render (server)  သို့မဟုတ်  status=awaiting-browser-render
6. Client render (WebCodecs/wasm) → POST /api/jobs/{id}/browser-render/complete {sha256, seconds}
   (server က မယုံလျှင် → server render သို့ ကျဆင်း)
7. Worker/API: credit COMMIT · artifacts သိမ်း · retention set
8. POST /api/jobs/{id}/download-url → presigned GET (သို့) local blob
```

---

## 5. Repo ဖွဲ့စည်းပုံ

```
alice-recap/
├─ apps/
│  ├─ web/                       # Next.js 15
│  │  ├─ app/
│  │  │  ├─ (marketing)/page.tsx          # landing, login မလို
│  │  │  ├─ (app)/studio/page.tsx          # wizard
│  │  │  ├─ (app)/jobs/page.tsx            # history
│  │  │  ├─ (app)/library/page.tsx
│  │  │  ├─ (app)/plans/page.tsx
│  │  │  ├─ (app)/wallet/page.tsx
│  │  │  ├─ (app)/settings/page.tsx        # BYOK keys, prefs
│  │  │  ├─ (app)/usage/page.tsx
│  │  │  ├─ (app)/manual/page.tsx
│  │  │  ├─ (admin)/admin/{dashboard,users,jobs,orders,plans,pricing,system,funnel}/page.tsx
│  │  │  ├─ api/…                          # route handlers (§7)
│  │  │  ├─ layout.tsx · globals.css
│  │  ├─ components/  ui/ · studio/ · editor/ · admin/
│  │  ├─ lib/  api-client.ts · upload.ts · render-browser.ts · render-wasm.ts · cost.ts
│  │  ├─ i18n/  my.json · en.json · th.json
│  │  └─ middleware.ts                     # locale, auth gate, security headers
│  └─ worker/                    # BullMQ workers
│     ├─ src/index.ts · queue.ts · stages/{probe,extract,transcribe,translate,tts,captions,render}.ts
│     └─ src/pipeline.ts · breaker.ts · retention.ts
├─ packages/
│  ├─ ai/                       # ★ adapter layer (N7)
│  │  ├─ stt/{index.ts,assemblyai.ts,groq.ts,user-key.ts}
│  │  ├─ translate/{index.ts,gemini.ts,openrouter.ts,user-key.ts}
│  │  ├─ tts/{index.ts,edge.ts,gemini.ts}
│  │  └─ types.ts
│  ├─ db/                       # prisma schema + client + seed
│  ├─ core/                     # types, error codes, zod schemas, i18n keys, credit math
│  └─ storage/                  # S3 + local adapters
├─ docker-compose.yml · Dockerfile · pnpm-workspace.yaml
├─ scripts/{openapi.ts,retention-cron.ts,ledger-audit.ts,seed-admin.ts}
└─ tests/{api,e2e,idor,upload,ledger}/…
```

**စည်းမျဉ်း** — `apps/web/app/api/**` ထဲတွင် DB query ကို တိုက်ရိုက် မရေးရ၊ `packages/core`/`packages/db` service function မှ ခေါ်ရမည်။ (စမ်းသပ်ရလွယ်စေရန်)

---

## 6. ဒေတာပုံစံ (Prisma — ဤအတိုင်း တိတိကျကျ)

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
enum KeyProvider{ ASSEMBLYAI GEMINI OPENROUTER }

model User {
  id            String   @id @default(cuid())
  email         String   @unique
  emailVerified DateTime?
  passwordHash  String?                    // Argon2id — Google-only ဖြစ်လျှင် null
  name          String?
  avatarUrl     String?
  role          Role     @default(USER)
  planId        String   @default("free")
  planSince     DateTime?
  credits       Int      @default(0)       // ★ ledger နှင့် တိုက်ရိုက် ကိုက်ညီရမည်
  banned        Boolean  @default(false)
  beta          Boolean  @default(false)
  locale        String   @default("my")
  prefs         Json     @default("{}")    // { font, voice, quality, look }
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
  id        String   @id                 // random 32 bytes hex (cookie value)
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  ip        String?
  userAgent String?
  createdAt DateTime @default(now())
  expiresAt DateTime
  @@index([userId]) @@index([expiresAt])
}

model Plan {
  id         String  @id                 // free | starter | standard | studio
  credits    Int
  priceMmk   Int
  priceThb   Int
  priceUsd   Int
  maxLenMin  Int
  priority   Boolean @default(false)
  popular    Boolean @default(false)
  manualOnly Boolean @default(false)
  perDay     Int?                        // free=3
  active     Boolean @default(true)
  sort       Int     @default(0)
}

model Job {
  id            String    @id @default(cuid())
  userId        String
  user          User      @relation(fields: [userId], references: [id], onDelete: Cascade)
  mode          JobMode
  status        JobStatus @default(QUEUED)
  stage         String?                    // probe|extract|transcribe|translate|tts|captions|render
  progress      Int       @default(0)      // 0..100
  errorCode     String?
  errorMessage  String?

  sourceKind    String                     // FILE | LINK
  sourceName    String?
  sourceSize    BigInt?
  sourceReceived BigInt  @default(0)       // ★ resumable upload offset
  sourceSeconds Float?
  sourcePath    String?                    // storage key
  sourceUrl     String?                    // LINK mode
  sourceLang    String?                    // auto | my | en | th | …
  lang          String                     // ထွက်ရှိ ဘာသာ
  voiceId       String?
  fontId        String?
  look          Json      @default("{}")   // §10 settings contract
  script        Json?                      // { lines: [{start,end,text,translated}] }

  creditsHeld   Int       @default(0)
  creditsCharged Int      @default(0)
  engine        String?                    // edge | gemini
  renderPath    String?                    // browser-hw | browser-wasm | server

  outputPath    String?
  outputBytes   BigInt?
  srtPath       String?
  thumbPath     String?
  postKitPath   String?
  outputSeconds Float?
  outputSha256  String?

  expiresAt     DateTime?
  createdAt     DateTime  @default(now())
  startedAt     DateTime?
  finishedAt    DateTime?

  events JobEvent[]
  ledger LedgerEntry[]

  @@index([userId, createdAt]) @@index([status]) @@index([expiresAt])
}

model JobEvent {
  id      String   @id @default(cuid())
  jobId   String
  job     Job      @relation(fields: [jobId], references: [id], onDelete: Cascade)
  stage   String?
  status  JobStatus?
  level   String   @default("info")        // info|warn|error
  message String?
  meta    Json?
  at      DateTime @default(now())
  @@index([jobId, at])
}

model LedgerEntry {
  id           String     @id @default(cuid())
  userId       String
  user         User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  type         LedgerType
  amount       Int                          // hold/commit = အနုတ်၊ refund/topup = အပေါင်း
  balanceAfter Int
  jobId        String?
  job          Job?       @relation(fields: [jobId], references: [id])
  orderId      String?
  note         String?
  idempotencyKey String?  @unique           // ★ N9
  adminTest    Boolean    @default(false)
  createdAt    DateTime   @default(now())
  @@index([userId, createdAt]) @@index([type])
}

model Order {
  id             String      @id @default(cuid())
  userId         String
  user           User        @relation(fields: [userId], references: [id], onDelete: Cascade)
  planId         String
  amountMmk      Int
  amountThb      Int
  currency       String                        // MMK|THB|USD
  amountMinor    Int
  method         PayMethod
  reference      String?                       // ယူဇာ ရိုက်ထည့်သည့် ငွေလွှဲ ref
  senderName     String?
  senderPhone    String?
  proofPath      String?
  stripeSessionId String? @unique
  status         OrderStatus @default(PENDING)
  resolvedBy     String?
  resolvedAt     DateTime?
  note           String?
  createdAt      DateTime    @default(now())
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

model Setting {
  key       String   @id
  value     Json
  updatedAt DateTime @updatedAt
}

model FunnelEvent {
  id        String   @id @default(cuid())
  userId    String?
  anonId    String?
  step      String                          // visit|signup|plan_view|order_create|order_paid|job_create|job_done
  meta      Json?
  at        DateTime @default(now())
  @@index([step, at]) @@index([userId])
}
```

### 6.1 ဒေတာ မြဲမြံသည့် စည်းမျဉ်းများ (invariants — အလိုအလျောက် စစ်ရမည်)
| # | စည်းမျဉ်း | စစ်ဆေးသည့် နေရာ |
|---|---|---|
| I1 | `User.credits === sum(LedgerEntry.amount)` | `scripts/ledger-audit.ts` (cron ၁ နာရီ) |
| I2 | Job တစ်ခုလျှင် HOLD သည် တစ်ခါသာ | unique `idempotencyKey = "hold:${jobId}"` |
| I3 | COMPLETED job တိုင်းတွင် COMMIT **သို့မဟုတ်** REFUND တစ်ခုသာ | `idempotencyKey = "settle:${jobId}"` |
| I4 | REJECTED order တွင် credit မတိုးရ | order resolve transaction |
| I5 | Job status transitions သည် §9.1 ဇယားအတိုင်းသာ | state machine guard |

---

## 7. API Contract

### 7.1 အထွေထွေ
```
Base            : /api
Content-Type    : application/json (upload chunk မှလွဲ၍)
Auth            : Cookie alice_session=<32 hex> (httpOnly, Secure, SameSite=Lax)
CSRF            : mutating request တိုင်းတွင် header X-CSRF-Token (cookie alice_csrf နှင့် တူရမည်)
Idempotency     : POST အားလုံးတွင် header Idempotency-Key (client ဖန်တီး) — ၂၄ နာရီ မှတ်
Pagination      : ?page=1&limit=50 (default 50, max 200)
Error envelope  : { "error": "Human readable", "code": "SOME_CODE", "details": {...} }
Success         : resource object တိုက်ရိုက် (envelope မလို) သို့မဟုတ် { items: [], total } for lists
Rate limit      : user 120 req/min · auth 10 req/min/IP · job create 6 req/min · upload chunk 60 req/min
                  (ကျော်လျှင် 429 + code RATE_LIMITED + Retry-After)
```

### 7.2 Error Code စာရင်း (အားလုံး — frontend က ဘာသာပြန်ရမည်)
```
AUTH_REQUIRED  AUTH_INVALID  FORBIDDEN  NOT_FOUND  VALIDATION_FAILED  RATE_LIMITED
EMAIL_TAKEN  WEAK_PASSWORD  INVALID_CREDENTIALS  ACCOUNT_BANNED  EMAIL_NOT_VERIFIED
INSUFFICIENT_CREDITS  PLAN_LIMIT_VIDEO_LENGTH  DAILY_LIMIT_REACHED  TOO_MANY_JOBS  PLAN_MANUAL_ONLY
UPLOAD_SIZE_EXCEEDED  UPLOAD_OFFSET_CONFLICT  UPLOAD_INCOMPLETE  UPLOAD_EMPTY_CHUNK
JOB_NOT_FOUND  JOB_NOT_READY  JOB_CANCELLED  JOB_EXPIRED  RERENDER_UNAVAILABLE
SOURCE_UNSUPPORTED  SOURCE_TOO_LONG  SOURCE_NO_AUDIO  LINK_UNREACHABLE  LINK_IP_BLOCKED
STT_FAILED  KEY_INVALID_ASSEMBLYAI  TRANSLATE_UNREACHABLE  GEMINI_KEY_NEEDED
TTS_FAILED  RENDER_FAILED  RENDER_UNSUPPORTED_BROWSER  RENDER_OOM
PAYMENTS_DISABLED  ORDER_NOT_FOUND  ORDER_ALREADY_RESOLVED  PROOF_REQUIRED
MAINTENANCE  INTERNAL  NOT_IMPLEMENTED
```

### 7.3 Endpoint စာရင်း (အကောင်အထည်ဖော်ရမည့် အတိအကျ)

#### Auth
| Method | Path | Body / Query | Response | Auth |
|---|---|---|---|---|
| POST | `/api/auth/register` | `{email,password,name,locale?,deviceId?,deviceFp?}` | `{user}` + set cookie | — |
| POST | `/api/auth/login` | `{email,password,deviceId?,deviceFp?}` | `{user}` + cookie | — |
| POST | `/api/auth/logout` | — | `{ok:true}` | user |
| GET | `/api/auth/me` | — | `{user, wallet:{credits,planId,maxLenMin}, flags:{maintenance,banner}, csrf}` | — (401 မဟုတ်၊ `user:null`) |
| GET | `/api/auth/google/start` | `?redirect=` | 302 → Google | — |
| GET | `/api/auth/google/callback` | `?code&state` | 302 → app + cookie | — |
| POST | `/api/auth/password/change` | `{current,next}` | `{ok}` | user |

#### Catalog (public — cache 60s)
| GET | `/api/plans` | — | `{creditsPerMinute, plans:[{id,credits,price:{MMK,THB,USD},maxLenMin,priority,popular,manualOnly,perDay}], payments:{kpay:bool,wavepay:bool,thaiqr:bool,stripe:bool,mock:bool}, maintenance}` |
| GET | `/api/payment-config` | — | `{kpay:{qrDataUrl,accountName,phone}, wavepay:{…}, thaiqr:{…}}` |
| GET | `/api/voices` | — | `{voices:[{id,name,gender,lang,tier,previewUrl}]}` |
| GET | `/api/fonts` | — | `{fonts:[{id,family,label,url}]}` |

#### Jobs
| POST | `/api/jobs` | `{mode, sourceKind, sourceName?, sourceSize?, sourceUrl?, lang, sourceLang?, voiceId?, fontId?, look?}` → credit HOLD | `{job:{id,status,creditsHeld}, upload:{mode:'chunked',chunkSize:10485760}}` |
| PUT | `/api/jobs/{id}/source?offset=` | raw `application/octet-stream` (≤10 MB) | `{received}` (offset မကိုက် → 409 `UPLOAD_OFFSET_CONFLICT` + `{received}`) |
| GET | `/api/jobs/{id}/source` | — | `{received, size}` |
| POST | `/api/jobs/{id}/source/complete` | `{size, sha256?}` | `{status:'QUEUED'}` (size မကိုက် → `UPLOAD_INCOMPLETE`) |
| POST | `/api/jobs/{id}/process` | — | `{status}` (queue ထည့်) |
| GET | `/api/jobs/{id}` | — | `{job}` (stage, progress, error) |
| GET | `/api/jobs/{id}/events?after=` | — | `{events:[…]}` (poll 2s) |
| GET | `/api/jobs` | `?status&mode&page&limit` | `{items,total}` |
| POST | `/api/jobs/{id}/retry` | — | `{job}` (FAILED/CANCELLED မှသာ) |
| POST | `/api/jobs/{id}/cancel` | — | `{job}` (+ REFUND) |
| DELETE | `/api/jobs/{id}` | — | `{ok}` (artifact ဖျက်၊ ledger မပြောင်း) |
| POST | `/api/jobs/{id}/browser-render/complete` | `{sha256, seconds, bytes}` | `{job}` (server verify မရလျှင် → server render) |
| GET | `/api/jobs/{id}/download-url?kind=video\|srt\|thumb\|postkit` | — | `{url, expiresAt}` (30 min presigned) |
| GET | `/api/jobs/{id}/source-url` | — | `{url}` (browser render အတွက်, 15 min) |

#### Manual / BYOK
| GET | `/api/manual/quote?seconds=` | — | `{selfCostUsd, sttMinutes, creditsIfManaged}` |
| GET | `/api/manual/usage` | — | `{month:{sttMinutes,translateCalls}, limits}` |
| POST | `/api/jobs/{id}/manual/translation` | `{lines:[{start,end,text}], sourceLang}` | `{job}` (validation: ၈၀% အထက် ကိုက်ရမည်) |
| POST | `/api/jobs/{id}/manual/translate-with-key` | — | `{prompt, jsonSchema, input}` (client က Gemini web တွင် သုံးရန်) |

#### Keys (BYOK)
| GET | `/api/keys` | — | `{keys:{assemblyai:{set,last4,lastTestedAt}, gemini:{…}, openrouter:{…}}}` |
| PUT | `/api/keys/{provider}` | `{key}` | `{ok,lastTestedAt}` (၁၀ စက္ကန့်အတွင်း စမ်းရမည်) |
| DELETE | `/api/keys/{provider}` | — | `{ok}` |
| POST | `/api/keys/{provider}/test` | — | `{ok,message}` |

#### Wallet & Orders
| GET | `/api/wallet` | — | `{credits,planId,planSince,maxLenMin,ledger:[…20],adminTest}` |
| GET | `/api/ledger` | `?page` | `{items,total}` |
| POST | `/api/orders` | `{planId, method, currency}` | `{order:{id,status,amountMinor,currency,instructions,qrDataUrl?}}` |
| POST | `/api/orders/{id}/proof` | multipart `file` + `{reference,senderName,senderPhone}` | `{order}` (status=PROOF_UPLOADED) |
| POST | `/api/orders/{id}/stripe-session` | — | `{url}` (302 ကို client က ဖွင့်) |
| GET | `/api/orders` | — | `{items}` |
| POST | `/api/webhooks/stripe` | raw body + `Stripe-Signature` | `{ok}` (idempotent) |

#### Preferences / storage
| GET/PUT | `/api/me/preferences` | `{locale,font,voice,quality,look}` | `{prefs}` |
| GET | `/api/storage` | — | `{usedBytes,totalBytes,outputsBytes,workBytes,videos}` |
| POST | `/api/storage/cleanup` | — | `{freedBytes}` |
| POST | `/api/beta/request` | `{note}` | `{ok}` |

#### Admin (role=ADMIN မဟုတ်လျှင် 403 FORBIDDEN — **endpoint တိုင်းတွင်**)
```
GET  /api/admin/dashboard                 → {kpis:{users,jobsToday,jobsFailed24h,revenueMmk,ordersPending}, queue:{running,waiting,workers}}
GET  /api/admin/users?q&page&filter       → {items,total}
GET  /api/admin/users/{id}                → {user,stats:{jobs,spent,lastSeen},keys:{…set/missing}}
GET  /api/admin/users/{id}/ledger         → {items}
POST /api/admin/users/{id}/credits        {amount,note}      → 200 (ADMIN_ADJUST, idempotent)
PUT  /api/admin/users/{id}/plan           {planId}
PUT  /api/admin/users/{id}/role           {role}
PUT  /api/admin/users/{id}/ban            {banned}
PUT  /api/admin/users/{id}/beta           {on}
GET  /api/admin/jobs?status&q&page        → {items}
POST /api/admin/jobs/{id}/retry|cancel
GET  /api/admin/jobs/{id}/log             → {lines:[…]}
GET  /api/admin/orders?status&page
POST /api/admin/orders/{id}/resolve       {action:'approve'|'reject', note}
GET  /api/admin/plans | PUT /api/admin/plans
GET  /api/admin/pricing | PUT /api/admin/pricing   {creditsPerMinute, freeJobsPerDay}
GET  /api/admin/payment-config | PUT /api/admin/payment-config/{method}
GET  /api/admin/system                    → {services:[{name,status,note}], queue, disk, breaker:{state}, failedByStep24h}
PUT  /api/admin/system/maintenance        {on}
PUT  /api/admin/system/test-mode          {on}        (admin ကိုယ်တိုင် ငွေပေးသူလို ခံစား)
GET  /api/admin/funnel?days=7             → {steps:[{step,count,conversion}]}
GET  /api/admin/audit?page                → {items:[{adminId,action,target,meta,at}]}
```

### 7.4 Authorization စည်းမျဉ်း (စမ်းသပ်ရမည့် အချက်)
```
1. `/api/jobs/*`, `/api/wallet`, `/api/orders/*`, `/api/keys/*` → session user သာ ကိုယ်ပိုင် resource ကို မြင်ရမည်
2. resource id ဖြင့် တိုက်ရိုက် ခေါ်လျှင် owner မဟုတ်သူ → 404 (403 မဟုတ် — အခြားသူ resource ရှိကြောင်း မပေါ်စေရ)
3. `/api/admin/*` → role ADMIN + banned=false
4. body/query ထဲ userId ပါလာလျှင် → **လျစ်လျူရှု** (N1)၊ သုံးလျှင် test fail
```

---

## 8. Resumable Upload Protocol (တိတိကျကျ)

### 8.1 စည်းမျဉ်း
```
CHUNK_SIZE = 10 * 1024 * 1024 (10 MB) — env ဖြင့် မပြောင်းရ (client/server ကိုက်ရမည်)
Server သည် upload state ကို `Job.sourceReceived` တွင် မှတ် (storage ထဲ တိုက်ရိုက် append)
offset သည် ယခု လက်ခံထားသည့် byte အရေအတွက် အတိအကျ ဖြစ်ရမည် (မဟုတ် → 409 + {received})
Chunk တစ်ခုလျှင် checksum မလို (ကွာလတီ စစ်ချက် — size + optional sha256 ကို complete တွင်)
```

### 8.2 Server အပြုအမူ
```
PUT /api/jobs/{id}/source?offset=N
  if job.status !== QUEUED|AWAITING_VIDEO           -> 409 JOB_NOT_READY
  if offset !== job.sourceReceived                  -> 409 UPLOAD_OFFSET_CONFLICT {received}
  if offset + body.length > MAX_UPLOAD_BYTES        -> 413 UPLOAD_SIZE_EXCEEDED
  if body.length === 0                              -> 400 UPLOAD_EMPTY_CHUNK
  storage.append(job.sourcePath, body)              (atomic; multipart upload part)
  job.sourceReceived += body.length
  -> 200 { received }
POST /api/jobs/{id}/source/complete {size}
  if job.sourceReceived !== size                    -> 400 UPLOAD_INCOMPLETE {received,size}
  job.status = QUEUED; enqueue('probe')
  -> 200 { status: 'QUEUED' }
```

### 8.3 Client အပြုအမူ (မဖြစ်မနေ)
```
1. resumeKey = `alice_upl:${name}:${size}:${lastModified}` → localStorage မှ jobId ရှာ
2. GET /api/jobs/{id}/source → received
3. loop: slice(received, received+10MB) → PUT?offset=received
   - 409 → {received} ကို လက်ခံ၊ ဆက်
   - 5xx/timeout → backoff 800ms×2^n (max 8s, ၆ ကြိမ်) → GET received → ဆက်
   - 4xx (408/429 မှလွဲ၍) → ရပ်၊ error ပြ
4. complete → refresh လုပ်လည်း ဆက်နိုင်ရမည် (e2e test ရှိရမည်)
```

### 8.4 ★ Audio-only လမ်း (ဦးစားပေး)
```
ယူဇာက browser တွင် ffmpeg.wasm ဖြင့် အသံကို ကြိုဆွဲထုတ်:
  ffmpeg -i input -vn -ac 1 -ar 16000 -c:a aac -b:a 32k out.m4a
  → ~1–2 MB (၁၀ မိနစ်) → ထို audio ကိုသာ upload (mode=AUDIO_ONLY)
  → job.sourceKind = 'AUDIO', job.needsVideoForRender = true
  → render လုပ်ချိန် browser က ဒေသ ဖိုင်ကို ပြန်သုံး (ဗီဒီယို server မရောက်)
မရလျှင် (browser မပံ့ပိုး/wasm load fail) → ဗီဒီယို တစ်ခုလုံး chunked upload
UI တွင် မည်သည့်လမ်း သွားသည်ကို ပြရမည် ("audio only · fast" / "full video")
```

### 8.5 LINK mode (v1 တွင် ကန့်သတ်)
```
v1 တွင် link ကို support လုပ်ရမည် — သို့သော် job create ချိန်တွင် မဒေါင်းရ။
Worker `probe` stage တွင် yt-dlp ဖြင့် ဒေါင်းမည်:
  - datacenter IP ပိတ်ခံရလျှင် → LINK_IP_BLOCKED (UI: "ဖိုင်အဖြစ် တင်ပေးပါ")
  - ၁၀ မိနစ် timeout
သတိပေးချက် — မူပိုင်ခွင့် တာဝန်ကို UI တွင် ရှင်းရှင်းလင်းလင်း ရေးရမည် ("သင့်တင်ခွင့်ရှိသည့် ဗီဒီယိုသာ")
```

---

## 9. Pipeline Spec

### 9.1 Job State Machine (ခွင့်ပြုထားသည့် အကူးအပြောင်း)
```
QUEUED ──► AWAITING_VIDEO ──► QUEUED ──► RUNNING
RUNNING ──► AWAITING_TRANSLATION ──► RUNNING            (manual mode)
RUNNING ──► AWAITING_REVIEW ──► RUNNING                 (subtitle mode, optional)
RUNNING ──► AWAITING_BROWSER_RENDER ──► RUNNING|DONE    (browser render)
RUNNING ──► DONE | FAILED | CANCELLED
ANY (terminal မဟုတ်) ──► CANCELLED
DONE ──► EXPIRED                                        (retention cron)
```
**အခြား အကူးအပြောင်း အားလုံး → 409 `JOB_NOT_READY`**

### 9.2 Stages (worker)
| Stage | လုပ်ဆောင်ချက် | ကုန်ဆုံးရမည့် အချိန် | ကျရှုံးလျှင် |
|---|---|---|---|
| `probe` | ffprobe: duration, codec, audio ရှိ/မရှိ | 30s | SOURCE_NO_AUDIO / SOURCE_UNSUPPORTED |
| `extract` | audio → 16k mono wav/m4a | 120s | RENDER? → INTERNAL |
| `transcribe` | STT adapter → segments `[{start,end,text}]` | 600s | STT_FAILED (retry ၂ ခါ) |
| `translate` | adapter → `{segments with translated}` | 300s | TRANSLATE_UNREACHABLE (fallback provider) |
| `recap-script` | (AI/PRO mode) LLM ဖြင့် ဖြတ်တောက်ရန် အစီအစဉ် `{keep:[{start,end}], order}` | 120s | fallback: ရိုးရိုး interval |
| `tts` | အသံဖတ် → audio track | 600s | TTS_FAILED (fallback provider) |
| `captions` | SRT + ASS (font/colour/look) | 30s | INTERNAL |
| `render` | server FFmpeg **သို့မဟုတ်** browser သို့ လွှဲ | 1800s | RENDER_FAILED → FAILED |

### 9.3 Retry & Timeout စည်းမျဉ်း
```
BullMQ attempts: probe=1, extract=2, transcribe=3, translate=3, tts=3, captions=1, render=1
backoff: exponential 5s, 30s, 120s
Job level: ၃ ခါ ကျရှုံးလျှင် FAILED + REFUND (N4)
progress: stage တစ်ခု စတင်တိုင်း JobEvent + progress တွက် (stage weight ဇယား)
stage weights: probe 3, extract 7, transcribe 25, translate 15, recap-script 5, tts 20, captions 2, render 23
```

### 9.4 Idempotency
```
enqueue: queue.add(name, {jobId}, {jobId: `${stage}:${jobId}`})   // Redis က ထပ်မံမထည့်
settle : ledger idempotencyKey = `settle:${jobId}`                 // COMMIT/REFUND တစ်ခါ
```

### 9.5 Cancel
```
POST /api/jobs/{id}/cancel
  if status က terminal ဖြစ်ပြီး → 409
  queue job.remove() + worker ကို AbortSignal ဖြင့် ရပ်
  → status=CANCELLED, ledger REFUND (hold ပြန်အမ်း)
cancel ပြီး ၃၀ စက္ကန့်အတွင်း worker က artifact ဖျက်ရမည်
```

---

## 10. Render Spec (၃ လမ်း)

### 10.1 Look/Settings Contract (client ↔ server တူညီရမည်)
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
**စည်းမျဉ်း** — ဤ object ကို Zod schema တစ်ခုတည်း (`packages/core/look.ts`) ဖြင့် server+client နှစ်ဖက်လုံး validate ရမည်။ ထပ်နေသော schema မရှိရ။

### 10.2 Browser (WebCodecs) — ဦးစားပေး
```
စစ်ဆေးချက်: VideoEncoder, VideoDecoder, AudioEncoder, AudioData, VideoFrame,
             OfflineAudioContext, AudioBuffer အားလုံး ရှိရမည်
codec     : avc1.4d0028 (H.264 main, 1080p) + mp4a.40.2
muxer     : mp4-muxer (fastStart)
လိုအပ်ချက်: document visible (Page Visibility API) — hidden ဖြစ်လျှင် ရပ်ပြီး သတိပေး
ကန့်သတ်   : source ≤ 10 မိနစ် · device memory ≥ 2GB (နိုင်လျှင် စစ်)
ပြီးလျှင်   : POST browser-render/complete {sha256, seconds, bytes}
```
### 10.3 Browser (ffmpeg.wasm) — အလယ်လမ်း
```
worker: ffmpeg.wasm single-thread core (SharedArrayBuffer မလို → COOP/COEP အနှောင့်အယှက် နည်း)
ကန့်သတ်: ၅ မိနစ် / 720p အထိ (ကျော်လျှင် server သို့)
ကျရှုံး: memory error → RENDER_OOM → server သို့
```
### 10.4 Server (FFmpeg) — အခြေခံလမ်း
```
ffmpeg -i src -i tts.m4a -filter_complex "[0:v]scale=…,crop=…,zoompan=…[v];[v]ass=captions.ass[vo]"
       -map "[vo]" -map 1:a -c:v libx264 -preset $RENDER_PRESET -crf 20 -c:a aac -b:a 128k
       -movflags +faststart out.mp4
အချိန်ကန့်သတ်: ၁၈၀၀ စက္ကန့် · CPU ၂ core · memory 2 GB
```

### 10.5 ကျဆင်းမှု အစီအစဉ် (fallback ladder)
```
browser-hw  ──fail──►  browser-wasm  ──fail──►  server
ကိုယ်တိုင် ကျဆင်းရမည့် အခြေအနေ:
  · RENDER_UNSUPPORTED_BROWSER (codec/API မရှိ)
  · RENDER_OOM
  · Page hidden ၆၀ စက္ကန့် ကျော်
  · browser render ကို ၂ ကြိမ် ကျရှုံး
ကျဆင်းတိုင်း JobEvent(level=warn, meta={from,to,reason}) မှတ်ရမည် → admin system page တွင် ပြရမည်
```

### 10.6 ထွက်ရှိ စံချိန်များ
```
Video : MP4 (H.264 High, AAC 128k, faststart) · 720p/1080p · ≤ 60 fps (source အတိုင်း)
SRT   : UTF-8, LF, ၂ လိုင်း အများဆုံး, ၄၂ char/line (မြန်မာ/ထိုင်း တွင် ၃၅)
ASS   : font embed/URL · outline · position
Thumb : 3:4 JPEG 1080×1440 (v1 တွင် ပထမ frame + caption စာသား)
PostKit: `.txt` — Title ၃ မျိုး · Description · Hashtag ၁၅ ခု · (မြန်မာ/ထိုင်း/အင်္ဂလိပ်)
```

---

## 11. AI Adapter Layer (N7)

### 11.1 Interface (ဤအတိုင်း တိတိကျကျ — ကိုယ်တိုင် မ​ပြောင်းရ)
```ts
// packages/ai/types.ts
export interface SttAdapter {
  id: 'assemblyai' | 'groq' | 'user-assemblyai';
  transcribe(input: { audio: Buffer | Readable; languageCode?: string },
             opts?: { signal?: AbortSignal }): Promise<{ segments: Segment[]; language: string }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}
export interface TranslateAdapter {
  id: 'gemini' | 'openrouter' | 'user-gemini' | 'user-openrouter';
  translate(input: { segments: Segment[]; from: string; to: string; style?: 'recap' | 'literal' },
            opts?: { signal?: AbortSignal }): Promise<{ segments: Segment[] }>;
  healthCheck(key?: string): Promise<{ ok: boolean; message?: string }>;
}
export interface TtsAdapter {
  id: 'edge' | 'gemini';
  synthesize(input: { text: string; voiceId: string; rate?: number; pitch?: number },
             opts?: { signal?: AbortSignal }): Promise<{ audio: Buffer; seconds: number }>;
}
export type Segment = { start: number; end: number; text: string; translated?: string };
```
**Provider ရွေးချယ်သည့် စည်းမျဉ်း (registry):**
```
1. job.mode === MANUAL → user-key adapter (ယူဇာ့ key မရှိ → GEMINI_KEY_NEEDED / KEY_INVALID_ASSEMBLYAI)
2. မဟုတ်လျှင် primary → fallback (STT: assemblyai→groq · Translate: gemini→openrouter · TTS: edge→gemini)
3. provider ၂ ခုလုံး ကျရှုံး → job FAILED + REFUND
4. user key ကို ကုမ္ပဏီ အလုပ်အတွက် **လုံးဝ မသုံးရ** (audit log တွင် စစ်ရမည်)
```

### 11.2 BYOK key ကိုင်တွယ်မှု
```
· AES-256-GCM (ENCRYPTION_KEY) ဖြင့် encrypt → `last4` သာ ပြန်
· log ထဲ ဘယ်တော့မှ မထည့် (logger redaction list: key, token, authorization, cookie)
· ဖျက်လျှင် cipherText ကို ချက်ချင်း ဖျက် (soft delete မလုပ်)
· စမ်းသပ်ခြင်း: PUT ချိန် ချက်ချင်း healthCheck → မရလျှင် 400 ဖြင့် လက်မခံ
```

### 11.3 Translate prompt contract (မြန်မာ/ထိုင်း အရည်အသွေး)
```
System: "You are a professional subtitle translator. Translate into {to}.
         Keep segment count and timings identical. Do not merge or split segments.
         Preserve names. Keep lines ≤ 42 characters (Burmese/Thai ≤ 35). No explanations."
Output : JSON only — { "segments": [ { "i": 0, "text": "…" } ] }
Validation: Zod parse + count မကိုက် / i မပြည့် → ထို batch ကို ပြန် (၂ ခါ) → မရလျှင် TRANSLATE_FAILED
Batch  : ၅၀ segment တစ်ခါ (token limit အတွက်)
```
### 11.4 Recap-script prompt contract (AI/PRO mode)
```
Input : transcript + duration + mode + closingStyle
Output: { "keep": [{"start": 12.5, "end": 41.0}], "order": [0,2,1], "title": "…", "hook": "…" }
စည်းမျဉ်း: စုစုပေါင်း ကြာချိန် ≤ 60% မူရင်း · segment တစ်ခု ≥ 2s · ထပ်မထပ်
ကျရှုံး: ရိုးရိုး interval ဖြတ်တောက်မှု (ပထမ 40% + အလယ် 30% + အဆုံး 30%) သို့ ကျဆင်း
```

---

## 12. Credit Ledger (N3, N4, N9)

### 12.1 တွက်ချက်ပုံ
```
credits = ceil(sourceSeconds / 60) × modeMultiplier
modeMultiplier: AI=1.0 · PRO=1.0 · SUBTITLE=0.5 (ceil ကို နောက်ဆုံးတွင် တစ်ခါ)
အနည်းဆုံး: 1 credit
ဥပမာ — ၁၀ မိနစ် (600s) AI → 10 credits · Subtitle → 5 credits
free plan: credit မကုန်၊ သို့သော် တစ်ရက် ၃ ခု + manual mode သာ
```

### 12.2 စီးဆင်းမှု (transaction တစ်ခုအတွင်း)
```
1. POST /api/jobs
   tx: balance စစ် (credits >= cost) → LedgerEntry(HOLD, -cost, key=`hold:${jobId}`)
       User.credits -= cost ; Job.creditsHeld = cost
   insufficient → 402 INSUFFICIENT_CREDITS {need, have}
2. အောင်မြင် (DONE)
   tx: LedgerEntry(COMMIT, 0, key=`settle:${jobId}`)   // balance မပြောင်း (hold ကို commit ပြောင်း)
       Job.creditsHeld=0 ; Job.creditsCharged=cost
3. ကျရှုံး / cancel / expire
   tx: LedgerEntry(REFUND, +cost, key=`settle:${jobId}`) ; User.credits += cost ; Job.creditsHeld=0
4. Admin adjust / topup
   tx: LedgerEntry(ADMIN_ADJUST|TOPUP, ±amount, balanceAfter) + AuditLog
```
### 12.3 စည်းမျဉ်းများ
```
· COMMIT သည် balance ကို ထပ်မပြောင်း (hold ကို အပြီးသတ် အတည်ပြု)
· settle idempotencyKey တစ်ခုတည်း → COMMIT/REFUND နှစ်ခု မဖြစ်နိုင်
· User.credits ကို **ဘယ်တော့မှ** တိုက်ရိုက် UPDATE မလုပ်ရ — ledger transaction မှတဆင့်သာ
· နေ့စဉ် cron: sum(ledger) !== credits ဖြစ်လျှင် admin ကို alert (I1)
· ယူဇာ တစ်ဦး တစ်ချိန်တည်း job ၂ ခု (CONCURRENT_JOBS_PER_USER) — ကျော်လျှင် TOO_MANY_JOBS
```

---

## 13. Payments (N9)

### 13.1 Order lifecycle
```
PENDING ──proof တင်──► PROOF_UPLOADED ──admin approve──► APPROVED (+credits)
   │                                    └─admin reject──► REJECTED (note ပါ)
   └─ Stripe session ──webhook checkout.session.completed──► APPROVED (auto)
   └─ ၄၈ နာရီ မဆောင်ရွက်လျှင် → EXPIRED
```
### 13.2 Method တစ်ခုချင်း
| Method | စီးဆင်းမှု |
|---|---|
| **KPay / WavePay** | `POST /orders` → QR + အကောင့်နံပါတ် ပြ → ယူဇာ ငွေလွှဲ → slip တင် + `reference/senderName/senderPhone` → admin approve |
| **Thai QR** | အထက်ပါအတိုင်း (PromptPay QR) |
| **Stripe** | `POST /orders/{id}/stripe-session` → `{url}` → webhook `checkout.session.completed` → APPROVED (idempotent: `stripeSessionId` unique) |
| **Mock** | `PAYMENTS_MOCK=true` ဖြစ်လျှင် `POST /orders/{id}/card-mock` → APPROVED (dev/test သာ၊ production တွင် env guard) |

### 13.3 စည်းမျဉ်းများ
```
· amount ကို server က plans table မှ တွက် — client ပြောသည့် ငွေကို မယုံ (N3)
· approve လုပ်သည့် admin ကို AuditLog တွင် မှတ် (adminId, orderId, amount, at)
· approve နှစ်ခါ ခေါ်လျှင် credit နှစ်ခါ မတိုးရ (order.status guard + unique ledger key `topup:${orderId}`)
· slip ဖိုင်: jpg/png/pdf ≤ 5 MB · virus scan (ClamAV) သို့မဟုတ် magic-byte + re-encode
· ငွေပြန်အမ်းခြင်း (refund) v1 တွင် manual (admin က credit ပြန်နုတ် + note)
```

---

## 14. Admin & Ops

### 14.1 Screen စာရင်း
| Screen | ပြရမည့် အရာ |
|---|---|
| Dashboard | users · jobs today · failed 24h · revenue · orders pending · queue (running/waiting/workers) |
| Users | ရှာဖွေ · plan · credits · jobs · last seen · ban · role · beta · credit ± (note မဖြစ်မနေ) · ledger |
| Jobs | filter by status/mode/user · stage · error code · **retry / cancel** · log |
| Orders | pending list · slip ကြည့် · approve/reject (note) |
| Plans / Pricing | plans CRUD · `creditsPerMinute` · `freeJobsPerDay` (live) |
| Payment config | method တစ်ခုချင်း QR + account name + phone |
| System | services health · queue · disk used/free · **failed by step 24h** · breaker state · maintenance toggle · **test-as-normal-user** · disk sweep (dry-run) |
| Funnel | visit → signup → plan view → order → paid → job create → job done (၇ ရက်) |
| Audit | admin လုပ်ဆောင်ချက် အားလုံး (credit adjust, approve, plan/pricing change, role/ban) |

### 14.2 Circuit breaker & maintenance
```
Breaker (provider တစ်ခုချင်း): ၅ မိနစ်အတွင်း ၅ ခါ ကျရှုံး → OPEN (၁၀ မိနစ်)
  OPEN ဖြစ်နေစဉ်: ထို provider ကို မခေါ်၊ fallback သို့ တိုက်ရိုက်
  job အသစ် လုံးဝ မလုပ်နိုင်လျှင် → 503 + code MAINTENANCE
Maintenance mode: ON လျှင် job create 503၊ လက်ရှိ job များ ဆက်လုပ်
```
### 14.3 Retention (cron ၁၅ မိနစ်တစ်ခါ)
```
expiresAt = finishedAt + (plan==='free' ? RETENTION_HOURS_FREE : RETENTION_HOURS_PAID)
ကျော်လျှင်: artifacts (output/srt/thumb/postkit/work) ဖျက် → status=EXPIRED · source ကို ၂၄ နာရီအတွင်း ဖျက်
disk used > 80% → admin alert + အလိုအလျောက် sweep (EXPIRED artifacts အားလုံး)
UI တွင် "Deletes in {t}" countdown ပြရမည် (ထို့ကြောင့် expiresAt ကို API မှ ပြန်ပေးရမည်)
```

---

## 15. Security Requirements (စမ်းသပ်ရမည့် အတိအကျ)

### 15.1 Headers (middleware တွင် ထည့်ရမည် — ဤ string အတိုင်း)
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
**COEP** ကို `/studio` route တွင်သာ `credentialless` (ffmpeg.wasm အတွက်) — Google OAuth popup ကို မထိခိုက်စေရ။

### 15.2 Session & CSRF
```
cookie: alice_session · httpOnly · Secure(prod) · SameSite=Lax · Max-Age 2592000 · Path=/
        နှင့် alice_csrf (httpOnly=false, ဖတ်နိုင်) — double-submit
mutating request: header X-CSRF-Token === cookie alice_csrf (မကိုက် → 403 AUTH_INVALID)
login ချိန် session id အသစ် ဖန်တီး (session fixation တား)
```

### 15.3 စမ်းသပ်ရမည့် တိုက်ခိုက်မှုများ (IDOR suite — CI တွင် မဖြစ်မနေ run)
```
1. user A က user B ၏ job id ဖြင့် GET/POST/retry/cancel/download → 404
2. user A က body ထဲ {userId: B} ထည့်၍ job create → B ၏ credit မထိရ
3. user (non-admin) → /api/admin/* အားလုံး → 403
4. job id မရှိ/ကျပန်း → 404 (500 မဖြစ်ရ)
5. upload: offset ကို ခုန်ကျော် / အနုတ် / ကြီးလွန် → 409/400
6. download-url ကို ခိုးယူပြီး အခြား user ခေါ် → 403 (presigned URL ကို short TTL + owner check ဖြင့် ထုတ်)
7. order approve ကို admin မဟုတ်သူ ခေါ် → 403
8. SBOM/secret scan: bundle ထဲ API key မပါရ (test: `grep -rE "sk-|AIza" apps/web/.next/static` → 0)
```

### 15.4 အခြား
```
· Rate limit: Redis sliding window (per user/IP) — §7.1
· Long-running query တွင် statement_timeout 15s
· Zod validation အားလုံး input တွင် (body/query/params/file meta)
· SSRF: LINK mode တွင် allow-list domain (tiktok, youtube, facebook) + private IP တား
· File upload: magic byte စစ် (mp4/mov/mkv/webm) · extension ကို မယုံ
· Log: request id · userId · jobId · error code (key/token/slip URL မပါ)
```

---

## 16. i18n & UX State Contract

### 16.1 i18n
```
Library: next-intl · locale cookie `alice_locale` (my|en|th) · default `my`
Key naming: `<area>_<key>` — studio_, job_, upload_, render_, credit_, pay_, admin_, err_, common_
ဥပမာ: err_INSUFFICIENT_CREDITS ကို `errors.INSUFFICIENT_CREDITS` သို့ map လုပ်ပြီး ဘာသာပြန်
စည်းမျဉ်း: hard-coded UI string မရှိရ · ပြသသည့် နေရာတိုင်း (toast, error, empty state) ဘာသာပြန်ရမည်
```

### 16.2 မဖြစ်မနေ ပြရမည့် State များ
| State | လိုအပ်ချက် |
|---|---|
| Upload | ရာခိုင်နှုန်း + "ပြတ်လျှင် ဆက်နိုင်သည်" + refresh လုပ်လည်း ဆက် |
| Pipeine | stage တစ်ခုချင်း ပြ + ကျန်ချိန် ခန့်မှန်း |
| Browser render | "ဖုန်း lock မလုပ် / app မပြောင်း" + hidden ဖြစ်လျှင် သတိပေး |
| In-app browser (TikTok/FB) | "Chrome/Safari ဖြင့် ဖွင့်ပါ" + copy link |
| Credit | မလုံလောက်လျှင် need/have + Top up link |
| Retention | "Deletes in 11h 20m" countdown |
| Free tier | "Manual mode သာ · တစ်ရက် ၃ ခု" |
| Maintenance | banner + job create ပိတ် |

---

## 17. ★ Milestones (အလုပ်လုပ်ရမည့် အစီအစဉ်)

> အဆင့်တစ်ခုစီတွင် **Task** များ၊ **Definition of Done (DoD)** နှင့် **စမ်းသပ်ရန် command** ပါသည်။
> **DoD မပြည့်လျှင် နောက်အဆင့် မတက်ရ။**

### M0 — အခြေခံ (၂ ရက်)
| Task | အလုပ် |
|---|---|
| T0.1 | pnpm workspace + Next.js 15 + TS strict + Tailwind + ESLint/Prettier |
| T0.2 | `docker-compose.yml` (postgres 16, redis 7) + `.env.example` (§3.2 အတိုင်း) |
| T0.3 | Prisma schema (§6) + migrate + seed (plans ၄ ခု၊ admin user ၁ ခု) |
| T0.4 | middleware: security headers (§15.1) + locale cookie + rate limit skeleton |
| T0.5 | `packages/core`: error codes enum, Zod schemas, credit math, i18n keys ၃ ဘာသာ skeleton |
| T0.6 | CI: lint + typecheck + vitest + prisma validate |
| **DoD** | `pnpm dev` ရပ် · `/api/health` → `{ok:true}` · header စစ်ဆေးချက် pass · CI green |
| **စမ်း** | `curl -sI localhost:3000 | grep -i content-security-policy` |

### M1 — Auth & Session (၃ ရက်)
| Task | အလုပ် |
|---|---|
| T1.1 | register/login/logout/me (Argon2id, session table, cookie, CSRF) |
| T1.2 | Google OAuth (PKCE, state) |
| T1.3 | rate limit (auth 10/min/IP) + banned/maintenance guard |
| T1.4 | `/api/auth/me` → user + wallet + flags |
| T1.5 | admin bootstrap (`scripts/seed-admin.ts`) + role guard helper `requireAdmin()` |
| **DoD** | ၃ လမ်း (email/Google/admin) ဖြင့် ဝင်နိုင် · session fixation တား · CSRF မပါလျှင် 403 · IDOR suite ၏ §15.3(3) pass |
| **စမ်း** | `pnpm test tests/api/auth.spec.ts` |

### M2 — Upload (၄ ရက်) ★ အရေးကြီး
| Task | အလုပ် |
|---|---|
| T2.1 | job create + credit HOLD (ledger tx) + `INSUFFICIENT_CREDITS` |
| T2.2 | chunk PUT/GET/complete (§8.2) + storage adapter (local + S3) |
| T2.3 | client `lib/upload.ts` — resume key, 409 recovery, backoff (§8.3) |
| T2.4 | ffmpeg.wasm audio extract + audio-only mode (§8.4) + UI ပြ |
| T2.5 | upload UI: % · refresh resume · cancel |
| **DoD** | ၅၀၀ MB ဖိုင် တင် · ကွန်နက်ရှင် ဖြတ်၍ refresh → ဆက်ပြီးစီး · offset လွဲလျှင် 409 recovery · free user ၁၀ မိနစ်ကျော် → PLAN_LIMIT_VIDEO_LENGTH |
| **စမ်း** | `pnpm test tests/upload/resume.spec.ts` (interrupt ၃ ခါ simulated) |

### M3 — Pipeline (၅ ရက်)
| Task | အလုပ် |
|---|---|
| T3.1 | BullMQ + worker skeleton + stage runner + JobEvent + progress |
| T3.2 | stages: probe → extract → transcribe (adapter) → translate (adapter) |
| T3.3 | SRT ထုတ် (Subtitle mode ကို အဆုံးထိ ရနိုင်) |
| T3.4 | error mapping (§7.2) + retry/backoff + breaker skeleton |
| T3.5 | SSE/poll endpoint `/api/jobs/{id}/events` + history list UI |
| T3.6 | LINK mode (yt-dlp) + `LINK_IP_BLOCKED` UX |
| **DoD** | ၁၀ မိနစ် ဗီဒီယို → SRT download ရ · provider ကျရှုံးလျှင် fallback · job ကျရှုံး → REFUND (I3) |
| **စမ်း** | `pnpm test tests/pipeline/*.spec.ts` + `pnpm ledger:audit` |

### M4 — Render ၃ လမ်း (၆ ရက်) ★ အခက်ဆုံး
| Task | အလုပ် |
|---|---|
| T4.1 | Look schema (§10.1) + ASS caption generator + font loading |
| T4.2 | server render (FFmpeg) + preset + timeout + preset 1080p cap |
| T4.3 | browser-hw render (WebCodecs + mp4-muxer) + visibility/OOM ကိုင်တွယ် |
| T4.4 | browser-wasm fallback (ffmpeg.wasm) |
| T4.5 | fallback ladder + JobEvent(warn) + `renderPath` မှတ် |
| T4.6 | `browser-render/complete` verification (sha256/size) → မကိုက်လျှင် server render |
| T4.7 | download-url (presigned, 30 min) + thumb + PostKit |
| **DoD** | ၃ လမ်းလုံး အလုပ်လုပ် · လမ်းတစ်ခု ဖျက်လျှင် အလိုအလျောက် ကျဆင်း · output ကို ffprobe ဖြင့် စစ်ပြီး စံချိန်ကိုက် |
| **စမ်း** | `pnpm test tests/render/ladder.spec.ts` · `ffprobe artifacts/out.mp4` |

### M5 — Credit & Payments (၅ ရက်) 💰
| Task | အလုပ် |
|---|---|
| T5.1 | wallet/ledger API + admin adjust + audit |
| T5.2 | plans pricing API + admin edit (live) |
| T5.3 | orders: KPay/WavePay/ThaiQR + proof upload + admin resolve |
| T5.4 | Stripe Checkout + webhook (idempotent) + mock mode guard |
| T5.5 | Wallet/Plans/Checkout UI ၃ ဘာသာ + QR ပြ + slip တင် |
| **DoD** | approve နှစ်ခါ → credit တစ်ခါ · reject → credit မတိုး · sum(ledger)=credits · Stripe webhook replay safe |
| **စမ်း** | `pnpm test tests/ledger/*.spec.ts tests/payments/*.spec.ts` |

### M6 — Editor / Look / Export + Manual mode (၆ ရက်)
| Task | အလုပ် |
|---|---|
| T6.1 | Studio wizard ၅ ဆင့် (Source → Mode → Voice/Lang → Look → Export) |
| T6.2 | Look controls (zoom/crop/mirror/speed/font/caption/bgm/logo) + preview |
| T6.3 | Voice ရွေး + preview (`/api/voices` + tts-preview) |
| T6.4 | Re-render (look ပြောင်း → ပြန်ထုတ်, `RERENDER_UNAVAILABLE` ကိုင်တွယ်) |
| T6.5 | Manual mode: BYOK keys UI + Gemini copy-paste flow + quote/usage |
| T6.6 | Library/History/Usage pages + retention countdown |
| **DoD** | AI/PRO/SUBTITLE/MANUAL ၄ mode အဆုံးထိ · manual mode တွင် ကုမ္ပဏီ key မသုံးကြောင်း log ဖြင့် သက်သေ · ၃ ဘာသာ ပြည့်စုံ |
| **စမ်း** | `pnpm e2e tests/e2e/all-modes.spec.ts` |

### M7 — Ops & Hardening & Launch (၄ ရက်)
| Task | အလုပ် |
|---|---|
| T7.1 | admin screens အားလုံး (§14.1) |
| T7.2 | system page: services/queue/disk/failed-by-step/breaker/maintenance/test-as-user |
| T7.3 | funnel + audit log |
| T7.4 | retention cron + disk sweep + ledger audit cron + alert (webhook) |
| T7.5 | security: IDOR suite အပြည့် · secret scan · rate limit စမ်း · load test ၅၀ concurrent |
| T7.6 | deploy (Dockerfile, migration job, backup, rollback doc) + runbook |
| **DoD** | §22 Acceptance Checklist အားလုံး ✅ · k6 ၅၀ concurrent တွင် error < 1% |
| **စမ်း** | `pnpm test:all && pnpm e2e && pnpm idor && k6 run load/smoke.js` |

### 17.1 Milestone မှီခိုမှု
```
M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7
              └──────┬────────┘
              M5 ကို M4 နှင့် တစ်ချိန်တည်း လုပ်နိုင် (အဖွဲ့ ၂ ဦးရှိလျှင်)
              M6 ကို M4 ပြီးပြီးချင်း စတင်နိုင် (M5 ကို စောင့်စရာ မလို)
```

---

## 18. QA Matrix (CI တွင် အလိုအလျောက် run ရမည်)

| # | စမ်းသပ်ချက် | အမျိုးအစား | မျှော်မှန်း |
|---|---|---|---|
| Q1 | email register/login/logout | api | 200 + cookie |
| Q2 | Google OAuth (mock token) | api | 302 + cookie |
| Q3 | CSRF မပါ mutating request | api | 403 AUTH_INVALID |
| Q4 | user A → user B job (GET/PUT/POST) | idor | 404 |
| Q5 | body ထဲ userId ပေး၍ job create | idor | လျစ်လျူရှု |
| Q6 | non-admin → /api/admin/* | idor | 403 |
| Q7 | 500 MB upload ကွန်နက်ရှင် ဖြတ် ၃ ခါ | upload | ဆက်ပြီး စီး |
| Q8 | offset လွဲ | upload | 409 + received |
| Q9 | size မကိုက် complete | upload | 400 UPLOAD_INCOMPLETE |
| Q10 | credit မလုံလောက် | ledger | 402 |
| Q11 | job ကျရှုံး | ledger | REFUND + sum ကိုက် |
| Q12 | COMMIT/REFUND နှစ်ခါ | ledger | တစ်ခါသာ |
| Q13 | approve နှစ်ခါ | payment | credit တစ်ခါ |
| Q14 | Stripe webhook replay | payment | တစ်ခါသာ |
| Q15 | provider ကျရှုံး → fallback | ai | ဆက်လုပ် |
| Q16 | browser render ကျရှုံး → server | render | DONE (path=server) |
| Q17 | expiry cron | retention | EXPIRED + artifact ဖျက် |
| Q18 | ၃ ဘာသာ ပြည့်စုံ (hard-coded string မရှိ) | e2e | i18n lint pass |
| Q19 | bundle ထဲ secret မပါ | sec | 0 match |
| Q20 | ၅၀ concurrent job create | load | error < 1% |

---

## 19. Deploy & Runbook

### 19.1 ပတ်ဝန်းကျင်
```
dev  : docker compose (postgres+redis) + pnpm dev
prod : 2 service — `web` (Next standalone) + `worker` (Node)
       1 managed Postgres · 1 managed Redis · S3/R2 bucket · CDN
       migration ကို deploy step တွင် `prisma migrate deploy` (web မတိုင်မီ)
```

### 19.2 Runbook (admin အတွက်)
```
· Job များ ရပ်နေလျှင် : /admin/system → queue workers စစ် → worker restart → retry
· Provider ကျရှုံးလျှင် : breaker state စစ် → admin system တွင် provider ပြောင်း (env)
· Disk ပြည့်လျှင် : /admin/system → disk sweep (dry run → run)
· ငွေလွှဲ မကိုက်လျှင် : /admin/orders → slip စစ် → approve/reject (note မဖြစ်မနေ)
· Credit လွဲမှားလျှင် : users/{id}/ledger → admin adjust (note) · `pnpm ledger:audit`
· ပြန်ဖျက်ရန် (rollback): previous image + `prisma migrate resolve` (destructive migration ကို v1 တွင် မလုပ်ရ)
```

### 19.3 ကုန်ကျစရိတ် ခန့်မှန်း (၁၀ မိနစ် ဗီဒီယို)
| အမျိုးအစား | ကုန်ကျ |
|---|---|
| STT (AssemblyAI ~$0.12/hr) | $0.02 |
| Translate (Gemini batch) | $0.005 |
| TTS (Edge) | $0.00 |
| Render (server, ၂ core ၃ မိနစ်) | $0.01 |
| Storage/egress (~150 MB) | $0.01 |
| **စုစုပေါင်း** | **≈ $0.045** |
| **ရောင်းဈေး (10 credits)** | ၅,၀၀၀ Ks/30 credits → **≈ $0.23** (margin ≈ 80%) |
| **Manual mode** | **$0.00** |

---

## 20. Risk Register

| # | အန္တရာယ် | ဖြစ်နိုင်ခြေ | ထိခိုက်မှု | ကာကွယ်မှု |
|---|---|---|---|---|
| R1 | Provider (AssemblyAI/Gemini) ပြတ် | မြင့် | မြင့် | fallback + breaker + BYOK |
| R2 | Link download IP ပိတ် | မြင့် | အလယ် | `LINK_IP_BLOCKED` + ဖိုင်တင် လမ်းညွှန် |
| R3 | Mobile render မအောင် (OOM/background) | မြင့် | မြင့် | server သို့ ကျဆင်း + UI သတိပေး |
| R4 | Credit လွဲမှား | အလယ် | မြင့် | ledger-only writes + daily audit (I1) |
| R5 | Payment လိမ် (slip အတု) | အလယ် | မြင့် | admin manual approve + reference/sender မဖြစ်မနေ |
| R6 | မူပိုင်ခွင့် တိုင်ကြားခံရ | အလယ် | မြင့် | retention ကာလတို + link mode သတိပေးချက် + takedown process |
| R7 | Server cost ထိန်းမရ | အလယ် | မြင့် | credit cap + concurrency + browser-first render |
| R8 | ဘာသာပြန် အရည်အသွေး ညံ့ | မြင့် | အလယ် | prompt contract + ယူဇာ ပြင်နိုင်သည့် review step |
| R9 | Free tier အလွဲသုံး (multi-account) | မြင့် | အလယ် | device+fingerprint + daily limit + admin denylist |

---

## 21. Agent Operating Protocol (AI agent အတွက် မဖြစ်မနေ)

### 21.1 အလုပ်လုပ်သည့် စည်းမျဉ်း
```
A1. အလုပ်စတင်တိုင်း ဤဖိုင်၏ §22 နှင့် လက်ရှိ milestone ၏ DoD ကို ပြန်ဖတ်ပါ။
A2. Milestone တစ်ခုကို အပြီးသတ်မှ နောက်တစ်ခု စပါ။ တစ်ချိန်တည်း ၂ ခု မလုပ်ပါနှင့် (အဖွဲ့ ၂ ဦး ရှိလျှင် မှတ်ချက်).
A3. ကုဒ်အသစ် မထည့်မီ — ဤစာတမ်းတွင် သတ်မှတ်ထားသည့် interface/schema အတိုင်း လုပ်ပါ။ ကွဲလွဲလို့ လိုအပ်လျှင်
    `docs/adr/NNN-<title>.md` တွင် ဆုံးဖြတ်ချက် + အကြောင်းရင်း ရေးပြီးမှ လုပ်ပါ။
A4. Dependency အသစ် ထည့်လျှင် — အမည်၊ ဗားရှင်း၊ အကြောင်းရင်း၊ အစားထိုး ရွေးချယ်စရာ — commit message တွင် ရေးပါ။
    (dependencies ၅ ခုထက် ပိုလျှင် တစ်ခါတည်း မထည့်ပါနှင့်)
A5. Test မရှိသည့် endpoint/function ကို "ပြီး" ဟု မမှတ်ပါ။ §18 QA matrix ကို ဖြည့်ပါ။
A6. Commit format: `M3/T03: pipeline stage runner + JobEvent`
A7. PR/commit တစ်ခုလျှင် ၆၀၀ line အောက် (ကျော်လျှင် ခွဲပါ).
A8. ဤဖိုင်ရှိ §22 checklist ကို ✅ ပြင်​ဖြည့်ပါ (တိုးတက်မှုကို မှတ်တမ်းတင်ရန်).
A9. လျှို့ဝှက် key များကို code/commit/log ထဲ ဘယ်တော့မှ မထည့်ပါနှင့် — `.env` သာ.
A10. Production data ကို မထိပါနှင့် — dev/test သာ (production migration ကို လူက အတည်ပြုရမည်).
```

### 21.2 ရပ်ပြီး မေးရမည့် အခြေအနေ (blocked protocol)
```
B1. ဤစာတမ်းတွင် ဆုံးဖြတ်ချက် မပါသော ကိစ္စ (ဥပမာ — pricing ပြောင်းရန်၊ provider အသစ်၊ UI အပြင်အဆင် ကြီးကြီး)
    → ရွေးချယ်စရာ ၂–၃ ခုဖြင့် မေးပါ (ကိုယ်တိုင် မဆုံးဖြတ်ပါနှင့်).
B2. External account/key လိုအပ် (Google OAuth, Stripe, KPay QR, AssemblyAI) → လိုအပ်သည့် တန်ဖိုးများ တောင်းပါ.
B3. Provider ၏ API ကို အမှန်တကယ် မခေါ်နိုင်သေးလျှင် → **adapter mock** ဖြင့် ဆက်လုပ်ပါ၊
    mock ကို `packages/ai/*/mock.ts` တွင် ထားပြီး env `AI_MOCK=true` ဖြင့်သာ သုံးပါ. DoD တွင် mock ဖြင့် pass ပြီးကြောင်း မှတ်ပါ.
B4. Security သို့မဟုတ် ငွေ ဆိုင်ရာ ကိစ္စတွင် သေချာမှု မရှိလျှင် → မလုပ်ဘဲ မေးပါ (N3/N4 ကို ချိုးဖောက်ခံရခြင်းထက် ကောင်း).
```

### 21.3 လုပ်ဆောင်ခွင့် မရှိသည့် အရာ (Do-not)
```
✗ §2 ၏ N1–N12 ကို ချိုးဖောက်ခြင်း
✗ credit/ledger ကို တိုက်ရိုက် UPDATE (ledger transaction မှလွဲ၍)
✗ provider SDK ကို route code ထဲ တိုက်ရိုက် ခေါ်ခြင်း (adapter မှလွဲ၍)
✗ Phase/scope ကို ကိုယ်တိုင် ချဲ့ခြင်း (voice clone, timeline editor စသည်)
✗ user key ကို ကုမ္ပဏီ အလုပ်တွင် သုံးခြင်း
✗ test ကို ဖျက်ခြင်း / skip လုပ်ခြင်း (skip လိုအပ်လျှင် ADR ဖြင့် မှတ်ပါ)
```

---

## 22. v1 Acceptance Checklist (နောက်ဆုံး စစ်ဆေးချက်)

### 22.1 ထုတ်ကုန်
- [ ] ၄ mode (AI / PRO / SUBTITLE / MANUAL) အားလုံး အဆုံးထိ အလုပ်လုပ်
- [ ] ၃ ဘာသာ UI (my/en/th) — hard-coded string 0
- [ ] ၆ ဘာသာ ထွက်ရှိ (my/en/th + နောက်ထပ် ၃ ခု)
- [ ] Voice ၂၀+ ရွေးနိုင် + preview
- [ ] Look controls (ratio/zoom/mirror/speed/font/caption/bgm/logo) အလုပ်လုပ်
- [ ] PostKit (title/desc/hashtag) + thumbnail 3:4 ထွက်
- [ ] Library/History/Usage/Wallet/Plans/Settings စာမျက်နှာ အားလုံး

### 22.2 အရည်အသွေး
- [ ] Q1–Q20 (၁၈) အားလုံး pass
- [ ] ၁၀ မိနစ် ဗီဒီယို ၁၀ ခု ဆက်တိုက် → ≥ 9 ခု အောင်မြင်
- [ ] Upload refresh-resume e2e pass
- [ ] Render ၃ လမ်း ကျဆင်းမှု စမ်းပြီး (hw → wasm → server)
- [ ] IDOR suite အားလုံး 404/403 (500 မရှိ)

### 22.3 ငွေ & လုံခြုံရေး
- [ ] `sum(ledger) === user.credits` (၁၀၀ user sample)
- [ ] hold/commit/refund သုံးခုလုံး တကယ့် job များဖြင့် စမ်းပြီး
- [ ] approve နှစ်ခါ → credit တစ်ခါ · reject → မတိုး
- [ ] Stripe webhook replay safe
- [ ] CSP/HSTS/nosniff header ရှိ · bundle ထဲ secret 0
- [ ] rate limit 429 ပြ · maintenance 503 ပြ

### 22.4 Ops
- [ ] Admin screen ၉ ခု အလုပ်လုပ်
- [ ] system page: queue/disk/breaker/failed-by-step ပြ
- [ ] retention cron + disk sweep + ledger audit cron run
- [ ] audit log တွင် admin လုပ်ဆောင်ချက် အားလုံး မှတ်
- [ ] runbook (§19.2) ရေးပြီး · deploy/rollback စမ်းပြီး

### 22.5 စာတမ်း
- [ ] README (setup ၅ command အတွင်း run နိုင်)
- [ ] `.env.example` ပြည့်စုံ
- [ ] ADR ဖိုင် (ကွဲလွဲချက် တိုင်း)
- [ ] API doc (`scripts/openapi.ts` မှ ထုတ်)
- [ ] Runbook + on-call checklist

---

## 23. Post-v1 Backlog (v1 တွင် မလုပ်ရ)

| အရာ | အကြောင်းရင်း နောက်မှ |
|---|---|
| Voice cloning | GPU/ဥပဒေရေးရာ ကုန်ကျမှု ကြီး |
| CapCut-style timeline | v1 ၏ look settings ဖြင့် ၈၀% ဖုံးလွှမ်းပြီး |
| Telegram Mini App | ဖြန့်ဖြူးရေး အဆင့် ၂ |
| Batch / API for channels | ယူဇာ တောင်းဆိုမှု ရှိမှ |
| Auto-post (TikTok/YouTube) | OAuth/policy ရှုပ်ထွေး |
| Team seats | v1 တွင် တစ်ဦးတည်း |
| AI thumbnail | ရိုးရိုး thumbnail ဖြင့် စ |
| Mobile app | PWA ဖြင့် စ |

---

## 24. ကုန်ကျစရိတ် (Build & Run Budget)

> ⚠️ ဈေးနှုန်းများသည် 2026-11 တွင် စစ်ဆေးထားသည် — ဝယ်မည့်အခါ ပြန်စစ်ပါ။

### 24.1 ဆောက်နေစဉ် (Build phase, ၂ လ) — လစဉ် ကုန်ကျ
| အမျိုးအစား | ရွေးချယ်မှု | ကုန်ကျ | မဖြစ်မနေ? |
|---|---|---|---|
| **AI coding agent** | Claude Code Pro / Cursor Pro | **$20/လ** (Pro) · Max/Ultra $100–200 | ✅ မဖြစ်မနေ |
| | Copilot | ~$10/လ | ရွေးချယ် |
| **STT key (စမ်းသပ်)** | AssemblyAI pay-as-you-go | ~$5 (လအတော် လုံ) | ✅ (manual mode စမ်းရန်) |
| **LLM key** | Gemini API (free tier ရှိ) | $0–5 | 🟡 |
| **DB / Queue** | local Docker (dev) | **$0** | — |
| **Storage** | local disk (dev) | **$0** | — |
| **CI** | GitHub Actions free 2,000 min | $0 | — |
| **Domain** | `.app` / `.com` | $12–15/**နှစ်** | ✅ (launch အတွက်) |
| **Hosting (အများသိစေရန် မဖြစ်မနေ မဟုတ်)** | Railway/Fly $5–20 · Hetzner VPS ~€4.5 | $0–20 | 🟡 staging အတွက် |
| **စုစုပေါင်း (အနည်းဆုံး)** | | **≈ $25–30/လ** | ၂ လ → **$50–60** |

### 24.2 Launch ပြီးနောက် (လစဉ် ကုန်ကျ)
| အမျိုးအစား | ယူဇာ ၁၀၀/လ | မှတ်ချက် |
|---|---|---|
| Hosting (web+worker) | $10–25 | Fly/Railway |
| Postgres + Redis (managed) | $0–15 | Neon/Upstash free tier ဖြင့် စ |
| Storage (R2) | $0–5 | 10 GB free · egress free |
| STT (AssemblyAI) | ≈ ၁၀၀ job × ၁၀ မိနစ် = ၁၆ နာရီ × $0.12 ≈ **$2** | အသုံးပြုမှုအလိုက် |
| Gemini (translate) | $1–3 | |
| TTS (Edge) | **$0** | |
| Agent subscription (ဆက်ပြင်ရန်) | $20–100 | လျှော့နိုင် |
| **စုစုပေါင်း** | **≈ $35–150/လ** | ဝင်ငွေ (Standard 90cr ≈ 12,000 Ks) နှင့် နှိုင်းယှဉ်ပါ |

### 24.3 ⚠️ Myanmar အတွက် လက်တွေ့ ကန့်သတ်ချက်
| အချက် | အခြေအနေ | ဖြေရှင်းနည်း |
|---|---|---|
| **Stripe** | မြန်မာ လုပ်ငန်း မဖွင့်နိုင် (restricted country) | v1 တွင် `payments.stripe:false` ထားပြီး **KPay/WavePay/ThaiQR + admin approve** ဖြင့်သာ ရောင်း · ကတ်လိုအပ်လျှင် နိုင်ငံခြား entity (ဥပမာ Stripe Atlas ~$500) နောက်မှ |
| **KPay / WavePay / Thai QR** | API မလို၊ QR + admin အတည်ပြု | **ကုန်ကျစရိတ် သုည** ✅ |
| **Domain** | `.app` သည် HTTPS မဖြစ်မနေ (built-in) | ကောင်း |
| **Provider signup** | AssemblyAI/Gemini သည် မြန်မာ ကတ် လက်ခံမှု မသေချာ | လိုအပ်လျှင် နိုင်ငံခြား ကတ်/VPN မဟုတ်ဘဲ မိတ်ဆွေ/အဖွဲ့ ကတ် |

### 24.4 ငွေ မကုန်ဘဲ ကုန်ကျသည့် "အချိန်" (အရေးကြီး)
| အရာ | ခန့်မှန်း |
|---|---|
| Agent ကုဒ်ရေးချိန် | ၂၆–၃၅ ရက် (တစ်ဦးတည်း) |
| **လူက စစ်ဆေးရမည့် အချိန်** (code review + ဖုန်းတွင် စမ်း) | **တစ်ရက် ၁–၂ နာရီ** — မဖြစ်မနေ |
| Real device စမ်းသပ်ရန် | Android ဖုန်း ၁ လုံး (ရှိပြီးသား ဖြစ်နိုင်) |
| Rework (provider quality / render) | ခန့်မှန်း +၂၀% |

### 24.5 အနှစ်ချုပ် တစ်ကြောင်း
> **ဆောက်ရန် လိုအပ်သည့် ငွေ ≈ $25–30/လ (agent $20 + API စမ်းသပ် $5) × ၂ လ + domain $15 ≈ $65–75။**
> Launch ပြီး လစဉ် ≈ $35–150 (ယူဇာ ၁၀၀ အထိ)။ **ကတ်ငွေပေးချေမှု (Stripe) မလိုဘဲ ရောင်းနိုင်သည်။**

---

## နောက်ဆက်တွဲ A — စတင်ရန် command အတိုချုပ်

```bash
# 1. တည်ဆောက်
pnpm create next-app apps/web --ts --tailwind --app
pnpm add -w -D typescript vitest @playwright/test prisma
pnpm add @prisma/client bullmq ioredis zod argon2 next-intl @tanstack/react-query mp4-muxer

# 2. M0 DoD စစ်
pnpm dev & curl -sI localhost:3000 | grep -i content-security-policy

# 3. M1 စစ်
pnpm test tests/api/auth.spec.ts

# 4. M2 စစ် (အရေးကြီး)
pnpm test tests/upload/resume.spec.ts

# 5. ငွေ စစ်
pnpm ledger:audit

# 6. အားလုံး
pnpm test:all && pnpm e2e && pnpm idor
```

## နောက်ဆက်တွဲ B — ဤအစီအစဉ်ကို ဘယ်လို ခြေရာခံမည်
```
· §17 Milestone တစ်ခုစီ၏ DoD checkbox ကို ✅ ပြင်
· §22 Acceptance Checklist ကို နောက်ဆုံးတွင် အပြည့် ✅
· ကွဲလွဲချက် တိုင်း → docs/adr/ ဖိုင်
· နေ့စဉ်: `pnpm ledger:audit && pnpm test:all` green ဖြစ်ရမည်
```

---

**စာတမ်း အဆုံး** · ALICE Recap v1 · 2026-11-16

# ALICE Recap — Project Handoff, Audit & Phone-Only APK Roadmap (`HANDOFF_REPORT.md`)

- **Last Updated:** 2026-12-20 *(Task 0A merged as `d2982a6`; Task 0B completed on `chore/task0b-prisma-baseline-migration`, awaiting CI green check)*
- **Repository:** `Phoesai/alice-recap`
- **Target Product Direction:** Phone-Only Android APK (**Capacitor + Native `FFmpegKit` + Foreground Service**) with a thin cloud backend (Auth, `PASS_30D` / `LIFETIME` license, `2-Device Lock`, Cloudflare Stream Relay). Heavy rendering moves off the 512 MB Render server onto the user's phone.

---

## 1. Repository Overview

ALICE Recap is a pnpm monorepo (`pnpm@12.21.0`, Node `>=20`) for a Burmese/English (`my` / `en`) video recap, subtitle, dubbing, and voiceover studio.

| Area | Path | Role |
|---|---|---|
| **Web App** | `apps/web` | Next.js 15 App Router frontend + API route handlers (`33` API domains under `apps/web/app/api/`) + Cloudflare OpenNext config (`wrangler.jsonc`, `open-next.config.ts`) |
| **Worker** | `apps/worker` | Standalone BullMQ worker (`dist/index.mjs`) + repeatable retention/ledger crons |
| **Core** | `packages/core` | Shared schemas, errors, i18n (`my`/`en`), look/render/pipeline rules, `NarrativePov` (`studio.ts`), voiceover/subtitle splitting, AI gateway helpers |
| **Database** | `packages/db` | Prisma 6 schema (`12` models, `9` enums), `migration_lock.toml` + `3` migrations (`20261120000000_init` baseline + `2` incremental), client (`createRequire` pattern), seed & admin bootstrap |
| **AI Layer** | `packages/ai` | Multi-provider STT/translate/TTS/recap/dubbing adapters, `key-pool.ts`, `gemini-models.ts`, `video-analyzer.ts`, circuit breaker, 30-day cache |
| **Pipeline** | `packages/pipeline` | `runner.ts`, `render-server.ts`, `media.ts`, `r2-client.ts`, `storage.ts`, `ops.ts`, `chunk-planner.ts`, `telegram.ts`, `voiceover.ts`, `byok-transfer.ts` |
| **Edge Relay** | `infra/cloudflare-worker` | Zero-dependency `stream-relay.js` Worker for edge media stream resolution |
| **Scripts** | `scripts/` | `render-build.mjs`, `render-start.mjs`, `secret-scan.mjs`, `ledger-audit.ts`, `openapi.ts`, `seed-admin.ts`, `check-headers.sh`, `start-local-worker.ps1` |
| **Guardrails** | `AGENTS.md` / `CLAUDE.md` | Persistent engineering invariants (512 MB Render limits, 4-tab `LookEditor` contract, 4 themes, Prisma static `createRequire`, no `@alice/core` root barrel in client components) |

---

## 2. Current Product Model (4 Modes + 3 Storytelling POVs)

Replacing the older 5-mode UI (`AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING`), the studio product model is consolidated into **4 clear user-facing modes** (preserving legacy backend DB enum values for backward compatibility):

| User-Facing Mode | Backend Mapping | What It Does |
|---|---|---|
| **1. Subtitle** | `SUBTITLE` | Translates and generates `.srt` / burned-in subtitles without voiceover. |
| **2. Voiceover** | `DUBBING` | Keeps full original video timeline; adds narration/dialogue voiceover + optional burned-in subtitles (`On/Off`). |
| **3. Recap** | `AI` / `PRO` | Condenses video + generates recap script + voiceover + optional burned-in subtitles (`On/Off`). |
| **4. Manual / Quick Editor** | `MANUAL` | Lets users bring existing local `.srt` + voiceover audio + video directly for editing, mixing, and export (no AI API quota needed; ideal for long videos and offline local rendering). |

Inside **Voiceover** and **Recap**, storytelling voice is selected via `NarrativePov` (already implemented in `packages/core/src/studio.ts`):
- **`third_person`** — Objective third-person storyteller/review voice.
- **`first_person`** — Character's own first-person voice.
- **`multi_character`** — Interactive `MALE` / `FEMALE` dialogue with `speakerLabel` (shows dual voice pickers only when selected).

Subtitles inside Voiceover/Recap follow the generated narration/dialogue script & timing via a single burn-in toggle (`On/Off`).

---

## 3. Phase 0 Status & Remaining Phone-Only APK Roadmap

### Completed in Task 0A (PR #143 — merged as `d2982a6`)
- [x] **`.github/workflows/ci.yml`:** Enforced strict `pnpm install --frozen-lockfile` and fixed mojibake (`plan Â§15.3 #8` → `plan §15.3 #8`).
- [x] **`scripts/secret-scan.mjs`:** Expanded regex patterns to catch AWS/R2 `AKIA...` keys and Telegram bot tokens in addition to `sk-`, `AIza`, and `gsk_`.
- [x] **`.env.example`:** Added active variables (`INLINE_QUEUE`, `ENABLE_SERVER_FFMPEG`, `RENDER_WORKER_SECRET`, `MAX_LINK_DOWNLOAD_BYTES`, `STREAM_RESOLVER_URL`, `STREAM_RELAY_SECRET`), standardized `AI_MOCK=false`, and labeled retired Stripe/credit variables as legacy.
- [x] **Docs Alignment:** Updated `HANDOFF_REPORT.md` and `README.md` to replace stale legacy details with the current 4-Mode + 3-POV + Phone-Only APK direction.

### Completed in Task 0B (`chore/task0b-prisma-baseline-migration` — PR open, awaiting CI green check)
- [x] **`packages/db/prisma/migrations/migration_lock.toml`:** Added `provider = "postgresql"`.
- [x] **`packages/db/prisma/migrations/20261120000000_init/migration.sql`:** Added initial baseline migration matching the pre-`20261209` schema (intentionally omitting `LicenseStatus`, `LicensePlan`, and the 4 license columns on `"User"`) so chronological execution runs cleanly on an empty Postgres DB: `20261120000000_init` → `20261209000000_commercial_license_devices` → `20261209010000_remove_user_keys`.
- [x] **`.github/workflows/ci.yml`:** Switched CI DB step from `pnpm db:push` to `pnpm --filter @alice/db exec prisma migrate deploy --schema prisma/schema.prisma`.
- [x] **Production Safety (`scripts/render-start.mjs`):** Intentionally kept `scripts/render-start.mjs` on `prisma db push` for now so existing production databases without `_prisma_migrations` history are not broken on deploy.

> **One-Time Production Cutover Note (before switching `scripts/render-start.mjs` to `prisma migrate deploy`):**
> On an existing production database that already has the current schema (created via `db push`) but no `_prisma_migrations` history, run:
> ```bash
> pnpm --filter @alice/db exec prisma migrate resolve --applied 20261120000000_init --schema prisma/schema.prisma
> pnpm --filter @alice/db exec prisma migrate resolve --applied 20261209000000_commercial_license_devices --schema prisma/schema.prisma
> pnpm --filter @alice/db exec prisma migrate resolve --applied 20261209010000_remove_user_keys --schema prisma/schema.prisma
> ```
> After confirming all 3 are marked applied in `_prisma_migrations`, `scripts/render-start.mjs` can safely switch to `prisma migrate deploy`.

### Remaining Phone-Only APK Tasks (Sequential)
- [ ] **Task 1 — Render Layer Abstraction (`apps/web/lib/render/ladder.ts`):** Add an `isNativeAndroid()` bridge interface while preserving existing WebCodecs / `ffmpeg.wasm` behavior on web. *Test:* PC Vitest + mock bridge + `AGENTS.md` baseline tests + typecheck.
- [ ] **Task 2 — Capacitor Android Shell:** Initialize `android/` wrapper loading `apps/web` UI (`my`/`en`, 4 themes, 4-tab `LookEditor`). *Test:* Install Debug APK on real phone; verify login, themes, tabs, and `localStorage` BYOK key persistence.
- [ ] **Task 3 — Local File Picker & App Cache (`content://` → private cache):** Bypass R2/server upload for phone-only local media. *Test:* Turn off internet and pick a 50–200 MB+ video; confirm preview & duration load locally.
- [ ] **Task 4 — Native `FFmpegKit` Plugin + Myanmar Fonts + ASS Burn-in:** Bundle Padauk/Noto fonts, support `collage_3stack`, logo masks, frame borders, `subOverBlur`, BGM sidechain ducking, and progress callbacks. *Test:* Render 15–30s sample clip; inspect Myanmar shaping and audio sync in Gallery/VLC.
- [ ] **Task 5 — Android Foreground Service + WakeLock:** Persistent notification `%` progress + Cancel button so rendering survives screen-off/backgrounding. *Test:* Render 5–10 min clip with screen off; confirm full MP4 output.
- [ ] **Task 6 — Direct Link Download (`stream-relay.js`) & TTS:** Deploy Cloudflare Worker `stream-relay.js` for direct phone downloads; wire `Gemini TTS` direct call / thin `Edge TTS` endpoint. *Test:* Download YouTube/TikTok link locally and verify TTS output.
- [ ] **Task 7 — `2-Device Lock` + Save/Share + Signed Release APK:** Wire Android device ID to `PASS_30D` / `LIFETIME` license API; add Gallery save/share. *Test:* Verify 2 phones pass / 3rd phone blocked + end-to-end `Subtitle`, `Voiceover`, `Recap`, `Manual` exports.
- [ ] **Task 8 (Post-MVP Optional):** Baseline existing prod DB via `prisma migrate resolve --applied` and switch `scripts/render-start.mjs` to `prisma migrate deploy`; update `docs/RUNBOOK.md` for APK ops; replace `apps/worker` stub lint script with ESLint; prune retired `410` Stripe/credit env vars; add `keep-alive.yml` failure alerting.

---

## 4. Remaining Open Audit Notes

| Severity | Item | Location |
|---|---|---|
| **MEDIUM** | `scripts/render-start.mjs` still runs `prisma db push` until existing production DBs are baselined with `prisma migrate resolve --applied` (CI now uses `prisma migrate deploy` in Task 0B). | `scripts/render-start.mjs` |
| **MEDIUM** | `docs/RUNBOOK.md` still reflects the older Oracle VM + `docker-compose.prod.yml` setup. | `docs/RUNBOOK.md` |
| **MEDIUM** | `Dockerfile` omits `python3`, `edge-tts`, and Myanmar/Unicode fonts present in `Dockerfile.render` (only relevant if deploying `docker-compose.prod.yml`). | `Dockerfile`, `Dockerfile.render` |
| **LOW** | `apps/worker/package.json` uses a stub lint echo; Playwright E2E is not configured; `keep-alive.yml` uses `\|\| true`. | `apps/worker/package.json`, `package.json`, `.github/workflows/keep-alive.yml` |

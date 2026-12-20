# ALICE Recap — v1

Burmese / English **video recap + subtitle + voiceover** studio.
Turn a video into a recap video, dubbed voiceover, burned-in captions, or edit local
`.srt` + voiceover files directly — with a **Commercial BYOK App Shell** (`30-Day Pass` /
`Lifetime` license + `2-Device Lock` + local-only browser `localStorage` Two-Tier API Key Vault),
Cloudflare R2 direct uploads, and a browser-first render ladder (moving toward a **Phone-Only
Android APK** via Capacitor + native `FFmpegKit`).

- **Latest audit, 4-Mode/3-POV spec & APK roadmap:** [`HANDOFF_REPORT.md`](HANDOFF_REPORT.md) (`2026-12-20`)
- **Specification (authoritative):** [`docs/ALICE-RECAP-V1-PLAN-EN.md`](docs/ALICE-RECAP-V1-PLAN-EN.md)
- **Burmese edition:** [`docs/ALICE-RECAP-V1-PLAN.md`](docs/ALICE-RECAP-V1-PLAN.md)
- **Cloudflare R2 CORS setup:** [`docs/CLOUDFLARE-R2-CORS.md`](docs/CLOUDFLARE-R2-CORS.md)
- **Stream Relay Worker:** [`infra/cloudflare-worker/README.md`](infra/cloudflare-worker/README.md)
- **Architecture decisions:** [`docs/adr/`](docs/adr/)
- **Ops & Incident Runbook:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- **Historical M7 snapshot:** [`docs/M7-CHECKLIST.md`](docs/M7-CHECKLIST.md) (historical record; verify against live CI/deployment checks)

---

## Product Modes (4 Modes + 3 Storytelling POVs)

- **Subtitle** (`SUBTITLE`) — Subtitle translation & `.srt` / burn-in export.
- **Voiceover** (`DUBBING`) — Full-length video timeline + narration/dialogue voiceover + optional burned-in subtitles (`On/Off`).
- **Recap** (`AI` / `PRO`) — Condensed video + recap script + voiceover + optional burned-in subtitles (`On/Off`).
- **Manual / Quick Editor** (`MANUAL`) — Direct local `.srt` + voiceover audio + video editing/mixing/export without consuming AI API quota (ideal for long videos and offline local rendering).

Inside **Voiceover** and **Recap**, storytelling voice uses `NarrativePov` (`packages/core/src/studio.ts`):
- `third_person` — Objective storyteller/review voice.
- `first_person` — Character's own first-person voice.
- `multi_character` — Interactive `MALE` / `FEMALE` dialogue with `speakerLabel`.

*(Legacy backend enum values `AI`, `PRO`, `SUBTITLE`, `MANUAL`, `DUBBING` remain in Prisma for backward compatibility.)*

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
packages/core            error codes · look/render schema · NarrativePov (`studio.ts`) · i18n (`my` / `en`) · upload · pipeline rules
packages/db              Prisma schema (12 models, 9 enums), 2 incremental migrations, client, seed
infra/cloudflare-worker  Zero-dependency Cloudflare Worker stream relay (`stream-relay.js`)
scripts                  render-build.mjs · render-start.mjs · check-headers.sh · ledger-audit.ts · seed-admin.ts · openapi.ts · secret-scan.mjs · start-local-worker.ps1
docs                     plan (EN + MY), ADRs, R2 CORS guide, runbook & audit reports
```

**Import rule:** `apps/web/app/api/**` never talks to Prisma directly — it calls
service functions in `packages/*`. Client (`"use client"`) components must import browser-safe leaf modules from `@alice/core/*` rather than the root `@alice/core` barrel (see `AGENTS.md`).

---

## Deployment Topologies

1. **Phone-Only Android APK (Target Direction)** — Capacitor wrapper + native `FFmpegKit` (libass + Myanmar fonts) + Foreground Service; keeps Auth, License (`2-Device Lock`), and `stream-relay.js` as a thin cloud layer while moving rendering & media storage to the phone. See [`HANDOFF_REPORT.md`](HANDOFF_REPORT.md) Tasks 1–7.
2. **Render Free (`512 MB RAM`)** — `render.yaml` + `Dockerfile.render` + `scripts/render-start.mjs` with `INLINE_QUEUE=true`, `ENABLE_SERVER_FFMPEG=false`, `WORKER_CONCURRENCY=1`, and `NODE_OPTIONS=--max-old-space-size=256`.
3. **Cloudflare OpenNext** — `apps/web/wrangler.jsonc` + `apps/web/open-next.config.ts` (`pnpm --filter @alice/web build:cf` / `deploy:cf`), delegating worker traffic to `RENDER_WORKER_URL` and skipping oversized `>25 MiB` `ffmpeg-core.wasm` in favor of the pinned CDN fallback.
4. **Production Docker Compose** — `docker-compose.prod.yml` + `Caddyfile` (`caddy`, `web`, `worker`, `postgres`, `redis`). *(Standard `Dockerfile` omits `edge-tts`/`python3` and Myanmar/Unicode fonts present in `Dockerfile.render`.)*
5. **Local PC Worker** — Windows launcher `scripts/start-local-worker.ps1` (optional `cloudflared` tunnel).

## Automated Checks & CI

```bash
pnpm test:all          # typecheck + unit/IDOR tests + openapi + web build + secret scan
pnpm openapi           # -> artifacts/openapi.json
k6 run -e BASE_URL=http://127.0.0.1:3000 load/smoke.js
```

> Note: `.github/workflows/ci.yml` enforces `--frozen-lockfile` and runs Prisma validate/generate, `db:push` (until an initial baseline migration is added), seed, typecheck, Vitest/IDOR tests, web build, ledger audit, and expanded `secret:scan`. `.github/workflows/keep-alive.yml` pings `/api/health` every 10 minutes during `0-17` UTC.

---

## Security ground rules (non-negotiable)

1. Authorization comes from the session only — never from `userId` in a body/query.
2. Session token in an httpOnly cookie; never in `localStorage`.
3. User BYOK keys live in browser `localStorage` only — never persisted in the server database (`UserKey` removed).
4. Uploads use direct browser-to-R2 presigned `PUT` (or local phone storage in APK); never buffer >=200 MB raw videos through server memory.
5. No deploy without security headers wired in middleware and explicit admin bootstrap credentials (`SESSION_SECRET` >=32 chars, distinct `ENCRYPTION_KEY`, 12+ char `SEED_ADMIN_PASSWORD`).

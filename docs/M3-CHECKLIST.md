# M3 — Pipeline (`probe → extract → STT → translate → SRT`) · Completion Report

- **Milestone:** M3 (plan §9, §11, §14.2 & §17)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note (AI_MOCK=true):** Passed with deterministic mocks in `packages/ai/src/mock.ts` plus mocked HTTP provider fault-injection tests for Groq, AssemblyAI, and Gemini adapters (plan §21.2 B3).

## Definition of Done (plan §17 M3)

| Requirement | Evidence | Result |
|---|---|---|
| BullMQ worker + stage runner + `JobEvent` + progress | `apps/worker/src/index.ts`, `packages/pipeline/src/runner.ts`, `apps/web/lib/queue.ts` (BullMQ when `REDIS_URL` is set, automatic async in-process runner when `REDIS_URL` is unset), state machine `assertValidTransition()` (I5) | ✅ |
| Stages `probe → extract → transcribe → translate → recap-script → captions` | `packages/pipeline/src/media.ts` (`ffprobe` / `ffmpeg` / `yt-dlp` via `execFile` + `AI_MOCK` fallback) & `packages/core/src/pipeline.ts` | ✅ |
| Provider registry + fallback + circuit breaker + batching/cache | `packages/ai/src/{registry,circuit-breaker,translate-cache,mock}.ts`, `stt/{groq,assemblyai}.ts`, `translate/{gemini,groq}.ts`, `recap/script.ts` (batch 50, Zod + contiguous index check + 2 retries, 5 failures/5m → OPEN 10m, 30-day translation cache, BYOK isolation) | ✅ |
| SRT output (`SUBTITLE` end-to-end) | UTF-8 LF SRT (`≤ 2` lines, `≤ 35` chars MY/TH, `≤ 42` EN) + `COMMIT (0)` ledger settlement + signed short-TTL download (`/api/jobs/[id]/download-url` & `/download`) | ✅ |
| Error mapping, retry & `REFUND` (I3) | `POST /api/jobs/[id]/retry`, `POST /api/jobs/[id]/process`, `GET /api/jobs/[id]/events`, `AbortSignal` on cancel, automatic `REFUND` (`settle:<jobId>`) on terminal failure | ✅ |
| `LINK` mode & `LINK_IP_BLOCKED` UX | `yt-dlp` probe + SSRF allowlist + `LINK_IP_BLOCKED` guidance + link submission tab & live 2s polling / SRT download / retry UI in `/studio` | ✅ |
| Pipeline & AI unit/integration tests | `pnpm test tests/pipeline/pipeline.spec.ts` (**4 tests**), `packages/ai/tests/registry.test.ts` (**5 tests**), `packages/core/tests/pipeline.test.ts` (**3 tests**) | ✅ |
| Security & IDOR (§15.3 #1–#6) | `pnpm idor` (`tests/idor/jobs.spec.ts`: cross-user `404` on `/events`, `/process`, `/retry`, `/download-url`; stolen signed download URL → `403 FORBIDDEN`) | ✅ |
| Full test + typecheck + build | `pnpm test` (**13 files, 57 tests**), `pnpm -r typecheck` (6 packages), `pnpm --filter @alice/web build` (28 routes) | ✅ |

## Delivered files

- `packages/core/src/pipeline.ts`, `packages/core/tests/pipeline.test.ts`, updated `packages/core/{src/index.ts,package.json}`
- `packages/ai/` (`src/{types,circuit-breaker,translate-cache,mock,registry,index}.ts`, `stt/{groq,assemblyai}.ts`, `translate/{common,gemini,groq}.ts`, `recap/script.ts`, `tests/registry.test.ts`)
- `packages/pipeline/` (`src/{storage,media,runner,index}.ts`)
- `apps/worker/` (`package.json`, `src/index.ts`)
- `apps/web/` (`next.config.mjs`, `lib/{storage,jobs,queue,download-token}.ts`, `components/StudioUploader.tsx`, `app/page.tsx`, `app/api/jobs/{route,[id]/route,[id]/cancel/route,[id]/source/complete/route,[id]/process/route,[id]/events/route,[id]/retry/route,[id]/download-url/route,[id]/download/route}.ts`)
- `packages/core/i18n/{en,my,th}.json`, `vitest.config.ts`, `tests/helpers/mock-db.ts`, `tests/idor/jobs.spec.ts`, `tests/pipeline/pipeline.spec.ts`

## Next (M4 — Three Render Paths)

- Look-to-ASS caption generator + server FFmpeg render + WebCodecs hardware render + ffmpeg.wasm fallback + fallback ladder + thumbnail & PostKit

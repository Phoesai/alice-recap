# M2 — Resumable 10 MB Upload + Audio-only Extract · Completion Report

- **Milestone:** M2 (plan §8 & §17)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3

## Definition of Done (plan §17 M2)

| Requirement | Evidence | Result |
|---|---|---|
| Job create + list + get + delete + cancel | `POST/GET /api/jobs`, `GET/DELETE /api/jobs/[id]`, `POST /api/jobs/[id]/cancel` | ✅ |
| Resumable 10 MB chunk upload + complete | `GET/PUT /api/jobs/[id]/source?offset=N` + `POST /api/jobs/[id]/source/complete` + crash-safe `appendAtOffset()` | ✅ |
| Magic-byte media validation (`415`) & SSRF allowlist | `packages/core/src/upload.ts` (`mp4`, `mov`, `webm/ebml`, audio `wav/ogg/mp3/aac`) + `isAllowedSourceUrl()` | ✅ |
| Plan limits + credit `HOLD` / `REFUND` invariants | Free >10 min → `402 PLAN_LIMIT_VIDEO_LENGTH`; Free non-manual → `402 PLAN_MANUAL_ONLY`; daily cap & concurrency → `429`; atomic `HOLD` on create & single `REFUND` (`settle:<jobId>`) on cancel/delete + `.storage/jobs/<id>` cleanup | ✅ |
| Client resumable uploader (`localStorage`) + audio extract | `apps/web/lib/upload.ts` (`alice_upl:*` key, `409` offset sync, exponential backoff `800ms*2^n` up to 6 retries) + `apps/web/lib/audio-extract.ts` (16 kHz mono WAV Web Audio extract with graceful full-video fallback) | ✅ |
| Studio UI + MY/EN/TH i18n | `apps/web/app/studio/page.tsx`, `apps/web/components/StudioUploader.tsx`, `Navbar` Studio link, `packages/core/i18n/{my,en,th}.json` | ✅ |
| Resume & interruption tests (§15.3 #2) | `pnpm test tests/upload/resume.spec.ts` (**3 tests**: 3-interruption resume across `503`/abort/`409` with byte-for-byte match, exact 10 MB chunk boundary + `415`/`413`/`400`, free caps & ledger `HOLD`/`REFUND` `net=0`) | ✅ |
| Job IDOR isolation (§15.3 #3) | `pnpm idor` (`tests/idor/jobs.spec.ts` — User B gets `404` on every `/api/jobs/[id]*` route; injected `userId` ignored) | ✅ |
| Full test + typecheck + build | `pnpm test` (**10 files, 45 tests**), `pnpm -r typecheck` (4 packages), `pnpm --filter @alice/web build` (23 routes) | ✅ |

## Delivered files

- `packages/core/src/upload.ts`, updated `packages/core/src/index.ts`, `packages/core/package.json`, `vitest.config.ts`
- `apps/web/lib/{storage,jobs,upload,audio-extract}.ts`, updated `apps/web/lib/env.ts`
- `apps/web/app/api/jobs/route.ts`, `apps/web/app/api/jobs/[id]/route.ts`, `apps/web/app/api/jobs/[id]/cancel/route.ts`, `apps/web/app/api/jobs/[id]/source/route.ts`, `apps/web/app/api/jobs/[id]/source/complete/route.ts`
- `apps/web/components/StudioUploader.tsx`, `apps/web/app/studio/page.tsx`, updated `Navbar.tsx` & `app/page.tsx`
- `packages/core/i18n/{my,en,th}.json` — Studio & job status strings in MY/EN/TH
- `tests/helpers/mock-db.ts` (extended with `job`, `jobEvent`, `ledgerEntry`, `$transaction`), `packages/core/tests/upload.test.ts`, `tests/upload/resume.spec.ts`, `tests/idor/jobs.spec.ts`

## Next (M3 — Pipeline: STT → Translate → SRT)

- `packages/ai/` adapter contracts + deterministic `AI_MOCK=true` + free Groq Whisper & Gemini Flash-Lite adapters
- `apps/worker/` BullMQ pipeline stages (`probe` → `extract` → `stt` → `translate` → `srt`) + job progress & `HOLD` → `COMMIT`/`REFUND` settlement

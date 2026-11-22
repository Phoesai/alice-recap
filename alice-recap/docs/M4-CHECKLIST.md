# M4 — Three Render Paths (`browser-hw → browser-wasm → server`) · Completion Report

- **Milestone:** M4 (plan §9.5, §10, §11 & §17)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note (AI_MOCK=true):** Tested with deterministic mock TTS WAV + MP4 stubs when local `ffmpeg`/`edge-tts` binaries are absent, plus full ISO-BMFF MP4 verification and fault-injected 3-path ladder integration tests.

## Definition of Done (plan §17 M4)

| Requirement | Evidence | Result |
|---|---|---|
| Shared render helpers, ASS captions, PostKit, font/voice catalogs | `packages/core/src/render.ts` (`FONTS_CATALOG` 6 fonts, `VOICES_CATALOG` 20 voices, `resolveRenderDimensions`, `segmentsToAss`, `buildServerFfmpegFilter`, `generatePostKit`) + `packages/core/tests/render.test.ts` (**5 tests**) | ✅ |
| TTS adapters + fallback + `sha256` cache | `packages/ai/src/tts/{edge,gemini}.ts`, valid PCM WAV in `packages/ai/src/mock.ts`, `synthesizeTts()` (`edge → gemini` + 30-day `sha256(voice+text)` cache) + `packages/ai/tests/registry.test.ts` (**6 tests**) | ✅ |
| Server render, thumbnail (1080×1440 JPEG), PostKit & verification | `packages/pipeline/src/render-server.ts` (`renderServerVideo`, `renderThumbnailJpeg`, `verifyBrowserRenderedMp4`), `tts` & `render` stages in `packages/pipeline/src/runner.ts` (`AWAITING_BROWSER_RENDER` handoff for `AI`/`PRO`) | ✅ |
| Client 3-path render ladder (`browser-hw → browser-wasm → server`) | `apps/web/lib/render/{mp4-muxer-lite,browser-hw,browser-wasm,ladder}.ts` (WebCodecs H.264 + Canvas captions + Page Visibility pause/resume + OOM trap + pure-TS ISO-BMFF MP4 muxer + self-hosted `ffmpeg.wasm` hook + `/render/fallback`) | ✅ |
| M4 API routes & Studio integration | `GET /api/{fonts,voices}`, `GET /api/jobs/[id]/{source-url,source-media}` (Range + `CORP: same-origin`), `POST /api/jobs/[id]/browser-render/{upload,complete}` (SHA-256 + byte size + MP4 verify + `422` auto server fallback), `POST /api/jobs/[id]/render/fallback`, updated `apps/web/components/StudioUploader.tsx` & i18n (`my`/`en`/`th`) | ✅ |
| Ladder & security verification | `tests/render/ladder.spec.ts` (**4 tests**: catalogs/Range, Path 1 `browser-hw`, Path 1→2 `browser-wasm`, forged MP4 rejection `422` → Path 3 `server`), `pnpm idor` (`tests/idor/jobs.spec.ts` covers M4 routes & stolen `source-media` token → `403 FORBIDDEN`) | ✅ |
| Full test + typecheck + build + headers | `pnpm test` (**15 files, 67 tests**), `pnpm idor` (**2 files, 2 tests**), `pnpm -r typecheck` (6 packages), `pnpm --filter @alice/web build` (35 routes, 0 warnings), `/studio` `200` with `COEP: credentialless`, unauth `401 AUTH_REQUIRED` | ✅ |

## Delivered files

- `packages/core/src/render.ts`, `packages/core/tests/render.test.ts`, updated `packages/core/{src/index.ts,package.json,i18n/{en,my,th}.json}`
- `packages/ai/src/tts/{edge,gemini}.ts`, updated `packages/ai/src/{mock,registry,index}.ts`, `packages/ai/tests/registry.test.ts`
- `packages/pipeline/src/render-server.ts`, updated `packages/pipeline/src/{runner,index}.ts`
- `apps/web/lib/render/{mp4-muxer-lite,browser-hw,browser-wasm,ladder}.ts`, updated `apps/web/lib/{download-token,jobs,upload}.ts`
- `apps/web/app/api/{fonts,voices}/route.ts`, `apps/web/app/api/jobs/[id]/{source-url,source-media,render/fallback,browser-render/upload,browser-render/complete,download-url,download}/route.ts`
- `apps/web/components/StudioUploader.tsx`, `tests/render/ladder.spec.ts`, `tests/idor/jobs.spec.ts`, `vitest.config.ts`

## Next (M5 — Credit Ledger, Top-up Orders & Admin Approval)

- Packages/wallet UI, KPay / WavePay / Thai QR manual payment orders + transfer slip upload, admin order queue + atomic approve/reject credit top-up, and retention sweeper.

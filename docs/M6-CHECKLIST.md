# M6 — Studio 5-Step Wizard, Look Live Preview, Re-render, BYOK Manual Flow & Library Retention · Completion Report

- **Milestone:** M6 (plan §7.1–§7.3, §10.1, §11, §14.1, §17 M6, Q18)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note:** All AI / BYOK tests run offline with `AI_MOCK=true` plus explicit `aiMock: false` + injected `fetchImpl` tests proving user-key-only isolation (Invariant I2).

## Definition of Done (plan §17 M6)

| Requirement | Evidence | Result |
|---|---|---|
| Core AES-256-GCM BYOK encryption + manual prompt/parser | `packages/core/src/{crypto,manual}.ts` (`encryptApiKey` / `decryptApiKey`, `buildManualGeminiPrompt`, `parseManualTranslatedSubmission`, `buildManualQuote`, `computeRetentionInfo`, `canRerenderJob`) + `packages/core/tests/{crypto,manual}.test.ts` (**5 tests**) | ✅ |
| OpenRouter BYOK adapter & key validator (`validateProviderApiKey`) | `packages/ai/src/translate/openrouter.ts`, `packages/ai/src/registry.ts` (`resolveTranslateChain` `user-openrouter`, `aiMock && !fetchImpl` simulation, 10 s key validation) | ✅ |
| Pipeline BYOK isolation (I2) & zero-credit Look re-render | `packages/pipeline/src/runner.ts` (`resolveUserKeysFromDb` gated to `job.mode === "MANUAL"`, `JobEvent.meta.usedUserKey`, `rerenderJobWithLook` updating Look/SRT/ASS/PostKit/MP4 on `DONE` jobs with 0 extra credits & `409 RERENDER_UNAVAILABLE` when expired/cleaned) | ✅ |
| Studio 5-Step Wizard + Live Look Preview + Voice Preview | `apps/web/components/{StudioWizard,LookEditor}.tsx` (Step 1 Source, Step 2 Mode & Language, Step 3 Voice + `POST /api/voices/preview`, Step 4 Live Canvas 16:9/9:16/1:1/4:5 Look Editor + `PUT /api/me/preferences`, Step 5 Review & Create + In-App Browser Notice), `StudioUploader.tsx` re-export | ✅ |
| Re-render + Manual Workspace (BYOK + Gemini Copy-Paste) | `POST /api/jobs/[id]/rerender`, `POST /api/jobs/[id]/manual/{translate-with-key,translation}`, `POST /api/manual/translate-with-key`, `GET /api/manual/{quote,usage}`, `apps/web/components/ManualWorkspace.tsx` (`/manual`) | ✅ |
| Settings BYOK Keys + Library Retention Countdown + Usage | `GET /api/keys`, `PUT|DELETE /api/keys/[provider]`, `POST /api/keys/[provider]/test`, `GET|PUT /api/me/preferences`, `GET /api/storage`, `POST /api/storage/cleanup`, `apps/web/components/{SettingsPanel,LibraryPanel,UsagePanel}.tsx`, `apps/web/app/{settings,library,jobs,usage}/page.tsx` | ✅ |
| 3-locale i18n parity (`my` / `en` / `th`) | `packages/core/i18n/{en,my,th}.json` + `tests/manual/byok-rerender.spec.ts` key-parity assertion (**100% matching keys**) | ✅ |
| Security & IDOR (§15.3) | `apps/web/middleware.ts` + `lib/security-headers.ts` (per-request CSP `nonce` so Next.js 15 hydration runs with strict CSP; no `'unsafe-inline'`), `lib/session.ts` (`isSecureRequest`), `tests/idor/jobs.spec.ts` cross-user `/rerender`, `/manual/translation`, `/manual/translate-with-key` → `404 JOB_NOT_FOUND` | ✅ |
| Full typecheck + test + IDOR + build + live smoke | `pnpm -r typecheck` (6 packages), `pnpm test` (**21 files, 85 tests**), `pnpm idor` (**2 files, 2 tests**), `pnpm --filter @alice/web build` (**68 routes**, 0 warnings), live `next dev` & `next start` nonce verification + `/studio`, `/manual`, `/settings`, `/library`, `/jobs`, `/usage` `200`, unauth `401`, missing-CSRF `403` | ✅ |

## Delivered files

- `packages/core/src/{crypto,manual,index}.ts`, `packages/core/package.json`, `packages/core/i18n/{en,my,th}.json`, `packages/core/tests/{crypto,manual}.test.ts`
- `packages/ai/src/translate/openrouter.ts`, `packages/ai/src/{index,registry}.ts`
- `packages/pipeline/src/runner.ts`
- `apps/web/lib/{env,keys}.ts`, `apps/web/components/{LookEditor,StudioWizard,StudioUploader,ManualWorkspace,SettingsPanel,LibraryPanel,UsagePanel,Navbar}.tsx`, `apps/web/app/{page.tsx,manual/page.tsx,settings/page.tsx,library/page.tsx,jobs/page.tsx,usage/page.tsx}`
- `apps/web/app/api/{voices/preview,keys,keys/[provider],keys/[provider]/test,manual/quote,manual/usage,manual/translate-with-key,me/preferences,storage,storage/cleanup}/route.ts`, `apps/web/app/api/jobs/[id]/{route,rerender/route,manual/translation/route,manual/translate-with-key/route}.ts`
- `tests/helpers/mock-db.ts`, `tests/manual/byok-rerender.spec.ts`, `tests/idor/jobs.spec.ts`

## Next (M7 — Admin Ops Console, Retention Cron, Hardening & Launch Readiness)

- Admin Ops (`admin/system`, queue/circuit-breaker status, retention sweep runner), security/load/e2e Playwright sweep, OpenAPI spec generation, final pre-launch hardening & deployment checklist.

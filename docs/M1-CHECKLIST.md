# M1 — Auth & Session · Completion Report

- **Milestone:** M1 (plan §17)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3

## Definition of Done (plan §17 M1)

| Requirement | Evidence | Result |
|---|---|---|
| Register / Login / Logout / Me | `/api/auth/{register,login,logout,me}` + `/login`, `/register`, `/account` UI | ✅ |
| Password hashing & change | Fixed scrypt `$`-part parsing in `packages/core/src/passwords.ts`; added `/api/auth/password/change` revoking other sessions | ✅ |
| Session fixation blocked | `createSessionAndRotate()` deletes prior `alice_session` and issues a fresh 64-hex token | ✅ |
| CSRF double-submit enforced | `verifyCsrf()` rejects missing/mismatched `X-CSRF-Token` with `403 AUTH_INVALID` | ✅ |
| Google OAuth PKCE | `/api/auth/google/{start,callback}` with `S256`, HMAC-signed `alice_oauth` state, `email_verified` check, open-redirect sanitization | ✅ |
| Rate limit + guards | Upstash REST sliding-window support (`rateLimitAsync`) with graceful in-process fallback; banned/maintenance guards; `requireAdmin()` | ✅ |
| Attack tests (§15.3 #3 & M1) | `pnpm test tests/api/auth.spec.ts` (7 tests) & `pnpm idor` (non-admin → `/api/admin/*` → `403`) | ✅ |
| Full test + typecheck + build | `pnpm test` (**7 files, 38 tests**), `pnpm -r typecheck` (4 packages), `pnpm --filter @alice/web build` | ✅ |

## Delivered files

- `apps/web/lib/{auth,csrf,http,client-api}.ts`, updated `env.ts` & `rate-limit.ts`
- `apps/web/middleware.ts` — async rate-limit hook + readable `alice_csrf` cookie bootstrap
- `apps/web/app/api/auth/{register,login,logout,me,password/change,google/start,google/callback}/route.ts`
- `apps/web/app/api/admin/{dashboard,system,maintenance}/route.ts`
- `apps/web/components/{Navbar,AuthForm,AccountPanel,AdminPanel}.tsx`
- `apps/web/app/{login,register,account,admin}/page.tsx` + updated `layout.tsx` & `page.tsx`
- `packages/core/i18n/{my,en,th}.json` — translated auth/account/admin strings in all 3 locales
- `tests/helpers/mock-db.ts`, `tests/api/auth.spec.ts`, `tests/idor/admin.spec.ts`, `packages/core/tests/passwords.test.ts`
- Also fixed `apps/web/next.config.mjs` (monorepo Prisma query engine resolution + root `.env` fallback) and `pnpm-workspace.yaml` (`allowBuilds`).

## Next (M2 — Resumable Upload)

- `POST /api/jobs` (admission + HOLD ledger tx), `PUT/GET /api/jobs/{id}/source`, `POST /api/jobs/{id}/source/complete`
- Magic-byte file validation (mp4/mov/mkv/webm) + client `lib/upload.ts` + ffmpeg.wasm audio-only extract

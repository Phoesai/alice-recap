# Full-Application Audit Report

**Branch:** `arena/93f630ef-alice-recap`  
**Audit date:** 2026-12-07  
**Status:** Focused audit completed for browser-render parity and selected integration surfaces; the full application was not exhaustively exercised in a real browser or production-like environment.

## Executive summary

The review traced the client render ladder and compared its Canvas/WebCodecs and `ffmpeg.wasm` paths with the shared/server FFmpeg graph. The largest confirmed parity gap was that `ffmpeg.wasm` did not include configured BGM and did not tempo-adjust source audio for PRO clips whose output duration differed from source duration. The WebCodecs path also lacked parity for several FFmpeg-only Look features. Those jobs now route to WASM, with the existing server fallback retained. A requested custom TTF/OTF that cannot be fetched now fails the WASM attempt instead of silently rendering in a fallback font.

Targeted parity tests cover the shared FFmpeg graph and render ladder. No live browser render was run, so encoded visual/audio output has not been independently inspected in a browser.

## Browser render parity matrix

| Feature | Finding | Change / status |
|---|---|---|
| `collage_3stack` hook, middle grade, bottom scene | WASM uses the shared final ASS generation and its three-strip graph; captions/hooks/logo ASS is attached to the final composition. The WebCodecs implementation does not implement this collage graph. | WASM collage arguments are asserted in core tests; collage jobs now bypass WebCodecs and use WASM/server fallback. |
| Logo `original` / `circle` / `square`, size and position | Server and WASM burn the same generated ASS, which applies mask clips and configured size/position. Canvas/WebCodecs text watermark drawing used fixed corner placement and could not match these settings. | Logo-enabled jobs now bypass WebCodecs. Core tests assert ASS mask and position data. |
| Frame-border color, thickness, inset | Server and WASM both apply border styling in FFmpeg filters; the Canvas/WebCodecs renderer does not draw the configured border. | WASM color/thickness/inset are asserted; border-enabled jobs bypass WebCodecs. |
| Custom TTF/OTF loading | WASM writes the fetched asset into its virtual filesystem and passes `fontsdir` to libass. Fetch errors were previously ignored, allowing silent font substitution. | Missing/unavailable selected assets now fail that browser-WASM attempt; ladder bypasses WebCodecs for custom-font Looks. Server fallback remains available. |
| `subOverBlur` position | Shared ASS generation uses the blur-band midpoint; the preview uses the same band midpoint. WebCodecs subtitle drawing did not implement this placement. | Blur-overlay subtitle jobs now bypass WebCodecs. Existing FFmpeg ASS output remains shared by server/WASM. |
| BGM and sidechain ducking | WASM previously omitted all BGM. WebCodecs did not reproduce FFmpeg preset BGM or sidechain behavior. | WASM now adds the selected lavfi BGM preset, applies configured gain, ducks it from narration when enabled, and mixes/limits the output. BGM jobs bypass WebCodecs. |
| Dubbing / source ducking | Browser inputs carry the aligned narration/cast audio track. The WASM graph already mixed narration and ducked source audio; WebCodecs used static source gain rather than FFmpeg sidechain compression. | Narration jobs with `originalAudio: duck` now use WASM/server rather than WebCodecs. |
| PRO clip tempo / sync | Video clips used per-clip speed, but WASM source audio was only trimmed and concatenated at its original tempo. | Added matching `atempo` to each clipped source-audio segment before concat. Tests cover a shortened clip. |

## Application areas reviewed

- **`apps/web` render flow:** traced `runRenderLadder`, source-bundle construction, WASM inputs, custom-font fetch, and WebCodecs audio/video implementation; focused tests cover render routing and ladder success/fallback behavior.
- **Studio/library and Creator Hub:** reviewed through existing integration/UI tests for creator studio, unified hub, Studio drafts, thumbnails, history, jobs, and quick-mode hero flows. This is test-backed sampling, not a manual review of every page state.
- **API/auth/security:** existing automated coverage exercised authentication, CSRF/session handling, IDOR, upload, render source/complete/fallback, security headers, and related route behavior. See test status below; some test suites could not initialize because Prisma Client generation was blocked.
- **AI / worker / pipeline:** AI failover tests and package typechecks were run; pipeline and worker source typechecks are blocked by unavailable generated Prisma client types. Existing integration suites covered portions of dubbing, PRO cuts, pipeline, AI failover, and media handling.
- **Themes / i18n / mobile:** English/Burmese i18n parity and selected UI/layout tests passed. No device/browser matrix or full manual overflow audit was performed.
- **Database:** the DB package typecheck passed, but Prisma Client generation itself could not download the Prisma schema engine in this sandbox.

## Changes made

1. Added per-clip audio tempo matching in `buildBrowserFfmpegWasmArgs`.
2. Added configured BGM lavfi input, gain, optional narration sidechain ducking, and final mixing to the WASM graph.
3. Routed FFmpeg-only Looks (collage, logo, frame border, `subOverBlur`, custom fonts, BGM, narration/source sidechain) away from the incomplete Canvas/WebCodecs implementation.
4. Made custom-font fetch failures explicit so the render ladder can fall back rather than silently substituting a font.
5. Added regression tests for collage/ASS logo/border/font graph features, PRO audio tempo, BGM sidechain, and ladder routing.

## Verification

- `corepack pnpm --filter @alice/core typecheck` — **passed**.
- `corepack pnpm --filter @alice/core test` — **passed**, 93 tests across 18 files.
- `corepack pnpm --filter @alice/ai typecheck` — **passed**.
- `corepack pnpm --filter @alice/db typecheck` — **passed**.
- `corepack pnpm --filter @alice/pipeline typecheck` — **blocked/fails**: generated Prisma Client types were unavailable, producing cascading implicit-`any`, unknown-model, and nullable-type errors in `packages/pipeline/src/runner.ts`. `prisma generate` was attempted but could not reach `binaries.prisma.sh` (network connection failure).
- `corepack pnpm --filter @alice/web typecheck` and `corepack pnpm --filter @alice/worker typecheck` — **blocked/fail for the same generated Prisma Client dependency**, with cascading errors in routes and pipeline imports.
- `corepack pnpm vitest run` — **478 tests passed; 7 suites failed during setup** because Prisma Client had not initialized. Prisma generation was blocked by the sandbox network restriction above.
- Focused regression run (`tests/render/ladder.spec.ts`, core render tests, Creator Studio, quick modes, unified hub, and i18n parity) — **passed**, 47 tests across 6 files.
- `git diff --check` — **passed**.

## Remaining validation limits

- No browser/device run with actual `ffmpeg.wasm`, libass, TTF/OTF files, source media, and speakers was possible here; generated MP4s were not visually or acoustically inspected.
- The full-application scope is large. The application review relied on code tracing and existing automated coverage; it was not an exhaustive route-by-route manual QA of all public/auth states, Creator Hub tools, themes, mobile breakpoints, or English/Burmese copy.
- Because Prisma Client generation failed, the repository-wide test and affected typecheck results are incomplete. Re-run Prisma generation, the required package typechecks, and `pnpm vitest run` in an environment able to fetch Prisma's schema engine before treating the wider audit as fully green.

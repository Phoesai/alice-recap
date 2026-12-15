# Alice Recap — persistent engineering guardrails

Read this file before changing code. These constraints protect production reliability and user-visible contracts. If a task conflicts with an invariant, stop and explain the conflict rather than silently weakening it.

## Non-negotiable invariants

### Render and memory safety (512 MB Render deployments)
- Keep `INLINE_QUEUE=true` and `ENABLE_SERVER_FFMPEG=false` as the Render defaults (see `render.yaml`). Do not change these defaults to make a local test pass.
- Heavy video rendering belongs in the browser: prefer WebCodecs and use `ffmpeg.wasm` where applicable. Avoid server-side video rendering on the 512 MB deployment.
- Never buffer or upload raw videos of 200 MB or more through server memory. Keep large-media ingest on direct browser-to-R2 presigned uploads; do not add whole-file `arrayBuffer()`/Buffer upload paths to server routes. Preserve the existing guarded small-file fallback behavior.
- Keep R2 as the source and destination for persistent media. Do not replace R2 storage with local ephemeral disk or route large uploads through application RAM.
- Preserve the render ladder's existing engine-selection, retry, logging, and upload safeguards. In particular, FFmpeg sidechain-audio jobs bypass `browser-hw` directly for the WASM path; do not make them incur a known-failing hardware attempt first. Keep the Stage-5 direct retry, separate engine switcher and `Retry Render` action, exact browser-render failure diagnostics, and the >50 MB server-fallback upload guard.
- Preserve original-audio mute at `0%`, TTS at the user's selected gain, and independently controllable/unmuted BGM. Do not couple BGM enablement to source audio.

### Protected UI, assets, and tests
- Never remove or break `.github/workflows/` or the `AliceLogo` component/asset.
- Preserve Hook Line 1 and Hook Line 2 inputs and their independent On/Off controls.
- Preserve all four visual themes: `obsidian-gold`, `midnight-crimson`, `urban-chic`, and `coral-cream`.
- Preserve the Cottage Window Alice Hero and its current behavior/assets.
- Keep the `LookEditor` contract at exactly four canonical `role="tab"` controls. `apps/web/tests/studio-draft.test.ts` has a strict four-tab SUBTITLE-mode contract; do not add tabs or tab roles for new controls. Place additional controls inside existing panels.
- Preserve existing tests and fixtures. Do not update tests merely to hide regressions; add focused coverage for new behavior.

### Bundler, Prisma, and client/server boundaries
- In `packages/db/src/client.ts`, keep the static `createRequire(import.meta.url)("@prisma/client")` loading pattern. Do not replace it with variable-based dynamic require loops or imports that break Webpack 5 bundling.
- Never import the root `@alice/core` barrel from a `"use client"` component. It can pull Node-only `node:crypto`/`node:util` dependencies through `passwords.ts`. Import browser-safe leaf modules instead.
- Keep browser-render helpers free of Node built-ins and server-only imports. Keep animation/export CPU and memory work client-side.

## Verification checklist for every pull request
Run from the repository root and resolve failures before proposing a merge:

```sh
corepack pnpm vitest run apps/web/tests/studio-draft.test.ts apps/web/tests/unified-hub.test.ts apps/web/tests/real-progress-and-jobs.test.ts
corepack pnpm --filter @alice/core typecheck
corepack pnpm --filter @alice/db typecheck
corepack pnpm --filter @alice/pipeline typecheck
corepack pnpm --filter @alice/web typecheck
corepack pnpm --filter @alice/web build
git diff --check
```

The web build script runs Prisma generation, asset copying, and `next build`; verify the full command, not only a partial Next build. If an environment/network issue blocks a command, report the exact failure clearly—do not mark the check as passed. Keep focused tests for the change in addition to this baseline set.

## Change discipline
- Inspect the current branch and diff before editing. Keep changes scoped to the requested work.
- Do not delete, rename, or overwrite protected assets, workflows, or tests to make a change appear smaller.
- Update documentation and tests alongside architectural changes. Explain material architectural trade-offs in the pull request.

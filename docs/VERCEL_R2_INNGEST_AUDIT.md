# Vercel + Cloudflare R2 + Inngest + Browser WebCodecs Migration Audit

**Audit type:** read-only codebase inventory; no application, schema, test, or workflow changes are included.

**Scope:** current repository behavior relevant to moving from Render's persistent single-container / inline pipeline to Vercel, R2, a durable event worker, and browser rendering.
**Important:** this report describes the code as found; it is not evidence that a Vercel or Inngest deployment has been tested. “Vercel” request/body constraints below use the 4.5 MB limit supplied in the task.

## Executive summary

The repository already has a useful foundation for this migration, but is not stateless/serverless end-to-end:

- `packages/pipeline/src/storage.ts` provides a `local | r2` storage abstraction. R2 can be enabled by configuration, and there is SigV4 direct browser upload support (`POST /api/sources/upload/presign`) plus completion verification. Local storage defaults to `<workspace>/.storage`.
- R2-backed pipeline operations still materialize media to Node local paths, use `os.tmpdir()` and invoke native `ffmpeg`, `ffprobe`, and `yt-dlp`. This is a fit for a separate worker/container, not a Vercel function execution path as-is.
- Pipeline dispatch is BullMQ/Redis when available, otherwise asynchronous in-process inline execution. Render-specific paths force inline execution. There is no Inngest integration found in the application packages or dependencies.
- Browser rendering is already implemented: WebCodecs + Canvas is Path 1; self-hosted ffmpeg.wasm is Path 2; server FFmpeg is the final fallback. Several modes can already pause at `AWAITING_BROWSER_RENDER`. The wizard persists uploaded originals in browser memory/OPFS and can use a local file, avoiding server transfer for those browser renders.
- Existing 8 MiB / 10 MiB chunk bodies, whole rendered MP4 uploads (up to 512 MiB), emergency source uploads (up to configured 1 GiB), and video-analyzer multipart uploads (32 MiB cloud cap) cannot be proxied through Vercel functions under the stated 4.5 MB ceiling. Existing direct R2 PUT covers the primary prepared source upload, but not every large path.
- Prisma already stores stage/status/progress, JSON script/checkpoint data, and object-key-like path fields. There are no dedicated typed per-stage checkpoint columns. R2 must be the durable source of bytes, while DB rows/events and durable job orchestration own state and retries.

## 1. Filesystem and `.storage/` touchpoints

### Storage model and path semantics

`packages/pipeline/src/storage.ts` is the central storage layer:

- `resolveStorageRoot()` resolves `STORAGE_ROOT`, otherwise `<workspace>/.storage`; `resolveSafeStoragePath()` constrains relative paths to that root.
- `getStorageConfig()` selects local or R2 using `STORAGE_DRIVER`, `R2_*` or legacy `S3_*` credentials. If R2 is selected, the storage API performs R2 object operations; otherwise it calls Node filesystem APIs.
- `storage.writeFile`, `writeFileFromPath`, `appendAtOffset`, `readFile`, `readRange`, `openReadStream`, `stat`, `list`, `copy`, `move`, and `remove` are the core filesystem/object operations. `openReadStream` uses `fs.createReadStream` locally and R2 streaming remotely.
- `ensureLocalInputFile()` returns local paths directly in local mode, but downloads R2 objects into a local temp cache in R2 mode. `resolveTempStorageRoot()`, `resolveTempWorkPath()`, and `createScopedTempDir()` use `STORAGE_TEMP_ROOT` or `os.tmpdir()`. R2 cache metadata is written beside temporary files. Thus R2 does not remove the local-disk dependency of FFmpeg stages.

`packages/pipeline/src/r2-client.ts` implements S3-compatible SigV4 calls, presigned GET/PUT URLs, object ranges, listing, streaming, and file transfers. `R2Client.putFile` / `downloadToFile` use Node streams and temporary/local file paths; uploads above the internal 32 MiB threshold use multipart transfers (16 MiB parts). These are worker-compatible operations, not Edge-runtime code.

### Runtime source inventory

The following are runtime source files found by searching `apps/web` and `packages` for `.storage`, `os.tmpdir()`, Node file writes/streams, `sourcePath`, `wavPath`, `local-jobs`, and the storage abstraction. Functions named below are the key entry points that read/write paths or call the storage abstraction; their internal call sites in `runner.ts` are described in the pipeline section.

| File | Disk/path functions and migration relevance |
|---|---|
| `packages/pipeline/src/storage.ts` | `resolveStorageRoot`, `resolveSafeStoragePath`, `resolveTempStorageRoot`, `resolveTempWorkPath`, `clearTempStorageCache`, `createScopedTempDir`, `ensureLocalInputFile`, and the `storage` methods listed above. Central abstraction; local `.storage` is persistent only on the current host, while R2 paths may be staged to ephemeral `/tmp`. |
| `packages/pipeline/src/r2-client.ts` | `R2Client` object/file APIs and `presignAwsV4Url`; local streams/temp paths remain part of file upload/download operations. |
| `packages/pipeline/src/runner.ts` | `resolveCheckpointResumeStage`, `executeStageBody` / `runStage`, stage output materialization, `synthesizeJobNarration` call path, render path and rerender path. Uses `sourcePath`, `jobs/<id>/audio.wav`, `narration.wav`, captions and output object paths; reads/writes through `storage`, and asks for local input paths for native tools. |
| `packages/pipeline/src/media.ts` | `defaultMediaTools.probe`, `extractAudio`, `downloadLink`, `downloadStreamWithRangeResume`, `spawnYtDlpStreaming`, stream verification and fallback resolvers. Native tools write to `outAbsPath`; ffprobe/ffmpeg and yt-dlp operate on local files. Cookie files and other helper artifacts may be staged under `os.tmpdir()`. |
| `packages/pipeline/src/render-server.ts` | `sha256File`, `inspectStreams`, `probeDurationSeconds`, `cutAndConcatClips`, `renderServerVideo`, `renderThumbnailJpeg`, `verifyBrowserRenderedMp4`, `splitVideoIntoParts`; makes temp directories, concat lists, ASS/font files, MP4 output, thumbnails and part files; invokes native FFmpeg/ffprobe and uses local streams. |
| `packages/pipeline/src/tts-cache.ts` | `ttsClipPath`, `readTtsClip`, `writeTtsClip`; writes per-job TTS clip cache entries through storage under `jobs/<id>/tts-clips/`. |
| `packages/pipeline/src/voiceover.ts` | `concatenateAndMasterVoiceover` writes speech chunks and a concat list in `os.tmpdir()`, invokes FFmpeg, and returns mastered audio for persistence. |
| `packages/pipeline/src/ops.ts` | `getStorageDiskStats`, local directory measurement, orphan source sweeping, `runRetentionSweep`, and storage cleanup. Has separate R2 orphan cleanup branches, but also assumes local filesystem semantics/disk availability for stats and some metadata. |
| `packages/pipeline/src/video-analyzer.ts` | `extractVideoAnalyzerAssets` consumes `sourceAbsPath` and a local work directory to produce probe/audio/frame assets. Used by the analyzer API. |
| `packages/ai/src/tts/edge.ts` | Edge TTS adapter creates temp files/paths and writes audio output for provider integration. Treat this as a server-worker filesystem touchpoint despite the provider name. |
| `packages/ai/src/tts/gemini.ts` | `wrapPcm16ToWav` and `createGeminiTtsAdapter` handle PCM/WAV audio buffers; output flows to pipeline persistence/mastering. No standalone server filesystem write was found in this adapter. |
| `apps/web/lib/storage.ts` | Web-facing re-export/wrapper around pipeline storage; app routes use it for upload, stream, source, output, and asset operations. |
| `apps/web/lib/link-sources.ts` | `sourceRelPaths`, `writeMeta`, `readLinkSource`, `getLinkSourceMediaAbsPath`, `deleteLinkSource`, `listUserSources`, `initUploadSource`, `appendUploadSourceChunk`, `startLinkSourceDownload`, `completeDirectUploadSource`, cancellation and range-download helpers. Stores upload metadata, received ranges, source media and link-download outputs in storage. |
| `apps/web/lib/source-prep.ts` | `prepPaths`, `writeJsonAtomic`, `readJsonSafe`, `readSourcePrep`, `readSourcePrepSrt`, `startSourcePrep` / `startSourcePrepInner`, `copySourcePrepToJob`; persists source-prep manifests, cached transcript/script data and media artifacts via storage. Its in-process locks/guards are not durable across serverless instances. |
| `apps/web/lib/local-solo-jobs.ts` | `localJobRelPath`, `readJsonWithRetry`, `writeJobRecord`, `writeNonEmptySrt`, `readLocalSoloJob`, `listLocalSoloJobs`, `createLocalSoloJob`, patch/revision/log helpers, cancel/delete and `startLocalSoloPipeline`; persists jobs under `.storage/local-jobs/<user>/<job>.json` and artifacts via storage, with in-memory locks and runner state. This is a local/offline fallback, not suitable as production Vercel state. |
| `apps/web/lib/upload.ts` | `uploadResumable`, `uploadSourcePrepared` and chunk/presigned PUT helpers. Browser uploads directly to R2 when configured; falls back to binary chunks posted to app routes. |
| `apps/web/lib/local-video-store.ts` | Browser-only memory + OPFS functions (`saveLocalVideo`, `getLocalVideoFile`, `pruneExpiredLocalVideos`, aliases/bindings). This is client origin storage, not server `.storage`; enables browser render after refresh. |
| `apps/web/lib/preferences-store.ts` | `getLocalPreferencesFilePath`, `readLocalPreferences`, `writeLocalPreferences`; writes `.storage/local-preferences.json` for local-solo/offline preferences. |
| `apps/web/lib/telegram.ts` | `createTelegramSyncedJob` persists uploaded Telegram bytes to `jobs/<id>/source.bin`; download helper buffers Telegram media (Telegram Bot API file limit is defined as 20 MiB). |
| `apps/web/lib/video-analyzer-store.ts` | Analyzer project read/write/list helpers persist project JSON and extracted asset references through storage. |
| `apps/web/lib/pure-http-resolver.ts`, `apps/web/lib/stream-resolver-config.ts`, `apps/web/lib/source-cookies.ts` | Resolver/cookie configuration helpers may write or resolve temp cookie/metadata files used by link ingestion. Move long-running link resolution to durable worker context. |
| `apps/web/app/api/jobs/route.ts` | Job creation copies staged/prepared source objects to `jobs/<id>/source.bin`; LOCAL_SOLO path writes local job records and starts the local solo pipeline. |
| `apps/web/app/api/jobs/[id]/source/route.ts`, `/source/complete/route.ts` | Resumable raw source chunk writes via `storage.appendAtOffset`; verifies byte counts and queues `probe`. |
| `apps/web/app/api/jobs/[id]/source-url/route.ts`, `/source-media/route.ts` | Resolves stored source/artifact keys and streams source/narration/caption objects to the browser. |
| `apps/web/app/api/jobs/[id]/browser-render/upload/route.ts`, `/browser-render/complete/route.ts`, `/render/source-video/route.ts` | Stores browser output or emergency source video and verifies/materializes browser output before finalization. |
| `apps/web/app/api/jobs/[id]/resume/route.ts`, `/retry/route.ts`, `/admin/jobs/[id]/retry/route.ts` | Use `sourcePath`/storage stats to validate source availability before restarting pipeline. |
| `apps/web/app/api/jobs/[id]/download/route.ts`, `/download-url/route.ts` | Resolves stored artifact paths and streams or signs artifact downloads. |
| `apps/web/app/api/storage/route.ts`, `/storage/cleanup/route.ts` | Enumerates job storage usage and clears object-path fields/files. |
| `apps/web/app/api/sources/upload/route.ts`, `/upload/presign/route.ts`, `/upload/[sourceId]/route.ts`, `/upload/[sourceId]/complete/route.ts` | Initializes upload state, direct-to-R2 signing, fallback chunk storage, completion verification, preview and deletion. |
| `apps/web/app/api/sources/link/route.ts`, `/link/[sourceId]/route.ts`, `/link/[sourceId]/cancel/route.ts`, `/[sourceId]/prepare/route.ts` | Link download, cancel, prepared source and media metadata; storage-backed source paths and preparation cache. |
| `apps/web/app/api/sources/bridge/route.ts`, `/cookies/route.ts` | Local PC bridge/cookie persistence paths; bridge is an explicit local-worker integration. |
| `apps/web/app/api/studio/preview-clip/route.ts` | Creates `os.tmpdir()` work directory, writes source locally, invokes FFmpeg and returns an 8-second preview. Not Vercel-compatible as-is. |
| `apps/web/app/api/tools/video-analyzer/route.ts` | Multipart file/link parsing, `os.tmpdir()` input/work files, streamed file write, native media extraction and AI analysis. |
| `apps/web/app/api/demo/voice/route.ts`, `/api/bgm/preview/route.ts`, `/api/look/font/route.ts`, `/api/look/poster/route.ts`, `/api/studio/background/route.ts`, `/api/studio/cover/route.ts`, `/api/tools/voiceover/route.ts`, `/api/orders/[id]/proof/route.ts` | Storage-backed TTS cache and/or asset uploads, reads, streams, and media outputs. These are not the main pipeline but must be classified by payload and runtime when deploying. |
| `apps/web/app/api/storage/cleanup/route.ts`, `apps/web/app/api/admin/system/disk-sweep/route.ts`, `apps/web/app/api/admin/system/route.ts` | Administrative filesystem/disk sweep or disk-stat operations assume a local host. Keep only if a worker/ops service owns local disk; otherwise adapt to object-store lifecycle/listing. |
| `apps/web/components/StudioWizard.tsx` | Client saves source originals with browser OPFS, submits upload metadata, creates jobs with `hasLocalBrowserFile`, polls `AWAITING_BROWSER_RENDER` and invokes `runRenderLadder`. Not server filesystem, but current browser-local file is an essential render input. |

Additional runtime helper/file touchpoints that are not raw `fs.*` calls but participate in the same paths:

- `apps/web/lib/stream-storage.ts`: `streamStorageResponse` bridges `storage.openReadStream` to HTTP responses, including range handling.
- `apps/web/lib/source-cookies.ts`: `getEphemeralCookieRelPath`, `readEphemeralFile`, `saveUserSourceCookies`, `readUserSourceCookies`, `hasUserSourceCookies`, and `clearUserSourceCookies` persist/read user cookie objects and may fall back to ephemeral storage.
- `apps/web/lib/stream-resolver-config.ts`: `getConfigRelPath`, `readStoredRecord`, `getStreamResolverSummary`, `saveStreamResolverSettings`, and `resolveEffectiveStreamResolverConfig` handle per-user resolver settings/cookie configuration.
- `apps/web/lib/pure-http-resolver.ts`: `resolveViaStreamRelay`, `resolvePureHttpStream`, and `downloadPureHttpStream` route link fetching and local download output; `apps/web/lib/link-sources.ts` owns the persisted source object/metadata around these.
- `apps/web/lib/video-analyzer-store.ts`: `videoAnalyzerProjectRelPath`, `readVideoAnalyzerProject`, `writeVideoAnalyzerProject`, and `listVideoAnalyzerProjects` persist analyzer projects/assets.
- `apps/web/lib/audio-extract.ts` and `apps/web/components/MusicVideoStudio.tsx`: browser-side media extraction/analysis works with `File`/`Blob` and Web Audio; this is browser memory/local-file I/O, not server `.storage`.
- `apps/web/lib/render/ffmpeg-wasm.ts`: `getSelfHostedCoreRunner` and the render/extract functions write files into ffmpeg.wasm's in-memory virtual FS. `apps/web/scripts/copy-ffmpeg-assets.mjs` copies bundled core assets into the web app's served vendor directory during build; it is a deploy asset dependency, not user media storage.
- `packages/ai/src/tts/gemini.ts`: `wrapPcm16ToWav` and `createGeminiTtsAdapter` handle audio buffers; its output is passed through pipeline storage/voiceover paths. `packages/ai/src/tts/edge.ts` owns the other provider temp-file path noted above.
- `packages/core/src/manual.ts` (`canRerenderJob`) uses `sourcePath` only as a prerequisite predicate, and `packages/core/src/ops.ts` (`computeDiskUsageSummary`) consumes disk-stat values; these are not direct I/O.
- `apps/web/app/api/admin/system/disk-sweep/route.ts` and `/api/admin/system/route.ts` expose local disk maintenance/stat paths; `apps/web/components/AdminPanel.tsx` and `LibraryPanel.tsx` display disk/storage information but do not themselves perform file I/O.

**Non-runtime matches:** `packages/db/prisma/schema.prisma` declares `sourcePath`/output path fields; the `canRerenderJob` / `computeDiskUsageSummary` helpers above use path/storage-related data without touching files. These references are not themselves file I/O, but their field contracts/UI need to remain compatible. Test-only `os.tmpdir()` and `fs.writeFile` fixtures were found across `packages/pipeline/tests`, `packages/ai/tests`, and `packages/core/tests`; they are excluded from the runtime inventory above.

### Persistence and portability implications

- Treat `sourcePath`, `outputPath`, `srtPath`, `thumbPath`, `postKitPath`, split-part paths and script artifact paths as **object keys**, not host absolute paths, in the durable architecture. A staged absolute path is temporary execution data only.
- Render and media stages call `materializeInputAbs()`/`ensureLocalInputFile()` before native processing; an R2 object store alone does not make these functions serverless or eliminate `/tmp` capacity/time constraints.
- `local-jobs`, local preference JSON, source prep in-memory locks, upload range locks, inline job maps, and `activeControllers` are per-host/per-process state. They cannot be the authoritative multi-instance Vercel state.
- Existing retention and cleanup code should be reviewed for idempotence and object-key prefixes before enabling it against a shared production bucket; do not run local disk-sweep logic against an R2 deployment blindly.

## 2. Upload, download, and stream API routes

### `/api/sources/*`

| Route | Methods / body | Current behavior and >4.5 MB assessment |
|---|---|---|
| `/api/sources/upload` | `GET`; `POST` JSON metadata | Lists sources / initializes a prepared source. JSON only; no media body here. Returns upload chunk size. |
| `/api/sources/upload/presign` | `POST` JSON metadata | Validates file metadata and issues R2 presigned `PUT` URL (when R2 is active); client uploads bytes directly to R2, then calls completion. This is the existing preferred large-upload path and avoids Vercel body limits. |
| `/api/sources/upload/[sourceId]` | `GET` preview/stream; `PUT` raw binary; `DELETE` | Fallback resumable chunk route. Browser default fast chunk is **8 MiB**; server hard cap is **10 MiB**. PUT bodies exceed 4.5 MB and must not pass through a Vercel function; use R2 multipart/presigned parts or lower-than-limit chunks as a temporary fallback. GET preview supports streamed/range access. |
| `/api/sources/upload/[sourceId]/complete` | `POST` JSON metadata | Verifies direct-R2 object exists/size and marks prepared source ready; small JSON. |
| `/api/sources/link` | `GET`; `POST` JSON URL/source metadata | Lists/initializes link ingestion; no large media body. Actual link download is server-side in current code and needs worker execution. |
| `/api/sources/link/[sourceId]` | `GET` / `DELETE` (record/media actions) | Source metadata and cleanup; inspect exact operation before replacing storage behavior. |
| `/api/sources/link/[sourceId]/cancel` | `POST` | Cancels link download; state/cancellation currently partly in-process. |
| `/api/sources/[sourceId]/prepare` | `POST` | Starts source preparation (probe/extract/STT/prep cache). Long-running native media work must move off Vercel request execution. |
| `/api/sources/bridge` | `POST` (local bridge body / relay) and `OPTIONS` | Local PC relay. Treat uploaded/relayed media as potentially >4.5 MB; this is not a replacement for R2 and depends on `LOCAL_BRIDGE_SECRET` / local worker availability. |
| `/api/sources/cookies` | `GET`/`POST` (JSON or multipart form) | Cookie text/configuration, normally small, but multipart parsing exists; not a primary large-media route. |
| `/api/sources/movie-context` | JSON request | Metadata/AI context; small request. |

### `/api/jobs/*`

| Route | Methods / payload | Current behavior and migration classification |
|---|---|---|
| `/api/jobs` | `GET`; `POST` JSON | Lists/creates job records. POST references a staged prepared source and can record local-browser-file preference; small JSON. Job creation may copy source bytes through storage and enqueue/inline the runner. |
| `/api/jobs/[id]` | `GET`, `PATCH`/control as implemented | Job metadata/state; small JSON. |
| `/api/jobs/[id]/source` | `GET` stream/preview; `PUT` raw binary chunk | Direct job upload fallback; raw chunk cap **10 MiB** via `CHUNK_SIZE`, so some accepted bodies exceed Vercel's stated 4.5 MB request limit. Prefer presigned R2 upload. |
| `/api/jobs/[id]/source/complete` | `POST` JSON | Checks received size and storage stat, updates job to `QUEUED` and dispatches `probe`; small body. |
| `/api/jobs/[id]/source-url` | `GET` JSON | Returns mode/look/metadata and short-lived tokenized app URLs for source, narration, ASS and SRT. URLs currently point to the app's `/source-media` proxy, not directly to R2. |
| `/api/jobs/[id]/source-media` | `GET` tokenized stream with Range | Streams source/narration/captions; suitable for range-based browser access today, but incurs app bandwidth/egress. Could return signed R2 URLs after retaining user/job/kind authorization and short TTL. |
| `/api/jobs/[id]/browser-render/upload` | `POST`/`PUT` raw binary or multipart | Receives complete browser MP4 in memory; cap is **512 MiB**. Most renders exceed 4.5 MB. Must become direct browser-to-R2 upload (presigned URL/multipart) with a small completion/verification call. |
| `/api/jobs/[id]/browser-render/complete` | `POST` JSON | Validates browser artifact and finalizes or triggers server fallback. Keep metadata/checksum verification, but make object-key/R2 verification authoritative. |
| `/api/jobs/[id]/render/source-video` | `POST`/`PUT` raw binary or multipart | Emergency source transfer for browser→server fallback; body may be up to `MAX_UPLOAD_MB` (default **1024 MiB**). Must bypass Vercel; direct R2 upload is the safe path. |
| `/api/jobs/[id]/render/fallback` | `POST` JSON | Queues server render. In the migrated design this should enqueue durable worker work, not run a long task inline. |
| `/api/jobs/[id]/download-url` | `GET` JSON | Returns authenticated app download URL and, if storage provides it, a signed object download URL. Already has signed download support. |
| `/api/jobs/[id]/download` | `GET` stream/range | Authenticated/tokenized artifact stream (video, split part, narration, SRT, thumb, post-kit). Use signed R2 GET URLs to avoid function streaming for large media. |
| `/api/jobs/[id]/browser-render/complete`, `/render/fallback`, `/process`, `/resume`, `/retry`, `/rerender`, `/review`, `/manual/translation`, `/manual/translate-with-key`, `/control`, `/cancel`, `/events`, `/condense` | JSON or SSE/event response; no large media body expected | State, review, control, translation, progress, and queue lifecycle. All dispatch paths currently call `enqueuePipelineStart` or invoke job logic; migrate dispatch consistently to Inngest and keep request handlers short/idempotent. |
| `/api/jobs/bulk-delete` | JSON | Deletes job metadata/artifacts; object deletion and retry safety need consideration. |

### Other binary/multipart routes relevant to serverless request limits

These are not `/api/sources/*` or `/api/jobs/*`, but are found as upload/media entry points and should not be missed in the migration:

- `/api/tools/video-analyzer` accepts multipart video files: cloud cap is **32 MiB**, local cap **200 MiB**. It writes a streamed file in `os.tmpdir()`, then invokes native media extraction. Both the body and compute path need a separate worker/direct-upload design if this feature remains available on Vercel.
- `/api/studio/background`, `/api/studio/cover`, `/api/look/poster`, `/api/look/font`, and `/api/orders/[id]/proof` accept multipart uploads. Confirm configured limits; these are likely small assets, but any allowed payload over 4.5 MB must upload directly to R2 or be chunked below the limit.
- `/api/studio/preview-clip` receives JSON but reads source media, creates local temp files, invokes FFmpeg, and returns an MP4 in the request lifetime; move preview generation to a worker or browser pipeline.
- `/api/telegram/webhook` and Telegram sync paths may download/receive media. The application declares a 20 MiB Telegram Bot API file limit; should not synchronously process it in a Vercel function.

### Download/stream behavior

- `streamStorageResponse` centralizes object/file range response headers and is used by job download/source endpoints and source upload preview. Current R2-backed storage streams from R2 through the application; this works functionally but consumes serverless bandwidth and execution time.
- `download-url` already asks `storage.getSignedDownloadUrl`; direct signed GET is an established pattern. Preserve token ownership, artifact-kind authorization, TTL, content disposition/type, and expiration when extending it to source render inputs.
- Other app route asset/download responses found during the stream audit: `/api/admin/audit-report` (attachment-style audit export), `/api/demo/voice` and `/api/voices/preview` (audio), `/api/tools/voiceover` (voiceover history/audio), `/api/look/font` and `/api/look/poster` (asset reads), `/api/orders/[id]/proof` (proof-image reads), plus source preparation/link preview responses. These are smaller than final media in normal use, but must remain storage-backed and should be checked for any configurable large-body limit.
- Browser media retrieval currently uses tokenized same-origin routes. A direct signed R2 URL requires R2 bucket CORS for the app origin, GET/HEAD and `Range`, and exposed response headers (`Content-Length`, `Content-Range`, `Accept-Ranges`, `Content-Type`). WebCodecs video sets `crossOrigin = "anonymous"`; maintain this ordering before assigning `src`. Signed URL expiry must cover browser render duration/retries or be refreshable.

## 3. Pipeline stages and state transitions

### Dispatch and state model

`packages/pipeline/src/runner.ts` defines the ordered stages as `probe → extract → transcribe → translate → recap-script → tts → captions → render`. `runStage()` wraps `executeStageBody()` in per-stage timeout and heartbeat logic. `runJobPipeline()` repeatedly advances using `nextStage`; stage progress/status and `JobEvent` rows are persisted during execution. Stage retries exist, with per-stage attempt counts, timeout caps, cancellation, stalled-job recovery and resume-from-checkpoint logic.

Current dispatch in `apps/web/lib/queue.ts` is:

1. If `REDIS_URL` is available and inline mode is not forced, dynamically load BullMQ and add stage jobs to `alice-jobs`.
2. If no active worker is found or BullMQ enqueue fails, run the pipeline asynchronously inline in the web process.
3. On Render-specific code paths, `RENDER=true` forces inline execution/recovery in multiple routes. This makes the current single-container deployment behavior dependent on process lifetime and local filesystem. No `inngest` package, client, function, or webhook route was found.

Prisma `Job` fields relevant to durable checkpoints (`packages/db/prisma/schema.prisma`):

- Lifecycle: `status`, `stage`, `progress`, `errorCode`, `errorMessage`, `startedAt`, `finishedAt`, `expiresAt`.
- Source: `sourceKind`, `sourceName`, `sourceSize`, `sourceReceived`, `sourceSeconds`, `sourcePath`, `sourceUrl`, `sourceLang`, `lang`.
- User/render configuration: `voiceId`, `fontId`, `look` (JSON), `script` (JSON).
- Artifact/result pointers: `engine`, `renderPath`, `outputPath`, `outputBytes`, `outputSeconds`, `outputSha256`, `srtPath`, `thumbPath`, `postKitPath`.
- `JobEvent` is append-only stage/status/message/meta telemetry. There are no explicit `probeCheckpoint`, `transcriptCheckpoint`, etc. columns; stage restart uses stored object presence and `script` JSON.

`JobScriptData` includes JSON checkpoints/inputs such as `sourceLanguage`, `segments`, `sourceSegments`, `recap`, `dubbingCues`, `narrationSeconds`, `preparedSourceId`, `clientLocalVideo`, `preferServerRender`, `preferredRenderEngine`, `renderAttemptStarted`, heartbeat and recovery markers, plus review/translation metadata. Source prep manifests track a separate `completedStages` list and persist cached scripts/artifacts in storage. `resolveCheckpointResumeStage()` inspects source object, `jobs/<id>/audio.wav`, script segments/translations, captions and narration to determine restart stage/status.

### Stage map

| Stage | Inputs → outputs | Durable state / checkpoint fields | Native binary and transition notes |
|---|---|---|---|
| `probe` | Uploaded source object or `sourceUrl`/link → verified source object, duration, container/stream metadata. Enforces plan duration; reads prepared-source metadata fast path. | `sourcePath`, `sourceSize`, `sourceSeconds`, `progress`, `stage/status`; `script.heartbeatAt`; events. Prepared source manifest may contain `completedStages: ["probe"]`. | `media.probe()` invokes `ffprobe`. LINK downloads use yt-dlp/resolver/FFmpeg helpers and write to local work paths before persisting to storage. |
| `extract` | Source media → 16 kHz mono `jobs/<id>/audio.wav`; can reuse prepared audio. | Audio object presence is the checkpoint; `Job` has no `wavPath` column. Stage/progress and events; source-prep manifest can mark `extract`. | `media.extractAudio()` invokes native `ffmpeg` for non-browser/server path. For R2, input/output are materialized through temp paths. |
| `transcribe` | Audio WAV bytes → source-language transcript segments. | `script.sourceLanguage`, `script.sourceSegments`, `script.segments` (initial transcript), `sourceLang`, progress and events. MANUAL can stop in `AWAITING_TRANSLATION` and persist draft `srtPath`. Prep manifest can record `transcribe`. | AI provider STT; no direct ffmpeg call in this stage (audio was extracted earlier). |
| `translate` | Source segments + target language/style/context/user BYOK → translated subtitle/script segments. | `script.segments` with translated text, `script.movieTitle`, `script.movieContext`, `sourceLang`, progress/events; source prep can mark `translate`. Script/SRT export paths are persisted when selected. | AI provider translation; no ffmpeg. `script_srt` export can settle `DONE` without TTS/render. |
| `recap-script` | AI/PRO transcripts or DUBBING source transcript/cast config → recap plan, recap narration segments, or translated/diarized dubbing cues. | `script.recap`, `script.dubbingCues`, `script.segments`, look cast assignment; may pause in `AWAITING_REVIEW` (PRO flow) before TTS. Prep manifest can mark `recap-script`. | AI planning/diarization/translation; no ffmpeg. |
| `tts` | Script/recap/dubbing cues + voice/config → synthesized clips and mastered `jobs/<id>/narration.wav`; output narration duration. | Narration object and clip cache keys under `jobs/<id>/tts-clips/`; `script.narrationSeconds`; stage/progress/events. No dedicated `wavPath` field. | AI TTS providers; `concatenateAndMasterVoiceover()` uses temp WAV/MP3 chunk files and invokes FFmpeg to concatenate/master. |
| `captions` | Translated segments, look, narration/recap duration → `subtitles.srt`, `captions.ass`, `postkit.txt`; optionally script export. | `srtPath`, `postKitPath`, `script` and progress/events. Can settle DONE for audio/SRT-only export; can move to `AWAITING_BROWSER_RENDER` for client-local SUBTITLE/DUBBING/MANUAL/AI/PRO; or return `nextStage: render` for server-required paths. | Caption generation is TS/string processing; no FFmpeg. The transition to browser render is important: for server rendering disabled/avoided, this is the handoff point. |
| `render` | Source video + narration + ASS/look/assets/recap clips → final `output.mp4`, optional parts, thumb, hashes and duration. | `outputPath`, `outputBytes`, `outputSeconds`, `outputSha256`, `thumbPath`, `postKitPath`, `srtPath`, `renderPath`, `engine`, split-part paths in `script.splitParts`, DONE status. | `renderServerVideo`, `splitVideoIntoParts`, thumbnail generation use native `ffmpeg`/`ffprobe`; multiple local temp/work paths. `renderPath="server"`, `engine="ffmpeg-server"`. Browser render completion is a separate API path and marks browser engine/output. |

### Important stage/status branches

- `MANUAL` may wait for user translation (`AWAITING_TRANSLATION`) between transcription and translation/captions.
- `PRO` may wait for user review (`AWAITING_REVIEW`) between recap/script preparation and TTS.
- A browser-local original is represented by `clientLocalVideo` / request `hasLocalBrowserFile`; when supported and not link-ingested/forced server/Telegram auto-server, captions stage transitions to `AWAITING_BROWSER_RENDER` without running the server `render` stage.
- `SUBTITLE`, `DUBBING`, and `MANUAL` have mode-specific branches: no-video jobs can finish subtitle/audio outputs without MP4; server source or force-server cases continue to `render`.
- Browser completion first uploads/validates media, then the complete endpoint can settle DONE or enqueue `render` fallback. Migration must make upload completion, checksum verification, retries, and state transitions idempotent around R2 object keys.

## 4. Browser Render: WebCodecs / Canvas / WASM / StudioWizard

### What already works

- `apps/web/lib/render/ladder.ts` runs a 3-path client-first ladder: browser hardware/WebCodecs → browser ffmpeg.wasm → server render fallback. It builds `BrowserRenderInput` from `/source-url`, invokes upload/complete APIs, and records attempts. It bypasses browser rendering for link-ingested/server-forced cases according to routing policy.
- `browser-hw.ts` uses `HTMLVideoElement` + Canvas composition, `VideoEncoder` (H.264) and `AudioEncoder` (AAC). It draws the configured look/captions/hooks/layout, schedules audio with Web Audio/OfflineAudioContext, encodes/muxes output with the small MP4 muxer, and returns a `Blob`. It handles capability checks and browser render progress/abort.
- `browser-wasm.ts` delegates to `ffmpeg-wasm.ts`, loading only a self-hosted core (`/vendor/ffmpeg/ffmpeg-core.js` and `.wasm`) or the injected `window.__ALICE_FFMPEG_WASM__` bridge. It reads source/narration/ASS into browser memory, runs FFmpeg in the WASM virtual filesystem, and returns an MP4. Current guardrails are **128 MiB source** and **10 minutes**; unsupported/large jobs fall through to server render.
- `StudioWizard.tsx` uses `uploadSourcePrepared`, keeps the original video in browser memory + OPFS via `local-video-store.ts`, binds it to the created job, sets `hasLocalBrowserFile`, polls job state and invokes `runRenderLadder()` when status is `AWAITING_BROWSER_RENDER`. This supports a browser-local render even when the server received only extracted audio.
- `source-url` currently provides token-limited source/narration/ASS/SRT app proxy URLs. `source-media` supports byte ranges. `download-url` already returns a signed R2 URL for output artifacts when available.

### Remaining server/Local PC dependencies and signed-URL work

- Server `render` stage, link ingestion/download, source probe/extract, TTS post-processing, thumbnail/parts, video analyzer, studio preview clip and some local PC bridge workflows depend on Node filesystem paths and native binaries. They do not become Vercel-safe merely because storage points at R2.
- WebCodecs supports local file object URLs and tokenized stream URLs, but the current source bundle URL is same-origin app proxy. `ffmpeg-wasm.ts` fetches source and side assets using `credentials: "same-origin"`; hardware audio fetch does likewise. These paths need to support a signed R2 URL (no server proxy) with cross-origin CORS/range semantics and expiry refresh. The video element sets `crossOrigin="anonymous"` before `.src`; preserve that order.
- WASM reads and assembles the whole file in browser memory; 128 MiB/10 minute guards are lower than normal upload caps. WebCodecs audio mixing also fetches/decode-buffers source audio and currently has a 350 MiB WebAudio decode protection. Test realistic source/audio sizes and devices before increasing caps.
- `BrowserRenderResult.blob` currently POSTs the complete MP4 to `/browser-render/upload` (512 MiB cap). Replace with presigned R2 upload (single PUT or multipart depending on size), then small API completion metadata with object key, size and SHA-256. Same applies to emergency `/render/source-video` fallback.
- Direct-to-R2 upload for prepared sources is already present. `uploadSourcePrepared()` first requests `/sources/upload/presign`; if unavailable or storage local, it falls back to 8 MiB chunks through app. For Vercel production, ensure R2 direct PUT remains mandatory/available for large uploads and avoid the app fallback for >4.5 MB payloads.
- Some render look assets are fetched via app endpoints (`/api/look/poster`, `/api/look/font`) rather than signed object URLs. They are generally small, but should use auth-safe signed reads or stay proxied if small.

## 5. External integrations, environment variables, and unaffected scope

### Environment variable inventory

Based on `.env.example`, `apps/web/lib/env.ts`, and runtime `process.env` reads. Optional means optional by feature/configuration; runtime may require one when that feature is selected.

| Area | Variables | Notes |
|---|---|---|
| Runtime/database/auth | `NODE_ENV`, `APP_URL`, `DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY` or `APP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ADMIN_EMAILS`, `SEED_ADMIN_PASSWORD` | Production validation requires strong non-placeholder `SESSION_SECRET` and a distinct `ENCRYPTION_KEY`/`APP_SECRET`. Prisma needs `DATABASE_URL`. Google OAuth credentials are optional unless OAuth login is used. |
| R2 / object storage | `STORAGE_DRIVER`, `STORAGE_ROOT`, `STORAGE_TEMP_ROOT`, `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_REGION`, `R2_KEY_PREFIX`, `R2_PUBLIC_URL`; legacy aliases `S3_BUCKET`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` | `STORAGE_DRIVER=local` forces local. `r2`/`s3`, or auto selection with complete credentials, enables R2. Signed URL and CORS behavior are already implemented; no migration-specific R2 binding is configured in this app today. |
| Queue/cache | `REDIS_URL`, `INLINE_QUEUE`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `AI_MOCK` | Redis currently powers BullMQ and translation/TTS cache (and Upstash REST may support middleware limiting). The Vercel worker migration needs a durable Inngest integration; no `INNGEST_*` runtime configuration is present. |
| AI / STT / translation | `GEMINI_API_KEY`, `GEMINI_API_KEYS`, `GEMINI_API_KEY_1` (and numbered variants), `GOOGLE_API_KEY`, `GEMINI_MODEL`, `GROQ_API_KEY`, `GROQ_API_KEYS` (numbered variants), `GROQ_MODEL`, `ASSEMBLYAI_API_KEY`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_API_KEYS`, `OPENROUTER_MODEL`, `DEEPSEEK_API_KEY`, `AI_PROVIDER_ORDER` | Provider-specific keys are alternative/failover paths; user BYOK keys are also supported, including ephemeral keys held in process memory or encrypted for BullMQ transfer. Process memory assumptions need review for Inngest retries. |
| TTS / voice cloning | `ELEVENLABS_API_KEY`, `FISH_AUDIO_API_KEY`, `CUSTOM_VOICE_CLONE_URL`, `CUSTOM_VOICE_CLONE_API_KEY` | Optional providers; provider config may come from saved user profiles/BYOK in addition to env. |
| Billing / usage | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYMENTS_MOCK`, `CREDITS_PER_MINUTE`, `FREE_JOBS_PER_DAY`, `CONCURRENT_JOBS_PER_USER`, `SOURCE_PREP_DAILY_LIMIT`, `SOURCE_PREP_COOLDOWN_MS`, `MAX_UPLOAD_MB`, `MAX_VIDEO_MINUTES`, `FREE_MAX_VIDEO_MINUTES` | Stripe is optional unless card checkout/webhook is enabled; payments mock is an explicit switch. Keep billing/idempotency separate from media-worker migration. |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | Optional linked/synced job channel. Telegram job creation currently stores source media and may queue server rendering. |
| Link ingestion / cookies / proxy | `YOUTUBE_COOKIES_B64`, `TIKTOK_COOKIES_B64`, `BILIBILI_COOKIES_B64`, `REDNOTE_COOKIES_B64`, `MEDIA_COOKIES_B64`, `YTDLP_COOKIES_B64`, `MEDIA_PROXY_URL`, `TIKTOK_PROXY_URL`, `YOUTUBE_PROXY_URL`, `YTDLP_PROXY`, `TIKTOK_FALLBACK_API_URL`, `COBALT_API_URL`, plus user DB cookies | Link fetching requires native downloader/network egress and is particularly sensitive to hosting IP restrictions. Keep it on a worker or disable the feature; do not put arbitrary link-fetching in an untrusted browser flow. |
| Render/assets/platform | `RENDER`, `RENDER_PRESET`, `ALICE_FONTS_DIR`, `BGM_DIR`, `MAX_VIDEO_MINUTES`, `NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER`, `SOURCE_TEMP_TTL_HOURS`, `RENDER_EXTERNAL_URL`, `LOCAL_SOLO_MODE`, `LOCAL_BRIDGE_SECRET`, `RELAY_SECRET`, `STREAM_RELAY_SECRET`, `STREAM_RESOLVER_URL`, `DOMAIN` | Render flags influence low-memory preset, inline execution, helper limits and deployment URLs. Local bridge/stream resolver flags pertain to local PC workflows. `NEXT_PUBLIC_*` is browser-visible configuration. `MAX_UPLOAD_MB` defaults to 1024. |
| Analyzer | `AI_MOCK`, AI provider keys/models, `MAX_VIDEO_MINUTES`, `RENDER` | Analyzer has separate local/cloud memory-derived upload caps (200/32 MiB), plus local temp/native binary work. |

`.env.example` is the operational checklist in the repository. `apps/web/lib/env.ts` strictly validates only a subset; several runtime integrations read `process.env` directly and do not appear as typed schema fields.

### Unrelated scope

This audit found no need to alter unrelated routes, visual themes, or UI components as part of the storage/queue/render migration. In particular, keep the migration scoped to storage lifecycle, media/job API contracts, dispatch/state, render upload/download and worker execution. No theme, branding, hero, or unrelated studio-control redesign is required. Existing source prep, plan/credit/billing rules, auth/CSRF, and job ownership checks should remain intact while their I/O/dispatch implementation changes.

## Suggested safe migration phases

1. **Establish invariants / telemetry:** map all current storage keys, statuses, checkpoint fields, upload contracts and retention behavior. Add no dual-write until a clear object key and ownership contract exists. Record migration metrics for local-vs-R2 storage, inline-vs-queued dispatch, browser render success/fallback, bytes and duration.
2. **Make R2 canonical for bytes:** use direct-to-R2 presigned upload for source, browser output, fallback source and large analyzer assets. Small API calls only create upload intents and complete/verify size/checksum/content type. Preserve existing key prefixes, per-user authorization, range reads and retention. Keep legacy local upload fallback only below Vercel's body limit or for local/offline mode.
3. **Separate durable orchestration:** introduce Inngest functions for each stage or bounded stage groups with idempotency keys based on job/run/stage; retain DB as source of truth. Replace inline dispatch systematically across create, complete, manual translation, review, retry, resume, render fallback and Telegram entry points. Use durable checkpoint fields/JSON plus R2 artifact existence, with safe retries and cancellation. Avoid depending on in-memory lock maps or worker discovery.
4. **Isolate native work:** move link ingestion, ffprobe/ffmpeg, TTS mastering, thumbnails, splitting, analyzer and preview generation to a dedicated worker/container with scratch `/tmp` and R2 inputs/outputs. Vercel routes should validate/auth, enqueue and return quickly. If server render is intentionally dropped, document unsupported paths and ensure the browser tier has an explicit terminal/retry UX.
5. **Expand browser-first paths:** pass short-lived signed R2 GET URLs to the browser render ladder (source + narration + render assets), implement CORS/range support and URL refresh, then upload browser output directly to R2 and call completion with object key + checksums. Preserve local-file/OPFS fast path and server fallback policy. Validate WebCodecs/WASM memory limits on real device classes.
6. **Cut over and retire stateful paths:** migrate existing local `.storage` data and DB path pointers to R2 object keys; verify hashes/counts; switch worker queues; then disable Render-inline and local-solo production fallbacks. Keep rollback through compatible key mappings and a drain window. Test retention/orphan sweeps against R2 before deleting any legacy data.

## Audit limitations / validation to do before implementation

- This was static code inspection only; no provider credentials, live R2 bucket, Vercel deployment, Inngest project, or browser device matrix was exercised.
- Verify exact Vercel request/response and function-duration limits for the selected plan and runtime before deciding whether any below-limit chunk fallback remains.
- Confirm direct R2 CORS policy, signed URL method/content-type constraints and maximum object/multipart sizes; the client and completion route must agree on canonical key and checksum semantics.
- Confirm which media assets are expected to survive job retention (source, clip cache, output, parts, thumb, prep cache, analyzer projects, fonts/covers) and whether existing retention behavior exactly matches product expectations.
- Search all imports of Node-only `@alice/pipeline` in App Router routes/components before choosing Edge vs Node runtime. Current pipeline/storage code is Node-only; browser render modules are separate client code.

## Phase 1 implementation update (2026-12)

- Browser-render uploads now request an authenticated, owner-checked presigned PUT for `jobs/<jobId>/output.mp4`, upload the MP4 Blob directly to R2, and submit byte count, SHA-256, duration, engine, and canonical object key to completion. Completion verifies the R2 object exists and its size matches, then reuses the existing byte/hash verification and post-render processing. When R2 signing is unavailable, the existing buffered upload endpoint remains the compatibility fallback.
- `/api/jobs/[id]/source-url` now returns short-lived signed R2 GET URLs for available source video, narration, ASS, and SRT objects, retaining tokenized same-origin proxy URLs when signing is unavailable. Ensure the bucket CORS policy in `docs/CLOUDFLARE-R2-CORS.md` includes browser PUT and media GET/range access for the Studio origin.
- Source uploads keep their direct R2 presigned path as primary. App-proxied fallback chunks are capped at 3,670,016 bytes (3.5 MiB), below Vercel's 4.5 MB request-body ceiling.
- Configure Vercel `DATABASE_URL` with the **pooled** Neon connection string and `?sslmode=require` (use `&sslmode=require` if the URL already contains query parameters). The Prisma schema intentionally requires only `DATABASE_URL`; do not add `DIRECT_URL` as a mandatory schema variable.
- Cloudflare R2 runtime configuration uses `STORAGE_DRIVER=auto` (or `r2`), `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `R2_REGION=auto`; `R2_KEY_PREFIX` and `R2_PUBLIC_URL` are optional. Keep credentials server-side. See `.env.example` and the CORS setup guide.

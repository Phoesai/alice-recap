# ALICE Recap — Full Audit & Production Specification

- **Audit snapshot:** 2026-12-16 (UTC)
- **Branch:** `arena/85338add-alice-recap` · base `edc91e5dba7f5c4d685f6f45cd9b4b0fb080a6cd`
- **Audit type:** static source, configuration, test-source, and documentation review
- **Outcome:** report only; no application code, configuration, or tests were changed in this audit.

> **Evidence rule.** “Confirmed” below means the behavior follows from the inspected current source. It does not mean the behavior was exercised against a deployed service. Conditional findings state their preconditions. No live database, Redis/BullMQ worker, Stripe account, external AI provider, Render/Cloudflare deployment, or real browser render was exercised. Historical test transcripts and milestone checklists are not fresh verification.

## 1. Executive verdict

ALICE Recap has substantial implementation across authentication, the five job modes, resumable/direct uploads, pipeline stages, browser/server rendering, BYOK, licensing, credit orders, admin operations, and retention. There are useful security and integrity patterns: session IDs are database-backed and rotated, most browser mutations verify a double-submit CSRF token, job/artifact handlers commonly scope access to the owner, media link ingestion has an allowlist, Stripe signatures are HMAC-checked with a timestamp tolerance, and order credit grants use a transactional conditional status claim.

**The current tree is not ready to be described as launch-verified.** Static review found two high-impact credential/authentication paths, queue retry behavior that can strand jobs in Redis-backed deployments, production recipes with launch-blocking configuration/build gaps, and payment fulfillment checks that are weaker than the tests and documents imply. The product contract has also shifted from the old credit-metered plan toward manual BYOK licenses, while credit purchase and Stripe APIs remain active and job costs are currently zero.

### Release blockers to address first

1. **Custom OpenAI-compatible URL can be paired with a server OpenAI key.** The AI Gateway merges request BYOK fields with process environment keys, lets the request URL take precedence, then sends the selected key in an Authorization header to that URL. If a server OpenAI key is configured, a caller who can invoke the affected generator route can direct that credential to a host they control. The URL normalization accepts arbitrary HTTP(S) hosts and private addresses.
2. **Production startup can seed known administrator credentials.** The seed uses a hard-coded default password when `SEED_ADMIN_PASSWORD` is absent, creates the built-in admin accounts with that hash, and the Render startup script invokes the seed when `DATABASE_URL` is set. The Render Blueprint does not declare `SEED_ADMIN_PASSWORD`; password login checks the hash but does not require verified email. This is a conditional but concrete pre-launch authentication risk.
3. **`LOCAL_SOLO_MODE=true` creates an unauthenticated synthetic ADMIN, and production config validation does not reject it.** Treat this as a dangerous mode that must be impossible in public production, not just a comment in `.env.example`.
4. **BullMQ retry/resume reuses retained job IDs.** User/admin retry enqueues the same `probe:<jobId>` ID retained after completion/failure; resume uses a run-specific ID only for its first stage, while subsequent stages revert to the old IDs. The database can be changed back to `QUEUED` while BullMQ deduplicates the add, leaving no fresh work.
5. **The documented Docker Compose production path is not internally consistent.** With `.env.example` copied unchanged, `DATABASE_URL` resolves to `localhost` inside the app container instead of the `postgres` service. Separately, the production worker target runs `node dist/index.mjs`, but the builder stage never runs the worker build that creates that file.
6. **The Render Blueprint disables server FFmpeg while link-ingested jobs route to server rendering by default.** Those jobs have no local browser file, so the render ladder dispatches to a server render endpoint that explicitly rejects the request when `ENABLE_SERVER_FFMPEG=false`.
7. **Stripe fulfillment trusts a signed `checkout.session.completed` event without validating paid status or the stored session/order association.** The transactional replay guard is useful, but it does not make an unpaid/mismatched session a valid payment.

These findings are **not evidence that a production account or payment has been compromised**. They are code/configuration risks to resolve or verify before public operation.

## 2. What the current source actually implements

### 2.1 Authentication, authorization, licensing

- Email/password auth uses database-backed sessions and checks the submitted password; admin status is role-based, with configured/default admin email promotion in auth/seed code. Google OAuth separately checks Google’s `email_verified` claim.
- Most protected API handlers call `requireAuth`, `requireActiveLicense`, or `requireAdmin`. Non-admin Studio/job access requires an active account license. The license UI describes a **30-day pass or lifetime BYOK license** and directs buyers to contact an administrator; the visible plan cards do not publish prices or start a checkout.
- `LOCAL_SOLO_MODE` is a separate local-development mode. When enabled, `getAuthContext` can return a synthetic user whose role is `ADMIN` without a session. Production-secret validation currently checks session/encryption secrets, not this flag.
- `POST /api/admin/licenses` can approve, suspend, or reset devices. It checks `requireAdmin` but does not call `verifyCsrf`; the other Admin UI uses `apiFetch`, but client behavior does not replace a server-side guard.

### 2.2 Job admission, credits, and BYOK

- `POST /api/jobs` sets `cost = 0`; the created job stores `creditsHeld: 0` and `creditsCharged: 0`. Retry also sets cost to zero, and resume uses `fullCost = 0`. Pipeline settlement contains an explicit legacy/licensed comment that holds are not charged. The generic credit helpers still calculate costs, but this create path does not use them.
- An active license bypasses the free-plan manual-only and daily-job checks in the job admission call. The route still applies concurrency and maximum-duration controls. Server-side or user keys can be selected later by the AI pipeline; the license gate itself does not prove that an operation used the customer’s key.
- The current Studio UI hard-codes `accountMode = "byok"`; local keys are kept in browser storage and are sent transiently. The legacy server key store is retired: compatibility key helpers return empty values, key listing reports local-only storage, the legacy PUT returns 410, and DELETE is a no-op. Distributed queue payloads can carry an AES-GCM-encrypted, one-hour BYOK envelope, but some resume/process paths do not pass one.
- In parallel, `/api/orders` still creates credit-pack orders, manual admin approval and Stripe fulfillment still grant plan credits, and the admin pricing API still stores `creditsPerMinute`/`freeJobsPerDay`. Thus **credit purchase exists, but job usage is not metered by those credits in the current path**.

### 2.3 Current payment surface

- Current API currency codes are `MMK` and `USD`; the active payment method type includes KPAY, AYAPAY, MMQR, WAVEPAY, and STRIPE. ThaiQR/THB fields remain in parts of the schema/legacy settings but are not exposed by the current order API.
- Manual order approval and Stripe completion both grant credits from the referenced database plan. `completeOrderIdempotent` uses a conditional `PENDING`/`PROOF_UPLOADED` status claim in a transaction, creates the TOPUP ledger entry, and prevents a second credit grant.
- The Stripe webhook verifies HMAC/timestamp, then reacts to `checkout.session.completed`. It reads `metadata.orderId` and session `id` but does not validate `payment_status`, `amount_total`, `currency`, Checkout mode, `metadata.userId`, the order’s payment method, or that the incoming session ID equals the session ID stored on the order. When an order ID exists, the completion helper selects by that ID before trying the session ID.
- Existing payment tests establish signature rejection, mock/manual approval, and replay idempotency against a mocked Prisma client. The Stripe fixture has an event ID, a synthetic session ID, and `metadata.orderId`; it omits `payment_status` and does not create a real Checkout Session.

### 2.4 Pipeline, queue, rendering, storage

- The job state machine stores durable metadata and artifacts behind a local/R2 storage abstraction. Browser rendering uses WebCodecs and browser FFmpeg/WASM; unsupported paths can fall back to server FFmpeg. Link-ingested jobs without a local browser file are intentionally routed to the server renderer.
- Redis/BullMQ is used when enabled and not forced inline; otherwise work runs in-process. BullMQ retains up to 500 completed/failed entries and uses custom IDs based on stage and job. Queue dispatch paths do not all use the same stage-attempt table.
- R2 is supported, including direct signed source upload and output paths. `STORAGE_DRIVER=auto` still falls back to local disk when R2 credentials are incomplete. The Render Blueprint has no persistent disk declaration, so local storage is not a durable production substitute there.
- Current `ffmpeg-wasm.ts` does **not** silently retry by dropping requested captions/source audio: a failed render that cannot preserve requested tracks throws a render error for the ladder/server fallback. Current WebCodecs source contains an optional AudioEncoder/mux path. This corrects older audit language that described the current render paths as unconditionally silent/degraded; no real media output was rendered in this audit.

### 2.5 CI and evidence boundaries

- `.github/workflows/ci.yml` runs Prisma validate/generate, `db:push`, seed, typecheck, Vitest/IDOR, web build, ledger audit, and secret scan. The step labelled “Prisma migrate” runs `pnpm db:push`, not `prisma migrate deploy`.
- The CI workflow does not run Playwright/browser E2E or the k6 script. The repository has a `load/smoke.js` k6 script and an `e2e` package script, but the workflow does not execute either. The inspected 50-concurrency Vitest source mocks Prisma and invokes route handlers in one process; it is not a 50-VU deployed load test.
- No tests or runtime checks were run for this report. Older completion checklists are retained in the repo as historical project records, not current CI evidence.

## 3. Findings and required actions

Priority definitions: **P1** = resolve before public production or before enabling the affected integration; **P2** = material correctness, reliability, or security hardening; **P3** = documentation/observability cleanup. Confidence is about source support, not live exploitability.

### P1 — Credential egress / SSRF through custom OpenAI-compatible BYOK URL

**Confidence:** high for the code path; runtime egress not exercised. **Precondition:** a server-side OpenAI key (`OPENAI_API_KEY`, `OPENAI_API_KEYS`, or numbered key) is configured and an attacker can call a generator with `openaiCompatBaseUrl` plus an OpenAI provider preference.

`normalizeOpenAiCompatBaseUrl` only requires HTTP(S); it does not restrict the hostname, IP ranges, redirects, or private/link-local destinations. `toAiGatewayKeys` places the browser-supplied base URL into request keys. `generateTextWithFailover` then resolves request keys **together with** `process.env` keys; the user URL wins over `OPENAI_BASE_URL`, while server OpenAI keys remain in `openaiCompatKeys`. The provider plan sends those keys to `${base}/chat/completions` with `Authorization: Bearer ...`.

The `/api/creator/generate` handler passes the resulting request keys into the gateway. `/api/music-video/prompt` also accepts local keys, has no `requireAuth` call (it only reads an optional auth context), and calls the same gateway. The OpenAI provider preference can select the path. This is more than an SSRF-only concern: in the stated precondition the user-controlled host can receive a server credential. The public endpoint’s CSRF token is not an authentication boundary for direct API clients.

**Action:** separate provider credentials by trust domain. Never merge environment OpenAI keys into a request whose destination is user-controlled. Require an explicit user BYOK key for custom endpoints; use server keys only with a fixed server-owned endpoint. Add host allowlisting and block loopback/private/link-local IPv4/IPv6 after DNS resolution and on redirects; enforce egress controls. If custom endpoints are an intentional feature, make their use explicitly user-key-only.

**Acceptance:** a regression test configures a server key, supplies an attacker-controlled base URL and `aiProvider: "openai"`, and proves the server key is never sent there. Add policy tests for private IPs, IPv6, DNS rebinding, redirects, and non-HTTP schemes. Add an explicit authenticated/public policy for `/api/music-video/prompt`.

### P1 — Public-seed administrator password is predictable

**Confidence:** high for the production configuration path; actual deployment state unknown. `packages/db/src/seed.ts` uses `ChangeMe123!` when `SEED_ADMIN_PASSWORD` is absent and creates the built-in admin accounts with that password hash. The Render startup script runs the seed whenever `DATABASE_URL` is configured. `render.yaml` declares `DATABASE_URL` but not `SEED_ADMIN_PASSWORD`; production startup validation checks session/encryption secrets but not the seed password. The login route authenticates with the password hash and does not require `emailVerified`.

On a fresh database seeded by the default Render startup path, a caller who knows one of the built-in admin emails and the public default password can authenticate without controlling that email mailbox. An already-provisioned administrator with a custom password is not necessarily reset by a seed run with no password, but the first-run/default path remains dangerous. A warning to change it after deployment does not prevent the initial exposure.

**Action:** fail production startup/seed closed unless a strong `SEED_ADMIN_PASSWORD` or a one-time secure admin bootstrap is configured; remove the shared hard-coded password and default production administrator list. Require verified identity for password accounts where intended. Rotate any account that may have been seeded with the default and revoke its sessions.

**Acceptance:** production seed tests prove missing/placeholder admin credentials abort before creating/promoting an account; a fresh production-like DB can only create an admin through a secret bootstrap or verified, explicitly allowlisted identity. Render Blueprint and runbook document the safe bootstrap before enabling public traffic.

### P1 — `LOCAL_SOLO_MODE` can bypass all session authentication in production

**Confidence:** high for the flag behavior; configuration mistake is conditional. When `LOCAL_SOLO_MODE` is true, `getAuthContext` returns `LOCAL_SOLO_AUTH_CONTEXT` when there is no session. That synthetic account has role `ADMIN`, lifetime license, and unlimited wallet flags. Production validation does not reject the flag. `.env.example` says it is for local PC mode, but no code-level production prohibition protects operators from setting it on a public deployment.

**Action:** make `NODE_ENV=production && LOCAL_SOLO_MODE=true` a fatal configuration error (and consider requiring explicit loopback binding for local mode). Do not rely on README instructions or a manually supplied false value.

**Acceptance:** production env validation rejects `true`/`1`; tests prove unauthenticated `/api/admin/*` and protected job routes remain blocked under every accepted production configuration.

### P1 — BullMQ retries can be acknowledged but silently deduplicated

**Confidence:** high for the custom-ID mismatch; a live Redis/BullMQ replay was not run. `enqueuePipelineStart` normally uses `${stage}:${jobId}` and retains completed/failed queue entries (`removeOnComplete: 500`, `removeOnFail: 500`). User and admin retry routes reset the DB job to `QUEUED` and call `enqueuePipelineStart(updated.id, "probe")` without a fresh queue ID. If the original `probe:<jobId>` record is still retained, BullMQ’s unique custom job ID means adding it again does not create new work, while the route returns 200 and the database says queued.

Resume adds a timestamped ID only to the resumed starting stage. Worker-generated subsequent stages go through `jobOptionsFor(stage, jobId)` and revert to `${stage}:${jobId}`, so a later stage retained from an earlier run can also collide. This affects Redis/BullMQ deployments; inline execution is a different path.

There is also **attempt-count drift**: web-side initial enqueues set attempts to 1 for probe and 3 for every other stage, while `apps/worker/src/queue.ts` defines stage values (for example, extract 2; recap-script 2; captions 1; render 1). The worker settles according to the stage table even when the web-side BullMQ job has more attempts.

**Action:** make queue identity run-scoped at every stage, e.g. `(jobId, runToken, stage)`, and have all worker-generated next stages preserve that run identity. Unify stage attempts in one exported source. Reconcile the DB/queue state with an outbox or explicit enqueue acknowledgement; do not report successful queueing when no new task was created.

**Acceptance:** a Redis-backed integration test completes/fails a probe, calls both user and admin retry, and proves a new run reaches a terminal state. Add a resume test where a later stage already exists from the prior run. Assert queue attempts equal the pipeline stage policy.

### P1 — Production Docker Compose currently has two deployment blockers

**A. Database URL mismatch with the documented `.env` workflow.** `.env.example` defines `DATABASE_URL=postgresql://alice:alice@localhost:5432/alice`. `docker-compose.prod.yml` uses `${DATABASE_URL:-postgresql://alice:alice@postgres:5432/alice}` in the `web` and `worker` containers. When users copy `.env.example` and follow `docs/RUNBOOK.md` without changing that variable, Compose resolves the non-empty `localhost` URL and the containers try to reach themselves, not the Compose `postgres` service. The health endpoint considers a configured but unreachable database unhealthy, so web health/Caddy startup can stall.

**Action:** use a production-specific Compose URL that defaults to `postgres` and document how externally managed DB URLs override it. Add `docker compose config` assertions and a compose smoke test using the documented `.env` procedure.

**B. Worker bundle is never built in the Docker builder.** `apps/worker/package.json` starts `node dist/index.mjs` and its build script creates the bundle. The root `Dockerfile` builder runs the yt-dlp-only helper, Prisma generation, and the web build, but never runs `pnpm --filter @alice/worker build`. The `worker` target copies `apps/worker` from that builder and then starts the absent/unbuilt `dist/index.mjs`; `docker-compose.prod.yml` uses this target. The web dispatcher can fall back to inline execution when it sees no active workers, which may mask the worker failure while defeating the documented web/worker isolation and concurrency expectations.

**Action:** build the worker bundle in the builder stage and assert the artifact exists before the final image is assembled. Add a container startup check that verifies the worker connects to Redis and registers.

### P1 — Render’s configured link-render path has no permitted renderer

**Confidence:** high for the source/config combination; production job was not run. The Render Blueprint sets `ENABLE_SERVER_FFMPEG=false` and enables the browser ladder. Link-ingested jobs without a browser-local file are routed by `shouldUseBrowserRender` to server FFmpeg. The ladder then calls `/api/jobs/[id]/render/fallback`, which explicitly returns `RENDER_UNSUPPORTED_BROWSER` when server FFmpeg is disabled. The fallback is not optional for this routing decision; there is no browser attempt first for such a link job.

**Action:** choose and enforce one supported contract: enable server FFmpeg on a worker sized for the job, or make link ingestion provide a browser-readable local file and route it through a supported browser renderer. If the free Render tier intentionally cannot render links, disable/label that feature at admission and in UI rather than accepting jobs that cannot complete.

**Acceptance:** on the actual Render configuration, run one link-ingested AI/PRO job and prove it reaches DONE with the promised artifacts, or prove the API rejects the unsupported job before work is charged/queued and the UI explains why.

### P1 — Stripe webhook does not establish that the matching order was paid

**Confidence:** high for missing checks; live Stripe behavior not exercised. The webhook verifies the signature and timestamp, then handles `checkout.session.completed` based on `metadata.orderId` or session ID. It never checks the parsed `payment_status`, `amount_total`, `currency`, `mode`, `metadata.userId`, or that the event session ID matches `Order.stripeSessionId`. `completeOrderIdempotent` prefers `orderId` when present and grants the plan’s credits using the DB order. A valid signature/replay guard prevents forged signatures and duplicate grants, but not an unpaid or incorrectly associated valid event. This matters especially if delayed/asynchronous payment methods are enabled; actual Stripe account method configuration is unknown.

**Action:** before fulfillment require `payment_status === "paid"`, `mode === "payment"`, the expected amount/currency, expected Stripe method, matching stored session ID and metadata user/order IDs. Handle asynchronous success/failure events explicitly if supported. Reject unknown/mismatched sessions and persist a provider event ID/idempotency record as defense in depth.

**Acceptance:** test unpaid completed sessions, amount/currency mismatch, wrong session ID, metadata/order mismatch, wrong payment method, async success/failure, out-of-order delivery, duplicate delivery, and two simultaneous webhook deliveries. Only the exact paid session may grant credits.

### P2 — BYOK keys are lost on distributed resume/process handoff

**Confidence:** high for the current call path. `POST /api/jobs/[id]/resume` accepts local keys, registers them in web-process memory, then calls `enqueuePipelineStart` without its `ephemeralKeys` option. `/api/jobs/[id]/process` does the same for MANUAL jobs. The queue helper encrypts only the keys supplied in that option; the worker hydrates only `job.data.byokEnvelope`. With an active separate BullMQ worker, the browser keys remain in the web process and are absent from worker stages. Inline mode can hide this because it shares process memory.

**Action:** pass the validated ephemeral key object into every distributed enqueue/re-enqueue path, encrypt it before Redis, preserve it across all stages, and report an explicit recoverable credential-expired/missing error. Never persist raw keys in Prisma, logs, or queue payloads.

**Acceptance:** run resume and manual process flows with a separate Redis worker; assert the user key reaches the intended provider adapter, the queue payload contains ciphertext only, and keys are cleared after completion/failure.

### P2 — Admin license mutation omits server-side CSRF verification

**Confidence:** high for the missing check; exploitability depends on deployment origin topology/browser cookie behavior. `POST /api/admin/licenses` calls `requireAdmin` and parses a JSON body, but not `verifyCsrf`. The Admin UI sends a CSRF token through `apiFetch`, but the API itself does not require it. The session cookie is SameSite=Lax, which limits ordinary cross-site POSTs; a hostile same-site sibling origin or other cookie/site misconfiguration remains a relevant threat model. The route can approve a license, suspend a user, or reset their devices. The current admin IDOR test file does not import this route even though M7 documentation says it covers every `/api/admin/*` route.

**Action:** add `verifyCsrf(request)` before mutation and an Origin/Fetch-Metadata policy for browser-only admin writes. Add the route to non-admin and missing-CSRF security tests. Keep the `requireAdmin` authorization check.

### P2 — Product billing is internally inconsistent

**Confidence:** high for the two conflicting paths; intended commercial model needs product-owner confirmation.

- The current Plans/Wallet UI presents manual **BYOK license activation**, not a credit checkout, and does not show license prices.
- `POST /api/jobs` sets zero cost/holds/charges; active licenses bypass the daily/free-plan checks. It does not require a non-empty primary local BYOK key for an active license, so if server provider keys are configured the pipeline can still use operator credentials.
- Credit-plan order APIs and Stripe/manual fulfillment remain active and add credits, but those credits do not meter this job-create path. `creditsPerMinute` is not used to calculate job cost; configured free-job quotas are superseded by plan `perDay` or license status.

**Impact:** the UI, admin pricing, credit ledger, and actual provider spend do not define one coherent entitlement/billing contract. This is not necessarily a code vulnerability if the intended product is manual BYOK licensing, but it is a release blocker if the operator expects credit billing or “provider usage is billed directly by your API provider.”

**Action:** choose one contract. Recommended alignment with the current UI is **license-first BYOK**: publish license prices/terms, make activation auditable, require user keys for covered operations, prevent accidental fallback to operator-paid providers unless the user opted into a managed plan, and retire/disable unused credit-order/Stripe endpoints. If credits are the intended model, compute server-authoritative cost from final duration/mode/pricing and restore atomic HOLD→COMMIT/REFUND on create/retry/resume. Do not leave both models looking active.

### P2 — Redis rate limiting is best-effort, raceable, and trusts proxy headers

**Confidence:** high that the Redis operation is a non-transactional pipeline and that local fallback is per-process; runtime race magnitude and deployed proxy behavior were not measured.

The Upstash REST path pipelines `ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, and `PEXPIRE` as separate commands rather than one Lua script/transaction. Concurrent requests can observe the same pre-insert count and exceed the configured limit. On Redis errors/missing configuration it falls back to an in-memory Map per process/isolate, so limits are not global; across multiple instances this is a degraded, effectively fail-open-to-the-global-quota mode rather than a complete absence of local limits. `clientIpFromHeaders` trusts `cf-connecting-ip` before `x-forwarded-for`/`x-real-ip`; the deployment must prove these headers are overwritten by a trusted proxy rather than accepted from the client.

**Action:** use a single atomic Redis operation (Lua or an equivalent atomic primitive), configure trusted proxy IP/header behavior, and choose fail-open/fail-closed behavior by route sensitivity. Expose fallback and quota-race telemetry without logging sensitive request data.

### P2 — Render storage can silently fall back to ephemeral local disk

**Confidence:** high for the configuration path; persistence behavior depends on actual deployment settings. `render.yaml` sets `STORAGE_DRIVER=auto` and describes R2 as the persistence solution, but the storage abstraction selects local when the complete R2 credential set is absent. The Blueprint does not declare a persistent disk. The health endpoint treats `local` storage as healthy. A service started without complete R2 credentials can accept uploads/jobs whose files disappear on restart, sleep, or redeploy.

**Action:** make R2 or an explicitly persistent volume mandatory for public production. Fail readiness when production selects local storage without an explicit durable-storage override. Show `storageDriver` and durability in deploy preflight; test upload→restart→read.

### P2 — Standard Docker image omits the declared Edge TTS runtime

**Confidence:** high for package installation mismatch; fallback/provider success not tested. The root production `Dockerfile` installs FFmpeg/curl/CA certificates but not Python or the `edge-tts` CLI. The Edge TTS adapter invokes the `edge-tts` executable. `Dockerfile.render` does install it, but production `docker-compose.prod.yml` uses the root split web/worker Dockerfile. Other AI/TTS fallbacks may mask this for some configurations; the container does not satisfy the adapter’s documented runtime dependency by construction. The split image also does not install the font packages that the Render image explicitly includes.

**Action:** either package all required binaries/fonts for the split production targets or declare and test a supported fallback-only mode. Add build-time `command -v` checks and a smoke render for Burmese captions and narration.

### P2 — Production DB readiness and schema rollout are permissive

- `GET /api/health` sets `databaseOk = testMode || !hasDatabaseUrl || connected`. If production has no `DATABASE_URL`, health reports `ok: true` while `db: "error"`, and DB-backed application routes will fail. In addition, Render startup and CI use `prisma db push`; startup logs and continues if schema push/seed fails, and CI’s step label says “Prisma migrate” while running `pnpm db:push`.

**Action:** require a reachable database in production readiness, fail startup on schema/seed failure, and use an explicit reviewed migration deployment process. Keep `db:push` for local/dev environments only unless the team deliberately accepts its production schema-management semantics.

### P2 — Test and documentation claims overstate current verification

The current CI file does not run Playwright or k6; the load-concurrency Vitest uses a mocked Prisma client, not a real 50-VU load environment. `M7-CHECKLIST.md` nevertheless records 50-concurrency/3-locale acceptance as complete and says the admin IDOR suite covers every `/api/admin/*` route. The checked-in `tests/idor/admin.spec.ts` does not import or call `/api/admin/licenses`.

The current i18n contract is exactly `my` and `en` (`packages/core/src/i18n.ts`, `packages/core/i18n/{my,en}.json`, and the parity test). README/M7 docs still claim Thai and three-locale parity. Current job types include DUBBING in addition to AI, PRO, SUBTITLE, and MANUAL, while README/M7 continue to describe four modes. Older payment reports/checklists claim active THAIQR/THB; current order validation supports MMK/USD and KPAY/AYAPAY/MMQR/WAVEPAY/STRIPE. Older M6/handoff claims about encrypted saved server-side BYOK keys are stale: the current key vault is browser-local and saved-key server mutations are retired. Prior render reports also need to be checked against current source: WebCodecs now has an optional audio encoder path, and current WASM errors rather than silently stripping requested captions/audio.

**Action:** mark old milestone evidence as historical, update README/runbook/M0–M7 acceptance claims from the current source of truth, and separate static/unit verification from live browser/provider/deployment verification. Do not state a test is “green” without a dated command result for the exact current revision.

### P3 — Public health endpoint discloses more operational state than necessary

`GET /api/health` is public and returns version, DB connection state and sanitized DB error, whether a database URL/admin list is configured, AI mock state, storage driver, queue mode, uptime, and latency. It also sets wildcard CORS. The source attempts to redact database URLs and common secret fields; no direct secret leak was proven. This information is useful to deploy probes, but the public surface should be minimal.

**Action:** separate a minimal public liveness response from authenticated/private readiness diagnostics, avoid returning DB error text to arbitrary origins, and keep the detailed health payload for trusted infrastructure/admin access.

## 4. Current source vs. stale project claims

| Historical claim | Current source truth | Audit disposition |
|---|---|---|
| Three UI locales (`my`/`en`/`th`) and 3-locale parity are complete | Locale contract and current test cover `my`/`en`; there is no current Thai dictionary file | Either restore and test Thai end-to-end, or update UI/docs/checklists to two locales |
| Four modes | Current job mode definitions include DUBBING as a fifth mode | Update product acceptance and test matrices |
| Credit-per-minute billing with job HOLD/COMMIT/REFUND | Job create/retry/resume paths use zero cost; credit top-ups still exist but do not meter these jobs | Pick and document a single billing contract |
| Thai QR/THB is a current payment method | Current API accepts MMK/USD and KPAY/AYAPAY/MMQR/WAVEPAY/STRIPE; legacy schema fields remain | Treat ThaiQR/THB as legacy unless reimplemented and tested |
| Saved API keys are encrypted server-side | Current vault is local browser storage; key listing returns empty compatibility data and saved-key writes are retired | Update M6/handoff claims and privacy wording to describe transient BYOK and queue envelopes |
| Admin IDOR suite covers every `/api/admin/*` route | The license mutation route is not included in the inspected admin test imports and also lacks its own CSRF check | Add it to the suite and narrow the claim until then |
| M7 50-VU/load, browser E2E, and complete launch readiness are CI-proven | CI runs Vitest/IDOR/build/secret-scan; it does not invoke k6 or Playwright; inspected load test uses a mock DB | Keep the scripts/checklists, but label unrun checks as pending rather than passed |
| Current WebCodecs path is silent and current WASM fallback drops requested captions/audio | Current source includes WebCodecs audio encoding and WASM fails toward the ladder fallback when it cannot preserve requested tracks | Older render finding is superseded by current code inspection; real output parity remains unverified |

## 5. Production specification and acceptance contract

The following is a **target specification**, not a statement that the implementation already satisfies it.

### 5.1 Authentication and authorization

1. Public production starts with session auth enabled; no environment flag, offline fallback, seed default, or missing DB condition may create a synthetic administrator.
2. Administrator creation is explicit, audited, and protected by a one-time secure bootstrap or verified identity. Production seeds never contain reusable default passwords.
3. Every state-changing cookie-authenticated route performs server-side CSRF validation and, where appropriate, an Origin/Fetch-Metadata check. Authorization and ownership checks remain server-side.
4. Tests cover every admin mutation, including license approval/suspension/device reset, and assert both missing-CSRF rejection and non-admin rejection.

### 5.2 AI provider and BYOK boundary

1. A user-controlled provider URL can only be used with that user’s own explicit key. It cannot inherit or select any server-managed key.
2. Server-managed credentials are sent only to fixed, configured provider origins. A BYOK endpoint policy blocks loopback, private, link-local, metadata-service, disallowed schemes, DNS rebinding, and unsafe redirects, with network egress restrictions as a second boundary.
3. BYOK is not persisted in DB, storage, logs, analytics, or plaintext queue fields. Queue handoff is authenticated/encrypted, TTL-bounded, run-scoped, and covered by secret-redaction tests.
4. Provider attribution distinguishes `user BYOK`, `server-managed`, `mock`, and offline/procedural fallback; licensed BYOK usage does not silently bill the operator unless explicitly selected and disclosed.

### 5.3 Licensing and billing

The current public UI points toward **license-first BYOK**. Unless product ownership chooses the credit model, the release contract should be:

- The license page publishes price, term, included features, payment instructions, and support contact; license activation is associated with a verified account, order/proof or recorded manual approval, actor, timestamp, and audit event.
- Active license gates Studio access; expiry/device-limit behavior is deterministic and visible. If the promise is BYOK, each provider-funded operation requires a valid user key or an explicit managed-provider opt-in with its own quota/price.
- Credit-pack APIs/Stripe fulfillment are disabled or clearly isolated if credits no longer buy job execution. Admin `creditsPerMinute` must either affect a live quote/admission/ledger flow or be removed from the active UI.

If the product instead chooses credit billing, admission must calculate a server-authoritative cost from validated source duration, mode, and active pricing, atomically hold credits before scheduling, commit once on success, refund once on failure/cancel, and preserve idempotency across retry/resume. Both the credit and license models must not appear simultaneously active without a written, tested entitlement matrix.

### 5.4 Payment fulfillment

- Order amount/currency/plan/method are server-authoritative and immutable for a pending order, or changes create a new order.
- Manual approval remains admin-only and double-approval-safe.
- Stripe fulfillment requires a signed, recent event, paid status, expected mode/currency/amount, matching order ID/user ID/session ID/method, and a pending eligible order. Async payment methods get explicit success/failure handling.
- A transaction claims the order and writes the ledger top-up once. Tests exercise malformed/mismatched/unpaid events, concurrency, replay, and rollback. A signed webhook is not by itself proof that a particular order has been paid.

### 5.5 Queue, retry, and BYOK continuity

- Every pipeline execution has one immutable `runToken`; all stage queue IDs include that run identity. Retry creates a new run identity. Resume creates a new run identity but reuses only durable verified checkpoints.
- The DB state and queue handoff are recoverable if one succeeds and the other fails (transactional outbox or equivalent reconciliation). API success means a new job was enqueued or a durable inline run was accepted.
- The worker and web dispatcher use the same stage attempt/backoff policy. Exhaustion/settlement happens once after actual queue attempts are exhausted.
- User BYOK is re-supplied or carried in a fresh encrypted envelope for every resume/retry stage. Missing/expired credentials produce an explicit user-recoverable response, not a silent fallback to operator keys.
- Redis-backed tests prove initial dispatch, stage progression, retry after retained completion/failure, resume from a checkpoint, duplicate requests, worker restart, and key clearing.

### 5.6 Rendering, storage, and deployment

- A job’s DONE state lists the artifacts actually produced (MP4, SRT, narration, thumbnail, PostKit, split parts); DONE is not a promise of MP4 when the selected source/mode produces captions only.
- The selected renderer preserves requested captions, audio, look, and duration or returns a visible failure/fallback reason. Browser-path selection tests are separate from real fixture output tests.
- Each deployment target has an explicit capability matrix: server FFmpeg yes/no, link ingestion yes/no, Edge TTS availability, fonts, R2/persistent storage, Redis/worker mode, and maximum body/runtime/memory limits. Unsupported combinations are rejected before job creation.
- Public production requires durable object storage or a persistent volume; ephemeral local storage is not silently accepted as healthy. Compose and Render startup health validate DB, storage durability, and worker availability.
- Docker production builds the web and worker artifacts, asserts binaries/fonts, applies reviewed DB migrations, and passes a small real smoke job before release.

### 5.7 Verification and documentation

- CI reports separate lanes for unit tests, mocked route tests, real Postgres/Redis integration, browser E2E, and opt-in load/provider tests. A mocked 50-request test is not called a deployed 50-VU load test.
- CI/deploy use reviewed migrations rather than silently treating `db:push` as migration deployment.
- Locale list, mode list, payment methods/currencies, BYOK storage boundary, billing model, and deployment features are generated from or checked against current source. Completion documents include date, exact commit, commands, exit status, and runtime limitations.

## 6. Prioritized remediation sequence

### Gate A — before exposing a public production URL

1. Fix custom-URL/server-key separation and restrict server-side network egress.
2. Remove default seeded admin passwords; enforce explicit secure admin bootstrap.
3. Reject `LOCAL_SOLO_MODE` in production.
4. Add CSRF enforcement to `/api/admin/licenses` and tests.
5. Verify Stripe paid-state/amount/currency/session/order binding before enabling live Stripe fulfillment.

### Gate B — before promising retries, link jobs, or Compose deployment

6. Run-scoped BullMQ IDs, attempt-policy unification, enqueue reconciliation, and Redis integration tests.
7. Preserve encrypted BYOK through distributed resume/process/retry.
8. Fix Compose database hostname and build the worker artifact; smoke-test the exact documented Docker Compose path.
9. Align Render link ingestion with server-FFmpeg capability; require durable R2/persistent storage.
10. Package/verify Edge TTS and font dependencies for the production target that claims to support them.

### Gate C — before claiming commercial launch readiness

11. Choose license-first BYOK or credit-metered billing and align UI, APIs, admin settings, provider cost, and ledger tests.
12. Update stale locale/mode/payment/BYOK/load/CI claims; add browser E2E and a genuine k6 run if launch criteria require them.
13. Make missing DB/R2/worker configuration fail readiness; minimize public health details.

## 7. Evidence and limitations

The review read current source for auth/session/license, API gateway/BYOK, admin license mutations, jobs/admission/retry/resume, queue and worker behavior, Stripe order/session/webhook/fulfillment, storage selection, Render/Docker/Compose configuration, rate limiting, health, CI, selected existing tests, and prior audit/checklist documents. Findings cite paths/functions above so they can be rechecked on the branch.

No tests, typechecks, builds, Docker builds, database migrations, Redis queue runs, live Stripe calls, external provider calls, browser renders, or deployed health checks were run for this report. No earlier transcript is promoted to current validation. The next verification should begin with the P1 regression tests and exact deployment smoke paths in Sections 3 and 6, then update this report with dated command output rather than changing the audit classification by assumption.

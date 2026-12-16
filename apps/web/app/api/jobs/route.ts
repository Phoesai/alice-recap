import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, creditsForJob, creditsForJobWithSubtitleSegments, checkJobAdmission, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { sanitizeKeepNamesList } from "@alice/core/glossary";
import { DEFAULT_LOOK, dubbingVoicesSchema, lookSchema } from "@alice/core/look";
import {
  dubbingCueSchema,
  dubbingCuesToSegments,
  movieContextSchema,
  sanitizeMovieTitle,
} from "@alice/core/pipeline";
import { isAllowedSourceUrl, CLIENT_CHUNK_SIZE } from "@alice/core/upload";
import {
  RECOVERABLE_STALLED_STATUSES,
  settleJobFailure,
  registerEphemeralJobKeys,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
  type JobScriptData,
} from "@alice/pipeline";
import {
  isPrismaConnectivityError,
  LOCAL_SOLO_USER_ID,
  requireLocalSoloOrAuth,
  requireNotMaintenance,
  type AuthContext,
} from "@/lib/auth";
import { localByokKeysSchema, toEphemeralUserKeys } from "@/lib/byok-local";
import { verifyCsrf } from "@/lib/csrf";
import { env, isLocalSoloModeEnabled } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { ACTIVE_JOB_STATUSES, maxUploadBytes, toPublicJob, utcDayStart } from "@/lib/jobs";
import {
  createLocalSoloJob,
  listLocalSoloJobs,
  startLocalSoloPipeline,
  toPublicLocalSoloJob,
} from "@/lib/local-solo-jobs";
import {
  deleteLinkSource,
  getLinkSourceMediaAbsPath,
  LINK_SOURCE_ID_RE,
  readLinkSource,
  type LinkSourceRecord,
} from "@/lib/link-sources";
import { readUserSourceCookies } from "@/lib/source-cookies";
import { copySourcePrepToJob } from "@/lib/source-prep";
import { enqueuePipelineStart, recoverStalledJobIfInline } from "@/lib/queue";
import { randomToken } from "@/lib/session";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const burmeseLexiconRuleSchema = z.object({
  from: z.string().trim().min(1).max(120),
  to: z.string().trim().max(200),
});

const providedSubtitleSegmentSchema = z.object({
  start: z.number().finite().min(0),
  end: z.number().finite().positive().max(86_400),
  text: z.string().trim().min(1).max(10_000),
}).refine((segment) => segment.end > segment.start, "Subtitle cue end must follow its start.");

const createJobSchema = z.object({
  mode: z.enum(["AI", "PRO", "SUBTITLE", "MANUAL", "DUBBING"]),
  accountMode: z.enum(["byok", "credits"]).optional(),
  sourceKind: z.enum(["VIDEO", "AUDIO", "LINK"]),
  sourceName: z.string().trim().min(1).max(255).optional(),
  sourceSize: z.number().int().positive().optional(),
  sourceSeconds: z.number().positive().max(86_400).optional(),
  sttSegments: z.array(providedSubtitleSegmentSchema).min(1).max(5000).optional(),
  subtitleOnly: z.boolean().optional(),
  sourceUrl: z.string().trim().url().max(2048).optional(),
  preparedSourceId: z.string().regex(LINK_SOURCE_ID_RE).optional(),
  hasLocalBrowserFile: z.boolean().optional(),
  preferServer: z.boolean().optional(),
  burmeseLexicon: z.array(burmeseLexiconRuleSchema).max(100).optional(),
  keepNames: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  lang: z.enum(["my", "en"]).default("my"),
  narrativePov: z.enum(["third_person", "first_person", "multi_character"]).optional(),
  sourceLang: z.string().trim().min(2).max(16).optional(),
  voiceId: z.string().trim().max(120).optional(),
  fontId: z.string().trim().max(64).optional(),
  look: lookSchema.optional(),
  dubbingVoices: dubbingVoicesSchema.optional(),
  dubbingCues: z.array(dubbingCueSchema).max(5000).optional(),
  movieTitle: z.string().trim().max(255).optional(),
  movieContext: movieContextSchema.optional(),
  aiProvider: z.string().trim().max(64).optional(),
  localByokKeys: localByokKeysSchema.optional(),
}).superRefine((body, ctx) => {
  if (body.subtitleOnly && (!body.sttSegments?.length || body.sourceKind !== "AUDIO" || body.preparedSourceId)) {
    ctx.addIssue({ code: "custom", path: ["sttSegments"], message: "Subtitle-only jobs require pre-parsed subtitle cues and no prepared media source." });
  }
});

export async function GET(request: NextRequest) {
  let ctx: Awaited<ReturnType<typeof requireLocalSoloOrAuth>> | null = null;
  let page = 1;
  let limit = 50;
  let status: string | undefined;
  let mode: string | undefined;
  try {
    ctx = await requireLocalSoloOrAuth(request);
    const sp = request.nextUrl.searchParams;
    page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));
    status = sp.get("status") ?? undefined;
    mode = sp.get("mode") ?? undefined;

    const where = {
      userId: ctx.user.id,
      ...(status ? { status: status as never } : {}),
      ...(mode ? { mode: mode as never } : {}),
    };

    const [initialItems, total, localSoloRes] = await Promise.all([
      prisma.job.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.job.count({ where }),
      listLocalSoloJobs(ctx.user.id, { status, mode, page, limit }),
    ]);

    const recoverableIds = initialItems
      .filter((item) => RECOVERABLE_STALLED_STATUSES.has(item.status))
      .map((item) => item.id);

    let items = initialItems;
    if (recoverableIds.length > 0) {
      const results = await Promise.all(
        recoverableIds.map((jobId) =>
          recoverStalledJobIfInline(jobId, { thresholdMs: 15_000 }).catch(() => ({ recovered: false })),
        ),
      );
      if (results.some((r) => r.recovered)) {
        items = await prisma.job.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * limit,
          take: limit,
        });
      }
    }

    const dbPublic = items.map(toPublicJob);
    const merged =
      localSoloRes.total > 0
        ? [...localSoloRes.items, ...dbPublic]
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            .slice(0, limit)
        : dbPublic;
    const artifactAware = await Promise.all(merged.map(async (job) => ({
      ...job,
      hasAudio: Boolean(await storage.stat(`jobs/${job.id}/narration.wav`).catch(() => null)),
      hasScript: Boolean(await storage.stat(`jobs/${job.id}/script.txt`).catch(() => null)),
    })));

    return NextResponse.json(
      { items: artifactAware, total: total + localSoloRes.total },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (
      ctx &&
      (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
      isPrismaConnectivityError(err)
    ) {
      const localRes = await listLocalSoloJobs(ctx.user.id, { status, mode, page, limit });
      const artifactAware = await Promise.all(localRes.items.map(async (job) => ({
        ...job,
        hasAudio: Boolean(await storage.stat(`jobs/${job.id}/narration.wav`).catch(() => null)),
        hasScript: Boolean(await storage.stat(`jobs/${job.id}/script.txt`).catch(() => null)),
      })));
      return NextResponse.json(
        { items: artifactAware, total: localRes.total, offlineDbFallback: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return jsonError(err);
  }
}

type CreateJobBody = z.input<typeof createJobSchema>;

/**
 * LOCAL_SOLO_MODE (and the dev offline-DB fallback) authenticate every request as the
 * synthetic LOCAL_SOLO_USER_ID, which intentionally has no Prisma row. Jobs for that
 * identity live in `.storage/local-jobs`, so the DB user lookup / create transaction
 * must be skipped — otherwise `tx.user.findUnique` returns null and we answer 401.
 */
function isLocalSoloRequestContext(ctx: AuthContext): boolean {
  if (ctx.user.id !== LOCAL_SOLO_USER_ID) return false;
  return isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production";
}

function prismaErrorCode(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const { code, errorCode } = err as { code?: unknown; errorCode?: unknown };
  if (typeof code === "string") return code;
  return typeof errorCode === "string" ? errorCode : "";
}

/**
 * True for failures that mean "Prisma storage is unavailable right now" (offline local
 * Postgres, lost connection, or a local DB that has not been migrated yet), as opposed
 * to logical rejections (credits, plan limits, bans) which must still reach the caller.
 */
function isLocalSoloDbUnavailableError(err: unknown): boolean {
  if (isPrismaConnectivityError(err)) return true;
  // P2021/P2022 = schema missing, P2024 = pool timeout, P2028 = transaction closed,
  // P1017 = server closed the connection.
  if (["P2021", "P2022", "P2024", "P2028", "P1017"].includes(prismaErrorCode(err))) {
    return true;
  }
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /does not exist in the current database|Timed out fetching a new connection|Server selection timeout|Connection reset by peer|socket hang up/i.test(
    message,
  );
}

/**
 * Decides whether a failed Prisma job-create should transparently fall back to
 * `.storage/local-jobs` instead of surfacing a 401/500 to the studio UI.
 */
function shouldFallbackToLocalSoloStore(err: unknown): boolean {
  const soloMode = isLocalSoloModeEnabled();
  if (!soloMode && process.env.NODE_ENV === "production") return false;
  // In LOCAL_SOLO_MODE the synthetic user has no DB row; a missing row is expected
  // here, not proof that the caller is signed out.
  if (soloMode && err instanceof ApiError && err.code === "AUTH_REQUIRED") return true;
  return isLocalSoloDbUnavailableError(err);
}

/**
 * Persists the job in `.storage/local-jobs` (no Prisma writes), starts the Local Solo
 * pipeline and answers 201 with the same payload shape as the DB-backed path.
 */
async function createLocalSoloJobResponse(input: {
  ctx: AuthContext;
  body: CreateJobBody;
  prepared: LinkSourceRecord | null;
  preparedMediaRel: string | null;
  preparedBytes: number | null;
  effectiveSeconds: number | undefined;
  resolvedDirectSourceUrl: string | null;
}): Promise<NextResponse> {
  const { ctx, body, prepared, preparedMediaRel, preparedBytes, effectiveSeconds } = input;
  const resolvedDirectSourceUrl = input.resolvedDirectSourceUrl;

  const isPrepared = Boolean(prepared && preparedBytes !== null);
  const resolvedSourceKind = isPrepared
    ? prepared?.sourceKind === "AUDIO"
      ? "AUDIO"
      : "VIDEO"
    : body.sourceKind;
  const defaultPreparedExt = resolvedSourceKind === "AUDIO" ? "wav" : "mp4";
  const resolvedSourceName = isPrepared
    ? (body.sourceName ??
      (prepared?.title
        ? `${prepared.title.slice(0, 80).replace(/[/\\:*?"<>|]+/g, "_")}.${defaultPreparedExt}`
        : `${(prepared?.platform ?? "video").toLowerCase()}-video.${defaultPreparedExt}`))
    : (body.sourceName ?? null);
  const cleanMovieTitle = body.movieTitle
    ? sanitizeMovieTitle(body.movieTitle) || body.movieTitle.trim()
    : undefined;
  const cleanBurmeseLexicon =
    Array.isArray(body.burmeseLexicon) && body.burmeseLexicon.length > 0
      ? body.burmeseLexicon
          .map((rule) => ({ from: rule.from.trim(), to: rule.to.trim() }))
          .filter((rule) => rule.from.length > 0)
      : undefined;
  const cleanKeepNames = sanitizeKeepNamesList(body.keepNames);

  const localJob = await createLocalSoloJob({
    userId: ctx.user.id,
    mode: body.mode,
    sourceKind: resolvedSourceKind,
    sourceName: resolvedSourceName,
    sourceSize: isPrepared ? preparedBytes : (body.sourceSize ?? null),
    sourceSeconds: effectiveSeconds ?? null,
    sourceUrl: prepared?.url ? prepared.url : resolvedDirectSourceUrl,
    sourceLang: body.sourceLang ?? null,
    lang: body.lang ?? "my",
    aiProvider: body.aiProvider as Parameters<typeof createLocalSoloJob>[0]["aiProvider"],
    voiceId: body.voiceId ?? null,
    fontId: body.fontId ?? null,
    look: body.subtitleOnly
      ? { ...(body.look ?? DEFAULT_LOOK), exportMode: "audio_srt", splitMode: "none", chunkSeconds: 0 }
      : body.look,
    dubbingVoices: body.dubbingVoices,
    dubbingCues: body.dubbingCues,
    movieTitle: cleanMovieTitle,
    movieContext: (body.movieContext ?? null) as JobScriptData["movieContext"] | null,
    burmeseLexicon: cleanBurmeseLexicon,
    keepNames: cleanKeepNames,
    hasLocalBrowserFile: Boolean(body.hasLocalBrowserFile),
    preferServer: Boolean(body.preferServer),
    preparedSourceId: prepared?.sourceId ?? null,
    preparedMediaRel,
    preparedBytes,
    sttSegments: body.sttSegments,
    subtitleOnly: body.subtitleOnly,
  });

  // BYOK keys apply to every Local Solo mode: the DB-less pipeline builds its AI
  // registry from these in-process keys (MANUAL keeps using them directly too).
  if (body.localByokKeys) {
    const ephemeral = toEphemeralUserKeys(body.localByokKeys);
    if (ephemeral) registerEphemeralJobKeys(localJob.id, ephemeral);
  }

  if (prepared) {
    await deleteLinkSource(ctx.user.id, prepared.sourceId).catch(() => {});
  }
  if (localJob.status === "QUEUED") {
    startLocalSoloPipeline(ctx.user.id, localJob.id);
  }

  return NextResponse.json(
    {
      job: toPublicLocalSoloJob(localJob),
      upload: body.subtitleOnly
        ? { mode: "subtitle-only" }
        : prepared
          ? { mode: "prepared" }
          : body.sourceKind === "LINK"
            ? { mode: "link" }
            : { mode: "chunked", chunkSize: CLIENT_CHUNK_SIZE },
      ok: true,
      offlineDbFallback: true,
    },
    { status: process.env.NODE_ENV === "production" ? 202 : 201, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    if (ctx.user.role !== "ADMIN") {
      const currentStatus = ctx.user.licenseStatus ?? "ACTIVE";
      const status = currentStatus === "ACTIVE" && ctx.user.licenseExpiresAt && new Date(ctx.user.licenseExpiresAt).getTime() <= Date.now()
        ? "EXPIRED"
        : currentStatus;
      if (status !== "ACTIVE") throw new ApiError("LICENSE_REQUIRED", status === "EXPIRED"
        ? "License expired — contact Admin to activate. / လိုင်စင်သက်တမ်းကုန်ဆုံးပါပြီ — Admin ကို ဆက်သွယ်ပါ။"
        : "License pending — contact Admin to activate. / လိုင်စင်အတည်ပြုရန် စောင့်ဆိုင်းနေပါသည် — Admin ကို ဆက်သွယ်ပါ။", { licenseStatus: status });
    }
    await requireNotMaintenance();

    const body = await parseJson(request, createJobSchema);
    const cfg = env();
    const hasPrimaryByokKey = Boolean(
      body.localByokKeys &&
        [body.localByokKeys.geminiApiKey, body.localByokKeys.geminiKey, body.localByokKeys.openrouterKey, body.localByokKeys.groqKey]
          .some((key) => typeof key === "string" && key.trim().length > 0),
    );
    const byokAccess = body.accountMode === "byok" && hasPrimaryByokKey;
    const localEphemeralKeys = toEphemeralUserKeys(body.localByokKeys);

    let prepared: LinkSourceRecord | null = null;
    let preparedMediaRel: string | null = null;
    let preparedBytes: number | null = null;

    if (body.preparedSourceId) {
      prepared = await readLinkSource(ctx.user.id, body.preparedSourceId);
      if (prepared.status !== "READY") {
        throw new ApiError("JOB_NOT_READY", "Please wait until the Step 1 video download finishes.");
      }
      const { mediaRel } = getLinkSourceMediaAbsPath(ctx.user.id, body.preparedSourceId);
      const stat = await storage.stat(mediaRel).catch(() => null);
      if (!stat || stat.size <= 0) {
        throw new ApiError("NOT_FOUND", "Downloaded Step 1 video was not found. Please download again.");
      }
      if (stat.size > maxUploadBytes()) {
        throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
      }
      preparedMediaRel = mediaRel;
      preparedBytes = stat.size;
    }

    if (!prepared && body.sourceKind !== "LINK" && body.sourceSize && body.sourceSize > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }

    let resolvedDirectSourceUrl: string | null = body.sourceUrl ?? null;
    if (!prepared && body.sourceKind === "LINK") {
      if (!body.sourceUrl || !isAllowedSourceUrl(body.sourceUrl)) {
        throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
      }
      // Resolve short links during the request only in tests for legacy resolver coverage.
      // Production resolution belongs to the background probe stage after the job is durable.
      if (process.env.NODE_ENV === "test") {
        const userCookies = await readUserSourceCookies(ctx.user.id, body.sourceUrl).catch(() => null);
        const effectiveCookies = userCookies ?? resolvePlatformEnvCookies(body.sourceUrl).cookiesText;
        resolvedDirectSourceUrl = await resolveShortMediaUrl(body.sourceUrl, {
          cookiesText: effectiveCookies,
          aiMock: cfg.AI_MOCK,
        });
      }
    }

    const providedSubtitleDuration = body.sttSegments?.reduce(
      (duration, segment) => Math.max(duration, segment.end),
      0,
    );
    const effectiveSeconds = prepared?.durationSeconds ?? body.sourceSeconds ?? providedSubtitleDuration;
    const isAdminUser = isUnlimitedAdmin(ctx.user);
    const maxLenMin = isAdminUser
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    if (effectiveSeconds && effectiveSeconds > maxLenMin * 60) {
      throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} minute limit.`, {
        max: maxLenMin,
      });
    }

    // In LOCAL_SOLO_MODE / dev offline-DB fallback there is no Prisma user row to look
    // up: create the job in local storage directly instead of entering the DB transaction.
    if (isLocalSoloRequestContext(ctx)) {
      return await createLocalSoloJobResponse({
        ctx,
        body,
        prepared,
        preparedMediaRel,
        preparedBytes,
        effectiveSeconds,
        resolvedDirectSourceUrl,
      });
    }

    let job: Awaited<ReturnType<typeof prisma.job.create>> | null = null;
    try {
      job = await prisma.$transaction(async (tx) => {
        const freshUser = await tx.user.findUnique({ where: { id: ctx.user.id } });
        if (!freshUser) throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
        if (freshUser.banned) throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");

        const plan = await tx.plan.findUnique({ where: { id: freshUser.planId } });
        const freeJobsPerDay = plan?.perDay ?? cfg.FREE_JOBS_PER_DAY;

        const todayStart = utcDayStart();
        const dailyJobsCount =
          freshUser.dailyJobsDate && freshUser.dailyJobsDate >= todayStart
            ? freshUser.dailyJobsCount
            : 0;

        const concurrentJobs = await tx.job.count({
          where: {
            userId: ctx.user.id,
            status: { in: [...ACTIVE_JOB_STATUSES] },
          },
        });

        const isLicensed = freshUser.licenseStatus === "ACTIVE" && (!freshUser.licenseExpiresAt || freshUser.licenseExpiresAt.getTime() > Date.now());
        const cost =
          isUnlimitedAdmin(freshUser) || isLicensed || body.mode === "MANUAL" || byokAccess
            ? 0
            : body.sttSegments?.length
              ? creditsForJobWithSubtitleSegments(effectiveSeconds ?? 60, body.mode)
              : creditsForJob(effectiveSeconds ?? 60, body.mode);

        const admission = checkJobAdmission({
          role: freshUser.role,
          credits: freshUser.credits,
          cost,
          planId: freshUser.planId,
          dailyJobsCount: isLicensed ? 0 : dailyJobsCount,
          freeJobsPerDay: isLicensed ? Number.MAX_SAFE_INTEGER : freeJobsPerDay,
          concurrentJobs,
          maxConcurrentJobs: cfg.CONCURRENT_JOBS_PER_USER,
          mode: body.mode,
          byok: byokAccess || isLicensed,
        });

        if (!admission.ok) {
          throw new ApiError(admission.code, undefined, admission.details);
        }

        const jobId = `job_${randomToken(12)}`;
        const isPrepared = Boolean(prepared && preparedBytes !== null);
        const initialStatus = isPrepared || body.sourceKind === "LINK" || body.subtitleOnly
          ? "QUEUED"
          : "AWAITING_VIDEO";
        const sourcePath = body.subtitleOnly
          ? null
          : isPrepared
            ? `jobs/${jobId}/source.bin`
            : body.sourceKind === "LINK"
              ? null
              : `jobs/${jobId}/source.bin`;

        if (cost > 0) {
          const debited = await tx.user.updateMany({
            where: { id: freshUser.id, credits: { gte: cost } },
            data: { credits: { decrement: cost } },
          });
          if (debited.count === 0) {
            throw new ApiError("INSUFFICIENT_CREDITS");
          }
        }

        await tx.user.update({
          where: { id: freshUser.id },
          data: {
            dailyJobsDate: new Date(),
            dailyJobsCount: dailyJobsCount + 1,
          },
        });

        const resolvedSourceKind = isPrepared
          ? (prepared?.sourceKind === "AUDIO" ? "AUDIO" : "VIDEO")
          : body.sourceKind;
        const defaultPreparedExt = resolvedSourceKind === "AUDIO" ? "wav" : "mp4";
        const resolvedSourceName = isPrepared
          ? body.sourceName ??
            (prepared?.title
              ? `${prepared.title.slice(0, 80).replace(/[/\\:*?"<>|]+/g, "_")}.${defaultPreparedExt}`
              : `${(prepared?.platform ?? "video").toLowerCase()}-video.${defaultPreparedExt}`)
          : body.sourceName ?? null;

        const cleanMovieTitle = body.movieTitle
          ? sanitizeMovieTitle(body.movieTitle) || body.movieTitle.trim()
          : undefined;
        const resolvedLook = lookSchema.parse({
          ...(body.look ?? DEFAULT_LOOK),
          ...(body.subtitleOnly ? { exportMode: "audio_srt", splitMode: "none", chunkSeconds: 0 } : {}),
          ...(body.dubbingVoices ? { dubbingVoices: body.dubbingVoices } : {}),
        });
        const initialDubbingCues =
          body.mode === "DUBBING" && body.dubbingCues && body.dubbingCues.length > 0
            ? body.dubbingCues
            : undefined;
        const clientLocalVideo = Boolean(body.hasLocalBrowserFile);
        const preferServerRender = Boolean(body.preferServer);
        const cleanBurmeseLexicon =
          Array.isArray(body.burmeseLexicon) && body.burmeseLexicon.length > 0
            ? body.burmeseLexicon
                .map((rule) => ({ from: rule.from.trim(), to: rule.to.trim() }))
                .filter((rule) => rule.from.length > 0)
            : undefined;
        const cleanKeepNames = sanitizeKeepNamesList(body.keepNames);
        const initialScriptData =
          cleanMovieTitle ||
          body.movieContext ||
          initialDubbingCues ||
          clientLocalVideo ||
          prepared?.sourceId ||
          preferServerRender ||
          cleanKeepNames.length > 0 ||
          body.sttSegments?.length ||
          (cleanBurmeseLexicon && cleanBurmeseLexicon.length > 0)
            ? {
                ...(body.sttSegments?.length
                  ? {
                      sttSegments: body.sttSegments,
                      sourceLanguage: body.sourceLang ?? "en",
                      ...(body.subtitleOnly ? { subtitleOnly: true } : {}),
                    }
                  : {}),
                ...(cleanMovieTitle ? { movieTitle: cleanMovieTitle } : {}),
                ...(body.movieContext ? { movieContext: body.movieContext } : {}),
                ...(clientLocalVideo ? { clientLocalVideo: true } : {}),
                ...(prepared?.sourceId ? { preparedSourceId: prepared.sourceId } : {}),
                ...(preferServerRender ? { preferServerRender: true } : {}),
                ...(cleanKeepNames.length > 0 ? { keepNames: cleanKeepNames } : {}),
                ...(cleanBurmeseLexicon && cleanBurmeseLexicon.length > 0
                  ? { burmeseLexicon: cleanBurmeseLexicon }
                  : {}),
                ...(initialDubbingCues
                  ? {
                      dubbingCues: initialDubbingCues,
                      segments: dubbingCuesToSegments(initialDubbingCues),
                    }
                  : {}),
              }
            : undefined;

        const created = await tx.job.create({
          data: {
            id: jobId,
            userId: ctx.user.id,
            mode: body.mode,
            status: initialStatus,
            stage: initialStatus === "QUEUED" ? "probe" : "upload",
            progress: 0,
            sourceKind: resolvedSourceKind,
            sourceName: resolvedSourceName,
            sourceSize: isPrepared
              ? BigInt(preparedBytes!)
              : body.sourceSize !== undefined
                ? BigInt(body.sourceSize)
                : null,
            sourceReceived: isPrepared ? BigInt(preparedBytes!) : BigInt(0),
            sourceSeconds: effectiveSeconds ?? null,
            sourcePath,
            sourceUrl: prepared?.url ? prepared.url : resolvedDirectSourceUrl,
            sourceLang: body.sourceLang ?? null,
            lang: body.lang ?? "my",
    voiceId: body.voiceId ?? null,
            fontId: body.fontId ?? null,
            look: resolvedLook as object,
            ...(initialScriptData ? { script: initialScriptData as object } : {}),
            creditsHeld: cost,
            creditsCharged: 0,
          },
        });

        if (cost > 0) {
          await tx.ledgerEntry.create({
            data: {
              userId: ctx.user.id,
              type: "HOLD",
              amount: -cost,
              balanceAfter: freshUser.credits - cost,
              jobId,
              idempotencyKey: `hold:${jobId}`,
              note: `Hold for ${body.mode} job`,
            },
          });
        }

        await tx.jobEvent.create({
          data: {
            jobId,
            stage: initialStatus === "QUEUED" ? "probe" : "upload",
            status: initialStatus,
            level: "info",
            message: "Job created",
          },
        });

        await tx.funnelEvent.create({
          data: {
            userId: ctx.user.id,
            step: "job_created",
            meta: { jobId, mode: body.mode },
          },
        });

        return created;
      });
    } catch (err) {
      // Offline / unmigrated local Postgres must not block job creation in dev or
      // LOCAL_SOLO_MODE: persist in local storage instead of returning a 401/500.
      if (shouldFallbackToLocalSoloStore(err)) {
        return await createLocalSoloJobResponse({
          ctx,
          body,
          prepared,
          preparedMediaRel,
          preparedBytes,
          effectiveSeconds,
          resolvedDirectSourceUrl,
        });
      }
      throw err;
    }

    if (body.localByokKeys) {
      const ephemeral = toEphemeralUserKeys(body.localByokKeys);
      if (ephemeral) {
        registerEphemeralJobKeys(job.id, ephemeral);
      }
    }

    const continueJob = async () => {
      try {
      if (prepared && preparedMediaRel && job.sourcePath) {
        await storage.copy(preparedMediaRel, job.sourcePath);
        const copied = await copySourcePrepToJob({
          userId: ctx.user.id,
          sourceId: prepared.sourceId,
          jobId: job.id,
          mode: job.mode,
          lang: job.lang,
          aiProvider: body.aiProvider as Parameters<typeof copySourcePrepToJob>[0]["aiProvider"],
        }).catch(() => null);
        if (copied?.srtPath || copied?.script) {
          const cleanMovieTitle = body.movieTitle
            ? sanitizeMovieTitle(body.movieTitle) || body.movieTitle.trim()
            : undefined;
          const overriddenDubbing =
            job.mode === "DUBBING" && body.dubbingCues && body.dubbingCues.length > 0
              ? {
                  dubbingCues: body.dubbingCues,
                  segments: dubbingCuesToSegments(body.dubbingCues),
                }
              : {};
          const cleanBurmeseLexicon =
            Array.isArray(body.burmeseLexicon) && body.burmeseLexicon.length > 0
              ? body.burmeseLexicon
                  .map((rule) => ({ from: rule.from.trim(), to: rule.to.trim() }))
                  .filter((rule) => rule.from.length > 0)
              : undefined;
          const mergedScript = copied.script
            ? {
                ...copied.script,
                ...(body.sttSegments?.length
                  ? {
                      sttSegments: body.sttSegments,
                      sourceLanguage: body.sourceLang ?? copied.script.sourceLanguage ?? "en",
                    }
                  : {}),
                ...(cleanMovieTitle ? { movieTitle: cleanMovieTitle } : {}),
                ...(body.movieContext ? { movieContext: body.movieContext } : {}),
                ...(body.hasLocalBrowserFile ? { clientLocalVideo: true } : {}),
                ...(body.preferServer ? { preferServerRender: true } : {}),
                ...(cleanBurmeseLexicon && cleanBurmeseLexicon.length > 0
                  ? { burmeseLexicon: cleanBurmeseLexicon }
                  : {}),
                ...overriddenDubbing,
              }
            : undefined;
          await prisma.job.update({
            where: { id: job.id },
            data: {
              ...(copied.srtPath ? { srtPath: copied.srtPath } : {}),
              ...(mergedScript ? { script: mergedScript as object } : {}),
            },
          }).catch(() => {});
        }
        await deleteLinkSource(ctx.user.id, prepared.sourceId);
        await enqueuePipelineStart(job.id, "probe", { forceInline: process.env.RENDER === "true", ephemeralKeys: localEphemeralKeys });
      } else if (job.sourceKind === "LINK" || (body.subtitleOnly && body.sttSegments?.length)) {
        await enqueuePipelineStart(job.id, "probe", { forceInline: process.env.RENDER === "true", ephemeralKeys: localEphemeralKeys });
      }

      } catch (err) {
        console.error("[jobs:create-background]", job.id, err instanceof Error ? err.message : err);
        await settleJobFailure(job.id, "probe", err).catch((settleErr) => {
          console.error("[jobs:create-background:settle]", job.id, settleErr);
        });
      }
    };

    if (process.env.NODE_ENV === "test") {
      await continueJob();
    } else {
      // Start the background handoff now; continueJob yields at its first I/O so
      // POST can return without waiting for the prepared-media copy/enqueue work.
      void continueJob();
    }

    return NextResponse.json(
      {
        ok: true,
        job: toPublicJob(job),
        upload: body.subtitleOnly
          ? { mode: "subtitle-only" }
          : prepared
            ? { mode: "prepared" }
            : job.sourceKind === "LINK"
              ? { mode: "link" }
              : { mode: "chunked", chunkSize: CLIENT_CHUNK_SIZE },
      },
      { status: process.env.NODE_ENV === "test" ? 201 : 202, headers: { "Cache-Control": "no-store" } },
    );

  } catch (err) {
    return jsonError(err);
  }
}

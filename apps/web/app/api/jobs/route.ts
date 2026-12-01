import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, creditsForJob, checkJobAdmission, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { sanitizeKeepNamesList } from "@alice/core/glossary";
import {
  applyModeLookDefaults,
  DEFAULT_LOOK,
  dubbingVoicesSchema,
  lookSchema,
} from "@alice/core/look";
import {
  dubbingCueSchema,
  dubbingCuesToSegments,
  movieContextSchema,
  sanitizeMovieTitle,
} from "@alice/core/pipeline";
import { isAllowedSourceUrl, CLIENT_CHUNK_SIZE } from "@alice/core/upload";
import {
  RECOVERABLE_STALLED_STATUSES,
  registerEphemeralJobKeys,
  resolvePlatformEnvCookies,
  resolveShortMediaUrl,
  type JobScriptData,
} from "@alice/pipeline";
import {
  isPrismaConnectivityError,
  requireLocalSoloOrAuth,
  requireNotMaintenance,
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

const createJobSchema = z.object({
  mode: z.enum(["AI", "PRO", "SUBTITLE", "MANUAL", "DUBBING"]),
  sourceKind: z.enum(["VIDEO", "AUDIO", "LINK"]),
  sourceName: z.string().trim().min(1).max(255).optional(),
  sourceSize: z.number().int().positive().optional(),
  sourceSeconds: z.number().positive().max(86_400).optional(),
  sourceUrl: z.string().trim().url().max(2048).optional(),
  preparedSourceId: z.string().regex(LINK_SOURCE_ID_RE).optional(),
  hasLocalBrowserFile: z.boolean().optional(),
  preferServer: z.boolean().optional(),
  burmeseLexicon: z.array(burmeseLexiconRuleSchema).max(100).optional(),
  keepNames: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  lang: z.enum(["my", "en"]).default("my"),
  sourceLang: z.string().trim().min(2).max(16).optional(),
  voiceId: z.string().trim().max(120).optional(),
  fontId: z.string().trim().max(64).optional(),
  look: z.record(z.unknown()).optional(),
  dubbingVoices: dubbingVoicesSchema.optional(),
  dubbingCues: z.array(dubbingCueSchema).max(5000).optional(),
  movieTitle: z.string().trim().max(255).optional(),
  movieContext: movieContextSchema.optional(),
  localByokKeys: localByokKeysSchema.optional(),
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
          recoverStalledJobIfInline(jobId).catch(() => ({ recovered: false })),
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

    return NextResponse.json(
      { items: merged, total: total + localSoloRes.total },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (
      ctx &&
      (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
      isPrismaConnectivityError(err)
    ) {
      const localRes = await listLocalSoloJobs(ctx.user.id, { status, mode, page, limit });
      return NextResponse.json(
        { items: localRes.items, total: localRes.total, offlineDbFallback: true },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    await requireNotMaintenance();

    const body = await parseJson(request, createJobSchema);
    const cfg = env();

    const explicitBlurSourceSubs = Boolean(
      body.look &&
        typeof body.look === "object" &&
        "blurSourceSubs" in body.look &&
        typeof body.look.blurSourceSubs === "boolean",
    );
    const parsedRequestLook = lookSchema.parse({
      ...(body.look ?? DEFAULT_LOOK),
      ...(body.dubbingVoices ? { dubbingVoices: body.dubbingVoices } : {}),
    });
    const resolvedRequestLook = explicitBlurSourceSubs
      ? parsedRequestLook
      : applyModeLookDefaults(body.mode, parsedRequestLook);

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
      const userCookies = await readUserSourceCookies(ctx.user.id, body.sourceUrl).catch(() => null);
      const effectiveCookies =
        userCookies ?? resolvePlatformEnvCookies(body.sourceUrl).cookiesText;
      resolvedDirectSourceUrl = await resolveShortMediaUrl(body.sourceUrl, {
        cookiesText: effectiveCookies,
        aiMock: cfg.AI_MOCK,
      });
    }

    const effectiveSeconds = prepared?.durationSeconds ?? body.sourceSeconds;
    const isAdminUser = isUnlimitedAdmin(ctx.user);
    const maxLenMin = isAdminUser
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    if (effectiveSeconds && effectiveSeconds > maxLenMin * 60) {
      throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} minute limit.`, {
        max: maxLenMin,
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

        const cost =
          isUnlimitedAdmin(freshUser) || body.mode === "MANUAL"
            ? 0
            : creditsForJob(effectiveSeconds ?? 60, body.mode);

        const admission = checkJobAdmission({
          role: freshUser.role,
          credits: freshUser.credits,
          cost,
          planId: freshUser.planId,
          dailyJobsCount,
          freeJobsPerDay,
          concurrentJobs,
          maxConcurrentJobs: cfg.CONCURRENT_JOBS_PER_USER,
          mode: body.mode,
        });

        if (!admission.ok) {
          throw new ApiError(admission.code, undefined, admission.details);
        }

        const jobId = `job_${randomToken(12)}`;
        const isPrepared = Boolean(prepared && preparedBytes !== null);
        const initialStatus = isPrepared || body.sourceKind === "LINK" ? "QUEUED" : "AWAITING_VIDEO";
        const sourcePath = isPrepared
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
        const resolvedLook = resolvedRequestLook;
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
          preferServerRender ||
          cleanKeepNames.length > 0 ||
          (cleanBurmeseLexicon && cleanBurmeseLexicon.length > 0)
            ? {
                ...(cleanMovieTitle ? { movieTitle: cleanMovieTitle } : {}),
                ...(body.movieContext ? { movieContext: body.movieContext } : {}),
                ...(clientLocalVideo ? { clientLocalVideo: true } : {}),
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
      if (
        (isLocalSoloModeEnabled() || process.env.NODE_ENV !== "production") &&
        isPrismaConnectivityError(err)
      ) {
        const isPrepared = Boolean(prepared && preparedBytes !== null);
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
          sourceSize: isPrepared ? preparedBytes : body.sourceSize ?? null,
          sourceSeconds: effectiveSeconds ?? null,
          sourceUrl: prepared?.url ? prepared.url : resolvedDirectSourceUrl,
          sourceLang: body.sourceLang ?? null,
          lang: body.lang ?? "my",
          voiceId: body.voiceId ?? null,
          fontId: body.fontId ?? null,
          look: resolvedRequestLook,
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
        });

        if (localJob.mode === "MANUAL" && body.localByokKeys) {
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
            upload: prepared
              ? { mode: "prepared" }
              : body.sourceKind === "LINK"
                ? { mode: "link" }
                : { mode: "chunked", chunkSize: CLIENT_CHUNK_SIZE },
            offlineDbFallback: true,
          },
          { status: 201, headers: { "Cache-Control": "no-store" } },
        );
      }
      throw err;
    }

    if (job.mode === "MANUAL" && body.localByokKeys) {
      const ephemeral = toEphemeralUserKeys(body.localByokKeys);
      if (ephemeral) {
        registerEphemeralJobKeys(job.id, ephemeral);
      }
    }

    if (prepared && preparedMediaRel && job.sourcePath) {
      await storage.copy(preparedMediaRel, job.sourcePath);
      const copied = await copySourcePrepToJob({
        userId: ctx.user.id,
        sourceId: prepared.sourceId,
        jobId: job.id,
        mode: job.mode,
        lang: job.lang,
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
      await enqueuePipelineStart(job.id, "probe");
    } else if (job.sourceKind === "LINK") {
      await enqueuePipelineStart(job.id, "probe");
    }

    return NextResponse.json(
      {
        job: toPublicJob(job),
        upload: prepared
          ? { mode: "prepared" }
          : job.sourceKind === "LINK"
            ? { mode: "link" }
            : { mode: "chunked", chunkSize: CLIENT_CHUNK_SIZE },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

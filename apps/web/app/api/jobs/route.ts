import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, creditsForJob, checkJobAdmission, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import { isAllowedSourceUrl, CLIENT_CHUNK_SIZE } from "@alice/core/upload";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { ACTIVE_JOB_STATUSES, maxUploadBytes, toPublicJob, utcDayStart } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";
import { randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";

const createJobSchema = z.object({
  mode: z.enum(["AI", "PRO", "SUBTITLE", "MANUAL"]),
  sourceKind: z.enum(["VIDEO", "AUDIO", "LINK"]),
  sourceName: z.string().trim().min(1).max(255).optional(),
  sourceSize: z.number().int().positive().optional(),
  sourceSeconds: z.number().positive().max(86_400).optional(),
  sourceUrl: z.string().trim().url().max(2048).optional(),
  lang: z.enum(["my", "en"]).default("my"),
  sourceLang: z.string().trim().min(2).max(16).optional(),
  voiceId: z.string().trim().max(64).optional(),
  fontId: z.string().trim().max(64).optional(),
  look: lookSchema.optional(),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const sp = request.nextUrl.searchParams;
    const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));
    const status = sp.get("status") ?? undefined;
    const mode = sp.get("mode") ?? undefined;

    const where = {
      userId: ctx.user.id,
      ...(status ? { status: status as never } : {}),
      ...(mode ? { mode: mode as never } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.job.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.job.count({ where }),
    ]);

    return NextResponse.json(
      { items: items.map(toPublicJob), total },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();

    const body = await parseJson(request, createJobSchema);
    const cfg = env();

    if (body.sourceKind !== "LINK" && body.sourceSize && body.sourceSize > maxUploadBytes()) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "The file is larger than the limit.");
    }

    if (body.sourceKind === "LINK") {
      if (!body.sourceUrl || !isAllowedSourceUrl(body.sourceUrl)) {
        throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
      }
    }

    const isAdminUser = isUnlimitedAdmin(ctx.user);
    const maxLenMin = isAdminUser
      ? Math.max(ctx.wallet.maxLenMin, ADMIN_UNLIMITED_MAX_LEN_MIN)
      : ctx.wallet.maxLenMin;
    if (body.sourceSeconds && body.sourceSeconds > maxLenMin * 60) {
      throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} minute limit.`, {
        max: maxLenMin,
      });
    }

    const job = await prisma.$transaction(async (tx) => {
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
          : creditsForJob(body.sourceSeconds ?? 60, body.mode);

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
      const initialStatus = body.sourceKind === "LINK" ? "QUEUED" : "AWAITING_VIDEO";
      const sourcePath = body.sourceKind === "LINK" ? null : `jobs/${jobId}/source.bin`;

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

      const created = await tx.job.create({
        data: {
          id: jobId,
          userId: ctx.user.id,
          mode: body.mode,
          status: initialStatus,
          stage: initialStatus === "QUEUED" ? "probe" : "upload",
          progress: 0,
          sourceKind: body.sourceKind,
          sourceName: body.sourceName ?? null,
          sourceSize: body.sourceSize !== undefined ? BigInt(body.sourceSize) : null,
          sourceReceived: BigInt(0),
          sourceSeconds: body.sourceSeconds ?? null,
          sourcePath,
          sourceUrl: body.sourceUrl ?? null,
          sourceLang: body.sourceLang ?? null,
          lang: body.lang ?? "my",
          voiceId: body.voiceId ?? null,
          fontId: body.fontId ?? null,
          look: (body.look ?? DEFAULT_LOOK) as object,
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

    if (job.sourceKind === "LINK") {
      await enqueuePipelineStart(job.id, "probe");
    }

    return NextResponse.json(
      {
        job: toPublicJob(job),
        upload:
          job.sourceKind === "LINK"
            ? { mode: "link" }
            : { mode: "chunked", chunkSize: CLIENT_CHUNK_SIZE },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

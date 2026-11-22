import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { formatRetentionCountdown } from "@alice/core/manual";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const jobs = await prisma.job.findMany({
      where: { userId: ctx.user.id },
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    let outputsBytes = 0;
    let workBytes = 0;
    const now = new Date();

    const videos = await Promise.all(
      jobs.map(async (job) => {
        const outBytes = job.outputBytes ? Number(job.outputBytes) : 0;
        const srcStat = job.sourcePath ? await storage.stat(job.sourcePath) : null;
        const srcBytes = srcStat?.size ?? (job.sourceSize ? Number(job.sourceSize) : 0);
        outputsBytes += outBytes;
        workBytes += srcBytes;
        return {
          ...toPublicJob(job),
          outputBytes: outBytes,
          sourceBytes: srcBytes,
          retention: formatRetentionCountdown(job.expiresAt, now),
        };
      }),
    );

    const usedBytes = outputsBytes + workBytes;
    const quotaBytes = ctx.wallet.planId === "free" ? 2 * 1024 ** 3 : 20 * 1024 ** 3;

    return NextResponse.json(
      {
        usedBytes,
        totalBytes: quotaBytes,
        outputsBytes,
        workBytes,
        videos,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

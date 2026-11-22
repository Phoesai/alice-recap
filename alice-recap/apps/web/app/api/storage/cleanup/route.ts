import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const now = new Date();

    const jobs = await prisma.job.findMany({
      where: { userId: ctx.user.id },
      take: 200,
    });

    const toSweep = jobs.filter(
      (j) =>
        j.status === "EXPIRED" ||
        j.status === "FAILED" ||
        j.status === "CANCELLED" ||
        (j.status === "DONE" && j.expiresAt !== null && j.expiresAt <= now),
    );

    let freedBytes = 0;
    let cleanedJobs = 0;

    for (const job of toSweep) {
      const hasAnyPath = Boolean(
        job.sourcePath || job.outputPath || job.srtPath || job.thumbPath || job.postKitPath,
      );
      if (!hasAnyPath && job.status === "EXPIRED") continue;

      freedBytes += (job.outputBytes ? Number(job.outputBytes) : 0) + Number(job.sourceReceived);
      await storage.removeJobDir(job.id);
      await prisma.job.update({
        where: { id: job.id },
        data: {
          status: job.status === "DONE" ? "EXPIRED" : job.status,
          sourcePath: null,
          outputPath: null,
          srtPath: null,
          thumbPath: null,
          postKitPath: null,
        },
      });
      cleanedJobs += 1;
    }

    return NextResponse.json(
      { freedBytes, cleanedJobs },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

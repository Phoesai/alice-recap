import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { abortRunningJob } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { TERMINAL_JOB_STATUSES } from "@/lib/jobs";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

const bulkDeleteSchema = z.object({
  ids: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  cleanupFailedCancelled: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, bulkDeleteSchema);

    let targets: Array<{ id: string }> = [];
    if (body.cleanupFailedCancelled) {
      targets = await prisma.job.findMany({
        where: {
          userId: ctx.user.id,
          status: { in: ["FAILED", "CANCELLED", "EXPIRED"] },
        },
      });
    } else if (body.ids && body.ids.length > 0) {
      targets = await prisma.job.findMany({
        where: {
          userId: ctx.user.id,
          id: { in: body.ids },
        },
      });
    }

    if (targets.length === 0) {
      return NextResponse.json(
        { ok: true, deletedCount: 0 },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }

    const idsToDelete = targets.map((j) => j.id);
    for (const id of idsToDelete) {
      abortRunningJob(id);
    }

    await prisma.$transaction(async (tx) => {
      for (const id of idsToDelete) {
        const freshJob = await tx.job.findUnique({ where: { id } });
        if (!freshJob || freshJob.userId !== ctx.user.id) continue;

        const freshTerminal = (TERMINAL_JOB_STATUSES as readonly string[]).includes(freshJob.status);
        if (!freshTerminal && freshJob.creditsHeld > 0) {
          const claimed = await tx.job.updateMany({
            where: { id: freshJob.id, status: { notIn: [...TERMINAL_JOB_STATUSES] } },
            data: {
              status: "CANCELLED",
              creditsHeld: 0,
              finishedAt: freshJob.finishedAt ?? new Date(),
            },
          });
          if (claimed.count > 0) {
            const updatedUser = await tx.user.update({
              where: { id: ctx.user.id },
              data: { credits: { increment: freshJob.creditsHeld } },
            });
            await tx.ledgerEntry.create({
              data: {
                userId: ctx.user.id,
                type: "REFUND",
                amount: freshJob.creditsHeld,
                balanceAfter: updatedUser.credits,
                jobId: null,
                idempotencyKey: `settle:${freshJob.id}`,
                note: "Refund on bulk job delete",
              },
            });
          }
        }
      }

      await tx.ledgerEntry.updateMany({
        where: { jobId: { in: idsToDelete } },
        data: { jobId: null },
      });

      await tx.job.deleteMany({
        where: {
          userId: ctx.user.id,
          id: { in: idsToDelete },
        },
      });
    });

    await Promise.all(idsToDelete.map((id) => storage.removeJobDir(id)));

    return NextResponse.json(
      { ok: true, deletedCount: idsToDelete.length },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

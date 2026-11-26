import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { runRetentionSweep } from "@alice/pipeline";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const sweepSchema = z.object({
  dryRun: z.boolean().optional().default(true),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const body = await parseJson(request, sweepSchema);

    const result = await runRetentionSweep({
      db: prisma,
      dryRun: body.dryRun,
    });

    if (!body.dryRun) {
      await prisma.funnelEvent.create({
        data: {
          userId: admin.user.id,
          step: "audit:admin_disk_sweep",
          meta: {
            expiredJobs: result.expiredJobs,
            purgedSources: result.purgedSources,
            orphanedSourceFiles: result.orphanedSourceFiles,
            orphanedSourceBytes: result.orphanedSourceBytes,
            prunedQuotaRows: result.prunedQuotaRows,
            expiredOrders: result.expiredOrders,
            freedBytes: result.freedBytes,
          },
        },
      });
    }

    return NextResponse.json(result, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

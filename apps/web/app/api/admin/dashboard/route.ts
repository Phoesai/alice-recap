import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [users, jobsToday, failed24h, pendingOrders, approvedOrders, runningJobs, queuedJobs] =
      await Promise.all([
        prisma.user.count(),
        prisma.job.count({ where: { createdAt: { gte: startOfDay } } }),
        prisma.job.count({ where: { status: "FAILED", createdAt: { gte: last24h } } }),
        prisma.order.count({ where: { status: { in: ["PENDING", "PROOF_UPLOADED"] } } }),
        prisma.order.findMany({ where: { status: "APPROVED" } }),
        prisma.job.count({ where: { status: "RUNNING" } }),
        prisma.job.count({ where: { status: "QUEUED" } }),
      ]);

    const revenueMmk = approvedOrders.reduce(
      (sum: number, o: { amountMmk?: number | null }) => sum + (o.amountMmk ?? 0),
      0,
    );

    return NextResponse.json(
      {
        kpis: {
          users,
          jobsToday,
          failed24h,
          pendingOrders,
          revenueMmk,
        },
        queue: {
          running: runningJobs,
          waiting: queuedJobs,
          workers: 0,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

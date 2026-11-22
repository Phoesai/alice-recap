import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { env } from "@/lib/env";
import { utcDayStart } from "@/lib/jobs";
import { jsonError } from "@/lib/http";
import { getPricingSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const todayStart = utcDayStart(now);

    const [freshUser, allJobs, pricing] = await Promise.all([
      prisma.user.findUnique({ where: { id: ctx.user.id } }),
      prisma.job.findMany({
        where: { userId: ctx.user.id },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      getPricingSettings(),
    ]);

    const monthJobs = allJobs.filter((j) => j.createdAt >= monthStart);
    const manualMonthJobs = monthJobs.filter((j) => j.mode === "MANUAL");
    const totalSeconds = manualMonthJobs.reduce(
      (sum, j) => sum + (j.sourceSeconds ?? 0),
      0,
    );

    const usedToday =
      freshUser?.dailyJobsDate && freshUser.dailyJobsDate >= todayStart
        ? freshUser.dailyJobsCount
        : 0;

    return NextResponse.json(
      {
        month: {
          jobs: manualMonthJobs.length,
          totalJobs: monthJobs.length,
          sttMinutes: Number((totalSeconds / 60).toFixed(1)),
          translateCalls: manualMonthJobs.filter((j) => j.status === "DONE").length,
        },
        limits: {
          planId: ctx.wallet.planId,
          manualOnly: ctx.wallet.manualOnly,
          unlimited: ctx.wallet.unlimited,
          freeMaxMinutes: ctx.wallet.maxLenMin,
          freeJobsPerDay: ctx.wallet.perDay ?? pricing.freeJobsPerDay ?? env().FREE_JOBS_PER_DAY,
          usedToday,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

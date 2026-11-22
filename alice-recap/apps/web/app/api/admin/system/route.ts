import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { buildFailedByStepStats, mergeBreakerStatuses } from "@alice/core/ops";
import { providerBreaker } from "@alice/ai";
import { getStorageDiskStats, runLedgerAudit } from "@alice/pipeline";
import { getSystemFlags, requireAdmin, resolveAppBaseUrl } from "@/lib/auth";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const cfg = env();
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [flags, disk, ledgerAudit, breakerSetting, jobs] = await Promise.all([
      getSystemFlags(),
      getStorageDiskStats(),
      runLedgerAudit(prisma),
      prisma.setting.findUnique({ where: { key: "breaker" } }),
      prisma.job.findMany({ take: 2000, orderBy: { createdAt: "desc" } }),
    ]);

    const running = jobs.filter((j) => j.status === "RUNNING").length;
    const waiting = jobs.filter((j) => j.status === "QUEUED").length;
    const recentJobs = jobs.filter(
      (j) => j.createdAt instanceof Date && j.createdAt.getTime() >= last24h.getTime(),
    );
    const completed24h = recentJobs.filter((j) => j.status === "DONE").length;
    const failed24h = recentJobs.filter((j) => j.status === "FAILED");

    const failedByStep = buildFailedByStepStats(
      failed24h.map((j) => ({ stage: j.stage, errorCode: j.errorCode })),
    );

    const runtimeSnapshots = providerBreaker.snapshot().map((s) => ({
      id: s.provider,
      state:
        s.state === "OPEN"
          ? ("open" as const)
          : s.state === "HALF_OPEN"
            ? ("half-open" as const)
            : ("closed" as const),
    }));

    const breakers = mergeBreakerStatuses(
      (breakerSetting?.value as Record<string, unknown> | undefined) ?? null,
      runtimeSnapshots,
    );

    const baseUrl = resolveAppBaseUrl(request, cfg.APP_URL);
    return NextResponse.json(
      {
        ok: true,
        flags,
        aiMock: cfg.AI_MOCK,
        appUrl: baseUrl,
        googleConfigured: Boolean(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET),
        googleRedirectUri: `${baseUrl}/api/auth/google/callback`,
        upstashConfigured: Boolean(cfg.UPSTASH_REDIS_REST_URL && cfg.UPSTASH_REDIS_REST_TOKEN),
        redisConfigured: Boolean(cfg.REDIS_URL),
        services: {
          db: "up",
          redis: cfg.REDIS_URL ? "configured" : "inline-fallback",
          aiMode: cfg.AI_MOCK ? "mock" : "live",
        },
        queue: {
          running,
          waiting,
          completed24h,
          failed24h: failed24h.length,
        },
        disk,
        failedByStep,
        breakers,
        ledgerAudit: {
          ok: ledgerAudit.ok,
          checkedUsers: ledgerAudit.checkedUsers,
          mismatchCount: ledgerAudit.mismatches.length,
          mismatches: ledgerAudit.mismatches.slice(0, 20),
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { assertValidTransition } from "@alice/core/pipeline";
import { abortRunningJob, type JobScriptData } from "@alice/pipeline";
import { requireAuth, requireNotMaintenance } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { toPublicJob } from "@/lib/jobs";
import { POST as resumeJob } from "../resume/route";

export const dynamic = "force-dynamic";

const controlSchema = z.object({
  action: z.enum(["pause", "restart", "switch_engine"]),
  renderEngine: z.enum(["auto", "webcodecs", "wasm", "server"]).optional(),
});

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const parsed = controlSchema.safeParse(await request.clone().json().catch(() => null));
    if (!parsed.success) throw new ApiError("VALIDATION_FAILED", "Choose pause, restart, or a supported render engine.");
    if (parsed.data.action === "restart") {
      const body = await request.clone().json().catch(() => ({})) as { localByokKeys?: unknown };
      const forwardedRequest = new NextRequest(request.url, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify(body.localByokKeys ? { localByokKeys: body.localByokKeys } : {}),
      });
      return resumeJob(forwardedRequest, context);
    }
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await requireNotMaintenance();
    const { id } = await context.params;
    const job = await prisma.job.findUnique({ where: { id } });
    if (!job || job.userId !== ctx.user.id) throw new ApiError("JOB_NOT_FOUND", "Job not found.");
    const script = (job.script as JobScriptData | null) ?? {};

    if (parsed.data.action === "pause") {
      if (["DONE", "FAILED", "CANCELLED", "EXPIRED", "PAUSED"].includes(job.status)) {
        throw new ApiError("JOB_NOT_READY", "This job cannot be paused in its current state.");
      }
      const pausedScript: JobScriptData = { ...script, userPausedAt: new Date().toISOString() };
      if (job.status !== "RUNNING") assertValidTransition(job.status, "PAUSED");
      const updated = await prisma.job.update({
        where: { id },
        data: {
          status: "PAUSED",
          script: pausedScript as object,
          errorCode: null,
          errorMessage: null,
          finishedAt: null,
        },
      });
      abortRunningJob(id);
      await prisma.jobEvent.create({
        data: { jobId: id, stage: job.stage, status: "PAUSED", level: "warn", message: "Paused by user; completed artifacts and cached speech retained." },
      });
      return NextResponse.json({ job: toPublicJob(updated) }, { headers: { "Cache-Control": "no-store" } });
    }

    if (parsed.data.action === "switch_engine") {
      if (!parsed.data.renderEngine) throw new ApiError("VALIDATION_FAILED", "A render engine is required.");
      const updated = await prisma.job.update({
        where: { id },
        data: { script: { ...script, preferredRenderEngine: parsed.data.renderEngine } as object },
      });
      await prisma.jobEvent.create({
        data: { jobId: id, stage: "render", status: job.status, level: "info", message: `Render engine preference set to ${parsed.data.renderEngine}; ready speech and upstream artifacts will be reused.` },
      });
      return NextResponse.json({ job: toPublicJob(updated) }, { headers: { "Cache-Control": "no-store" } });
    }

    throw new ApiError("JOB_NOT_READY", "Use the resume endpoint to restart from the latest valid checkpoint.");
  } catch (err) {
    return jsonError(err);
  }
}

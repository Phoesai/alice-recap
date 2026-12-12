import { randomUUID } from "node:crypto";
import fsSync from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { encryptEphemeralKeysForQueue, type EphemeralUserKeys } from "@alice/pipeline";
import { ApiError } from "@alice/core/errors";
import {
  recoverStalledInlineJob,
  runJobPipeline,
  type PipelineStage,
  type RecoverStalledInlineJobOptions,
  type RecoverStalledInlineJobResult,
} from "@alice/pipeline";
import { isInlineQueueMode } from "@alice/pipeline/worker-safe";
import { cloudflareExecutionContext, env, runtimeEnv } from "@/lib/env";
import { prisma } from "@alice/db";

function findRepoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i += 1) {
    if (fsSync.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

const runtimeImport = new Function("spec", "return import(spec)") as (spec: string) => Promise<{
  Queue: new (name: string, opts: unknown) => {
    add: (name: string, data: unknown, jobOpts: unknown) => Promise<unknown>;
    getWorkers: () => Promise<unknown[]>;
    close: () => Promise<void>;
  };
}>;

/**
 * Enqueues a job stage onto BullMQ when REDIS_URL is configured; otherwise runs
 * the exact same pipeline asynchronously in-process for no-Redis local dev.
 */
export function assertByokQueueConfiguration(
  keys?: EphemeralUserKeys | null,
  opts?: { forceInline?: boolean },
): void {
  const distributed = Boolean(env().REDIS_URL && !opts?.forceInline && !isInlineQueueMode(runtimeEnv()));
  const hasKeys = Boolean(keys && Object.values(keys).some((value) => typeof value === "string" && value.trim()));
  if (distributed && hasKeys && !(runtimeEnv().ENCRYPTION_KEY?.trim() || runtimeEnv().APP_SECRET?.trim())) {
    throw new ApiError(
      "VALIDATION_FAILED",
      "Distributed BYOK jobs require ENCRYPTION_KEY or APP_SECRET. Save keys in Vault or run inline.",
    );
  }
}

export async function enqueuePipelineStart(
  jobId: string,
  stage: PipelineStage = "probe",
  opts?: { syncInTest?: boolean; forceNewJobId?: boolean; forceInline?: boolean; ephemeralKeys?: EphemeralUserKeys; runToken?: string },
): Promise<{ driver: "bullmq" | "inline" }> {
  const runToken = opts?.runToken ?? randomUUID();
  const activeJob = await prisma.job.findUnique({ where: { id: jobId } });
  if (activeJob) {
    const script = (activeJob.script as Record<string, unknown> | null) ?? {};
    await prisma.job.update({
      where: { id: jobId },
      data: { script: { ...script, activeRunToken: runToken } as object },
    });
  }
  const redisUrl = env().REDIS_URL;

  if (redisUrl && !opts?.forceInline && !isInlineQueueMode(runtimeEnv())) {
    try {
      const bullmqEsm = pathToFileURL(
        path.resolve(findRepoRoot(), "apps/worker/node_modules/bullmq/dist/esm/index.js"),
      ).href;
      const { Queue } = await runtimeImport(bullmqEsm);
      const queue = new Queue("alice-jobs", { connection: { url: redisUrl } });
      try {
        const activeWorkers = await queue.getWorkers();
        if (activeWorkers.length === 0) {
          console.warn("[queue] No active BullMQ worker connection; starting the pipeline inline.");
        } else {
          assertByokQueueConfiguration(opts?.ephemeralKeys, opts);
          const byokEnvelope = encryptEphemeralKeysForQueue(
            opts?.ephemeralKeys,
            runtimeEnv().ENCRYPTION_KEY?.trim() || runtimeEnv().APP_SECRET?.trim() || "",
          );
          const bullJobId = opts?.forceNewJobId
            ? `${stage}:${jobId}:r${Date.now()}`
            : `${stage}:${jobId}`;
          await queue.add(
            stage,
            { jobId, ...(byokEnvelope ? { byokEnvelope } : {}), runToken },
            {
              attempts: stage === "probe" ? 1 : 3,
              backoff: { type: "exponential", delay: 5_000 },
              jobId: bullJobId,
              removeOnComplete: 500,
              removeOnFail: 500,
            },
          );
          return { driver: "bullmq" };
        }
      } finally {
        await queue.close().catch(() => {});
      }
    } catch (err) {
      console.warn(
        "[queue] BullMQ enqueue unavailable, falling back to inline runner:",
        err instanceof Error ? err.message : "unknown",
      );
    }
  }

  if (opts?.syncInTest) {
    await runJobPipeline(jobId, { startStage: stage, retryDelayMs: 0, runToken });
  } else if (process.env.NODE_ENV !== "test") {
    const task = runJobPipeline(jobId, { startStage: stage, runToken }).catch((err) => {
      console.error("[pipeline:inline]", jobId, err instanceof Error ? err.message : err);
    });
    const context = cloudflareExecutionContext();
    if (context?.waitUntil) context.waitUntil(task);
  }

  return { driver: "inline" };
}

const inlineRunnerKicks = new Map<string, Promise<void>>();
const inlineRunnerKickAt = new Map<string, number>();

/** Re-checks the queue and starts the standard runner once per process/job. */
export function kickInlineJobRunner(jobId: string, stage: PipelineStage = "probe"): Promise<void> {
  const existing = inlineRunnerKicks.get(jobId);
  if (existing) return existing;
  const kickedAt = inlineRunnerKickAt.get(jobId) ?? 0;
  if (Date.now() - kickedAt < 10_000) return Promise.resolve();
  inlineRunnerKickAt.set(jobId, Date.now());
  const kick = enqueuePipelineStart(jobId, stage).then(() => undefined).finally(() => {
    inlineRunnerKicks.delete(jobId);
  });
  inlineRunnerKicks.set(jobId, kick);
  return kick;
}

export async function recoverStalledJobIfInline(
  jobId: string,
  opts?: RecoverStalledInlineJobOptions,
): Promise<RecoverStalledInlineJobResult> {
  const currentEnv = env();
  return recoverStalledInlineJob(jobId, {
    ...opts,
    rawEnv: {
      REDIS_URL: currentEnv.REDIS_URL,
      INLINE_QUEUE: process.env.RENDER === "true" ? "1" : currentEnv.INLINE_QUEUE,
      ...opts?.rawEnv,
    },
    triggerPipeline:
      opts?.triggerPipeline ??
      ((targetId, startOpts) => runJobPipeline(targetId, startOpts)),
  });
}

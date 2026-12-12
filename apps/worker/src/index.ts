/**
 * ALICE Recap — BullMQ worker (M3).
 * Executes pipeline stages (probe -> extract -> transcribe -> translate -> recap-script -> captions),
 * writes JobEvent + progress, enqueues next stage with deduplicated jobId `${stage}:${jobId}`,
 * and settles failures + refunds once retries are exhausted.
 */
import { UnrecoverableError, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import {
  defaultTranslationCache,
  RedisTranslationCache,
  setDefaultTranslationCache,
} from "@alice/ai";
import {
  clearJobAbort,
  cumulativeProgress,
  withQueueEphemeralKeys,
  isNonRetryableError,
  logActiveStorageDriver,
  PIPELINE_STAGE_ATTEMPTS,
  PIPELINE_STAGES,
  registerJobAbort,
  runLedgerAudit,
  runRetentionSweep,
  runStage,
  settleJobFailure,
  type PipelineStage,
} from "@alice/pipeline";
import { prisma } from "@alice/db";
import { createQueue, jobOptionsFor, QUEUE_NAME } from "./queue";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const rawConcurrency = Number(
  process.env.WORKER_CONCURRENCY ?? process.env.CONCURRENCY ?? 1,
);
const CONCURRENCY =
  Number.isFinite(rawConcurrency) && rawConcurrency >= 1 ? Math.floor(rawConcurrency) : 1;
const RETENTION_CRON_MS = 15 * 60 * 1000;
const LEDGER_CRON_MS = 60 * 60 * 1000;

const INSECURE_DEFAULT_SECRETS = new Set([
  "dev-only-session-secret-change-me",
  "dev-only-encryption-key-change-me",
  "change-me-32chars-minimum-length",
  "change-me-32-bytes-base64-0123456789ab",
]);

function assertWorkerProductionSecrets(rawEnv: NodeJS.ProcessEnv = process.env): void {
  if (rawEnv.NODE_ENV !== "production") return;
  const issues: string[] = [];
  const sessionSecret = rawEnv.SESSION_SECRET?.trim() ?? "";
  const encryptionKey = rawEnv.ENCRYPTION_KEY?.trim() || rawEnv.APP_SECRET?.trim() || "";

  if (!sessionSecret) {
    issues.push("SESSION_SECRET is missing or empty.");
  } else if (INSECURE_DEFAULT_SECRETS.has(sessionSecret)) {
    issues.push("SESSION_SECRET cannot use a hardcoded default placeholder.");
  } else if (sessionSecret.length < 32) {
    issues.push("SESSION_SECRET must be at least 32 characters.");
  }

  if (!encryptionKey) {
    issues.push("ENCRYPTION_KEY or APP_SECRET is missing or empty.");
  } else if (INSECURE_DEFAULT_SECRETS.has(encryptionKey)) {
    issues.push("ENCRYPTION_KEY cannot use a hardcoded default placeholder.");
  } else if (sessionSecret && encryptionKey === sessionSecret) {
    issues.push("ENCRYPTION_KEY must not match or fall back to SESSION_SECRET.");
  }

  if (issues.length > 0) {
    throw new Error(
      `Fatal worker configuration error (NODE_ENV=production): ${issues.join(" ")}`,
    );
  }
}

type Payload = { jobId: string; byokEnvelope?: string; runToken?: string };

async function main() {
  assertWorkerProductionSecrets(process.env);
  logActiveStorageDriver();
  const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createQueue(REDIS_URL);

  connection.on("error", (err) => console.error("[redis]", err.message));
  setDefaultTranslationCache(
    new RedisTranslationCache({
      client: connection,
      fallback: defaultTranslationCache,
    }),
  );

  const worker = new Worker<Payload>(
    QUEUE_NAME,
    async (job: Job<Payload>) => {
      const stage = job.name as PipelineStage;
      if (!PIPELINE_STAGES.includes(stage)) {
        throw new UnrecoverableError(`Unknown stage: ${job.name}`);
      }

      const { jobId, runToken } = job.data;
      if (runToken) {
        const activeJob = await prisma.job.findUnique({ where: { id: jobId } });
        const activeScript = (activeJob?.script as { activeRunToken?: string } | null) ?? {};
        if (activeScript.activeRunToken !== runToken) return;
      }
      if (stage === "render" && process.env.ENABLE_SERVER_FFMPEG?.trim().toLowerCase() === "false") {
        const disabledError = new UnrecoverableError(
          "Server FFmpeg is disabled. Enable ENABLE_SERVER_FFMPEG=true to permit this render job.",
        );
        await settleJobFailure(jobId, stage, disabledError, undefined, runToken);
        throw disabledError;
      }
      const controller = registerJobAbort(jobId, runToken);
      if (controller.signal.aborted) return;
      const maxAttempts = PIPELINE_STAGE_ATTEMPTS[stage];

      try {
        await job.updateProgress(cumulativeProgress(stage, 0.05));
        const outcome = await withQueueEphemeralKeys(
          jobId,
          job.data.byokEnvelope,
          process.env.ENCRYPTION_KEY?.trim() || process.env.APP_SECRET?.trim() || "",
          () => runStage(stage, jobId, { signal: controller.signal, runToken }),
        );
        await job.updateProgress(cumulativeProgress(stage, 1));

        if (outcome.nextStage) {
          await queue.add(
            outcome.nextStage,
            { jobId, ...(job.data.byokEnvelope ? { byokEnvelope: job.data.byokEnvelope } : {}), ...(runToken ? { runToken } : {}) },
            jobOptionsFor(outcome.nextStage, jobId),
          );
        }
      } catch (err) {
        const nonRetryable = isNonRetryableError(err);
        const exhausted = job.attemptsMade + 1 >= maxAttempts;
        if (nonRetryable || exhausted) {
          await settleJobFailure(jobId, stage, err, undefined, runToken);
          if (nonRetryable) {
            throw new UnrecoverableError(err instanceof Error ? err.message : "Unrecoverable stage error");
          }
        }
        throw err;
      } finally {
        clearJobAbort(jobId, controller);
      }
    },
    { connection, concurrency: CONCURRENCY },
  );

  worker.on("completed", (job) => {
    console.log(`[done] ${job.name} job=${job.data.jobId}`);
  });
  worker.on("failed", (job, err) => {
    console.error(`[fail] ${job?.name} job=${job?.data?.jobId} ${err.message}`);
  });

  console.log(`worker up · concurrency=${CONCURRENCY} · queue=${QUEUE_NAME}`);

  let retentionRunning = false;
  let ledgerRunning = false;

  const retentionTimer = setInterval(() => {
    if (retentionRunning) return;
    retentionRunning = true;
    void runRetentionSweep({ db: prisma })
      .then((res) => {
        if (res.expiredJobs > 0 || res.purgedSources > 0 || res.expiredOrders > 0 || res.disk.alert) {
          console.log(
            `[retention] expiredJobs=${res.expiredJobs} purgedSources=${res.purgedSources} expiredOrders=${res.expiredOrders} diskUsed=${res.disk.percentUsed}% alert=${res.disk.alert}`,
          );
        }
      })
      .catch((err) => console.error("[retention]", err instanceof Error ? err.message : err))
      .finally(() => {
        retentionRunning = false;
      });
  }, RETENTION_CRON_MS);
  retentionTimer.unref?.();

  const ledgerTimer = setInterval(() => {
    if (ledgerRunning) return;
    ledgerRunning = true;
    void runLedgerAudit(prisma)
      .then((res) => {
        if (!res.ok) {
          console.error(`[ledger-alert] I1 mismatch count=${res.mismatches.length}`, res.mismatches);
        }
      })
      .catch((err) => console.error("[ledger-audit]", err instanceof Error ? err.message : err))
      .finally(() => {
        ledgerRunning = false;
      });
  }, LEDGER_CRON_MS);
  ledgerTimer.unref?.();

  const shutdown = async (signal: string) => {
    console.log(`${signal} received — draining`);
    clearInterval(retentionTimer);
    clearInterval(ledgerTimer);
    await worker.close();
    await queue.close();
    await connection.quit();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

export { jobOptionsFor, cumulativeProgress };

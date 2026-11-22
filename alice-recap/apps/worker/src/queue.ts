/**
 * ALICE Recap — queue definitions (plan §9).
 * Stage order matters: pipeline.ts enqueues the next stage on success.
 */
import { Queue, type JobsOptions } from "bullmq";

export const QUEUE_NAME = "alice-jobs";

export const STAGES = [
  "probe",
  "extract",
  "transcribe",
  "translate",
  "recap-script",
  "tts",
  "captions",
  "render",
] as const;

export type Stage = (typeof STAGES)[number];

/** Progress weights so the UI can show a believable percentage (plan §9.3). */
export const STAGE_WEIGHT: Record<Stage, number> = {
  probe: 3,
  extract: 7,
  transcribe: 25,
  translate: 15,
  "recap-script": 5,
  tts: 20,
  captions: 2,
  render: 23,
};

/** BullMQ attempts per stage (plan §9.3). */
export const STAGE_ATTEMPTS: Record<Stage, number> = {
  probe: 1,
  extract: 2,
  transcribe: 3,
  translate: 3,
  "recap-script": 2,
  tts: 3,
  captions: 1,
  render: 1,
};

export function jobOptionsFor(stage: Stage, jobId: string): JobsOptions {
  return {
    attempts: STAGE_ATTEMPTS[stage],
    backoff: { type: "exponential", delay: 5_000 },
    // Dedupe: one queue entry per (stage, job) — plan §9.4.
    jobId: `${stage}:${jobId}`,
    removeOnComplete: 500,
    removeOnFail: 500,
  };
}

export function createQueue(redisUrl: string): Queue<{ jobId: string }> {
  return new Queue<{ jobId: string }>(QUEUE_NAME, {
    connection: { url: redisUrl },
    defaultJobOptions: { removeOnComplete: 500, removeOnFail: 500 },
  });
}

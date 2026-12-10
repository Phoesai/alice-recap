import { describe, expect, it, vi } from "vitest";

vi.mock("@alice/db", () => ({ prisma: {} }));

import { ApiError } from "@alice/core/errors";
import { createGeminiTtsAdapter } from "../../ai/src/tts/gemini";
import { abortRunningJob, clearEphemeralJobKeys, clearJobAbort, getEphemeralJobKeys, isNonRetryableError, registerJobAbort, settleJobFailure } from "../src/runner";
import { BYOK_TRANSFER_TTL_MS, encryptEphemeralKeysForQueue, hydrateEphemeralKeysFromQueue, withQueueEphemeralKeys } from "../src/byok-transfer";

describe("pipeline failure safety", () => {
  it("silently ignores an aborted runner whose resume token has been superseded", async () => {
    const job = {
      id: "job-resumed",
      status: "RUNNING",
      creditsHeld: 5,
      userId: "u1",
      script: { activeRunToken: "new-run-token" },
    };
    const updateMany = vi.fn();
    const createEvent = vi.fn();
    const tx = {
      job: { findUnique: vi.fn().mockResolvedValue(job), updateMany },
      jobEvent: { create: createEvent },
    };
    const db = {
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      job: { findUnique: vi.fn().mockResolvedValue(job) },
    };

    await settleJobFailure(
      job.id,
      "tts",
      new DOMException("Cancelled", "AbortError"),
      { db } as never,
      "cancelled-old-run-token",
    );

    expect(updateMany).not.toHaveBeenCalled();
    expect(createEvent).not.toHaveBeenCalled();
  });
  it("keeps a resumed run's abort controller isolated from stale runner cleanup", () => {
    const jobId = "job-run-token-isolation";
    const oldController = registerJobAbort(jobId);
    const resumedController = registerJobAbort(jobId);

    expect(oldController.signal.aborted).toBe(true);
    clearJobAbort(jobId, oldController);
    expect(abortRunningJob(jobId)).toBe(true);
    expect(resumedController.signal.aborted).toBe(true);
  });

  it("redacts raw and URL-encoded provider secrets before persisting job errors and events", async () => {
    const values: Record<string, unknown>[] = [];
    const job = { id: "job-redact", status: "RUNNING", creditsHeld: 0, userId: "u1", script: null };
    const tx = {
      job: {
        findUnique: vi.fn().mockResolvedValue(job),
        updateMany: vi.fn(async (input: { data: Record<string, unknown> }) => {
          values.push(input.data);
          return { count: 1 };
        }),
      },
      jobEvent: {
        create: vi.fn(async (input: { data: Record<string, unknown> }) => {
          values.push(input.data);
          return {};
        }),
      },
    };
    const db = {
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      job: { findUnique: vi.fn().mockResolvedValue({ ...job, status: "FAILED" }) },
    };
    const message = [
      "AIzaABCDEFGHIJKLMNOPQRSTUV",
      "sk-abcdefghijklmnopqrs",
      "gsk_abcdefghijklmnopqrs",
      "Authorization: Bearer secret-bearer-token-1234567890",
      `https://example.test/?key=${"AIzaEncodedOnlyKey123456".replace(/./g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`, 
    ].join(" ");

    await settleJobFailure("job-redact", "tts", new ApiError("TTS_FAILED", message), { db } as never);

    expect(values).toHaveLength(2);
    for (const persisted of values) {
      const serialized = JSON.stringify(persisted);
      expect(serialized).not.toContain("AIzaABCDEFGHIJKLMNOPQRSTUV");
      expect(serialized).not.toContain("sk-abcdefghijklmnopqrs");
      expect(serialized).not.toContain("gsk_abcdefghijklmnopqrs");
      expect(serialized).not.toContain("secret-bearer-token-1234567890");
      expect(serialized).not.toContain("AIzaEncodedOnlyKey123456");
      expect(serialized).not.toContain(encodeURIComponent("AIzaABCDEFGHIJKLMNOPQRSTUV"));
      expect(serialized).toContain("[REDACTED]");
    }
  });

  it("settles a user pause without refunding held credits or marking the job failed", async () => {
    const updates: Record<string, unknown>[] = [];
    const events: Record<string, unknown>[] = [];
    const job = {
      id: "job-paused",
      status: "RUNNING",
      stage: "render",
      creditsHeld: 4,
      userId: "u1",
      script: { userPausedAt: new Date().toISOString() },
    };
    const tx = {
      job: {
        findUnique: vi.fn().mockResolvedValue(job),
        updateMany: vi.fn(async (input: { data: Record<string, unknown> }) => {
          updates.push(input.data);
          return { count: 1 };
        }),
      },
      jobEvent: {
        create: vi.fn(async (input: { data: Record<string, unknown> }) => {
          events.push(input.data);
          return {};
        }),
      },
    };
    const db = {
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      job: { findUnique: vi.fn().mockResolvedValue({ ...job, status: "PAUSED" }) },
    };

    await settleJobFailure("job-paused", "render", new DOMException("Paused by user", "AbortError"), { db } as never);

    expect(updates[0]).toMatchObject({ status: "PAUSED", creditsHeld: 4, finishedAt: null, errorCode: null });
    expect(events[0]).toMatchObject({ status: "PAUSED", level: "warn" });
    expect(JSON.stringify(events[0])).toContain("completed artifacts retained");
  });

  it.each([401, 403])("makes Gemini TTS HTTP %i non-retryable", async (status) => {
    const adapter = createGeminiTtsAdapter({
      apiKey: "AIzaTestKey123456789012345",
      fetchImpl: (async () => new Response("upstream rejected", { status })) as typeof fetch,
    });
    let failure: unknown;
    try {
      await adapter.synthesize({ text: "Hello", voiceId: "Kore" });
    } catch (error) {
      failure = error;
    }
    expect(isNonRetryableError(failure)).toBe(true);
  });

  it("hydrates encrypted queue BYOK in another process context and clears it immediately", async () => {
    const keySecret = "handoff-test-encryption-secret";
    const envelope = encryptEphemeralKeysForQueue({ gemini: "AIzaCrossProcessKey123456789" }, keySecret)!;
    expect(envelope).not.toContain("AIzaCrossProcessKey123456789");
    clearEphemeralJobKeys("job-handoff");

    const run = vi.fn(async () => {
      expect(getEphemeralJobKeys("job-handoff")?.gemini).toBe("AIzaCrossProcessKey123456789");
      return "settled";
    });
    await expect(withQueueEphemeralKeys("job-handoff", envelope, keySecret, run)).resolves.toBe("settled");
    expect(run).toHaveBeenCalledOnce();
    expect(getEphemeralJobKeys("job-handoff")).toBeUndefined();

    await expect(
      withQueueEphemeralKeys("job-handoff-failed", envelope, keySecret, async () => {
        expect(getEphemeralJobKeys("job-handoff-failed")?.gemini).toBe("AIzaCrossProcessKey123456789");
        throw new Error("stage failed");
      }),
    ).rejects.toThrow("stage failed");
    expect(getEphemeralJobKeys("job-handoff-failed")).toBeUndefined();

    const expiredEnvelope = encryptEphemeralKeysForQueue(
      { groq: "gsk_expiredTransferKey123456" },
      keySecret,
      1_000,
    )!;
    expect(
      hydrateEphemeralKeysFromQueue("job-handoff-expired", expiredEnvelope, keySecret, 1_000 + BYOK_TRANSFER_TTL_MS),
    ).toBe(false);
    expect(getEphemeralJobKeys("job-handoff-expired")).toBeUndefined();
  });
});

import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

const { spyRunJobPipeline } = vi.hoisted(() => ({
  spyRunJobPipeline: vi.fn(async () => ({ status: "DONE" as const })),
}));

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

vi.mock("@alice/pipeline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alice/pipeline")>();
  return {
    ...actual,
    runJobPipeline: spyRunJobPipeline,
  };
});

import { prisma } from "@alice/db";
import {
  clearJobAbort,
  clearRecoveryLocksForTests,
  isInlineQueueMode,
  recoverStalledInlineJob,
  registerJobAbort,
  resolveJobLastHeartbeatMs,
  resolveResumeStageFromJob,
} from "@alice/pipeline";
import { GET as jobsGET, POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobGET } from "@/app/api/jobs/[id]/route";
import { GET as jobEventsGET } from "@/app/api/jobs/[id]/events/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const mockPrisma = prisma as unknown as MockPrisma;
const CSRF = "0123456789abcdef0123456789abcdef";

async function mkSession(email: string, credits = 30) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "starter",
      credits,
    },
  });
  if (credits > 0) {
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: "TOPUP",
        amount: credits,
        balanceAfter: credits,
        idempotencyKey: `seed:${user.id}`,
        note: "Initial balance",
      },
    });
  }
  const sid = createHash("sha256").update(email + Math.random()).digest("hex");
  await mockPrisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { user, sid };
}

describe("Self-healing inline queue, stalled-job recovery & Cloud-First job options", () => {
  const prevRedisUrl = process.env.REDIS_URL;
  const prevInlineQueue = process.env.INLINE_QUEUE;
  const prevRender = process.env.RENDER;

  beforeEach(() => {
    mockPrisma.__reset();
    spyRunJobPipeline.mockClear();
    clearRecoveryLocksForTests();
    delete process.env.REDIS_URL;
    delete process.env.INLINE_QUEUE;
    delete process.env.RENDER;
  });

  afterEach(() => {
    clearRecoveryLocksForTests();
    if (prevRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevRedisUrl;
    if (prevInlineQueue === undefined) delete process.env.INLINE_QUEUE;
    else process.env.INLINE_QUEUE = prevInlineQueue;
    if (prevRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = prevRender;
  });

  it("evaluates inline queue mode, heartbeat fallback precedence, and stage resolution", () => {
    expect(isInlineQueueMode({})).toBe(true);
    expect(isInlineQueueMode({ REDIS_URL: "redis://127.0.0.1:6379" })).toBe(false);
    expect(isInlineQueueMode({ REDIS_URL: "redis://127.0.0.1:6379", INLINE_QUEUE: "true" })).toBe(
      true,
    );

    expect(resolveResumeStageFromJob("RUNNING", "translate")).toBe("translate");
    expect(resolveResumeStageFromJob("QUEUED", null)).toBe("probe");
    expect(resolveResumeStageFromJob("SYNTHESIZING", null)).toBe("tts");

    const now = Date.now();
    expect(
      resolveJobLastHeartbeatMs(
        {
          createdAt: new Date(now - 120_000),
          startedAt: new Date(now - 100_000),
          updatedAt: new Date(now),
          script: { heartbeatAt: new Date(now - 60_000).toISOString() },
        },
        new Date(now - 55_000),
      ),
    ).toBeGreaterThanOrEqual(now - 55_000 - 5);
  });

  it("auto-recovers stalled inline jobs on GET /api/jobs/[id] exactly once across concurrent polls", async () => {
    const a = await mkSession("recover@example.com");
    const staleDate = new Date(Date.now() - 75_000);
    const staleIso = staleDate.toISOString();

    const job = await mockPrisma.job.create({
      data: {
        id: "job_stalled_translate",
        userId: a.user.id,
        mode: "AI",
        status: "RUNNING",
        stage: "translate",
        progress: 40,
        sourceKind: "VIDEO",
        sourceName: "clip.mp4",
        sourceSeconds: 60,
        lang: "my",
        startedAt: staleDate,
        createdAt: staleDate,
        script: { heartbeatAt: staleIso },
      },
    });
    await mockPrisma.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "translate",
        status: "RUNNING",
        level: "info",
        message: "Translating segments",
        at: staleDate,
      },
    });

    const headers = { Cookie: `${SESSION_COOKIE}=${a.sid}` };

    // Hold spy promise briefly so we also prove in-memory lock covers overlapping async execution
    let releasePipeline!: () => void;
    spyRunJobPipeline.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePipeline = () => resolve({ status: "DONE" });
        }),
    );

    const pollResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        jobGET(new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, { headers }), {
          params: Promise.resolve({ id: job.id }),
        }),
      ),
    );

    for (const res of pollResults) {
      expect(res.status).toBe(200);
    }

    expect(spyRunJobPipeline).toHaveBeenCalledTimes(1);
    expect(spyRunJobPipeline).toHaveBeenCalledWith(job.id, {
      startStage: "translate",
      deps: undefined,
    });

    const afterClaim = await mockPrisma.job.findUnique({ where: { id: job.id } });
    const afterScript = afterClaim?.script as {
      heartbeatAt?: string;
      lastRecoveredAt?: string;
      recoveryCount?: number;
    };
    expect(afterScript?.recoveryCount).toBe(1);
    expect(afterScript?.lastRecoveredAt).toBeTruthy();
    expect(Date.parse(afterScript?.heartbeatAt ?? "")).toBeGreaterThan(Date.now() - 10_000);

    const events = await mockPrisma.jobEvent.findMany({
      where: { jobId: job.id },
      orderBy: { at: "asc" },
    });
    expect(
      events.some(
        (ev) =>
          ev.level === "warn" &&
          String(ev.message).includes("auto-resuming from stage translate"),
      ),
    ).toBe(true);

    // Simulate another worker instance polling after recovery lock clears:
    // fresh DB heartbeatAt + JobEvent prevent re-triggering within 45s.
    releasePipeline();
    await Promise.resolve();
    clearRecoveryLocksForTests();

    const followUp = await jobEventsGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/events`, { headers }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(followUp.status).toBe(200);
    expect(spyRunJobPipeline).toHaveBeenCalledTimes(1);
  });

  it("auto-recovers stalled jobs via GET /api/jobs list poll & respects REDIS_URL vs INLINE_QUEUE", async () => {
    const a = await mkSession("list-recover@example.com");
    const staleDate = new Date(Date.now() - 90_000);
    const job = await mockPrisma.job.create({
      data: {
        id: "job_stalled_queued",
        userId: a.user.id,
        mode: "SUBTITLE",
        status: "QUEUED",
        stage: "probe",
        progress: 0,
        sourceKind: "VIDEO",
        sourceName: "list.mp4",
        sourceSeconds: 60,
        lang: "my",
        createdAt: staleDate,
        updatedAt: staleDate,
        script: { heartbeatAt: staleDate.toISOString() },
      },
    });
    await mockPrisma.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "probe",
        status: "QUEUED",
        level: "info",
        message: "Job created",
        at: staleDate,
      },
    });

    const headers = { Cookie: `${SESSION_COOKIE}=${a.sid}` };

    // With REDIS_URL set and INLINE_QUEUE unset, poll must NOT trigger inline recovery
    process.env.REDIS_URL = "redis://127.0.0.1:6379";
    const redisRes = await jobsGET(new NextRequest("http://localhost:3000/api/jobs", { headers }));
    expect(redisRes.status).toBe(200);
    expect(spyRunJobPipeline).not.toHaveBeenCalled();

    // Render's single-web-service config forces inline pickup even when REDIS_URL exists.
    process.env.RENDER = "true";
    const inlineRes = await jobsGET(new NextRequest("http://localhost:3000/api/jobs", { headers }));
    expect(inlineRes.status).toBe(200);
    expect(spyRunJobPipeline).toHaveBeenCalledTimes(1);
    expect(spyRunJobPipeline).toHaveBeenCalledWith(job.id, {
      startStage: "probe",
      deps: undefined,
    });
  });

  it("skips active in-memory jobs, fresh jobs (<45s), and non-recoverable statuses", async () => {
    const a = await mkSession("guards@example.com");
    const staleDate = new Date(Date.now() - 80_000);

    // 1) Active in-memory controller
    const activeJob = await mockPrisma.job.create({
      data: {
        id: "job_active_mem",
        userId: a.user.id,
        mode: "AI",
        status: "RUNNING",
        stage: "transcribe",
        sourceKind: "VIDEO",
        lang: "my",
        script: { heartbeatAt: staleDate.toISOString() },
      },
    });
    registerJobAbort(activeJob.id);
    const activeOutcome = await recoverStalledInlineJob(activeJob.id, {
      db: mockPrisma as unknown as typeof prisma,
      triggerPipeline: spyRunJobPipeline,
    });
    clearJobAbort(activeJob.id);
    expect(activeOutcome).toEqual({ recovered: false, reason: "already_running" });

    // 2) Non-recoverable user-action pause state (AWAITING_REVIEW)
    const reviewJob = await mockPrisma.job.create({
      data: {
        id: "job_review_wait",
        userId: a.user.id,
        mode: "AI",
        status: "AWAITING_REVIEW",
        stage: "recap-script",
        sourceKind: "VIDEO",
        lang: "my",
        script: { heartbeatAt: staleDate.toISOString() },
      },
    });
    const reviewOutcome = await recoverStalledInlineJob(reviewJob.id, {
      db: mockPrisma as unknown as typeof prisma,
      triggerPipeline: spyRunJobPipeline,
    });
    expect(reviewOutcome).toEqual({ recovered: false, reason: "not_recoverable" });

    // 3) Fresh RUNNING job (<45s)
    const freshDate = new Date(Date.now() - 10_000);
    const freshJob = await mockPrisma.job.create({
      data: {
        id: "job_fresh_running",
        userId: a.user.id,
        mode: "AI",
        status: "RUNNING",
        stage: "tts",
        sourceKind: "VIDEO",
        lang: "my",
        script: { heartbeatAt: freshDate.toISOString() },
      },
    });
    const freshOutcome = await recoverStalledInlineJob(freshJob.id, {
      db: mockPrisma as unknown as typeof prisma,
      triggerPipeline: spyRunJobPipeline,
    });
    expect(freshOutcome).toEqual({ recovered: false, reason: "not_stalled" });
    expect(spyRunJobPipeline).not.toHaveBeenCalled();
  });

  it("Render web polling reclaims an orphaned QUEUED job even when Redis is configured", async () => {
    const a = await mkSession("render-orphan@example.com");
    const staleDate = new Date(Date.now() - 20_000);
    const job = await mockPrisma.job.create({
      data: {
        id: "job_render_orphan",
        userId: a.user.id,
        mode: "SUBTITLE",
        status: "QUEUED",
        stage: "probe",
        progress: 0,
        sourceKind: "VIDEO",
        sourceName: "orphan.mp4",
        sourceSeconds: 30,
        lang: "my",
        createdAt: staleDate,
        updatedAt: staleDate,
        script: { heartbeatAt: staleDate.toISOString() },
      },
    });
    await mockPrisma.jobEvent.create({
      data: {
        jobId: job.id,
        stage: "probe",
        status: "QUEUED",
        level: "info",
        message: "Worker QUEUED: Job created",
        at: staleDate,
      },
    });

    process.env.RENDER = "true";
    process.env.REDIS_URL = "redis://127.0.0.1:6379";
    spyRunJobPipeline.mockImplementationOnce((async (jobId: string) => {
      await mockPrisma.job.update({
        where: { id: jobId },
        data: { status: "RUNNING", stage: "probe", progress: 1, startedAt: new Date() },
      });
      await mockPrisma.jobEvent.create({
        data: {
          jobId,
          stage: "probe",
          status: "RUNNING",
          level: "info",
          message: "[probe] Claimed job & inspecting prepared source...",
        },
      });
      return { status: "RUNNING" as const };
    }) as never);

    const response = await jobGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, {
        headers: { Cookie: `${SESSION_COOKIE}=${a.sid}` },
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    expect(response.status).toBe(200);
    expect(spyRunJobPipeline).toHaveBeenCalledWith(job.id, {
      startStage: "probe",
      deps: undefined,
    });
    const reclaimed = await mockPrisma.job.findUnique({ where: { id: job.id } });
    expect(reclaimed?.status).toBe("RUNNING");
    const events = await mockPrisma.jobEvent.findMany({ where: { jobId: job.id } });
    expect(events.some((event) => event.message.includes("[probe] Claimed job"))).toBe(true);
  });

  it("persists preferServer & burmeseLexicon via POST /api/jobs and honors them in pipeline execution", async () => {
    const a = await mkSession("lexicon-server@example.com", 40);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-lexicon-test-"));
    const prevStorageRoot = process.env.STORAGE_ROOT;
    process.env.STORAGE_ROOT = tmpDir;

    try {
      const headers = {
        "Content-Type": "application/json",
        Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
        [CSRF_HEADER]: CSRF,
      };

      const createRes = await jobsPOST(
        new NextRequest("http://localhost:3000/api/jobs", {
          method: "POST",
          headers,
          body: JSON.stringify({
            mode: "SUBTITLE",
            sourceKind: "VIDEO",
            sourceName: "lexicon-test.mp4",
            sourceSeconds: 45,
            hasLocalBrowserFile: true,
            preferServer: true,
            burmeseLexicon: [{ from: "Alice", to: "အယ်လစ်" }],
            lang: "my",
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const { job } = (await createRes.json()) as { job: { id: string } };

      const stored = await mockPrisma.job.findUnique({ where: { id: job.id } });
      const scriptBefore = stored?.script as {
        clientLocalVideo?: boolean;
        preferServerRender?: boolean;
        burmeseLexicon?: Array<{ from: string; to: string }>;
      };
      expect(scriptBefore?.clientLocalVideo).toBe(true);
      expect(scriptBefore?.preferServerRender).toBe(true);
      expect(scriptBefore?.burmeseLexicon).toEqual([{ from: "Alice", to: "အယ်လစ်" }]);

      // Prepare minimal source media file + move status to QUEUED and run real pipeline stages
      await storage.writeFile(`jobs/${job.id}/source.bin`, Buffer.from("mock-video-bytes"));
      await mockPrisma.job.update({
        where: { id: job.id },
        data: { status: "QUEUED", stage: "probe" },
      });

      const realMediaMock = {
        probeMedia: vi.fn(async () => ({
          durationSeconds: 45,
          width: 1280,
          height: 720,
          hasAudio: true,
          hasVideo: true,
        })),
        extractAudio: vi.fn(async (_inPath: string, outPath: string) => {
          await fs.writeFile(outPath, Buffer.from("mock-wav"));
        }),
        burnCaptionsAndRender: vi.fn(async (_opts: unknown) => {
          return {
            outputPath: path.join(tmpDir, "out.mp4"),
            thumbPath: path.join(tmpDir, "thumb.jpg"),
            bytes: 1234,
            seconds: 45,
            sha256: "abc123",
          };
        }),
      };

      // Import the unmocked runStage directly from runner.ts to verify real captions + lexicon stages
      const runnerMod = await import("../../packages/pipeline/src/runner");
      // Run translate & captions directly with mock AI containing "Alice"
      await mockPrisma.job.update({
        where: { id: job.id },
        data: {
          status: "RUNNING",
          stage: "translate",
          script: {
            ...scriptBefore,
            segments: [{ start: 0, end: 5, text: "Alice opens the secret door." }],
            sourceSegments: [{ start: 0, end: 5, text: "Alice opens the secret door." }],
          },
        },
      });

      const mockAi = {
        translate: vi.fn(async () => ({
          segments: [
            {
              start: 0,
              end: 5,
              text: "Alice opens the secret door.",
              translated: "Alice က တံခါးဖွင့်လိုက်တယ်။",
            },
          ],
          provider: "mock",
          model: "mock",
          cacheHits: 0,
        })),
      };

      const trOutcome = await runnerMod.runStage("translate", job.id, {
        deps: {
          db: mockPrisma as unknown as typeof prisma,
          store: storage,
          ai: mockAi as never,
          media: realMediaMock as never,
          aiMock: false,
        },
      });
      expect(trOutcome.nextStage).toBe("captions");

      const afterTr = await mockPrisma.job.findUnique({ where: { id: job.id } });
      const afterTrScript = afterTr?.script as {
        segments?: Array<{ translated?: string }>;
        heartbeatAt?: string;
      };
      expect(afterTrScript?.segments?.[0]?.translated).toContain("အယ်လစ်");
      expect(afterTrScript?.segments?.[0]?.translated).not.toContain("Alice");
      expect(afterTrScript?.heartbeatAt).toBeTruthy();

      // Now run captions stage: preferServerRender=true must bypass AWAITING_BROWSER_RENDER
      // and route directly to server render!
      const capOutcome = await runnerMod.runStage("captions", job.id, {
        deps: {
          db: mockPrisma as unknown as typeof prisma,
          store: storage,
          ai: mockAi as never,
          media: realMediaMock as never,
          aiMock: true,
        },
      });
      expect(capOutcome.status).toBe("RUNNING");
      expect(capOutcome.nextStage).toBe("render");
    } finally {
      if (prevStorageRoot === undefined) delete process.env.STORAGE_ROOT;
      else process.env.STORAGE_ROOT = prevStorageRoot;
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

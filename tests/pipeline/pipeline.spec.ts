import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK } from "@alice/core/look";
import { hashPassword } from "@alice/core/passwords";
import { CircuitBreaker, createAiRegistry, type SttAdapter } from "@alice/ai";
import {
  renderServerVideo,
  runJobPipeline,
  defaultMediaTools,
  splitVideoIntoParts,
  storage,
  type MediaTools,
} from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return {
    prisma: createMockPrisma(),
    getRuntimeEnvValue: async (name: string) => process.env[name],
  };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as jobsPOST } from "@/app/api/jobs/route";
import { PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { GET as jobGET } from "@/app/api/jobs/[id]/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { GET as jobEventsGET } from "@/app/api/jobs/[id]/events/route";
import { POST as jobRetryPOST } from "@/app/api/jobs/[id]/retry/route";
import { GET as downloadUrlGET } from "@/app/api/jobs/[id]/download-url/route";
import { GET as downloadGET } from "@/app/api/jobs/[id]/download/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "11223344556677889900aabbccddeeff";

function buildFakeMp4(size = 4096): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

async function seedUserWithCredits(opts: {
  email: string;
  planId: string;
  credits: number;
}) {
  const user = await mockPrisma.user.create({
    data: {
      email: opts.email,
      passwordHash: await hashPassword("Password123!"),
      planId: opts.planId,
      credits: opts.credits,
    },
  });
  if (opts.credits > 0) {
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: "TOPUP",
        amount: opts.credits,
        balanceAfter: opts.credits,
        idempotencyKey: `seed:${user.id}`,
        note: "Test opening balance",
      },
    });
  }
  const sid = createHash("sha256").update(opts.email + Math.random()).digest("hex");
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

async function assertLedgerInvariant(userId: string) {
  const user = await mockPrisma.user.findUnique({ where: { id: userId } });
  const entries = await mockPrisma.ledgerEntry.findMany({ where: { userId } });
  const sum = entries.reduce((acc, e) => acc + e.amount, 0);
  expect(user?.credits).toBe(sum);
  return { credits: user?.credits ?? 0, entries };
}

describe("M3 Pipeline end-to-end, fallback, failure refund, & SRT download", () => {
  const jobIds: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const id of jobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("fast-paths a prepared source through probe to 15% STT and fails missing sources explicitly", async () => {
    const { user } = await seedUserWithCredits({
      email: "probe-fastpath@example.com",
      planId: "starter",
      credits: 5,
    });
    const audioJobId = "job_prepared_audio_probe";
    jobIds.push(audioJobId);
    const audioPath = `jobs/${audioJobId}/source.bin`;
    await mockPrisma.job.create({
      data: {
        id: audioJobId,
        userId: user.id,
        mode: "SUBTITLE",
        status: "QUEUED",
        stage: "probe",
        progress: 0,
        sourceKind: "VIDEO",
        sourceName: "prepared.mp4",
        sourceSeconds: 42,
        sourcePath: audioPath,
        script: { preparedSourceId: "source_ready_probe_test" },
        lang: "my",
      },
    });
    await storage.writeFile(audioPath, Buffer.alloc(256));
    const media = {
      ...defaultMediaTools,
      async extractAudio() {
        throw new ApiError("INTERNAL", "Stop after verifying probe-to-STT handoff.");
      },
    };
    await runJobPipeline(audioJobId, {
      retryDelayMs: 0,
      deps: { db: mockPrisma as never, media: media as never, aiMock: true },
    });
    const audioJob = await mockPrisma.job.findUnique({ where: { id: audioJobId } });
    expect(audioJob?.status).toBe("FAILED");
    expect(audioJob?.progress).toBeGreaterThanOrEqual(15);
    const audioEvents = await mockPrisma.jobEvent.findMany({ where: { jobId: audioJobId } });
    expect(audioEvents.some((event) => event.message.includes("Prepared source verified (256 bytes, 42s) — advancing to STT"))).toBe(true);

    const missingJobId = "job_missing_source_probe";
    jobIds.push(missingJobId);
    await mockPrisma.job.create({
      data: {
        id: missingJobId,
        userId: user.id,
        mode: "SUBTITLE",
        status: "QUEUED",
        stage: "probe",
        progress: 0,
        sourceKind: "VIDEO",
        sourceName: "expired.mp4",
        sourceSeconds: 42,
        sourcePath: `jobs/${missingJobId}/source.bin`,
        lang: "my",
      },
    });
    await runJobPipeline(missingJobId, {
      retryDelayMs: 0,
      deps: { db: mockPrisma as never, aiMock: true },
    });
    const missingJob = await mockPrisma.job.findUnique({ where: { id: missingJobId } });
    expect(missingJob?.status).toBe("FAILED");
    expect(missingJob?.errorCode).toBe("SOURCE_FILE_MISSING");
    expect(missingJob?.errorMessage).toBe("Uploaded source file expired after server restart — please re-upload the file in Step 1.");
    const missingEvents = await mockPrisma.jobEvent.findMany({ where: { jobId: missingJobId } });
    expect(missingEvents.some((event) => event.level === "error" && event.message.startsWith("[error]"))).toBe(true);

    const timeoutJobId = "job_ffprobe_timeout";
    jobIds.push(timeoutJobId);
    const timeoutPath = `jobs/${timeoutJobId}/source.bin`;
    await mockPrisma.job.create({
      data: {
        id: timeoutJobId,
        userId: user.id,
        mode: "SUBTITLE",
        status: "QUEUED",
        stage: "probe",
        progress: 0,
        sourceKind: "VIDEO",
        sourceName: "slow-probe.mp4",
        sourceSeconds: 42,
        sourcePath: timeoutPath,
        lang: "my",
      },
    });
    await storage.writeFile(timeoutPath, Buffer.from("not-a-valid-media-header"));
    const timeoutMedia = {
      ...defaultMediaTools,
      async probe() {
        throw Object.assign(new Error("operation timed out"), { code: "ETIMEDOUT" });
      },
    };
    await runJobPipeline(timeoutJobId, {
      retryDelayMs: 0,
      deps: { db: mockPrisma as never, media: timeoutMedia as never, aiMock: true },
    });
    const timeoutJob = await mockPrisma.job.findUnique({ where: { id: timeoutJobId } });
    expect(timeoutJob?.status).toBe("FAILED");
    expect(timeoutJob?.errorMessage).toContain("ffprobe timed out after 20 seconds");
  });

  it("processes a 10-min SUBTITLE video to DONE with downloadable Burmese SRT and COMMIT ledger (I1/I3)", async () => {
    const { user, sid } = await seedUserWithCredits({
      email: "sub10@example.com",
      planId: "starter",
      credits: 20,
    });
    const authHeaders = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const mp4 = buildFakeMp4();
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          sourceName: "ten-minutes.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 600,
          lang: "my",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string; creditsHeld: number } };
    jobIds.push(job.id);
    expect(job.creditsHeld).toBe(5); // 10 min * 0.5 SUBTITLE

    // Upload & complete
    const putRes = await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(putRes.status).toBe(200);

    const completeRes = await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(completeRes.status).toBe(200);

    // Run full M3 pipeline with mock AI
    const result = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(result.status).toBe("DONE");

    // Verify Job & JobEvents
    const getRes = await jobGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, { headers: authHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    const publicJob = ((await getRes.json()) as { job: Record<string, unknown> }).job;
    expect(publicJob.status).toBe("DONE");
    expect(publicJob.progress).toBe(100);
    expect(publicJob.hasSrt).toBe(true);
    expect(publicJob.creditsHeld).toBe(0);
    expect(publicJob.creditsCharged).toBe(5);

    const eventsRes = await jobEventsGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/events`, { headers: authHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    const { events } = (await eventsRes.json()) as { events: Array<{ stage: string; status: string }> };
    const stages = events.map((e) => e.stage);
    expect(stages).toContain("probe");
    expect(stages).toContain("extract");
    expect(stages).toContain("transcribe");
    expect(stages).toContain("translate");
    expect(stages).toContain("captions");

    // Download signed SRT and check formatting (§10.6)
    const urlRes = await downloadUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=srt`, {
        headers: authHeaders,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(urlRes.status).toBe(200);
    const { url } = (await urlRes.json()) as { url: string };

    const srtRes = await downloadGET(
      new NextRequest(`http://localhost:3000${url}`, { headers: authHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(srtRes.status).toBe(200);
    const srtText = await srtRes.text();
    expect(srtText).toContain("00:00:00,000 -->");
    expect(srtText).not.toContain("\r\n");

    // Ledger invariant I1 & I3 (HOLD -5 + COMMIT 0 => balance 15)
    const { credits, entries } = await assertLedgerInvariant(user.id);
    expect(credits).toBe(15);
    expect(entries.some((e) => e.type === "HOLD" && e.idempotencyKey === `hold:${job.id}`)).toBe(true);
    expect(entries.some((e) => e.type === "COMMIT" && e.idempotencyKey === `settle:${job.id}`)).toBe(true);
  });

  it("handles provider fallback, full failure REFUND (I3), and retry recovery", async () => {
    const { user, sid } = await seedUserWithCredits({
      email: "fallback@example.com",
      planId: "starter",
      credits: 50,
    });
    const authHeaders = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const mp4 = buildFakeMp4();
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          sourceName: "retry.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 600,
          lang: "en",
        }),
      }),
    );
    const { job } = (await createRes.json()) as { job: { id: string } };
    jobIds.push(job.id);

    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    // 1. Both STT providers fail -> FAILED + REFUND (credits restored 45 -> 50)
    const alwaysFailStt: SttAdapter = {
      id: "groq",
      async transcribe() {
        throw new ApiError("STT_FAILED", "Upstream unavailable");
      },
      async healthCheck() {
        return { ok: false };
      },
    };
    const failAi = createAiRegistry({
      aiMock: false,
      sttAdapters: [alwaysFailStt],
      breaker: new CircuitBreaker(),
    });

    const failedOutcome = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, ai: failAi, aiMock: true },
    });
    expect(failedOutcome.status).toBe("FAILED");
    const invAfterFail = await assertLedgerInvariant(user.id);
    expect(invAfterFail.credits).toBe(50);
    expect(
      invAfterFail.entries.some((e) => e.type === "REFUND" && e.idempotencyKey === `settle:${job.id}`),
    ).toBe(true);

    // 2. User retries -> re-holds 5 credits, primary fails & secondary recovers -> DONE (credits = 45)
    const retryRes = await jobRetryPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/retry`, {
        method: "POST",
        headers: authHeaders,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(retryRes.status).toBe(200);
    expect((await mockPrisma.user.findUnique({ where: { id: user.id } }))?.credits).toBe(45);

    const backupStt: SttAdapter = {
      id: "assemblyai",
      async transcribe() {
        return { segments: [{ start: 0, end: 3, text: "Recovered clip" }], language: "en" };
      },
      async healthCheck() {
        return { ok: true };
      },
    };
    const recoverAi = createAiRegistry({
      aiMock: false,
      sttAdapters: [alwaysFailStt, backupStt],
      translateAdapters: [
        {
          id: "gemini",
          async translate(inp) {
            return {
              segments: inp.segments.map((s) => ({ ...s, translated: "คลิปที่กู้คืนได้" })),
            };
          },
          async healthCheck() {
            return { ok: true };
          },
        },
      ],
      breaker: new CircuitBreaker(),
    });

    const recoveredOutcome = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, ai: recoverAi, aiMock: true },
    });
    expect(recoveredOutcome.status).toBe("DONE");

    const invAfterRetry = await assertLedgerInvariant(user.id);
    expect(invAfterRetry.credits).toBe(45);

    const evs = await mockPrisma.jobEvent.findMany({ where: { jobId: job.id } });
    expect(evs.some((e) => e.level === "warn" && String(e.message).includes("groq -> assemblyai"))).toBe(true);
  });

  it("handles SOURCE_NO_AUDIO and LINK_IP_BLOCKED cleanly with immediate refund", async () => {
    const { user, sid } = await seedUserWithCredits({
      email: "edge@example.com",
      planId: "starter",
      credits: 30,
    });
    const authHeaders = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // Case A: LINK_IP_BLOCKED on youtube ip-blocked URL
    const linkCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "LINK",
          sourceUrl: "https://www.youtube.com/watch?v=ip-blocked",
          lang: "my",
        }),
      }),
    );
    expect(linkCreate.status).toBe(201);
    const linkJob = ((await linkCreate.json()) as { job: { id: string } }).job;
    jobIds.push(linkJob.id);

    const linkOut = await runJobPipeline(linkJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(linkOut.status).toBe("FAILED");
    const dbLinkJob = await mockPrisma.job.findUnique({ where: { id: linkJob.id } });
    expect(dbLinkJob?.errorCode).toBe("LINK_IP_BLOCKED");
    expect((await assertLedgerInvariant(user.id)).credits).toBe(30);

    // Case B: SOURCE_NO_AUDIO via injected media probe
    const mp4 = buildFakeMp4();
    const vidCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          sourceName: "silent.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 120,
          lang: "my",
        }),
      }),
    );
    const silentJob = ((await vidCreate.json()) as { job: { id: string } }).job;
    jobIds.push(silentJob.id);

    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${silentJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: silentJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${silentJob.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: silentJob.id }) },
    );

    const noAudioTools: MediaTools = {
      async probe() {
        throw new ApiError("SOURCE_NO_AUDIO", "No audio stream");
      },
      async downloadLink() {
        throw new ApiError("LINK_UNREACHABLE");
      },
      async extractAudio() {},
    };

    const silentOut = await runJobPipeline(silentJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, media: noAudioTools, aiMock: true },
    });
    expect(silentOut.status).toBe("FAILED");
    expect((await mockPrisma.job.findUnique({ where: { id: silentJob.id } }))?.errorCode).toBe(
      "SOURCE_NO_AUDIO",
    );
    expect((await assertLedgerInvariant(user.id)).credits).toBe(30);
  });

  it("stops MANUAL at AWAITING_TRANSLATION and advances AI through recap-script to AWAITING_BROWSER_RENDER", async () => {
    const { sid } = await seedUserWithCredits({
      email: "modes@example.com",
      planId: "starter",
      credits: 40,
    });
    const authHeaders = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const mp4 = buildFakeMp4();

    // 1. MANUAL mode -> AWAITING_TRANSLATION with draft SRT
    const manRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceName: "manual.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 120,
          lang: "my",
        }),
      }),
    );
    const manJob = ((await manRes.json()) as { job: { id: string } }).job;
    jobIds.push(manJob.id);
    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );

    const manOutcome = await runJobPipeline(manJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(manOutcome.status).toBe("AWAITING_TRANSLATION");
    const dbMan = await mockPrisma.job.findUnique({ where: { id: manJob.id } });
    expect(dbMan?.srtPath).toBe(`jobs/${manJob.id}/subtitles.srt`);

    // 2. AI mode -> recap-script -> captions -> AWAITING_BROWSER_RENDER
    const aiRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          sourceName: "ai.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 180,
          lang: "my",
        }),
      }),
    );
    const aiJob = ((await aiRes.json()) as { job: { id: string } }).job;
    jobIds.push(aiJob.id);
    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );

    const aiReviewOutcome = await runJobPipeline(aiJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(aiReviewOutcome.status).toBe("AWAITING_REVIEW");

    const aiApproveRes = await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/review`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    expect(aiApproveRes.status).toBe(200);

    const aiOutcome = await runJobPipeline(aiJob.id, {
      startStage: "tts",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(aiOutcome.status).toBe("AWAITING_BROWSER_RENDER");
    const dbAi = await mockPrisma.job.findUnique({ where: { id: aiJob.id } });
    expect((dbAi?.script as { recap?: { keep?: unknown[] } })?.recap?.keep?.length).toBeGreaterThan(0);
    expect(dbAi?.srtPath).toBe(`jobs/${aiJob.id}/subtitles.srt`);
  });

  it("runs PRO visual recap end-to-end with AWAITING_REVIEW editing, cut timeline remapping, split parts, and clipped outputSeconds", async () => {
    const { user, sid } = await seedUserWithCredits({
      email: "pro-recap@example.com",
      planId: "starter",
      credits: 20,
    });
    const authHeaders = {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const mp4 = buildFakeMp4();
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "PRO",
          sourceKind: "VIDEO",
          sourceName: "ten-min-movie.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 600,
          lang: "my",
          look: { splitMode: "3min", chunkSeconds: 60 },
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string; creditsHeld: number } };
    jobIds.push(job.id);
    expect(job.creditsHeld).toBe(10); // 10 min * 1 credit/min

    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...authHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    // Phase 1a: probe -> extract -> transcribe -> recap-script -> pauses at AWAITING_REVIEW
    const reviewPauseOutcome = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(reviewPauseOutcome.status).toBe("AWAITING_REVIEW");

    const reviewGet = await jobGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, { headers: authHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(reviewGet.status).toBe(200);
    const reviewBody = (await reviewGet.json()) as {
      job: { status: string; creditsHeld: number };
      reviewSummary: { estimatedSeconds: number; creditsHeld: number; characterCount: number };
      recap: { title: string; keep: Array<{ narration?: string }> } | null;
    };
    expect(reviewBody.job.status).toBe("AWAITING_REVIEW");
    expect(reviewBody.reviewSummary.creditsHeld).toBe(10);
    expect(reviewBody.reviewSummary.estimatedSeconds).toBeGreaterThan(0);

    // Save draft with character find-and-replace and edited beat title
    const saveDraftRes = await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Reviewed Hero Story",
          characterReplacements: [{ from: "Alice", to: "အယ်လစ်" }],
          voiceId: "my-nilar",
          action: "save",
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(saveDraftRes.status).toBe(200);
    expect(((await saveDraftRes.json()) as { job: { status: string } }).job.status).toBe("AWAITING_REVIEW");

    // Approve script & resume at TTS stage
    const approveRes = await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(approveRes.status).toBe(200);
    expect(((await approveRes.json()) as { job: { status: string } }).job.status).toBe("RUNNING");

    // Phase 1b: tts -> captions -> AWAITING_BROWSER_RENDER
    const prepOutcome = await runJobPipeline(job.id, {
      startStage: "tts",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(prepOutcome.status).toBe("AWAITING_BROWSER_RENDER");

    const preRenderJob = await mockPrisma.job.findUnique({ where: { id: job.id } });
    const preScript = preRenderJob?.script as {
      segments?: Array<{ start: number; end: number; translated?: string }>;
      sourceSegments?: Array<{ start: number; end: number; text: string }>;
      recap?: {
        visualAnalyzed?: boolean;
        keep?: Array<{ start: number; end: number; targetSeconds?: number; narration?: string }>;
      };
    };

    expect(preScript.recap?.visualAnalyzed).toBe(true);
    expect(preScript.recap?.keep?.length).toBeGreaterThanOrEqual(2);
    expect(preScript.recap?.keep?.every((k) => Boolean(k.narration?.trim()))).toBe(true);
    expect(preScript.recap?.keep?.every((k) => (k.targetSeconds ?? 0) > 0)).toBe(true);
    expect(preScript.sourceSegments?.length).toBeGreaterThan(0);
    // Remapped segments fit inside cut recap duration, much shorter than 600s source
    const maxSegEnd = Math.max(...(preScript.segments ?? []).map((s) => s.end));
    expect(maxSegEnd).toBeGreaterThan(0);
    expect(maxSegEnd).toBeLessThan(300);

    // Phase 2: server FFmpeg clip-cutting render -> DONE
    const finalOutcome = await runJobPipeline(job.id, {
      startStage: "render",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(finalOutcome.status).toBe("DONE");

    const doneJob = await mockPrisma.job.findUnique({ where: { id: job.id } });
    expect(doneJob?.outputSeconds).toBeGreaterThan(0);
    expect(doneJob?.outputSeconds ?? 999).toBeLessThan(600 * 0.6);
    expect(doneJob?.creditsCharged).toBe(10);
    const doneScript = doneJob?.script as {
      splitParts?: Array<{ index: number; path: string; seconds: number; bytes: number }>;
    };
    expect(doneScript.splitParts?.length).toBeGreaterThanOrEqual(2);
    expect(doneScript.splitParts?.[0]?.index).toBe(1);
    const partUrlRes = await downloadUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=part&part=1`, {
        headers: authHeaders,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(partUrlRes.status).toBe(200);
    const { url: partUrl } = (await partUrlRes.json()) as { url: string };
    const partDlRes = await downloadGET(
      new NextRequest(`http://localhost:3000${partUrl}`, { headers: authHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(partDlRes.status).toBe(200);
    expect(partDlRes.headers.get("content-type")).toBe("video/mp4");
    await assertLedgerInvariant(user.id);
  });

  it("splits long rendered videos into 1-minute parts via FFmpeg segment muxer", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "alice-split-test-"));
    try {
      const videoPath = path.join(tmp, "output.mp4");
      const partsDir = path.join(tmp, "parts");
      await fs.writeFile(videoPath, buildFakeMp4(4096));

      const calls: Array<{ bin: string; args: string[] }> = [];
      const mockExec = async (bin: string, args: string[]) => {
        calls.push({ bin, args });
        if (bin === "ffmpeg") {
          await fs.mkdir(partsDir, { recursive: true });
          await fs.writeFile(path.join(partsDir, "part_001.mp4"), buildFakeMp4(1024));
          await fs.writeFile(path.join(partsDir, "part_002.mp4"), buildFakeMp4(1024));
          await fs.writeFile(path.join(partsDir, "part_003.mp4"), buildFakeMp4(512));
          return { stdout: "", stderr: "" };
        }
        return { stdout: JSON.stringify({ format: { duration: "60.0" } }), stderr: "" };
      };

      const parts = await splitVideoIntoParts({
        inputAbsPath: videoPath,
        outDirAbsPath: partsDir,
        relDir: "jobs/job-split-test/parts",
        durationSeconds: 135,
        segmentSeconds: 60,
        aiMock: false,
        execFn: mockExec,
      });

      expect(parts).toHaveLength(3);
      expect(parts[0]).toMatchObject({ index: 1, path: "jobs/job-split-test/parts/part_001.mp4" });
      expect(parts[2]).toMatchObject({ index: 3, path: "jobs/job-split-test/parts/part_003.mp4" });
      expect(calls[0]?.bin).toBe("ffmpeg");
      expect(calls[0]?.args).toContain("segment");
      expect(calls[0]?.args).toContain("60");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("cuts and concatenates PRO clips via FFmpeg exec pipeline", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "alice-clip-exec-test-"));
    try {
      const sourcePath = path.join(tmp, "source.mp4");
      const narrationPath = path.join(tmp, "narration.wav");
      const assPath = path.join(tmp, "captions.ass");
      const outPath = path.join(tmp, "output.mp4");
      await fs.writeFile(sourcePath, buildFakeMp4());
      await fs.writeFile(narrationPath, Buffer.from("RIFF0000WAVEfmt "));
      await fs.writeFile(assPath, "[Script Info]\nTitle: test\n");

      const calls: Array<{ bin: string; args: string[] }> = [];
      const mockExec = async (bin: string, args: string[]) => {
        calls.push({ bin, args });
        if (bin === "ffprobe") {
          return {
            stdout: JSON.stringify({ streams: [{ codec_type: "video" }, { codec_type: "audio" }] }),
            stderr: "",
          };
        }
        const outTarget = args[args.length - 1];
        if (outTarget) {
          await fs.writeFile(outTarget, buildFakeMp4(2048));
        }
        return { stdout: "", stderr: "" };
      };

      const result = await renderServerVideo({
        sourceAbsPath: sourcePath,
        narrationAbsPath: narrationPath,
        assAbsPath: assPath,
        outVideoAbsPath: outPath,
        look: { ...DEFAULT_LOOK, originalAudio: "duck", ratio: "9:16", quality: "720p" },
        dims: { width: 720, height: 1280 },
        durationSeconds: 600,
        recapClips: [
          { start: 15, end: 25, targetSeconds: 12, narration: "Beat 1" },
          { start: 210, end: 225, targetSeconds: 16, narration: "Beat 2" },
        ],
        aiMock: false,
        execFn: mockExec,
      });

      expect(result.seconds).toBe(28);
      expect(result.bytes).toBe(2048);

      const ffmpegCalls = calls.filter((c) => c.bin === "ffmpeg");
      // 2 clip extraction commands + 1 final concat/burn-in command
      expect(ffmpegCalls).toHaveLength(3);
      expect(ffmpegCalls[0]!.args).toContain("-ss");
      expect(ffmpegCalls[0]!.args[ffmpegCalls[0]!.args.length - 1]).toContain("clip_000.mp4");
      expect(ffmpegCalls[1]!.args[ffmpegCalls[1]!.args.length - 1]).toContain("clip_001.mp4");
      expect(ffmpegCalls[2]!.args).toContain("concat");
      expect(ffmpegCalls[2]!.args[ffmpegCalls[2]!.args.length - 1]).toBe(outPath);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("rescues 1080p OOM/SIGKILL server render cleanly by falling back to 720p ultrafast single-thread", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "alice-rescue-"));
    try {
      const sourcePath = path.join(tmp, "source.bin");
      const narrationPath = path.join(tmp, "narration.wav");
      const assPath = path.join(tmp, "captions.ass");
      const outPath = path.join(tmp, "output.mp4");
      await fs.writeFile(sourcePath, buildFakeMp4(2048));
      await fs.writeFile(narrationPath, Buffer.alloc(1024));
      await fs.writeFile(assPath, "[Script Info]\nTitle: test\n");

      const ffmpegFilterArgs: string[] = [];
      const mockExec = async (bin: string, args: string[]) => {
        if (bin === "ffprobe") {
          return {
            stdout: JSON.stringify({ streams: [{ codec_type: "video" }, { codec_type: "audio" }] }),
            stderr: "",
          };
        }
        const fcIdx = args.indexOf("-filter_complex");
        const fc = fcIdx >= 0 ? args[fcIdx + 1] ?? "" : "";
        ffmpegFilterArgs.push(fc);

        if (ffmpegFilterArgs.length === 1) {
          throw new Error("ffmpeg killed by OS (SIGKILL — likely out of memory)");
        }
        const outTarget = args[args.length - 1];
        if (outTarget) {
          await fs.writeFile(outTarget, buildFakeMp4(4096));
        }
        return { stdout: "", stderr: "" };
      };

      const result = await renderServerVideo({
        sourceAbsPath: sourcePath,
        narrationAbsPath: narrationPath,
        assAbsPath: assPath,
        assSegments: [{ start: 0, end: 5, text: "Hello", translated: "မင်္ဂလာပါ" }],
        lang: "my",
        outVideoAbsPath: outPath,
        look: { ...DEFAULT_LOOK, layout: "fb_poster_bg", quality: "1080p", ratio: "16:9" },
        dims: { width: 1080, height: 1920 },
        durationSeconds: 1200,
        aiMock: false,
        execFn: mockExec,
      });

      expect(result.bytes).toBe(4096);
      expect(ffmpegFilterArgs).toHaveLength(2);
      expect(ffmpegFilterArgs[0]).toContain("scale=1080:1920");
      expect(ffmpegFilterArgs[1]).toContain("scale=720:1280");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { hashPassword } from "@alice/core/passwords";
import { CircuitBreaker, createAiRegistry, type SttAdapter } from "@alice/ai";
import { runJobPipeline, storage, type MediaTools } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as jobsPOST } from "@/app/api/jobs/route";
import { PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { GET as jobGET } from "@/app/api/jobs/[id]/route";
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
          lang: "th",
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

    const aiOutcome = await runJobPipeline(aiJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(aiOutcome.status).toBe("AWAITING_BROWSER_RENDER");
    const dbAi = await mockPrisma.job.findUnique({ where: { id: aiJob.id } });
    expect((dbAi?.script as { recap?: { keep?: unknown[] } })?.recap?.keep?.length).toBeGreaterThan(0);
    expect(dbAi?.srtPath).toBe(`jobs/${aiJob.id}/subtitles.srt`);
  });
});

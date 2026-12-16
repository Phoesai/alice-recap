import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CHUNK_SIZE, CLIENT_CHUNK_SIZE } from "@alice/core/upload";
import { hashPassword } from "@alice/core/passwords";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as jobsGET, POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobGET, DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import { POST as jobCancelPOST } from "@/app/api/jobs/[id]/cancel/route";
import { GET as sourceGET, PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { encodeWavPcm16 } from "@/lib/audio-extract";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import { storage } from "@/lib/storage";
import { buildResumeKey, uploadResumable } from "@/lib/upload";

const CSRF = "0123456789abcdef0123456789abcdef";

function buildFakeMp4(totalBytes: number): Buffer {
  const buf = Buffer.alloc(totalBytes);
  // MP4 'ftypisom' box at bytes 0..11
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  buf.writeUInt32BE(0x200, 12);
  buf.write("isomiso2mp41", 16, "ascii");
  for (let i = 28; i < totalBytes; i += 1) {
    buf[i] = (i * 31 + 7) & 0xff;
  }
  return buf;
}

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

async function createSessionForUser(opts: {
  email: string;
  planId?: string;
  credits?: number;
}) {
  const user = await mockPrisma.user.create({
    data: {
      email: opts.email,
      passwordHash: await hashPassword("Password123!"),
      planId: opts.planId ?? "free",
      credits: opts.credits ?? 0,
    },
  });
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

function makeDispatchFetch(sid: string) {
  const headersBase = {
    Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
    [CSRF_HEADER]: CSRF,
  };

  return async function dispatchFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const rawUrl = typeof input === "string" ? input : input.toString();
    const url = rawUrl.startsWith("http") ? rawUrl : `http://localhost:3000${rawUrl}`;
    const parsed = new URL(url);
    const method = (init?.method ?? "GET").toUpperCase();

    const mergedHeaders = new Headers(init?.headers ?? {});
    for (const [k, v] of Object.entries(headersBase)) {
      if (!mergedHeaders.has(k)) mergedHeaders.set(k, v);
    }

    let body: BodyInit | undefined = init?.body ?? undefined;
    if (body instanceof Blob) {
      body = Buffer.from(await body.arrayBuffer());
    }

    const req = new NextRequest(url, {
      method,
      headers: mergedHeaders,
      body,
    });

    const p = parsed.pathname;
    if (p === "/api/jobs") {
      return method === "POST" ? jobsPOST(req) : jobsGET(req);
    }

    const sourceCompleteMatch = /^\/api\/jobs\/([^/]+)\/source\/complete$/.exec(p);
    if (sourceCompleteMatch) {
      return sourceCompletePOST(req, {
        params: Promise.resolve({ id: decodeURIComponent(sourceCompleteMatch[1]!) }),
      });
    }

    const sourceMatch = /^\/api\/jobs\/([^/]+)\/source$/.exec(p);
    if (sourceMatch) {
      const params = Promise.resolve({ id: decodeURIComponent(sourceMatch[1]!) });
      return method === "PUT" ? sourcePUT(req, { params }) : sourceGET(req, { params });
    }

    const cancelMatch = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(p);
    if (cancelMatch) {
      return jobCancelPOST(req, {
        params: Promise.resolve({ id: decodeURIComponent(cancelMatch[1]!) }),
      });
    }

    const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(p);
    if (jobMatch) {
      const params = Promise.resolve({ id: decodeURIComponent(jobMatch[1]!) });
      return method === "DELETE" ? jobDELETE(req, { params }) : jobGET(req, { params });
    }

    return new Response("Not found", { status: 404 });
  } as typeof fetch;
}

describe("M2 Resumable upload, admission limits, & credit hold/refund (§8.3, §15.3(2))", () => {
  const createdJobIds: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const id of createdJobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("resumes cleanly across 3 simulated interruptions (503 retry, page-reload abort, 409 offset sync)", async () => {
    const { sid } = await createSessionForUser({ email: "resume@example.com", planId: "free" });
    const realFetch = makeDispatchFetch(sid);
    const localStorageMock = new MemoryStorage();

    const totalSize = 320_000;
    const chunkSize = 100_000;
    const payloadBytes = buildFakeMp4(totalSize);
    const blob = new Blob([new Uint8Array(payloadBytes)], { type: "video/mp4" });

    let putCalls = 0;
    let firstAbortDone = false;
    let injected503 = false;
    let injected409 = false;
    const controller = new AbortController();

    const sleepDelays: number[] = [];

    const interruptedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "PUT" && rawUrl.includes("/source")) {
        putCalls += 1;

        // Interruption 1: transient 503 on first chunk attempt
        if (!injected503 && putCalls === 1) {
          injected503 = true;
          return new Response(JSON.stringify({ error: "Upstream hiccup", code: "INTERNAL" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }

        // Interruption 2: abort after chunk 2 succeeds (simulating tab close / browser refresh)
        const res = await realFetch(input, init);
        if (!firstAbortDone && res.ok && rawUrl.includes("offset=100000")) {
          firstAbortDone = true;
          controller.abort();
        }
        return res;
      }

      return realFetch(input, init);
    }) as typeof fetch;

    await expect(
      uploadResumable({
        sourceMeta: { name: "demo.mp4", size: totalSize, lastModified: 1700000000 },
        payload: blob,
        createPayload: {
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceName: "demo.mp4",
          sourceSeconds: 120,
          lang: "my",
        },
        chunkSize,
        signal: controller.signal,
        fetchImpl: interruptedFetch,
        storageImpl: localStorageMock,
        sleepImpl: async (ms) => {
          sleepDelays.push(ms);
        },
        getCsrfToken: async () => CSRF,
      }),
    ).rejects.toThrow(/aborted/i);

    expect(injected503).toBe(true);
    expect(sleepDelays).toEqual([800]);
    const savedJobId = localStorageMock.getItem("alice_upl:demo.mp4:320000:1700000000");
    expect(savedJobId).toMatch(/^job_/);
    if (savedJobId) createdJobIds.push(savedJobId);

    // Phase 2: fresh uploadResumable call ("after page reload"), injects Interruption 3 (409 conflict)
    const resumeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "PUT" && rawUrl.includes("/source") && !injected409) {
        injected409 = true;
        return new Response(
          JSON.stringify({
            error: "Offset mismatch",
            code: "UPLOAD_OFFSET_CONFLICT",
            received: 200_000,
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const finalResult = await uploadResumable({
      sourceMeta: { name: "demo.mp4", size: totalSize, lastModified: 1700000000 },
      payload: blob,
      createPayload: {
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceName: "demo.mp4",
        sourceSeconds: 120,
        lang: "my",
      },
      chunkSize,
      fetchImpl: resumeFetch,
      storageImpl: localStorageMock,
      sleepImpl: async () => {},
      getCsrfToken: async () => CSRF,
    });

    expect(injected409).toBe(true);
    expect(finalResult.jobId).toBe(savedJobId);
    expect(finalResult.status).toBe("QUEUED");
    expect(finalResult.received).toBe(totalSize);
    expect(localStorageMock.getItem("alice_upl:demo.mp4:320000:1700000000")).toBeNull();

    // Verify assembled file on disk matches byte-for-byte
    const storedBytes = await storage.readRange(`jobs/${savedJobId}/source.bin`, 0, totalSize);
    expect(Buffer.compare(storedBytes, payloadBytes)).toBe(0);
  });

  it("enforces exact 10 MB chunk cap, magic-byte validation (415), and audio WAV upload", async () => {
    const { sid } = await createSessionForUser({ email: "bytes@example.com", planId: "free" });
    const dispatch = makeDispatchFetch(sid);

    // 1. Create VIDEO job
    const createRes = await dispatch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceName: "clip.mp4",
        sourceSize: CHUNK_SIZE + 50,
        sourceSeconds: 60,
        lang: "my",
      }),
    });
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };
    createdJobIds.push(job.id);

    // 2. Reject PNG bytes as 415 SOURCE_UNSUPPORTED
    const badChunk = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const badRes = await dispatch(`/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: badChunk,
    });
    expect(badRes.status).toBe(415);
    expect((await badRes.json()).code).toBe("SOURCE_UNSUPPORTED");

    // 3. Reject chunk > CHUNK_SIZE (10 MB + 1) as 413 UPLOAD_SIZE_EXCEEDED
    const tooBigChunk = buildFakeMp4(CHUNK_SIZE + 1);
    const bigRes = await dispatch(`/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: tooBigChunk,
    });
    expect(bigRes.status).toBe(413);
    expect((await bigRes.json()).code).toBe("UPLOAD_SIZE_EXCEEDED");

    // 4. Accept exact 10 MB chunk (CHUNK_SIZE)
    const exact10Mb = buildFakeMp4(CHUNK_SIZE);
    const okRes = await dispatch(`/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: exact10Mb,
    });
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).received).toBe(CHUNK_SIZE);

    // 5. Reject premature complete -> 400 UPLOAD_INCOMPLETE
    const earlyComplete = await dispatch(`/api/jobs/${job.id}/source/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ size: CHUNK_SIZE + 50 }),
    });
    expect(earlyComplete.status).toBe(400);
    expect((await earlyComplete.json()).code).toBe("UPLOAD_INCOMPLETE");

    // 6. Test encodeWavPcm16 output passes AUDIO upload magic-byte check
    const wavBytes = encodeWavPcm16(new Float32Array([0, 0.25, -0.25, 0.5]), 16_000);
    const audioCreate = await dispatch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "AUDIO",
        sourceName: "clip.wav",
        sourceSize: wavBytes.byteLength,
        sourceSeconds: 10,
        lang: "my",
      }),
    });
    const audioJob = ((await audioCreate.json()) as { job: { id: string } }).job;
    createdJobIds.push(audioJob.id);

    const wavPut = await dispatch(`/api/jobs/${audioJob.id}/source?offset=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.from(wavBytes),
    });
    expect(wavPut.status).toBe(200);
  });

  it("keeps duration/concurrency safety while licensed jobs bypass credit and daily caps", async () => {
    // 1. Free user rules
    const free = await createSessionForUser({ email: "free@example.com", planId: "free" });
    const freeFetch = makeDispatchFetch(free.sid);

    const overLen = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceSeconds: 601,
        lang: "my",
      }),
    });
    expect(overLen.status).toBe(402);
    expect((await overLen.json()).code).toBe("PLAN_LIMIT_VIDEO_LENGTH");

    const aiOnFree = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "AI",
        sourceKind: "VIDEO",
        sourceSeconds: 120,
        lang: "my",
      }),
    });
    expect(aiOnFree.status).toBe(201);
    const aiJobId = ((await aiOnFree.json()) as { job: { id: string } }).job.id;
    createdJobIds.push(aiJobId);
    await freeFetch(`/api/jobs/${aiJobId}/cancel`, { method: "POST" });

    // Oversized upload (> 1024 MB default cap) rejected with 413
    const overSize = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceSize: 1025 * 1024 * 1024,
        sourceSeconds: 60,
        lang: "my",
      }),
    });
    expect(overSize.status).toBe(413);
    expect((await overSize.json()).code).toBe("UPLOAD_SIZE_EXCEEDED");

    // 2 concurrent active jobs succeed, 3rd simultaneous active -> 429 TOO_MANY_JOBS
    const firstTwoIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const r = await freeFetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceSeconds: 60,
          lang: "my",
        }),
      });
      expect(r.status).toBe(201);
      const created = (await r.json()) as { job: { id: string } };
      createdJobIds.push(created.job.id);
      firstTwoIds.push(created.job.id);
    }

    const concurrentBlocked = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceSeconds: 60,
        lang: "my",
      }),
    });
    expect(concurrentBlocked.status).toBe(429);
    expect((await concurrentBlocked.json()).code).toBe("TOO_MANY_JOBS");

    // Cancel first job so concurrency clears; licensed users are not limited by a three-runs/day cap.
    await freeFetch(`/api/jobs/${firstTwoIds[0]}/cancel`, { method: "POST" });
    const third = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceSeconds: 60,
        lang: "my",
      }),
    });
    expect(third.status).toBe(201);
    const thirdBody = (await third.json()) as { job: { id: string } };
    createdJobIds.push(thirdBody.job.id);
    await freeFetch(`/api/jobs/${firstTwoIds[1]}/cancel`, { method: "POST" });
    await freeFetch(`/api/jobs/${thirdBody.job.id}/cancel`, { method: "POST" });

    const fourth = await freeFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "MANUAL",
        sourceKind: "VIDEO",
        sourceSeconds: 60,
        lang: "my",
      }),
    });
    expect(fourth.status).toBe(201);
    const fourthId = ((await fourth.json()) as { job: { id: string } }).job.id;
    createdJobIds.push(fourthId);

    // 2. Licensed users are never charged or refunded by job lifecycle actions.
    const paid = await createSessionForUser({
      email: "paid@example.com",
      planId: "starter",
      credits: 50,
    });
    const paidFetch = makeDispatchFetch(paid.sid);

    const holdRes = await paidFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "AI",
        sourceKind: "VIDEO",
        sourceSeconds: 180,
        lang: "my",
      }),
    });
    expect(holdRes.status).toBe(201);
    const heldJob = ((await holdRes.json()) as { job: { id: string; creditsHeld: number } }).job;
    createdJobIds.push(heldJob.id);
    expect(heldJob.creditsHeld).toBe(0);
    expect((await mockPrisma.user.findUnique({ where: { id: paid.user.id } }))?.credits).toBe(50);

    // Upload a valid chunk so artifact exists on disk, then cancel
    const mp4Chunk = buildFakeMp4(1024);
    await paidFetch(`/api/jobs/${heldJob.id}/source?offset=0`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: mp4Chunk,
    });
    expect(await storage.stat(`jobs/${heldJob.id}/source.bin`)).not.toBeNull();

    const cancelRes = await paidFetch(`/api/jobs/${heldJob.id}/cancel`, { method: "POST" });
    expect(cancelRes.status).toBe(200);
    expect((await mockPrisma.user.findUnique({ where: { id: paid.user.id } }))?.credits).toBe(50);
    expect(await storage.stat(`jobs/${heldJob.id}/source.bin`)).toBeNull();

    // Repeat cancel -> 409 JOB_NOT_READY, no double refund
    const doubleCancel = await paidFetch(`/api/jobs/${heldJob.id}/cancel`, { method: "POST" });
    expect(doubleCancel.status).toBe(409);
    expect((await mockPrisma.user.findUnique({ where: { id: paid.user.id } }))?.credits).toBe(50);

    // Delete does not perform a credit refund or change the balance.
    const holdRes2 = await paidFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "AI",
        sourceKind: "VIDEO",
        sourceSeconds: 120,
        lang: "my",
      }),
    });
    const heldJob2 = ((await holdRes2.json()) as { job: { id: string } }).job;
    createdJobIds.push(heldJob2.id);
    expect((await mockPrisma.user.findUnique({ where: { id: paid.user.id } }))?.credits).toBe(50);

    const delRes = await paidFetch(`/api/jobs/${heldJob2.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    expect((await mockPrisma.user.findUnique({ where: { id: paid.user.id } }))?.credits).toBe(50);

    // Verify ledger balance invariance across every entry for paid user
    const ledger = await mockPrisma.ledgerEntry.findMany({ where: { userId: paid.user.id } });
    const net = ledger.reduce((acc, e) => acc + e.amount, 0);
    expect(net).toBe(0);

    // Verify client chunk size is 2 MiB and resume keys scope cleanly
    expect(CLIENT_CHUNK_SIZE).toBe(2 * 1024 * 1024);
    const meta = { name: "movie.mp4", size: 50_000_000, lastModified: 1700000000 };
    expect(buildResumeKey(meta)).toBe("alice_upl:movie.mp4:50000000:1700000000");
  });
});

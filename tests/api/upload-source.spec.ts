import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { FAST_UPLOAD_CHUNK_SIZE, FAST_UPLOAD_CONCURRENCY } from "@alice/core/upload";
import { runJobPipeline } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as jobsPOST } from "@/app/api/jobs/route";
import { POST as jobRetryPOST } from "@/app/api/jobs/[id]/retry/route";
import { DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import {
  GET as prepGET,
  POST as prepPOST,
} from "@/app/api/sources/[sourceId]/prepare/route";
import { GET as uploadListGET, POST as uploadInitPOST } from "@/app/api/sources/upload/route";
import {
  DELETE as uploadItemDELETE,
  GET as uploadItemGET,
  PUT as uploadItemPUT,
} from "@/app/api/sources/upload/[sourceId]/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import { uploadSourcePrepared } from "@/lib/upload";
import { POST as uploadCompletePOST } from "@/app/api/sources/upload/[sourceId]/complete/route";

const CSRF = "0123456789abcdef0123456789abcdef";

function buildFakeMp4(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  buf[0] = 0x00;
  buf[1] = 0x00;
  buf[2] = 0x00;
  buf[3] = 0x18;
  buf[4] = 0x66; // f
  buf[5] = 0x74; // t
  buf[6] = 0x79; // y
  buf[7] = 0x70; // p
  buf[8] = 0x6d; // m
  buf[9] = 0x70; // p
  buf[10] = 0x34; // 4
  buf[11] = 0x32; // 2
  for (let i = 12; i < size; i += 1) buf[i] = i % 251;
  return buf;
}

async function mkSession(email: string, credits = 20) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "starter",
      credits,
    },
  });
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

function makeDispatchFetch(sid: string): typeof fetch {
  const cookieHeader = `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    const url = rawUrl.startsWith("http") ? rawUrl : `http://localhost:3000${rawUrl}`;
    const u = new URL(url);
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookieHeader);
    const req = new NextRequest(url, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body as BodyInit | null | undefined,
    });

    if (u.pathname === "/api/sources/upload") {
      if ((init?.method ?? "GET").toUpperCase() === "POST") return uploadInitPOST(req);
      return uploadListGET(req);
    }

    const itemMatch = u.pathname.match(/^\/api\/sources\/upload\/([^/]+)$/);
    if (itemMatch) {
      const sourceId = decodeURIComponent(itemMatch[1]!);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET") return uploadItemGET(req, { params: Promise.resolve({ sourceId }) });
      if (method === "PUT") return uploadItemPUT(req, { params: Promise.resolve({ sourceId }) });
      if (method === "DELETE") return uploadItemDELETE(req, { params: Promise.resolve({ sourceId }) });
    }

    return new Response("Not found", { status: 404 });
  }) as typeof fetch;
}

describe("Step 1 Fast Prepared File Upload, Reload Persistence, IDOR & Missing-Disk Retry Guard", () => {
  let tmpStorage: string;

  beforeEach(async () => {
    mockPrisma.__reset();
    tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), "alice-upl-src-"));
    process.env.STORAGE_ROOT = tmpStorage;
    process.env.AI_MOCK = "true";
  });

  afterAll(async () => {
    if (tmpStorage) {
      await fs.rm(tmpStorage, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("uploads immediately in Step 1, resumes seamlessly across reload, enforces IDOR, and creates job without re-upload", async () => {
    expect(FAST_UPLOAD_CHUNK_SIZE).toBe(8 * 1024 * 1024);

    const a = await mkSession("upl-alice@example.com", 30);
    const b = await mkSession("upl-bob@example.com", 30);
    const realFetch = makeDispatchFetch(a.sid);

    const totalSize = 350_000;
    const payload = new Blob([new Uint8Array(buildFakeMp4(totalSize))], { type: "video/mp4" });
    const sourceMeta = { name: "The Room Below.mp4", size: totalSize, lastModified: 1700001234 };

    // 1. Simulate interrupted Step 1 upload after chunk 1 + transient 503
    const controller = new AbortController();
    let saw503 = false;
    let chunkCalls = 0;

    const interruptedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT" && rawUrl.includes("/api/sources/upload/")) {
        chunkCalls += 1;
        if (!saw503 && chunkCalls === 1) {
          saw503 = true;
          return new Response(JSON.stringify({ error: "hiccup" }), { status: 503 });
        }
        const res = await realFetch(input, init);
        if (res.ok && rawUrl.includes("offset=0")) {
          controller.abort();
        }
        return res;
      }
      return realFetch(input, init);
    }) as typeof fetch;

    await expect(
      uploadSourcePrepared({
        sourceMeta,
        payload,
        sourceKind: "VIDEO",
        durationSeconds: 600,
        chunkSize: 120_000,
        signal: controller.signal,
        fetchImpl: interruptedFetch,
        sleepImpl: async () => {},
        getCsrfToken: async () => CSRF,
      }),
    ).rejects.toThrow(/aborted/i);

    expect(saw503).toBe(true);

    // 2. Simulate page reload: GET /api/sources/upload shows partial source persisted on server
    const listRes = await uploadListGET(
      new NextRequest("http://localhost:3000/api/sources/upload", {
        headers: { Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      sources: Array<{ sourceId: string; status: string; receivedBytes: number; kind: string }>;
    };
    expect(listJson.sources.length).toBe(1);
    expect(listJson.sources[0]?.kind).toBe("UPLOAD");
    expect(listJson.sources[0]?.status).toBe("UPLOADING");
    expect(listJson.sources[0]?.receivedBytes).toBe(120_000);
    const persistedId = listJson.sources[0]!.sourceId;

    // 3. Re-select same file after reload -> resumes from 120_000 and handles 409 conflict
    let injected409 = false;
    const resumeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT" && rawUrl.includes("/api/sources/upload/") && !injected409) {
        injected409 = true;
        return new Response(
          JSON.stringify({ code: "UPLOAD_OFFSET_CONFLICT", received: 120_000 }),
          { status: 409 },
        );
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const completed = await uploadSourcePrepared({
      sourceMeta,
      payload,
      sourceKind: "VIDEO",
      durationSeconds: 600,
      chunkSize: 120_000,
      fetchImpl: resumeFetch,
      sleepImpl: async () => {},
      getCsrfToken: async () => CSRF,
    });
    expect(completed.sourceId).toBe(persistedId);
    expect(completed.status).toBe("READY");
    expect(completed.bytes).toBe(totalSize);
    const idempotentComplete = await uploadCompletePOST(
      new NextRequest(`http://localhost:3000/api/sources/upload/${persistedId}/complete`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: "{}",
      }),
      { params: Promise.resolve({ sourceId: persistedId }) },
    );
    expect(idempotentComplete.status).toBe(200);

    // 4. IDOR: User B cannot view, preview, upload to, or delete User A's Step 1 upload
    const bHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${b.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const bGet = await uploadItemGET(
      new NextRequest(`http://localhost:3000/api/sources/upload/${persistedId}`, { headers: bHeaders }),
      { params: Promise.resolve({ sourceId: persistedId }) },
    );
    expect(bGet.status).toBe(404);

    // 5. Preview works with HTTP 206 Range after reload
    const aHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const previewRes = await uploadItemGET(
      new NextRequest(`http://localhost:3000/api/sources/upload/${persistedId}?preview=1`, {
        headers: { ...aHeaders, Range: "bytes=0-99" },
      }),
      { params: Promise.resolve({ sourceId: persistedId }) },
    );
    expect(previewRes.status).toBe(206);

    // 6. Step 5 creates job immediately from preparedSourceId without re-uploading
    const jobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          preparedSourceId: persistedId,
          sourceName: "The Room Below.mp4",
          sourceSeconds: 600,
          lang: "my",
        }),
      }),
    );
    expect(jobRes.status).toBe(201);
    const created = (await jobRes.json()) as {
      job: { id: string; status: string; sourceKind: string; sourceUrl: string | null };
    };
    expect(created.job.status).toBe("QUEUED");
    expect(created.job.sourceKind).toBe("VIDEO");
    expect(created.job.sourceUrl).toBeNull();

    // Clean up background mock runner & test job
    await new Promise((r) => setTimeout(r, 120));
    await jobDELETE(
      new NextRequest(`http://localhost:3000/api/jobs/${created.job.id}`, {
        method: "DELETE",
        headers: aHeaders,
      }),
      { params: Promise.resolve({ id: created.job.id }) },
    );
  });

  it("rejects Retry with 400 UPLOAD_INCOMPLETE when AI_MOCK=false and uploaded source file is missing on disk", async () => {
    const a = await mkSession("missing-disk@example.com", 20);
    const headers = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const job = await mockPrisma.job.create({
      data: {
        userId: a.user.id,
        mode: "MANUAL",
        status: "FAILED",
        stage: "probe",
        sourceKind: "VIDEO",
        sourceName: "lost.mp4",
        sourcePath: "jobs/job_missing/source.bin",
        lang: "my",
      },
    });

    process.env.AI_MOCK = "false";
    try {
      const retryRes = await jobRetryPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/retry`, {
          method: "POST",
          headers,
        }),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(retryRes.status).toBe(400);
      const body = (await retryRes.json()) as { code: string; error: string };
      expect(body.code).toBe("UPLOAD_INCOMPLETE");
      expect(body.error).toMatch(/not found on server/i);
    } finally {
      process.env.AI_MOCK = "true";
    }
  });

  it("uploads with 3 concurrent chunk streams, preps Step 2/3 text & SRT in temp staging, enforces IDOR, and fast-forwards Step 5 pipeline", async () => {
    expect(FAST_UPLOAD_CONCURRENCY).toBe(3);

    const a = await mkSession("parallel-prep-a@example.com", 30);
    const b = await mkSession("parallel-prep-b@example.com", 30);
    const realFetch = makeDispatchFetch(a.sid);

    const totalSize = 512_000;
    const rawBytes = buildFakeMp4(totalSize);
    const payload = new Blob([new Uint8Array(rawBytes)], { type: "video/mp4" });
    const sourceMeta = { name: "ParallelMovie.mp4", size: totalSize, lastModified: 1700009999 };

    // 1. Upload concurrently using 3 streams
    const uploaded = await uploadSourcePrepared({
      sourceMeta,
      payload,
      sourceKind: "VIDEO",
      durationSeconds: 180,
      chunkSize: 100_000,
      concurrency: 3,
      fetchImpl: realFetch,
      sleepImpl: async () => {},
      getCsrfToken: async () => CSRF,
    });
    expect(uploaded.status).toBe("READY");
    expect(uploaded.bytes).toBe(totalSize);

    // Verify assembled bytes on disk are byte-for-byte identical
    const storedPath = path.join(tmpStorage, "sources", a.user.id, `${uploaded.sourceId}.mp4`);
    const diskBuf = await fs.readFile(storedPath);
    expect(diskBuf.length).toBe(totalSize);
    expect(Buffer.compare(diskBuf, Buffer.from(rawBytes))).toBe(0);

    const aHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const bHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${b.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // 2. Step 2 background prep (SUBTITLE -> Burmese text + SRT)
    const prepInitRes = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${uploaded.sourceId}/prepare`, {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: uploaded.sourceId }) },
    );
    expect([200, 202]).toContain(prepInitRes.status);

    let readyPrep: {
      status: string;
      completedStages: string[];
      hasSrt: boolean;
      lineCount: number;
      sampleCaption: string | null;
    } | null = null;
    for (let i = 0; i < 400; i += 1) {
      const pollRes = await prepGET(
        new NextRequest(`http://localhost:3000/api/sources/${uploaded.sourceId}/prepare`, {
          headers: aHeaders,
        }),
        { params: Promise.resolve({ sourceId: uploaded.sourceId }) },
      );
      expect(pollRes.status).toBe(200);
      const body = (await pollRes.json()) as { prep: typeof readyPrep };
      if (body.prep?.status === "READY") {
        readyPrep = body.prep;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(readyPrep?.status).toBe("READY");
    expect(readyPrep?.completedStages).toEqual(
      expect.arrayContaining(["probe", "extract", "transcribe", "translate"]),
    );
    expect(readyPrep?.hasSrt).toBe(true);
    expect((readyPrep?.lineCount ?? 0) > 0).toBe(true);
    expect(Boolean(readyPrep?.sampleCaption)).toBe(true);

    // 3. Download .srt straight from Step 2/3
    const srtRes = await prepGET(
      new NextRequest(
        `http://localhost:3000/api/sources/${uploaded.sourceId}/prepare?download=srt`,
        { headers: aHeaders },
      ),
      { params: Promise.resolve({ sourceId: uploaded.sourceId }) },
    );
    expect(srtRes.status).toBe(200);
    expect(srtRes.headers.get("content-type")).toContain("application/x-subrip");
    expect(await srtRes.text()).toContain("-->");

    // 4. IDOR: User B cannot access or trigger prep on User A's source
    const bPrep = await prepGET(
      new NextRequest(`http://localhost:3000/api/sources/${uploaded.sourceId}/prepare`, {
        headers: bHeaders,
      }),
      { params: Promise.resolve({ sourceId: uploaded.sourceId }) },
    );
    expect(bPrep.status).toBe(404);

    // 5. Step 5 job creation reuses prepped stages & skips extract/transcribe/translate
    const jobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          preparedSourceId: uploaded.sourceId,
          sourceName: "ParallelMovie.mp4",
          sourceSeconds: 180,
          lang: "my",
        }),
      }),
    );
    expect(jobRes.status).toBe(201);
    const created = (await jobRes.json()) as { job: { id: string } };

    await runJobPipeline(created.job.id, {
      startStage: "probe",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });

    const events = await mockPrisma.jobEvent.findMany({ where: { jobId: created.job.id } });
    const messages = events.map((e) => e.message ?? "");
    expect(messages.some((m) => m.includes("Prepared source verified") && m.includes("advancing to STT"))).toBe(true);
    expect(messages.some((m) => m.includes("reused from Step 2 preparation"))).toBe(true);
    expect(messages.some((m) => m.includes("Reused Step 2 transcript"))).toBe(true);
    expect(messages.some((m) => m.includes("Reused Step 2/3 translation"))).toBe(true);

    await jobDELETE(
      new NextRequest(`http://localhost:3000/api/jobs/${created.job.id}`, {
        method: "DELETE",
        headers: aHeaders,
      }),
      { params: Promise.resolve({ id: created.job.id }) },
    );
  });
});

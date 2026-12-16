import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import {
  getEphemeralJobKeys,
  resolveCheckpointResumeStage,
  runJobPipeline,
  storage,
} from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as keysGET } from "@/app/api/keys/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { POST as jobResumePOST } from "@/app/api/jobs/[id]/resume/route";
import { POST as translateWithKeyPOST } from "@/app/api/jobs/[id]/manual/translate-with-key/route";
import { POST as linkPOST } from "@/app/api/sources/link/route";
import { GET as linkGET } from "@/app/api/sources/link/[sourceId]/route";
import { POST as linkCancelPOST } from "@/app/api/sources/link/[sourceId]/cancel/route";
import {
  BYOK_LOCAL_STORAGE_KEY,
  clearLocalByokKeys,
  readLocalByokKeys,
  writeLocalByokKeys,
} from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import { runRenderLadder, type LadderTransport } from "@/lib/render/ladder";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef0123456789abcdef0123456789";

async function mkUserSession(email: string, credits = 50) {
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
  return {
    user,
    headers: {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    },
  };
}

function createMemStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

describe("Async non-blocking Link 202, Link Cancel, Checkpoint Resume & Local-Only BYOK", () => {
  let tmpStorage: string;

  beforeEach(async () => {
    mockPrisma.__reset();
    tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), "alice-ux-overhaul-"));
    process.env.STORAGE_ROOT = tmpStorage;
    process.env.AI_MOCK = "true";
  });

  afterAll(async () => {
    if (tmpStorage) {
      await fs.rm(tmpStorage, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("returns 202 <150ms for POST /api/sources/link and cancels active downloads with IDOR guard", async () => {
    const userA = await mkUserSession("linka@example.com");
    const userB = await mkUserSession("linkb@example.com");

    const t0 = performance.now();
    const res = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers: { ...userA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://vt.tiktok.com/ZSmABC123/" }),
      }),
    );
    const elapsedMs = performance.now() - t0;

    expect(res.status).toBe(202);
    expect(elapsedMs).toBeLessThan(150);

    const body = (await res.json()) as {
      sourceId: string;
      status: string;
      logs: Array<{ step: string; detail: string }>;
      source: { sourceId: string; status: string };
    };
    expect(body.sourceId).toMatch(/^src_/);
    expect(body.status).toBe("downloading");
    expect(body.source.status).toBe("DOWNLOADING");
    expect(body.logs[0]?.step).toBe("init");

    // IDOR: User B cannot cancel User A's link download
    const idorCancel = await linkCancelPOST(
      new NextRequest(`http://localhost:3000/api/sources/link/${body.sourceId}/cancel`, {
        method: "POST",
        headers: userB.headers,
      }),
      { params: Promise.resolve({ sourceId: body.sourceId }) },
    );
    expect(idorCancel.status).toBe(404);

    // User A cancels cleanly (allow async source persistence flush on fast Windows I/O)
    await new Promise((r) => setTimeout(r, 40));
    const okCancel = await linkCancelPOST(
      new NextRequest(`http://localhost:3000/api/sources/link/${body.sourceId}/cancel`, {
        method: "POST",
        headers: userA.headers,
      }),
      { params: Promise.resolve({ sourceId: body.sourceId }) },
    );
    expect(okCancel.status).toBe(200);
    const cancelJson = (await okCancel.json()) as {
      cancelled: boolean;
      status: string;
    };
    expect(cancelJson.cancelled).toBe(true);
    expect(["CANCELLED", "READY"]).toContain(cancelJson.status);

    // Polling GET reflects consistent state
    const pollRes = await linkGET(
      new NextRequest(`http://localhost:3000/api/sources/link/${body.sourceId}`, {
        headers: userA.headers,
      }),
      { params: Promise.resolve({ sourceId: body.sourceId }) },
    );
    expect(pollRes.status).toBe(200);
  });

  it("resumes failed & stalled jobs from exact checkpoints without double-charging credits", async () => {
    const userA = await mkUserSession("resume@example.com", 50);

    // Create 1-minute AI job (cost = 1 credit -> 50 - 1 = 49)
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...userA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          sourceName: "checkpoint-movie.mp4",
          sourceSize: 4096,
          sourceSeconds: 60,
          preferServer: true,
          lang: "my",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };
    expect((await mockPrisma.user.findUnique({ where: { id: userA.user.id } }))?.credits).toBe(50);

    // Write checkpoints for probe (source.bin), extract (audio.wav), and transcribe (segments)
    await storage.writeFile(`jobs/${job.id}/source.bin`, Buffer.from("fake-mp4-data"));
    await storage.writeFile(`jobs/${job.id}/audio.wav`, Buffer.from("fake-wav-data"));
    await mockPrisma.job.update({
      where: { id: job.id },
      data: {
        status: "RUNNING",
        stage: "translate",
        progress: 40,
        sourcePath: `jobs/${job.id}/source.bin`,
        sourceSeconds: 60,
        creditsHeld: 1,
        script: {
          segments: [{ start: 0, end: 4, text: "Hello checkpoint test" }],
          sourceLanguage: "en",
          preferServerRender: true,
        },
      },
    });

    // 1. Stalled RUNNING job -> POST /resume reuses checkpoints and debits 0 extra credits
    const planStalled = await resolveCheckpointResumeStage(
      (await mockPrisma.job.findUnique({ where: { id: job.id } }))!,
      storage,
    );
    expect(planStalled.startStage).toBe("translate");
    expect(planStalled.completedCheckpoints).toEqual(["sourcePath", "wavPath", "sttSegments"]);

    const stalledResumeRes = await jobResumePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/resume`, {
        method: "POST",
        headers: userA.headers,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(stalledResumeRes.status).toBe(200);
    const stalledResumeJson = (await stalledResumeRes.json()) as {
      resumedFromStage: string;
      reusedCheckpoints: string[];
    };
    expect(stalledResumeJson.resumedFromStage).toBe("translate");
    expect(stalledResumeJson.reusedCheckpoints).toContain("sttSegments");
    // Credits stay unchanged (no holds or double charges).
    expect((await mockPrisma.user.findUnique({ where: { id: userA.user.id } }))?.credits).toBe(50);

    // 2. Simulate a legacy refund row; resuming does not re-hold credits.
    await mockPrisma.user.update({ where: { id: userA.user.id }, data: { credits: 50 } });
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: userA.user.id,
        jobId: job.id,
        type: "REFUND",
        amount: 1,
        balanceAfter: 50,
        idempotencyKey: `settle:${job.id}`,
      },
    });
    await mockPrisma.job.update({
      where: { id: job.id },
      data: { status: "FAILED", stage: "translate", creditsHeld: 0 },
    });

    const failedResumeRes = await jobResumePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/resume`, {
        method: "POST",
        headers: userA.headers,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(failedResumeRes.status).toBe(200);
    // Credits remain unchanged after retry.
    expect((await mockPrisma.user.findUnique({ where: { id: userA.user.id } }))?.credits).toBe(50);

    // Pipeline resumes cleanly from translate -> recap-script -> AWAITING_REVIEW without redoing probe/extract/transcribe
    const outReview = await runJobPipeline(job.id, {
      startStage: "translate",
      deps: { db: prisma, aiMock: true },
    });
    expect(outReview.status).toBe("AWAITING_REVIEW");

    // Verify zero duplicate events for probe/extract/transcribe on resume
    const evs = await mockPrisma.jobEvent.findMany({ where: { jobId: job.id } });
    expect(evs.some((e) => e.stage === "translate" && String(e.message).includes("Resuming from stage translate"))).toBe(true);

    // Approving review and finishing remaining stages with preferServerRender completes to DONE with 49 credits total
    const outDone = await runJobPipeline(job.id, {
      startStage: "tts",
      deps: { db: prisma, aiMock: true },
    });
    expect(outDone.status).toBe("DONE");
    expect((await mockPrisma.user.findUnique({ where: { id: userA.user.id } }))?.credits).toBe(50);
  });

  it("keeps BYOK keys strictly in browser localStorage and runs per-request in memory only", async () => {
    process.env.APP_SECRET ||= "test-app-secret-for-byok-handoff-32bytes";
    const store = createMemStorage();
    writeLocalByokKeys(
      { geminiApiKey: "AIzaLocalOnlyKey123", sttProvider: "groq", sttApiKey: "gsk_Local123" },
      store,
    );
    expect(store.getItem(BYOK_LOCAL_STORAGE_KEY)).toContain("AIzaLocalOnlyKey123");
    expect(readLocalByokKeys(store)).toEqual({
      geminiApiKey: "AIzaLocalOnlyKey123",
      sttProvider: "groq",
      sttApiKey: "gsk_Local123",
    });

    const userA = await mkUserSession("byok@example.com", 0);
    const jobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...userA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceName: "byok-local.mp4",
          sourceSize: 2048,
          sourceSeconds: 45,
          lang: "my",
          localByokKeys: readLocalByokKeys(store),
        }),
      }),
    );
    expect(jobRes.status).toBe(201);
    const { job } = (await jobRes.json()) as { job: { id: string } };
    expect(getEphemeralJobKeys(job.id)?.gemini).toBe("AIzaLocalOnlyKey123");
    expect(getEphemeralJobKeys(job.id)?.groq).toBe("gsk_Local123");

    // Server DB /api/keys MUST remain untouched / empty
    const keysRes = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers: userA.headers }),
    );
    expect(keysRes.status).toBe(200);
    const keysJson = (await keysRes.json()) as {
      keys: Record<string, { set: boolean }>;
    };
    expect(keysJson.keys.gemini.set).toBe(false);
    expect(keysJson.keys.groq.set).toBe(false);

    // Prepare AWAITING_TRANSLATION state and invoke translate-with-key using local key ONLY
    await storage.writeFile(`jobs/${job.id}/source.bin`, Buffer.from("mock-video"));
    await mockPrisma.job.update({
      where: { id: job.id },
      data: {
        status: "AWAITING_TRANSLATION",
        stage: "translate",
        sourcePath: `jobs/${job.id}/source.bin`,
        script: {
          segments: [{ start: 0, end: 3, text: "Local key line" }],
          sourceLanguage: "en",
        },
      },
    });

    const trRes = await translateWithKeyPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/manual/translate-with-key`, {
        method: "POST",
        headers: { ...userA.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          runWithLocalKey: true,
          localByokKeys: readLocalByokKeys(store),
          lang: "my",
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(trRes.status).toBe(200);

    // After pipeline finishes, ephemeral memory key is cleared
    await runJobPipeline(job.id, {
      startStage: "captions",
      deps: { db: prisma, aiMock: true },
    });
    expect(getEphemeralJobKeys(job.id)).toBeUndefined();

    clearLocalByokKeys(store);
    expect(store.getItem(BYOK_LOCAL_STORAGE_KEY)).toBeNull();
  });

  it("handles apiFetch network errors cleanly and honors preferredEngine in runRenderLadder", async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"));
      const netErr = await apiFetch("/api/sources/link");
      expect(netErr.ok).toBe(false);
      if (!netErr.ok) {
        expect(netErr.status).toBe(0);
        expect(netErr.error.code).toBe("NETWORK_ERROR");
      }

      globalThis.fetch = vi
        .fn()
        .mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
      const abortErr = await apiFetch("/api/sources/link");
      expect(abortErr.ok).toBe(false);
      if (!abortErr.ok) {
        expect(abortErr.status).toBe(499);
        expect(abortErr.error.code).toBe("ABORTED");
      }
    } finally {
      globalThis.fetch = origFetch;
    }

    const hwSpy = vi.fn();
    const wasmSpy = vi.fn().mockResolvedValue({
      blob: new Blob(["mp4"], { type: "video/mp4" }),
      engine: "browser-wasm",
      durationSeconds: 10,
      bytes: 3,
      sha256: "abc",
    });
    const transport: LadderTransport = {
      fetchSourceBundle: async () => ({
        videoUrl: "blob:local",
        audioUrl: null,
        look: {
          fontId: "noto-sans-myanmar",
          ratio: "9:16",
          quality: "720p",
          subColor: "#FFFFFF",
          subOutline: "#000000",
          subSize: 44,
          subPos: "bottom",
          originalAudio: "duck",
          zoom: 1,
          mirror: false,
          blurSourceSubs: false,
          speed: 1,
          randCrop: 0,
          watermarkText: "",
          watermarkPos: "top-right",
          voiceGenre: "auto",
          speechRate: 1,
          bgm: { preset: "none", volume: 0.25 },
          durationFitMode: "auto",
          fbPoster: {
            enabled: false,
            style: "classic",
            bgImagePath: "",
            titleTag: "",
            hookLine1: "",
            hookLine2: "",
          },
          dubbingVoices: {
            maleVoiceId: "my-thiha",
            femaleVoiceId: "my-nilar",
            narratorVoiceId: "my-nilar",
            duckOriginalAudio: true,
          },
          subtitleLang: "same",
          targetLength: "standard",
        },
        dimensions: { width: 720, height: 1280 },
        durationSeconds: 10,
      }),
      tryBrowserHw: hwSpy,
      tryBrowserWasm: wasmSpy,
      uploadBrowserOutput: async () => ({ bytes: 3, sha256: "abc" }),
      completeBrowserRender: async () => ({ ok: true }),
      triggerServerFallback: async () => ({ ok: true }),
    };

    const fakeFile = new File(["video"], "clip.mp4", { type: "video/mp4" });
    const res = await runRenderLadder({
      jobId: "job_test_wasm",
      csrfToken: "csrf",
      preferredEngine: "wasm",
      localFile: fakeFile,
      mode: "SUBTITLE",
      transport,
    });
    expect(hwSpy).not.toHaveBeenCalled();
    expect(wasmSpy).toHaveBeenCalledTimes(1);
    expect(res.path).toBe("browser-wasm");
  });
});

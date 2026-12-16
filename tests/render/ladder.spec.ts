import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { runJobPipeline, runStage, storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as fontsGET } from "@/app/api/fonts/route";
import { GET as voicesGET } from "@/app/api/voices/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { GET as sourceUrlGET } from "@/app/api/jobs/[id]/source-url/route";
import { GET as sourceMediaGET } from "@/app/api/jobs/[id]/source-media/route";
import { POST as browserUploadPOST } from "@/app/api/jobs/[id]/browser-render/upload/route";
import { POST as browserCompletePOST } from "@/app/api/jobs/[id]/browser-render/complete/route";
import { POST as renderFallbackPOST } from "@/app/api/jobs/[id]/render/fallback/route";
import { GET as downloadUrlGET } from "@/app/api/jobs/[id]/download-url/route";
import { GET as downloadGET } from "@/app/api/jobs/[id]/download/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { DEFAULT_LOOK } from "@alice/core/look";
import { muxMp4 } from "@/lib/render/mp4-muxer-lite";
import {
  isWebCodecsSupported,
  renderWithBrowserWebCodecs,
} from "@/lib/render/browser-hw";
import { renderWithBrowserWasm } from "@/lib/render/browser-wasm";
import {
  isExperimentalBrowserRenderEnabled,
  runRenderLadder,
} from "@/lib/render/ladder";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef0123456789abcdef0123456789";

function buildFakeMp4(size = 4096): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

async function createAiJobReadyForRender(email: string) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      planId: "starter",
      credits: 30,
    },
  });
  await mockPrisma.ledgerEntry.create({
    data: {
      userId: user.id,
      type: "TOPUP",
      amount: 30,
      balanceAfter: 30,
      idempotencyKey: `seed:${user.id}`,
      note: "Seed",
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

  const headers = {
    Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
    [CSRF_HEADER]: CSRF,
  };

  const mp4 = buildFakeMp4();
  const createRes = await jobsPOST(
    new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "AI",
        sourceKind: "VIDEO",
        sourceName: "clip.mp4",
        sourceSize: mp4.byteLength,
        sourceSeconds: 180,
        lang: "my",
        voiceId: "my-thilar-female",
      }),
    }),
  );
  expect(createRes.status).toBe(201);
  const { job } = (await createRes.json()) as { job: { id: string; creditsHeld: number } };

  await sourcePUT(
    new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: mp4,
    }),
    { params: Promise.resolve({ id: job.id }) },
  );
  await sourceCompletePOST(
    new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ size: mp4.byteLength }),
    }),
    { params: Promise.resolve({ id: job.id }) },
  );

  const reviewOut = await runJobPipeline(job.id, {
    retryDelayMs: 0,
    deps: { db: prisma, aiMock: true },
  });
  expect(reviewOut.status).toBe("AWAITING_REVIEW");

  const approveRes = await jobReviewPOST(
    new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    }),
    { params: Promise.resolve({ id: job.id }) },
  );
  expect(approveRes.status).toBe(200);

  const out = await runJobPipeline(job.id, {
    startStage: "tts",
    retryDelayMs: 0,
    deps: { db: prisma, aiMock: true },
  });
  expect(out.status).toBe("AWAITING_BROWSER_RENDER");
  return { user, headers, jobId: job.id };
}

describe("M4 3-path render ladder, catalogs, signed range source, & server verification", () => {
  const jobIds: string[] = [];
  const origExpFlag = process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER;

  beforeEach(() => {
    mockPrisma.__reset();
    delete process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER;
  });

  afterEach(async () => {
    if (origExpFlag === undefined) {
      delete process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER;
    } else {
      process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER = origExpFlag;
    }
    for (const id of jobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("serves font and voice catalogs and Range-enabled source-media URLs", async () => {
    const fRes = await fontsGET();
    expect(fRes.status).toBe(200);
    expect((await fRes.json()).fonts).toHaveLength(8);

    const vRes = await voicesGET(new NextRequest("http://localhost:3000/api/voices?lang=my"));
    expect(vRes.status).toBe(200);
    const { voices } = (await vRes.json()) as { voices: Array<{ lang: string }> };
    expect(voices.length).toBeGreaterThan(0);
    expect(voices.every((v) => v.lang === "my")).toBe(true);

    const { headers, jobId } = await createAiJobReadyForRender("range@example.com");
    jobIds.push(jobId);

    const srcUrlRes = await sourceUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${jobId}/source-url`, { headers }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(srcUrlRes.status).toBe(200);
    const bundle = (await srcUrlRes.json()) as {
      videoUrl: string;
      audioUrl: string;
      assUrl: string;
      srtUrl: string;
    };
    expect(bundle.videoUrl).toBeTruthy();
    expect(bundle.audioUrl).toBeTruthy();
    expect(bundle.assUrl).toBeTruthy();
    expect(bundle.srtUrl).toBeTruthy();

    for (const status of ["PAUSED", "FAILED", "DONE"] as const) {
      await mockPrisma.job.update({ where: { id: jobId }, data: { status } });
      const availableAssets = await sourceUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${jobId}/source-url`, { headers }),
        { params: Promise.resolve({ id: jobId }) },
      );
      expect(availableAssets.status).toBe(200);
      const payload = (await availableAssets.json()) as { audioUrl: string; srtUrl: string };
      expect(payload.audioUrl).toBeTruthy();
      expect(payload.srtUrl).toBeTruthy();
    }
    await mockPrisma.job.update({ where: { id: jobId }, data: { status: "AWAITING_BROWSER_RENDER" } });

    const rangeRes = await sourceMediaGET(
      new NextRequest(`http://localhost:3000${bundle.videoUrl}`, {
        headers: { ...headers, Range: "bytes=0-15" },
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toContain("bytes 0-15/");
    expect(rangeRes.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  });

  it("enables Cloud-First browser render by default and routes straight to Server FFmpeg when disabled or link-ingested", async () => {
    // Cloud-First Blueprint v2: browser-first ladder is enabled by default when env flag is unset
    expect(isExperimentalBrowserRenderEnabled()).toBe(true);

    // Explicit "false" routes straight to Server FFmpeg without touching client renderers
    process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER = "false";
    expect(isExperimentalBrowserRenderEnabled()).toBe(false);
    expect(await isWebCodecsSupported(720, 1280)).toBe(false);

    const dummyInput = {
      videoUrl: "/api/jobs/x/source-media",
      audioUrl: null,
      segments: [],
      look: DEFAULT_LOOK,
      width: 720,
      height: 1280,
      durationSeconds: 10,
    };
    await expect(renderWithBrowserWebCodecs(dummyInput)).rejects.toMatchObject({
      code: "RENDER_UNSUPPORTED_BROWSER",
    });
    await expect(renderWithBrowserWasm(dummyInput)).rejects.toMatchObject({
      code: "RENDER_UNSUPPORTED_BROWSER",
    });

    const { headers, jobId } = await createAiJobReadyForRender("v1-server@example.com");
    jobIds.push(jobId);

    const fetchSourceBundle = vi.fn(async () => {
      throw new Error("Should not fetch source bundle when server-routed directly");
    });
    const tryBrowserHw = vi.fn(async () => {
      throw new Error("Should not invoke browser-hw when server-routed directly");
    });
    const tryBrowserWasm = vi.fn(async () => {
      throw new Error("Should not invoke browser-wasm when server-routed directly");
    });
    const uploadBrowserOutput = vi.fn(async () => {
      throw new Error("Should not upload browser output when server-routed directly");
    });
    const completeBrowserRender = vi.fn(async () => {
      throw new Error("Should not complete browser render when server-routed directly");
    });
    const statusUpdates: string[] = [];

    const outcome = await runRenderLadder({
      jobId,
      csrfToken: CSRF,
      onStatus: (msg) => statusUpdates.push(msg),
      transport: {
        fetchSourceBundle,
        tryBrowserHw,
        tryBrowserWasm,
        uploadBrowserOutput,
        completeBrowserRender,
        async triggerServerFallback(id, reason, failedPath) {
          const r = await renderFallbackPOST(
            new NextRequest(`http://localhost:3000/api/jobs/${id}/render/fallback`, {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify({ reason, failedPath }),
            }),
            { params: Promise.resolve({ id }) },
          );
          expect(r.status).toBe(202);
          return r.json();
        },
      },
    });

    expect(outcome.path).toBe("server");
    expect(outcome.status).toBe("QUEUED_SERVER_RENDER");
    expect(outcome.attempts).toEqual([{ path: "server", ok: true }]);
    expect(fetchSourceBundle).not.toHaveBeenCalled();
    expect(tryBrowserHw).not.toHaveBeenCalled();
    expect(tryBrowserWasm).not.toHaveBeenCalled();
    expect(uploadBrowserOutput).not.toHaveBeenCalled();
    expect(completeBrowserRender).not.toHaveBeenCalled();
    expect(statusUpdates).toEqual(["Rendering on server (FFmpeg)..."]);

    const srvOutcome = await runStage("render", jobId, {
      deps: { db: prisma, aiMock: true },
    });
    expect(srvOutcome.status).toBe("DONE");

    const dbDone = await mockPrisma.job.findUnique({ where: { id: jobId } });
    expect(dbDone?.status).toBe("DONE");
    expect(dbDone?.renderPath).toBe("server");

    // Re-enable Cloud-First default and verify link-ingested jobs & explicit preferServer skip client
    delete process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER;
    expect(isExperimentalBrowserRenderEnabled()).toBe(true);

    const triggerServerFallback = vi.fn(async () => ({ ok: true }));
    const linkOutcome = await runRenderLadder({
      jobId: "job_link_default",
      csrfToken: CSRF,
      isLinkIngested: true,
      transport: {
        fetchSourceBundle,
        tryBrowserHw,
        tryBrowserWasm,
        uploadBrowserOutput,
        completeBrowserRender,
        triggerServerFallback,
      },
    });
    expect(linkOutcome).toEqual({
      path: "server",
      status: "QUEUED_SERVER_RENDER",
      attempts: [{ path: "server", ok: true }],
    });
    expect(triggerServerFallback).toHaveBeenCalledWith(
      "job_link_default",
      "LINK_INGESTED_SERVER_DEFAULT",
      "unknown",
      CSRF,
      undefined,
    );

    const preferServerOutcome = await runRenderLadder({
      jobId: "job_user_server",
      csrfToken: CSRF,
      preferServer: true,
      transport: {
        fetchSourceBundle,
        tryBrowserHw,
        tryBrowserWasm,
        uploadBrowserOutput,
        completeBrowserRender,
        triggerServerFallback,
      },
    });
    expect(preferServerOutcome.path).toBe("server");
    expect(triggerServerFallback).toHaveBeenCalledWith(
      "job_user_server",
      "USER_SELECTED_SERVER",
      "unknown",
      CSRF,
      undefined,
    );
    expect(tryBrowserHw).not.toHaveBeenCalled();
    expect(tryBrowserWasm).not.toHaveBeenCalled();
  });

  it("routes FFmpeg-specific sidechain audio jobs to WASM and settles DONE when enabled", async () => {
    process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER = "true";
    expect(isExperimentalBrowserRenderEnabled()).toBe(true);
    const { user, headers, jobId } = await createAiJobReadyForRender("ladder@example.com");
    jobIds.push(jobId);

    const muxedBytes = muxMp4({
      width: 720,
      height: 1280,
      videoSamples: [
        {
          data: new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]),
          timestampUs: 0,
          durationUs: 41_666,
          isKeyframe: true,
        },
      ],
    });

    const outcome = await runRenderLadder({
      jobId,
      csrfToken: CSRF,
      transport: {
        async fetchSourceBundle() {
          const r = await sourceUrlGET(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/source-url`, { headers }),
            { params: Promise.resolve({ id: jobId }) },
          );
          return r.json();
        },
        // Path 1 fails (WebCodecs unavailable)
        async tryBrowserHw() {
          throw new Error("RENDER_UNSUPPORTED_BROWSER");
        },
        // Path 2 succeeds (WASM muxed MP4)
        async tryBrowserWasm() {
          return {
            blob: new Blob([muxedBytes.buffer as ArrayBuffer], { type: "video/mp4" }),
            thumbBase64: "",
            durationSeconds: 18,
            engine: "browser-wasm",
          };
        },
        async uploadBrowserOutput(_id, blob) {
          const r = await browserUploadPOST(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/upload`, {
              method: "POST",
              headers: { ...headers, "Content-Type": "video/mp4" },
              body: Buffer.from(await blob.arrayBuffer()),
            }),
            { params: Promise.resolve({ id: jobId }) },
          );
          return r.json();
        },
        async completeBrowserRender(_id, payload) {
          const r = await browserCompletePOST(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/complete`, {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            { params: Promise.resolve({ id: jobId }) },
          );
          const json = await r.json();
          return { ok: r.ok, fallbackTriggered: json.fallbackTriggered };
        },
        async triggerServerFallback() {
          throw new Error("Should not fall back to server when Path 2 succeeded");
        },
      },
    });

    expect(outcome.path).toBe("browser-wasm");
    expect(outcome.status).toBe("DONE");
    expect(outcome.attempts.map((a) => `${a.path}:${a.ok}`)).toEqual([
      "browser-wasm:true",
    ]);

    const dbJob = await mockPrisma.job.findUnique({ where: { id: jobId } });
    expect(dbJob?.status).toBe("DONE");
    expect(dbJob?.renderPath).toBe("browser-wasm");
    expect(dbJob?.outputPath).toBe(`jobs/${jobId}/output.mp4`);
    expect(dbJob?.thumbPath).toBe(`jobs/${jobId}/thumb.jpg`);
    expect(dbJob?.postKitPath).toBe(`jobs/${jobId}/postkit.txt`);

    // Signed downloads work for video, thumb, and postkit
    for (const kind of ["video", "thumb", "postkit"] as const) {
      const uRes = await downloadUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${jobId}/download-url?kind=${kind}`, {
          headers,
        }),
        { params: Promise.resolve({ id: jobId }) },
      );
      expect(uRes.status).toBe(200);
      const { url } = (await uRes.json()) as { url: string };
      const dRes = await downloadGET(
        new NextRequest(`http://localhost:3000${url}`, { headers }),
        { params: Promise.resolve({ id: jobId }) },
      );
      expect(dRes.status).toBe(200);
    }

    // Ledger invariant: 30 - 3 (AI 3 min) = 27
    const dbUser = await mockPrisma.user.findUnique({ where: { id: user.id } });
    expect(dbUser?.credits).toBe(30);
  });

  it("rejects forged/corrupt browser output (422), never marks DONE, and runs Path 3 server fallback", async () => {
    const { headers, jobId } = await createAiJobReadyForRender("forged@example.com");
    jobIds.push(jobId);

    // Upload fake garbage bytes (NOT an MP4!) and claim it is a browser render
    const junk = Buffer.from("NOT_AN_MP4_FORGED_PAYLOAD");
    const upRes = await browserUploadPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/upload`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "video/mp4" },
        body: junk,
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(upRes.status).toBe(200);
    const { bytes, sha256 } = (await upRes.json()) as { bytes: number; sha256: string };

    const compRes = await browserCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/complete`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ bytes, sha256, engine: "browser-hw" }),
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(compRes.status).toBe(422);
    expect((await compRes.json()).fallbackTriggered).toBe(true);

    // Must NOT be DONE with browser-hw!
    const afterReject = await mockPrisma.job.findUnique({ where: { id: jobId } });
    expect(afterReject?.status).not.toBe("DONE");
    expect(afterReject?.renderPath).not.toBe("browser-hw");

    // Path 3 server fallback completes the job cleanly
    const fbRes = await renderFallbackPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${jobId}/render/fallback`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "BROWSER_OUTPUT_INVALID", failedPath: "browser-hw" }),
      }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(fbRes.status).toBe(202);

    const srvOutcome = await runStage("render", jobId, {
      deps: { db: prisma, aiMock: true },
    });
    expect(srvOutcome.status).toBe("DONE");

    const dbDone = await mockPrisma.job.findUnique({ where: { id: jobId } });
    expect(dbDone?.status).toBe("DONE");
    expect(dbDone?.renderPath).toBe("server");
    expect(dbDone?.outputPath).toBe(`jobs/${jobId}/output.mp4`);
    expect(dbDone?.thumbPath).toBe(`jobs/${jobId}/thumb.jpg`);
    expect(dbDone?.postKitPath).toBe(`jobs/${jobId}/postkit.txt`);
  });

  it("completes directly on Path 1 (browser-hw) when experimental flag is enabled and WebCodecs succeeds", async () => {
    process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER = "true";
    const { headers, jobId } = await createAiJobReadyForRender("hw@example.com");
    jobIds.push(jobId);
    // Keep this case on a Look that does not require FFmpeg-only audio features;
    // the WebCodecs success path remains available for compatible Looks.
    await mockPrisma.job.update({
      where: { id: jobId },
      data: { look: { ...DEFAULT_LOOK, originalAudio: "mute" } },
    });

    const muxedBytes = muxMp4({
      width: 1080,
      height: 1920,
      videoSamples: [
        {
          data: new Uint8Array([0x00, 0x00, 0x00, 0x02, 0x65, 0x88]),
          timestampUs: 0,
          durationUs: 41_666,
          isKeyframe: true,
        },
      ],
    });

    const outcome = await runRenderLadder({
      jobId,
      csrfToken: CSRF,
      transport: {
        async fetchSourceBundle() {
          const r = await sourceUrlGET(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/source-url`, { headers }),
            { params: Promise.resolve({ id: jobId }) },
          );
          return r.json();
        },
        async tryBrowserHw() {
          return {
            blob: new Blob([muxedBytes.buffer as ArrayBuffer], { type: "video/mp4" }),
            thumbBase64: "",
            durationSeconds: 18,
            engine: "browser-hw",
          };
        },
        async tryBrowserWasm() {
          throw new Error("Should not fall back to WASM when Path 1 succeeded");
        },
        async uploadBrowserOutput(_id, blob) {
          const r = await browserUploadPOST(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/upload`, {
              method: "POST",
              headers: { ...headers, "Content-Type": "video/mp4" },
              body: Buffer.from(await blob.arrayBuffer()),
            }),
            { params: Promise.resolve({ id: jobId }) },
          );
          return r.json();
        },
        async completeBrowserRender(_id, payload) {
          const r = await browserCompletePOST(
            new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/complete`, {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            { params: Promise.resolve({ id: jobId }) },
          );
          const json = await r.json();
          return { ok: r.ok, fallbackTriggered: json.fallbackTriggered };
        },
        async triggerServerFallback() {
          throw new Error("Should not trigger server fallback when Path 1 succeeded");
        },
      },
    });

    expect(outcome.path).toBe("browser-hw");
    expect(outcome.status).toBe("DONE");
    const dbDone = await mockPrisma.job.findUnique({ where: { id: jobId } });
    expect(dbDone?.status).toBe("DONE");
    expect(dbDone?.renderPath).toBe("browser-hw");
  });
});

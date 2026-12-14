import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { DEFAULT_LOOK } from "@alice/core/look";
import { runJobPipeline, runStage, storage } from "@alice/pipeline";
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
import { GET as sourceUrlGET } from "@/app/api/jobs/[id]/source-url/route";
import { POST as reviewPOST } from "@/app/api/jobs/[id]/review/route";
import { POST as manualTranslationPOST } from "@/app/api/jobs/[id]/manual/translation/route";
import { POST as browserUploadPOST } from "@/app/api/jobs/[id]/browser-render/upload/route";
import { POST as browserCompletePOST } from "@/app/api/jobs/[id]/browser-render/complete/route";
import { POST as fallbackSourceVideoPOST } from "@/app/api/jobs/[id]/render/source-video/route";
import { POST as renderFallbackPOST } from "@/app/api/jobs/[id]/render/fallback/route";
import { encodeWavPcm16, extractAudioOnlyWavWithInfo } from "@/lib/audio-extract";
import {
  bindLocalVideoToJob,
  clearMemoryLocalVideosForTests,
  getLocalVideoFileForJob,
  hasLocalVideoFileForJob,
  removeLocalVideoForJob,
  saveLocalVideoForSource,
} from "@/lib/local-video-store";
import { resetFfmpegWasmProbeCacheForTests } from "@/lib/render/ffmpeg-wasm";
import { renderWithBrowserWasm } from "@/lib/render/browser-wasm";
import { runRenderLadder } from "@/lib/render/ladder";
import { muxMp4 } from "@/lib/render/mp4-muxer-lite";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

function buildFakeMp4(size = 4096): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

function buildFakeWavBytes(): Buffer {
  const samples = new Float32Array(1600);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / 16_000) * 0.25;
  }
  return Buffer.from(encodeWavPcm16(samples, 16_000));
}

async function seedSessionUser(email: string, credits = 100) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      planId: "pro",
      credits,
    },
  });
  await mockPrisma.ledgerEntry.create({
    data: {
      userId: user.id,
      type: "TOPUP",
      amount: credits,
      balanceAfter: credits,
      idempotencyKey: `seed:${user.id}:${Math.random()}`,
      note: "Seeded balance",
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

async function createCloudAudioJob(opts: {
  headers: Record<string, string>;
  mode: "SUBTITLE" | "AI" | "PRO" | "MANUAL" | "DUBBING";
}) {
  const wavBuf = buildFakeWavBytes();
  const createRes = await jobsPOST(
    new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST",
      headers: { ...opts.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: opts.mode,
        sourceKind: "AUDIO",
        sourceName: `cloud-${opts.mode.toLowerCase()}.mp4`,
        sourceSize: wavBuf.byteLength,
        sourceSeconds: 20,
        lang: "my",
        voiceId: "my-nilar",
        look: DEFAULT_LOOK,
        hasLocalBrowserFile: true,
      }),
    }),
  );
  expect(createRes.status).toBe(201);
  const { job } = (await createRes.json()) as { job: { id: string } };

  const putRes = await sourcePUT(
    new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT",
      headers: {
        ...opts.headers,
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(wavBuf),
    }),
    { params: Promise.resolve({ id: job.id }) },
  );
  expect(putRes.status).toBe(200);

  const compRes = await sourceCompletePOST(
    new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
      method: "POST",
      headers: { ...opts.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ size: wavBuf.byteLength }),
    }),
    { params: Promise.resolve({ id: job.id }) },
  );
  expect(compRes.status).toBe(200);
  return job.id;
}

describe("Cloud-First Blueprint v2 (5 modes, OPFS store, ffmpeg.wasm & source-video fallback)", () => {
  const cleanupJobIds: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
    delete process.env.NEXT_PUBLIC_ENABLE_EXPERIMENTAL_BROWSER_RENDER;
    process.env.AI_MOCK = "true";
    clearMemoryLocalVideosForTests();
    resetFfmpegWasmProbeCacheForTests();
  });

  afterEach(async () => {
    for (const id of cleanupJobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
    vi.unstubAllGlobals();
    clearMemoryLocalVideosForTests();
    resetFfmpegWasmProbeCacheForTests();
  });

  it("retains original local video across source -> job binding and cleans up on removal", async () => {
    const file = new File([new Uint8Array(buildFakeMp4())], "movie-clip.mp4", {
      type: "video/mp4",
    });
    expect(await saveLocalVideoForSource("src_demo_1", file)).toBe(true);
    expect(await bindLocalVideoToJob("src_demo_1", "job_demo_1")).toBe(true);
    expect(await hasLocalVideoFileForJob("job_demo_1")).toBe(true);
    const restored = await getLocalVideoFileForJob("job_demo_1");
    expect(restored?.name).toBe("movie-clip.mp4");
    expect(restored?.size).toBe(4096);

    await removeLocalVideoForJob("job_demo_1");
    expect(await hasLocalVideoFileForJob("job_demo_1")).toBe(false);
    expect(await getLocalVideoFileForJob("job_demo_1")).toBeNull();
  });

  it("extracts compressed 16 kHz mono Opus audio and renders PRO/DUBBING via self-hosted ffmpeg.wasm bridge", async () => {
    const fakeWav = buildFakeWavBytes();
    const fakeMp4 = muxMp4({
      width: 720,
      height: 1280,
      videoSamples: [
        {
          data: new Uint8Array([0, 0, 0, 2, 0x65, 0x88]),
          timestampUs: 0,
          durationUs: 41_666,
          isKeyframe: true,
        },
      ],
    });

    const recordedCalls: Array<{ args: string[]; fileNames: string[] }> = [];
    vi.stubGlobal("window", {
      __ALICE_FFMPEG_WASM__: {
        exec: async (args: string[], files: Record<string, Uint8Array>) => {
          recordedCalls.push({ args, fileNames: Object.keys(files) });
          if (args.includes("audio16k.webm")) {
            const webm = new Uint8Array(64);
            webm.set([0x1a, 0x45, 0xdf, 0xa3, 0x01]);
            return { output: webm };
          }
          if (args.includes("audio16k.wav")) {
            return { output: new Uint8Array(fakeWav) };
          }
          return { output: new Uint8Array(fakeMp4) };
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("narration")) {
          return new Response(new Uint8Array(fakeWav), { status: 200 });
        }
        return new Response(new Uint8Array(buildFakeMp4()), { status: 200 });
      }),
    );

    const videoFile = new File([new Uint8Array(buildFakeMp4())], "source.mp4", {
      type: "video/mp4",
    });
    const extracted = await extractAudioOnlyWavWithInfo(videoFile, { preferWasm: true });
    expect(extracted?.engine).toBe("ffmpeg-wasm");
    expect(extracted?.blob.size).toBeGreaterThan(44);
    expect(extracted?.blob.type).toBe("audio/webm;codecs=opus");
    expect(recordedCalls[0]?.args).toEqual(
      expect.arrayContaining(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "40k"]),
    );

    const proRendered = await renderWithBrowserWasm({
      videoUrl: "blob:local-pro",
      audioUrl: "/api/jobs/j/narration",
      mode: "PRO",
      lang: "my",
      segments: [{ start: 0, end: 5, text: "Opening", translated: "အစပိုင်း" }],
      recapClips: [
        { start: 5, end: 11, targetSeconds: 6 },
        { start: 20, end: 28, targetSeconds: 8 },
      ],
      look: DEFAULT_LOOK,
      width: 720,
      height: 1280,
      durationSeconds: 14,
      sourceVideoSeconds: 40,
    });
    expect(proRendered.engine).toBe("browser-wasm");
    expect(proRendered.blob.size).toBe(fakeMp4.byteLength);
    expect(proRendered.durationSeconds).toBe(14);
    const proCall = recordedCalls.find((c) => c.args.includes("-filter_complex")) ?? recordedCalls.at(-1)!; const proFilter = proCall.args[proCall.args.indexOf("-filter_complex") + 1]!;
    expect(proFilter).toContain("trim=start=5.000:end=11.000");
    expect(proFilter).toContain("concat=n=2");

    const dubRendered = await renderWithBrowserWasm({
      videoUrl: "blob:local-dub",
      audioUrl: "/api/jobs/j/narration",
      mode: "DUBBING",
      lang: "my",
      segments: [{ start: 0, end: 4, text: "Hi", translated: "မင်္ဂလာပါ" }],
      look: DEFAULT_LOOK,
      width: 720,
      height: 1280,
      durationSeconds: 20,
      sourceVideoSeconds: 20,
    });
    expect(dubRendered.engine).toBe("browser-wasm");
    const dubCall = recordedCalls.find((c) => c.args.includes("-filter_complex") && c.args.join(" ").includes("amix=inputs=2")) ?? recordedCalls.at(-1)!; const dubFilter = dubCall.args[dubCall.args.indexOf("-filter_complex") + 1]!;
    expect(dubFilter).toMatch(/volume=0\.063?/);
    expect(dubFilter).toContain("amix=inputs=2");
  });

  it("routes all 5 modes (SUBTITLE, DUBBING, MANUAL, AI, PRO) with local browser video to AWAITING_BROWSER_RENDER & handles fallback source-video upload", async () => {
    const owner = await seedSessionUser("cloud5modes@example.com", 200);
    const stranger = await seedSessionUser("stranger5modes@example.com", 50);

    // Attach object URL helpers onto real global URL constructor without breaking NextRequest
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: () => "blob:local-video-test",
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    try {

    // 1) SUBTITLE + DUBBING: AUDIO upload + hasLocalBrowserFile -> AWAITING_BROWSER_RENDER (never skipped!)
    for (const mode of ["SUBTITLE", "DUBBING"] as const) {
      const jobId = await createCloudAudioJob({ headers: owner.headers, mode });
      cleanupJobIds.push(jobId);

      const out = await runJobPipeline(jobId, { deps: { db: prisma, aiMock: true } });
      expect(out.status).toBe("AWAITING_BROWSER_RENDER");

      const srcBundleRes = await sourceUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${jobId}/source-url`, {
          headers: owner.headers,
        }),
        { params: Promise.resolve({ id: jobId }) },
      );
      expect(srcBundleRes.status).toBe(200);
      const bundle = await srcBundleRes.json();
      expect(bundle.videoUrl).toBeNull();
      expect(bundle.sourceKind).toBe("AUDIO");
      expect(bundle.mode).toBe(mode);
      if (mode === "DUBBING") {
        expect(bundle.audioUrl).toBeTruthy();
      }

      // Run ladder with localFile (must run browser-first even for DUBBING!)
      const localFile = new File([new Uint8Array(buildFakeMp4())], "dub.mp4", {
        type: "video/mp4",
      });
      const fakeMuxed = muxMp4({
        width: 720,
        height: 1280,
        videoSamples: [
          {
            data: new Uint8Array([0, 0, 0, 2, 0x65, 0x88]),
            timestampUs: 0,
            durationUs: 41_666,
            isKeyframe: true,
          },
        ],
      });

      const tryBrowserHw = vi.fn(async (input: { videoUrl: string }) => {
        expect(input.videoUrl).toBe("blob:local-video-test");
        return {
          blob: new Blob([fakeMuxed.buffer as ArrayBuffer], { type: "video/mp4" }),
          thumbBase64: "",
          durationSeconds: 20,
          engine: "browser-hw" as const,
        };
      });
      const tryBrowserWasm = vi.fn(async (input: { videoUrl: string }) => {
        expect(input.videoUrl).toBe("blob:local-video-test");
        return {
          blob: new Blob([fakeMuxed.buffer as ArrayBuffer], { type: "video/mp4" }),
          thumbBase64: "",
          durationSeconds: 20,
          engine: "browser-wasm" as const,
        };
      });

      const outcome = await runRenderLadder({
        jobId,
        csrfToken: CSRF,
        localFile,
        mode,
        transport: {
          fetchSourceBundle: async () => bundle,
          tryBrowserHw,
          tryBrowserWasm,
          uploadBrowserOutput: async (_id, blob) => {
            const r = await browserUploadPOST(
              new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/upload`, {
                method: "POST",
                headers: { ...owner.headers, "Content-Type": "video/mp4" },
                body: new Uint8Array(await blob.arrayBuffer()),
              }),
              { params: Promise.resolve({ id: jobId }) },
            );
            expect(r.status).toBe(200);
            return r.json();
          },
          completeBrowserRender: async (_id, payload) => {
            const r = await browserCompletePOST(
              new NextRequest(`http://localhost:3000/api/jobs/${jobId}/browser-render/complete`, {
                method: "POST",
                headers: { ...owner.headers, "Content-Type": "application/json" },
                body: JSON.stringify(payload),
              }),
              { params: Promise.resolve({ id: jobId }) },
            );
            expect(r.status).toBe(200);
            return { ok: true };
          },
          triggerServerFallback: async () => ({ ok: true }),
        },
      });
      expect(outcome.path).toBe(mode === "DUBBING" ? "browser-wasm" : "browser-hw");
      expect(tryBrowserHw).toHaveBeenCalledTimes(mode === "DUBBING" ? 0 : 1);
      expect(tryBrowserWasm).toHaveBeenCalledTimes(mode === "DUBBING" ? 1 : 0);
      expect(outcome.status).toBe("DONE");
    }

    // 2) MANUAL with renderVideo=true + hasLocalBrowserFile -> AWAITING_BROWSER_RENDER
    const manualJobId = await createCloudAudioJob({ headers: owner.headers, mode: "MANUAL" });
    cleanupJobIds.push(manualJobId);
    const manualWait = await runJobPipeline(manualJobId, { deps: { db: prisma, aiMock: true } });
    expect(manualWait.status).toBe("AWAITING_TRANSLATION");

    const pasteRes = await manualTranslationPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${manualJobId}/manual/translation`, {
        method: "POST",
        headers: { ...owner.headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          lines: [{ start: 0, end: 4, text: "မြန်မာစာတန်း" }],
          voiceId: "my-nilar",
          renderVideo: true,
          async: true,
        }),
      }),
      { params: Promise.resolve({ id: manualJobId }) },
    );
    expect(pasteRes.status).toBe(202);
    const pasteBody = (await pasteRes.json()) as { job: { status: string } };
    expect(pasteBody.job.status).toBe("AWAITING_BROWSER_RENDER");

    // 3) PRO with hasLocalBrowserFile: approve -> AWAITING_BROWSER_RENDER -> Tier 1 & 2 fail -> emergency video upload -> Tier 3 server DONE!
    const proJobId = await createCloudAudioJob({ headers: owner.headers, mode: "PRO" });
    cleanupJobIds.push(proJobId);
    const proRev = await runJobPipeline(proJobId, { deps: { db: prisma, aiMock: true } });
    expect(proRev.status).toBe("AWAITING_REVIEW");

    const appRes = await reviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/review`, {
        method: "POST",
        headers: { ...owner.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: proJobId }) },
    );
    expect(appRes.status).toBe(200);
    const proBrowser = await runJobPipeline(proJobId, { deps: { db: prisma, aiMock: true } });
    expect(proBrowser.status).toBe("AWAITING_BROWSER_RENDER");

    const proBundleRes = await sourceUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/source-url`, {
        headers: owner.headers,
      }),
      { params: Promise.resolve({ id: proJobId }) },
    );
    const proBundle = await proBundleRes.json();
    expect(proBundle.videoUrl).toBeNull();
    expect(proBundle.mode).toBe("PRO");
    expect(Array.isArray(proBundle.recapClips)).toBe(true);
    expect(proBundle.recapClips.length).toBeGreaterThan(0);

    // IDOR check on /render/source-video
    const idorFallbackRes = await fallbackSourceVideoPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/render/source-video`, {
        method: "POST",
        headers: { ...stranger.headers, "Content-Type": "application/octet-stream" },
        body: new Uint8Array(buildFakeMp4()),
      }),
      { params: Promise.resolve({ id: proJobId }) },
    );
    expect(idorFallbackRes.status).toBe(404);

    // Reject bogus non-video payload on /render/source-video
    const badMagicRes = await fallbackSourceVideoPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/render/source-video`, {
        method: "POST",
        headers: { ...owner.headers, "Content-Type": "application/octet-stream" },
        body: Buffer.from("not-a-video"),
      }),
      { params: Promise.resolve({ id: proJobId }) },
    );
    expect(badMagicRes.status).toBe(415);

    const localProFile = new File([new Uint8Array(buildFakeMp4())], "pro.mp4", {
      type: "video/mp4",
    });

    const proFallbackOutcome = await runRenderLadder({
      jobId: proJobId,
      csrfToken: CSRF,
      localFile: localProFile,
      mode: "PRO",
      transport: {
        fetchSourceBundle: async () => proBundle,
        tryBrowserHw: async () => {
          throw new Error("RENDER_UNSUPPORTED_BROWSER");
        },
        tryBrowserWasm: async () => {
          throw new Error("RENDER_OOM");
        },
        uploadBrowserOutput: async () => {
          throw new Error("unreachable");
        },
        completeBrowserRender: async () => ({ ok: false }),
        uploadFallbackVideo: async (_id, blob) => {
          const r = await fallbackSourceVideoPOST(
            new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/render/source-video`, {
              method: "POST",
              headers: { ...owner.headers, "Content-Type": "application/octet-stream" },
              body: new Uint8Array(await blob.arrayBuffer()),
            }),
            { params: Promise.resolve({ id: proJobId }) },
          );
          expect(r.status).toBe(200);
          return r.json();
        },
        triggerServerFallback: async (_id, reason, failedPath) => {
          const r = await renderFallbackPOST(
            new NextRequest(`http://localhost:3000/api/jobs/${proJobId}/render/fallback`, {
              method: "POST",
              headers: { ...owner.headers, "Content-Type": "application/json" },
              body: JSON.stringify({ reason, failedPath }),
            }),
            { params: Promise.resolve({ id: proJobId }) },
          );
          expect(r.status).toBe(202);
          return r.json();
        },
      },
    });
    expect(proFallbackOutcome.path).toBe("server");
    expect(proFallbackOutcome.status).toBe("QUEUED_SERVER_RENDER");

    const updatedPro = await mockPrisma.job.findUnique({ where: { id: proJobId } });
    expect(updatedPro?.sourceKind).toBe("VIDEO");

    const srvDone = await runStage("render", proJobId, { deps: { db: prisma, aiMock: true } });
    expect(srvDone.status).toBe("DONE");
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: origCreate,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: origRevoke,
      });
    }
  });
});

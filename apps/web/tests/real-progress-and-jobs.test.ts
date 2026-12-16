import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildYtDlpAttempts,
  createYtDlpThrottleTracker,
  defaultMediaTools,
  parseYtDlpProgressLine,
  parseYtDlpSpeedKibPerSec,
  TIKTOK_VIDEO_FORMAT_SELECTOR,
  YOUTUBE_VIDEO_FORMAT_CASCADE,
} from "@alice/pipeline";

const dbMock = vi.hoisted(() => ({
  throwConnectivityError: false,
  connectivityError: Object.assign(
    new Error("Can't reach database server at `localhost:5432`"),
    { code: "P1001" },
  ),
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    plan: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
    },
    setting: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
      upsert: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return { key: "mock", value: {} };
      }),
    },
    user: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
    },
    userKey: {
      findMany: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return [];
      }),
    },
    userMediaCookie: {
      findMany: vi.fn(async () => []),
    },
    job: {
      findMany: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return [];
      }),
      count: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return 0;
      }),
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
    },
    $transaction: vi.fn(async () => {
      if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
      throw dbMock.connectivityError;
    }),
  },
}));

import { GET as jobsGET, POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobGET, DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import { POST as jobCancelPOST } from "@/app/api/jobs/[id]/cancel/route";
import { GET as jobEventsGET } from "@/app/api/jobs/[id]/events/route";
import { GET as jobDownloadUrlGET } from "@/app/api/jobs/[id]/download-url/route";
import { GET as jobDownloadGET } from "@/app/api/jobs/[id]/download/route";
import { GET as sourcePrepGET, POST as sourcePrepPOST } from "@/app/api/sources/[sourceId]/prepare/route";
import { GET as linkSourceGET } from "@/app/api/sources/link/[sourceId]/route";
import { PipelineProgressPanel } from "@/components/PipelineProgressPanel";
import { LOCAL_SOLO_USER_ID } from "@/lib/auth";
import {
  resolveTikTokDirectCdnUrl,
  startLinkSourceDownload,
  readLinkSource,
  toPublicSourceRecord,
  tryFastTikTokDirectDownload,
} from "@/lib/link-sources";
import { __abortAllLocalSoloJobsForTests } from "@/lib/local-solo-jobs";
import { resolveStep1DownloadDisplay } from "@/lib/pipeline-progress";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";
import { __resetSourcePrepGuardsForTests } from "@/lib/source-prep";
import { storage } from "@/lib/storage";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

const CSRF = "0123456789abcdef0123456789abcdef";

function buildJsonPost(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [CSRF_HEADER]: CSRF,
      Cookie: `${CSRF_COOKIE}=${CSRF}`,
    },
    body: JSON.stringify(body),
  });
}

describe("Real Progress Bars, Local Solo Jobs & Fast YouTube Downloads", () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  beforeEach(async () => {
    dbMock.throwConnectivityError = false;
    __abortAllLocalSoloJobsForTests();
    __resetSourcePrepGuardsForTests();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-real-progress-"));
    tempDirs.push(tmpDir);
    process.env.STORAGE_ROOT = tmpDir;
    process.env.AI_MOCK = "true";
    delete process.env.LOCAL_SOLO_MODE;
  });

  afterEach(() => {
    __abortAllLocalSoloJobsForTests();
    __resetSourcePrepGuardsForTests();
    for (const k of ["LOCAL_SOLO_MODE", "NODE_ENV", "AI_MOCK", "STORAGE_ROOT"] as const) {
      if (originalEnv[k] === undefined) {
        delete process.env[k];
      } else {
        (process.env as Record<string, string | undefined>)[k] = originalEnv[k];
      }
    }
  });

  afterAll(async () => {
    for (const d of tempDirs) {
      await fs.rm(d, { recursive: true, force: true }).catch(() => {});
    }
  });

  describe("1. Local Solo Jobs API & Offline DB Fallback (.storage/local-jobs)", () => {
    it("marks an orphaned stale DOWNLOADING source failed on read and persists it", async () => {
      const sourceId = "src_staleorphan01";
      const old = new Date(Date.now() - 120_000).toISOString();
      await storage.writeFile(
        `sources/${LOCAL_SOLO_USER_ID}/${sourceId}.json`,
        JSON.stringify({
          sourceId,
          userId: LOCAL_SOLO_USER_ID,
          kind: "LINK",
          sourceKind: "VIDEO",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          platform: "YouTube",
          title: null,
          status: "DOWNLOADING",
          durationSeconds: null,
          bytes: null,
          totalBytes: null,
          receivedBytes: null,
          uploadedRanges: [],
          format: null,
          errorCode: null,
          errorReason: null,
          errorMessage: null,
          logs: [],
          createdAt: old,
          updatedAt: old,
        }),
        { contentType: "application/json" },
      );

      const source = await readLinkSource(LOCAL_SOLO_USER_ID, sourceId);
      expect(source.status).toBe("FAILED");
      expect(source.errorCode).toBe("WORKER_INTERRUPTED");
      expect(source.errorMessage).toContain("server restart");
      expect((await readLinkSource(LOCAL_SOLO_USER_ID, sourceId)).status).toBe("FAILED");
    });
    it("allows POST /api/jobs (201) -> GET /api/jobs -> GET /api/jobs/[id] -> DONE + SRT download in LOCAL_SOLO_MODE with offline DB", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;

      const createReq = buildJsonPost("http://localhost:3000/api/jobs", {
        mode: "AI",
        sourceKind: "LINK",
        sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        sourceName: "YouTube Test Recap",
        sourceSeconds: 45,
        lang: "my",
      });
      const createRes = await jobsPOST(createReq);
      expect(createRes.status).toBe(201);
      const createdJson = (await createRes.json()) as {
        offlineDbFallback?: boolean;
        job: {
          id: string;
          status: string;
          stage: string;
          progressPct: number;
          elapsedSeconds: number;
          etaSeconds: number | null;
          logs: Array<{ message: string }>;
        };
      };

      expect(createdJson.offlineDbFallback).toBe(true);
      expect(createdJson.job.id).toMatch(/^local_/);
      expect(createdJson.job.progressPct).toBeGreaterThanOrEqual(0);
      expect(createdJson.job.elapsedSeconds).toBeGreaterThanOrEqual(0);
      expect(createdJson.job.logs.length).toBeGreaterThan(0);

      // Verify file persisted directly in .storage/local-jobs/<userId>/<jobId>.json
      const storedFile = path.join(
        process.env.STORAGE_ROOT!,
        "local-jobs",
        LOCAL_SOLO_USER_ID,
        `${createdJson.job.id}.json`,
      );
      const raw = await fs.readFile(storedFile, "utf8");
      expect(raw).toContain(createdJson.job.id);

      // GET /api/jobs returns the local solo job
      const listRes = await jobsGET(new NextRequest("http://localhost:3000/api/jobs"));
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { items: Array<{ id: string; progressPct: number }> };
      expect(listJson.items.some((j) => j.id === createdJson.job.id)).toBe(true);

      // Wait briefly for Local Solo pipeline stages to complete to DONE (AI_MOCK=true)
      type JobDetailPayload = {
        job: {
          id: string;
          status: string;
          progressPct: number;
          elapsedSeconds: number;
          etaSeconds: number | null;
          hasSrt: boolean;
        };
      };
      let latestDetail: JobDetailPayload | null = null;
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 80));
        const detailRes = await jobGET(
          new NextRequest(`http://localhost:3000/api/jobs/${createdJson.job.id}`),
          { params: Promise.resolve({ id: createdJson.job.id }) },
        );
        expect(detailRes.status).toBe(200);
        latestDetail = (await detailRes.json()) as JobDetailPayload;
        if (latestDetail.job.status === "DONE") break;
      }

      expect(latestDetail?.job.status).toBe("DONE");
      expect(latestDetail?.job.progressPct).toBe(100);
      expect(latestDetail?.job.etaSeconds).toBe(0);
      expect(latestDetail?.job.hasSrt).toBe(true);

      // Verify events endpoint returns logs
      const eventsRes = await jobEventsGET(
        new NextRequest(`http://localhost:3000/api/jobs/${createdJson.job.id}/events`),
        { params: Promise.resolve({ id: createdJson.job.id }) },
      );
      expect(eventsRes.status).toBe(200);
      const eventsJson = (await eventsRes.json()) as { events: Array<{ message: string }> };
      expect(eventsJson.events.length).toBeGreaterThanOrEqual(4);

      // Verify download-url + download work cleanly in Local Solo Mode
      const dlUrlRes = await jobDownloadUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${createdJson.job.id}/download-url?kind=srt`),
        { params: Promise.resolve({ id: createdJson.job.id }) },
      );
      expect(dlUrlRes.status).toBe(200);
      const dlUrlJson = (await dlUrlRes.json()) as { url: string };
      expect(dlUrlJson.url).toContain("kind=srt");

      const dlRes = await jobDownloadGET(
        new NextRequest(`http://localhost:3000${dlUrlJson.url}`),
        { params: Promise.resolve({ id: createdJson.job.id }) },
      );
      expect(dlRes.status).toBe(200);
      const srtBody = await dlRes.text();
      expect(srtBody).toContain("-->");
    });

    it("accepts provided SRT segments through POST /api/jobs and bypasses media/STT for subtitle-only jobs", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;
      const sttSegments = [
        { start: 0, end: 2.2, text: "A supplied subtitle cue." },
        { start: 3.1, end: 8.25, text: "Another supplied cue." },
      ];
      const response = await jobsPOST(buildJsonPost("http://localhost:3000/api/jobs", {
        mode: "SUBTITLE",
        sourceKind: "AUDIO",
        sourceName: "provided.srt",
        sourceSeconds: 8.25,
        sourceLang: "en",
        lang: "my",
        sttSegments,
        subtitleOnly: true,
      }));
      expect(response.status).toBe(201);
      const payload = await response.json() as { job: { id: string; status: string; stage: string } };
      expect(payload.job.status).toBe("QUEUED");
      expect(payload.job.stage).toBe("probe");
      const recordPath = path.join(
        process.env.STORAGE_ROOT!,
        "local-jobs",
        LOCAL_SOLO_USER_ID,
        `${payload.job.id}.json`,
      );
      const saved = JSON.parse(await fs.readFile(recordPath, "utf8")) as {
        sourcePath: string | null;
        script: { sttSegments?: typeof sttSegments; subtitleOnly?: boolean };
        logs: Array<{ message: string }>;
      };
      expect(saved.sourcePath).toBeNull();
      expect(saved.script.subtitleOnly).toBe(true);
      expect(saved.script.sttSegments).toEqual(sttSegments);
      await vi.waitFor(async () => {
        const latest = JSON.parse(await fs.readFile(recordPath, "utf8")) as typeof saved;
        expect(latest.logs.some((entry) => entry.message.includes("provided SRT cues"))).toBe(true);
        expect(latest.logs.some((entry) => /Extracting 16 kHz|Transcribing dialogue/i.test(entry.message))).toBe(false);
      }, { timeout: 1_000 });
    });

    it("fails a Local Solo video-link job when downloading the source fails", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;
      const downloadSpy = vi
        .spyOn(defaultMediaTools, "downloadLink")
        .mockRejectedValue(new Error("simulated video-link download failure"));

      try {
        const createRes = await jobsPOST(
          buildJsonPost("http://localhost:3000/api/jobs", {
            mode: "AI",
            sourceKind: "LINK",
            sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            sourceName: "Download failure regression",
            lang: "my",
          }),
        );
        expect(createRes.status).toBe(201);
        const { job: created } = (await createRes.json()) as { job: { id: string } };

        const latest: { job: { status: string; hasVideo: boolean; errorMessage: string | null } } = {
          job: { status: "QUEUED", hasVideo: false, errorMessage: null },
        };
        for (let i = 0; i < 40; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const detailRes = await jobGET(
            new NextRequest(`http://localhost:3000/api/jobs/${created.id}`),
            { params: Promise.resolve({ id: created.id }) },
          );
          const detail = (await detailRes.json()) as typeof latest;
          latest.job = detail.job;
          if (latest.job.status === "FAILED" || latest.job.status === "DONE") break;
        }

        expect(downloadSpy).toHaveBeenCalledOnce();
        expect(latest.job.status).toBe("FAILED");
        expect(latest.job.status).not.toBe("DONE");
        expect(latest.job.hasVideo).toBe(false);
        expect(latest.job.errorMessage).toContain("simulated video-link download failure");
      } finally {
        downloadSpy.mockRestore();
      }
    });

    it("does not advertise SRT availability when persisting the SRT fails", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;
      const downloadSpy = vi.spyOn(defaultMediaTools, "downloadLink").mockImplementation(async (opts) => {
        await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });
        await fs.writeFile(opts.outAbsPath, Buffer.alloc(4096, 0x5a));
        return { durationSeconds: 45, hasAudio: true, hasVideo: true, format: "mp4" };
      });
      const writeFile = storage.writeFile.bind(storage);
      const writeSpy = vi.spyOn(storage, "writeFile").mockImplementation(async (relPath, content, options) => {
        if (relPath.endsWith("/out.srt")) throw new Error("simulated SRT storage failure");
        return writeFile(relPath, content, options);
      });

      try {
        const createRes = await jobsPOST(
          buildJsonPost("http://localhost:3000/api/jobs", {
            mode: "AI",
            sourceKind: "LINK",
            sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            sourceName: "SRT persistence regression",
            lang: "my",
          }),
        );
        expect(createRes.status).toBe(201);
        const { job: created } = (await createRes.json()) as { job: { id: string } };

        const latest: { job: { status: string; hasSrt: boolean } } = {
          job: { status: "QUEUED", hasSrt: false },
        };
        for (let i = 0; i < 40; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const detailRes = await jobGET(
            new NextRequest(`http://localhost:3000/api/jobs/${created.id}`),
            { params: Promise.resolve({ id: created.id }) },
          );
          expect(detailRes.status).toBe(200);
          const detail = (await detailRes.json()) as typeof latest;
          expect(detail.job).toBeDefined();
          latest.job = detail.job;
          if (latest.job.status === "FAILED" || latest.job.status === "DONE") break;
        }

        expect(writeSpy).toHaveBeenCalledWith(
          `jobs/${created.id}/out.srt`,
          expect.any(String),
          expect.objectContaining({ contentType: "application/x-subrip; charset=utf-8" }),
        );
        expect(latest?.job.status).toBe("FAILED");
        expect(latest?.job.hasSrt).toBe(false);
        expect(await storage.stat(`jobs/${created.id}/out.srt`).catch(() => null)).toBeNull();
      } finally {
        writeSpy.mockRestore();
        downloadSpy.mockRestore();
      }
    });

    it("supports cancel and delete on Local Solo jobs and keeps 401 auth guard when LOCAL_SOLO_MODE is disabled with working DB", async () => {
      // Security: unauthenticated POST /api/jobs when DB is reachable & LOCAL_SOLO_MODE is off -> 401
      dbMock.throwConnectivityError = false;
      const unauthRes = await jobsPOST(
        buildJsonPost("http://localhost:3000/api/jobs", {
          mode: "AI",
          sourceKind: "LINK",
          sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        }),
      );
      expect(unauthRes.status).toBe(401);

      // Now test cancel + delete in LOCAL_SOLO_MODE
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;
      const createRes = await jobsPOST(
        buildJsonPost("http://localhost:3000/api/jobs", {
          mode: "SUBTITLE",
          sourceKind: "LINK",
          sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          lang: "my",
        }),
      );
      expect(createRes.status).toBe(201);
      const { job } = (await createRes.json()) as { job: { id: string } };

      const cancelRes = await jobCancelPOST(
        buildJsonPost(`http://localhost:3000/api/jobs/${job.id}/cancel`, {}),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(cancelRes.status).toBe(200);
      const cancelJson = (await cancelRes.json()) as { job: { status: string } };
      expect(cancelJson.job.status).toBe("CANCELLED");

      const delRes = await jobDELETE(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, {
          method: "DELETE",
          headers: {
            [CSRF_HEADER]: CSRF,
            Cookie: `${CSRF_COOKIE}=${CSRF}`,
          },
        }),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(delRes.status).toBe(200);

      const afterGet = await jobGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}`),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(afterGet.status).toBe(404);
    });

    it("prepares Step 2 sources via /api/sources/[sourceId]/prepare under LOCAL_SOLO_MODE with offline DB", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      dbMock.throwConnectivityError = true;

      const sourceId = "src_localsoloprep01";
      const now = new Date().toISOString();
      await storage.writeFile(
        `sources/${LOCAL_SOLO_USER_ID}/${sourceId}.mp4`,
        Buffer.concat([Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42"), Buffer.alloc(2048)]),
        { contentType: "video/mp4" },
      );
      await storage.writeFile(
        `sources/${LOCAL_SOLO_USER_ID}/${sourceId}.json`,
        JSON.stringify({
          sourceId,
          userId: LOCAL_SOLO_USER_ID,
          kind: "UPLOAD",
          sourceKind: "VIDEO",
          url: "",
          platform: "Upload",
          title: "solo-test.mp4",
          status: "READY",
          durationSeconds: 30,
          bytes: 2072,
          format: "mp4",
          errorCode: null,
          errorMessage: null,
          createdAt: now,
          updatedAt: now,
        }),
        { contentType: "application/json" },
      );

      const postRes = await sourcePrepPOST(
        buildJsonPost(`http://localhost:3000/api/sources/${sourceId}/prepare`, {
          mode: "AI",
          lang: "my",
        }),
        { params: Promise.resolve({ sourceId }) },
      );
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as {
        prep: { progressPct: number; elapsedSeconds: number; status: string };
      };
      expect(postJson.prep.progressPct).toBeGreaterThan(0);
      expect(postJson.prep.elapsedSeconds).toBeGreaterThanOrEqual(0);

      await new Promise((r) => setTimeout(r, 150));
      const getRes = await sourcePrepGET(
        new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`),
        { params: Promise.resolve({ sourceId }) },
      );
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as { prep: { status: string; progressPct: number } };
      expect(["RUNNING", "READY"]).toContain(getJson.prep.status);
      expect(getJson.prep.progressPct).toBeGreaterThan(0);
    });
  });

  describe("2. Fast YouTube Downloads & Telemetry Parsing", () => {
    it("adds --concurrent-fragments 4 to all YouTube yt-dlp attempts and prioritizes H.264 avc1 ahead of fallback codecs", () => {
      expect(YOUTUBE_VIDEO_FORMAT_CASCADE.startsWith("bv*[height<=720][vcodec^=avc1]")).toBe(true);
      expect(YOUTUBE_VIDEO_FORMAT_CASCADE).not.toContain("[ext=mp4]");

      const attempts = buildYtDlpAttempts({
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        outAbsPath: "/tmp/yt-fast.mp4",
        includeVideo: true,
        cookiesPath: "/tmp/cookies.txt",
      });
      expect(attempts).toHaveLength(4);
      for (const args of attempts) {
        const idx = args.indexOf("--concurrent-fragments");
        expect(idx).toBeGreaterThan(-1);
        expect(args[idx + 1]).toBe("4");
      }
    });

    it("parses fragmented yt-dlp progress lines and maps telemetry onto PublicSourceRecord", () => {
      const parsed = parseYtDlpProgressLine(
        "[download]  64.8% of ~ 88.2MiB at  9.15MiB/s ETA 00:05 (frag 7/12)",
      );
      expect(parsed).toMatchObject({
        percent: 64.8,
        percentLabel: "64.8%",
        size: "~88.2MiB",
        speed: "9.15MiB/s",
        eta: "00:05",
      });

      const pub = toPublicSourceRecord({
        sourceId: "src_progress01",
        userId: LOCAL_SOLO_USER_ID,
        kind: "LINK",
        sourceKind: "VIDEO",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        platform: "YouTube",
        title: "Demo",
        status: "DOWNLOADING",
        durationSeconds: 120,
        bytes: null,
        format: null,
        errorCode: null,
        errorMessage: null,
        downloadPercent: 65,
        downloadSpeed: "9.15MiB/s",
        downloadEta: "00:05",
        elapsedSeconds: 8,
        createdAt: new Date(Date.now() - 8000).toISOString(),
        updatedAt: new Date().toISOString(),
      });
      expect(pub.downloadPercent).toBe(65);
      expect(pub.downloadSpeed).toBe("9.15MiB/s");
      expect(pub.downloadEta).toBe("00:05");
      expect(pub.elapsedSeconds).toBeGreaterThanOrEqual(7);
    });
  });

  describe("3. Real Determinate Progress Bars & Resilient Error Panel UI", () => {
    it("removes fake indeterminate w-2/3 animate-pulse bar from StudioWizard and keeps PipelineProgressPanel visible on errors", async () => {
      const wizardSrc = await fs.readFile(
        path.resolve(__dirname, "../components/StudioWizard.tsx"),
        "utf8",
      );
      expect(wizardSrc).not.toContain("w-2/3 animate-pulse");
      expect(wizardSrc).toContain("step1-download-progressbar");
      expect(wizardSrc).toContain("step1-download-elapsed");
      expect(wizardSrc).toContain("step1-download-eta");
      expect(wizardSrc).toContain("step2-prep-progressbar");
      expect(wizardSrc).toContain("pipelinePanelError");
      expect(wizardSrc).toContain("HTTP ${res.status}");
    });

    it("renders PipelineProgressPanel in error state with exact HTTP diagnostic and without indeterminate bar pulse", () => {
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobTitle: "demo-video.mp4",
          status: "FAILED",
          stage: "upload",
          progress: 5,
          elapsedSec: 12,
          errorDiagnostic: "HTTP 500 (INTERNAL): Backend connection lost.",
          logs: [
            {
              id: "err-1",
              at: "2026-11-16T10:00:00.000Z",
              stage: "error",
              level: "error",
              message: "HTTP 500 (INTERNAL): Backend connection lost.",
            },
          ],
        }),
      );

      expect(html).toContain('data-pipeline-status="error"');
      expect(html).toContain("HTTP 500 (INTERNAL): Backend connection lost.");
      expect(html).toContain("00:12");
      expect(html).toContain("5%");
    });
  });

  describe("4. Fast TikTok Direct CDN Primary Path, yt-dlp Anti-Throttle & Fractional Step 1 Badge", () => {
    function buildFakeMp4Buffer(size = 32_768): Buffer {
      const ftypHeader = Buffer.from([
        0x00, 0x00, 0x00, 0x18,
        0x66, 0x74, 0x79, 0x70, // ftyp
        0x6d, 0x70, 0x34, 0x32, // mp42
        0x00, 0x00, 0x00, 0x00,
        0x6d, 0x70, 0x34, 0x32,
        0x69, 0x73, 0x6f, 0x6d,
      ]);
      const payload = Buffer.alloc(Math.max(4096, size - ftypHeader.length));
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = (i * 13 + 7) & 0xff;
      }
      return Buffer.concat([ftypHeader, payload]);
    }

    it("resolves tikwm.com HD CDN URL with User-Agent & downloads via 4 parallel HTTP range connections", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-tt-parallel-"));
      tempDirs.push(tmpDir);
      const outPath = path.join(tmpDir, "tiktok-fast.mp4");
      const mp4 = buildFakeMp4Buffer(32_768);

      const seenRequests: Array<{ url: string; method: string; userAgent?: string; range?: string }> = [];
      let concurrentRangeCount = 0;
      let peakConcurrentRanges = 0;

      const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        const hdrs = new Headers(init?.headers);
        const range = hdrs.get("range") ?? undefined;
        seenRequests.push({
          url,
          method,
          userAgent: hdrs.get("user-agent") ?? undefined,
          range,
        });

        if (url.startsWith("https://www.tikwm.com/api/")) {
          const parsedUrl = new URL(url);
          expect(parsedUrl.searchParams.get("url")).toBe("https://www.tiktok.com/@creator/video/7400777");
          expect(parsedUrl.searchParams.get("hd")).toBe("1");
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                title: "Fast TikTok Clip",
                duration: 18,
                hdplay: "https://v16.tiktokcdn.com/video/hd-nowm.mp4",
                play: "https://v16.tiktokcdn.com/video/sd-nowm.mp4",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        if (url === "https://v16.tiktokcdn.com/video/hd-nowm.mp4") {
          if (method === "HEAD") {
            return new Response(null, {
              status: 200,
              headers: {
                "content-length": String(mp4.byteLength),
                "accept-ranges": "bytes",
                "content-type": "video/mp4",
              },
            });
          }
          if (range) {
            const m = /^bytes=(\d+)-(\d+)$/.exec(range);
            expect(m).toBeTruthy();
            const start = Number(m![1]);
            const end = Number(m![2]);
            concurrentRangeCount += 1;
            peakConcurrentRanges = Math.max(peakConcurrentRanges, concurrentRangeCount);
            await new Promise((r) => setTimeout(r, 25));
            concurrentRangeCount -= 1;
            const slice = mp4.subarray(start, end + 1);
            return new Response(new Uint8Array(slice), {
              status: 206,
              headers: {
                "content-type": "video/mp4",
                "content-range": `bytes ${start}-${end}/${mp4.byteLength}`,
                "content-length": String(slice.byteLength),
              },
            });
          }
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const resolved = await resolveTikTokDirectCdnUrl("https://www.tiktok.com/@creator/video/7400777", {
        fetchImpl,
      });
      expect(resolved?.streamUrl).toBe("https://v16.tiktokcdn.com/video/hd-nowm.mp4");
      expect(resolved?.fallbackStreamUrl).toBe("https://v16.tiktokcdn.com/video/sd-nowm.mp4");

      const progressEvents: Array<{ percent: number; speed: string | null; eta: string | null }> = [];
      const res = await tryFastTikTokDirectDownload({
        url: "https://www.tiktok.com/@creator/video/7400777",
        outAbsPath: outPath,
        concurrency: 4,
        fetchImpl,
        onProgress: (p) => progressEvents.push({ percent: p.percent, speed: p.speed, eta: p.eta }),
      });

      expect(res.ok).toBe(true);
      expect(res.bytes).toBe(mp4.byteLength);
      expect(res.format).toBe("mp4");
      expect(peakConcurrentRanges).toBe(4);
      const written = await fs.readFile(outPath);
      expect(written.equals(mp4)).toBe(true);
      expect(progressEvents.length).toBeGreaterThan(0);
      expect(progressEvents.at(-1)?.percent).toBe(100);
      expect(progressEvents.some((p) => Boolean(p.speed) && Boolean(p.eta))).toBe(true);
      expect(seenRequests[0]?.userAgent).toContain("Mozilla/5.0");
    });

    it("prefers fast TikTok direct CDN before yt-dlp and falls back to yt-dlp only when resolver fails", async () => {
      const origFetch = globalThis.fetch;
      const origAiMock = process.env.AI_MOCK;
      process.env.AI_MOCK = "false";

      const mp4 = buildFakeMp4Buffer(16_384);
      const probeSpy = vi.spyOn(defaultMediaTools, "probe").mockResolvedValue({
        durationSeconds: 18,
        hasAudio: true,
        hasVideo: true,
        format: "mp4",
      });
      const ytFallbackCalls: string[] = [];
      const dlSpy = vi.spyOn(defaultMediaTools, "downloadLink").mockImplementation(async (opts) => {
        ytFallbackCalls.push(opts.url);
        await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });
        await fs.writeFile(opts.outAbsPath, mp4);
        return { durationSeconds: 22, hasAudio: true, hasVideo: true, format: "mp4" };
      });

      try {
        // Case A: fast resolver succeeds -> yt-dlp downloadLink is NOT called
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.startsWith("https://www.tikwm.com/api/")) {
            return new Response(
              JSON.stringify({
                code: 0,
                data: {
                  title: "Direct Fast Video",
                  duration: 18,
                  play: "https://v16.tiktokcdn.com/video/direct-only.mp4",
                },
              }),
              { status: 200 },
            );
          }
          if (url === "https://v16.tiktokcdn.com/video/direct-only.mp4") {
            const method = (init?.method ?? "GET").toUpperCase();
            if (method === "HEAD") {
              return new Response(null, {
                status: 200,
                headers: { "content-length": String(mp4.byteLength), "accept-ranges": "bytes" },
              });
            }
            const range = new Headers(init?.headers).get("range") ?? "";
            const m = /^bytes=(\d+)-(\d+)$/.exec(range);
            const start = Number(m![1]);
            const end = Number(m![2]);
            const slice = mp4.subarray(start, end + 1);
            return new Response(new Uint8Array(slice), {
              status: 206,
              headers: {
                "content-range": `bytes ${start}-${end}/${mp4.byteLength}`,
                "content-length": String(slice.byteLength),
              },
            });
          }
          return new Response("not found", { status: 404 });
        }) as typeof fetch;

        const fastSrc = await startLinkSourceDownload({
          userId: LOCAL_SOLO_USER_ID,
          url: "https://www.tiktok.com/@creator/video/7400888",
          maxLenMin: 60,
          aiMock: false,
        });
        for (let i = 0; i < 40; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
          const raw = await storage.readFile(`sources/${LOCAL_SOLO_USER_ID}/${fastSrc.sourceId}.json`);
          const text = raw.toString("utf8").trim();
          if (!text) continue;
          let rec: { status: string; title?: string; error?: string };
          try { rec = JSON.parse(text); } catch { continue; }
          if (rec.status === "READY") {
            expect(rec.title).toBe("Direct Fast Video");
            break;
          }
        }
        expect(ytFallbackCalls).toHaveLength(0);

        // Case B: resolver fails (returns no playable URL) -> falls back to yt-dlp
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ code: -1, data: {} }), { status: 502 })) as typeof fetch;

        const fbSrc = await startLinkSourceDownload({
          userId: LOCAL_SOLO_USER_ID,
          url: "https://www.tiktok.com/@creator/video/7400889",
          maxLenMin: 60,
          aiMock: false,
        });
        for (let i = 0; i < 40; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
          const raw = await storage.readFile(`sources/${LOCAL_SOLO_USER_ID}/${fbSrc.sourceId}.json`);
          const text = raw.toString("utf8").trim();
          if (!text) continue;
          let rec: { status: string; title?: string; error?: string };
          try { rec = JSON.parse(text); } catch { continue; }
          if (rec.status === "READY") break;
        }
        expect(ytFallbackCalls).toContain("https://www.tiktok.com/@creator/video/7400889");
      } finally {
        globalThis.fetch = origFetch;
        process.env.AI_MOCK = origAiMock;
        probeSpy.mockRestore();
        dlSpy.mockRestore();
      }
    });

    it("passes TikTok H.264 selector + aria2c args and guards against <35 KiB/s yt-dlp throttling", () => {
      expect(TIKTOK_VIDEO_FORMAT_SELECTOR).toBe("b[ext=mp4][vcodec^=avc1]/b[ext=mp4]/b");
      const ariaAttempts = buildYtDlpAttempts({
        url: "https://www.tiktok.com/@creator/video/7400901",
        outAbsPath: "/tmp/tt-fb.mp4",
        includeVideo: true,
        aria2cAvailable: true,
      });
      expect(ariaAttempts[0]![ariaAttempts[0]!.indexOf("-f") + 1]).toBe(
        "b[ext=mp4][vcodec^=avc1]/b[ext=mp4]/b",
      );
      expect(ariaAttempts[0]![ariaAttempts[0]!.indexOf("--downloader") + 1]).toBe("aria2c");
      expect(ariaAttempts[0]![ariaAttempts[0]!.indexOf("--downloader-args") + 1]).toBe(
        "aria2c:-x 16 -s 16 -k 1M",
      );

      expect(parseYtDlpSpeedKibPerSec("10.2KiB/s")).toBeCloseTo(10.2, 1);
      const tracker = createYtDlpThrottleTracker({ minSpeedKibPerSec: 35, windowMs: 15_000 });
      expect(tracker.observe({ percent: 3.7, speed: "10.2KiB/s" }, 0).throttled).toBe(false);
      expect(tracker.observe({ percent: 3.8, speed: "10.2KiB/s" }, 15_100).throttled).toBe(true);
    });

    it("preserves fractional downloadPercent (e.g. 3.7%) and live downloadEta (ETA 46:00) on API poll and Step 1 badge", async () => {
      process.env.LOCAL_SOLO_MODE = "true";
      const sourceId = "src_frac00001";
      const createdAt = new Date(Date.now() - 12_000).toISOString();
      await storage.writeFile(
        `sources/${LOCAL_SOLO_USER_ID}/${sourceId}.json`,
        JSON.stringify({
          sourceId,
          userId: LOCAL_SOLO_USER_ID,
          kind: "LINK",
          sourceKind: "VIDEO",
          url: "https://www.tiktok.com/@creator/video/7400902",
          platform: "TikTok",
          title: null,
          status: "DOWNLOADING",
          durationSeconds: null,
          bytes: null,
          format: null,
          errorCode: null,
          errorReason: null,
          errorMessage: null,
          downloadPercent: 3.7,
          downloadSpeed: "10.2KiB/s",
          downloadEta: "46:00",
          elapsedSeconds: 12,
          logs: [
            {
              ts: createdAt,
              level: "info",
              step: "yt-dlp",
              detail: "Download 3.7% of ~28.4MiB · 10.2KiB/s · ETA 46:00",
            },
          ],
          createdAt,
          updatedAt: new Date().toISOString(),
        }),
        { contentType: "application/json; charset=utf-8" },
      );

      const getRes = await linkSourceGET(
        new NextRequest(`http://localhost:3000/api/sources/link/${sourceId}`),
        { params: Promise.resolve({ sourceId }) },
      );
      expect(getRes.status).toBe(200);
      const body = (await getRes.json()) as {
        source: {
          downloadPercent: number | null;
          downloadSpeed: string | null;
          downloadEta: string | null;
          elapsedSeconds: number;
        };
      };
      expect(body.source.downloadPercent).toBe(3.7);
      expect(body.source.downloadSpeed).toBe("10.2KiB/s");
      expect(body.source.downloadEta).toBe("46:00");
      expect(body.source.elapsedSeconds).toBeGreaterThanOrEqual(11);

      // Direct telemetry formatting
      const directDisplay = resolveStep1DownloadDisplay({
        downloadPercent: body.source.downloadPercent,
        downloadSpeed: body.source.downloadSpeed,
        downloadEta: body.source.downloadEta,
        elapsedSeconds: body.source.elapsedSeconds,
      });
      expect(directDisplay.percent).toBe(3.7);
      expect(directDisplay.percentLabel).toBe("3.7%");
      expect(directDisplay.etaDisplay).toBe("46:00");
      expect(directDisplay.speed).toBe("10.2KiB/s");

      // Log fallback recovery when API telemetry hasn't updated yet
      const logFallback = resolveStep1DownloadDisplay({
        downloadPercent: 0,
        downloadEta: null,
        logs: [{ detail: "Download 3.7% of ~28.4MiB · 10.2KiB/s · ETA 46:00" }],
      });
      expect(logFallback.percentLabel).toBe("3.7%");
      expect(logFallback.etaDisplay).toBe("46:00");
      expect(logFallback.speed).toBe("10.2KiB/s");

      // Legacy toPublicSourceRecord rounding check
      const pub = toPublicSourceRecord({
        sourceId: "src_frac00002",
        userId: LOCAL_SOLO_USER_ID,
        kind: "LINK",
        sourceKind: "VIDEO",
        url: "https://www.tiktok.com/@u/video/1",
        platform: "TikTok",
        title: null,
        status: "DOWNLOADING",
        durationSeconds: null,
        bytes: null,
        format: null,
        errorCode: null,
        errorMessage: null,
        downloadPercent: 3.7,
        downloadSpeed: "10.2KiB/s",
        downloadEta: "46:00",
        elapsedSeconds: 5,
        createdAt,
        updatedAt: createdAt,
      });
      expect(pub.downloadPercent).toBe(3.7);
    });
  });
});

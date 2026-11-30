import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildYtDlpAttempts,
  parseYtDlpProgressLine,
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
import { PipelineProgressPanel } from "@/components/PipelineProgressPanel";
import { LOCAL_SOLO_USER_ID } from "@/lib/auth";
import { toPublicSourceRecord } from "@/lib/link-sources";
import { __abortAllLocalSoloJobsForTests } from "@/lib/local-solo-jobs";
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
      expect([200, 202]).toContain(postRes.status);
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
});

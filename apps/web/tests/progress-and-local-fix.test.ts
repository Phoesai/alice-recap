import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseYtDlpProgressLine } from "@alice/pipeline";

const dbMock = vi.hoisted(() => ({
  throwConnectivityOnFind: false,
  connectivityError: Object.assign(
    new Error("Can't reach database server at `localhost:5432`"),
    { code: "P1001" },
  ),
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityOnFind) {
          throw dbMock.connectivityError;
        }
        return null;
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    plan: {
      findUnique: vi.fn(async () => null),
    },
    setting: {
      findUnique: vi.fn(async () => null),
    },
    userMediaCookie: {
      findMany: vi.fn(async () => []),
    },
  },
}));

import { POST as linkPOST } from "@/app/api/sources/link/route";
import { GET as linkGET } from "@/app/api/sources/link/[sourceId]/route";
import {
  isPrismaConnectivityError,
  LOCAL_SOLO_USER_ID,
  requireLocalSoloOrAuth,
} from "@/lib/auth";
import { isLocalSoloModeEnabled } from "@/lib/env";
import { dictionary } from "@/lib/i18n";
import {
  buildLocalYtDlpCommand,
  computeOverallProgressPct,
  computePipelineEta,
  formatClockMmSs,
  mapStageToFiveStageIndex,
  resolveFiveStageStates,
} from "@/lib/pipeline-progress";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";
import { PipelineProgressPanel } from "@/components/PipelineProgressPanel";
import { StudioWizard } from "@/components/StudioWizard";

const webRequire = createRequire(new URL("../package.json", import.meta.url));
const { renderToStaticMarkup } = webRequire("react-dom/server") as typeof import("react-dom/server");

const CSRF = "0123456789abcdef0123456789abcdef";

describe("PipelineProgressPanel, Local Solo Mode & yt-dlp Helper Fixes", () => {
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

  beforeEach(async () => {
    dbMock.throwConnectivityOnFind = false;
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-solo-test-"));
    tempDirs.push(tmpDir);
    process.env.STORAGE_ROOT = tmpDir;
    process.env.AI_MOCK = "true";
    delete process.env.LOCAL_SOLO_MODE;
  });

  afterEach(() => {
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

  describe("1. Pipeline progress percentage, 5-stage mapping & ETA calculations", () => {
    it("maps internal pipeline stages cleanly across the 5 creator stages", () => {
      expect(mapStageToFiveStageIndex("upload", "RUNNING")).toBe(0);
      expect(mapStageToFiveStageIndex("probe", "RUNNING")).toBe(0);
      expect(mapStageToFiveStageIndex("extract", "RUNNING")).toBe(1);
      expect(mapStageToFiveStageIndex("transcribe", "RUNNING")).toBe(1);
      expect(mapStageToFiveStageIndex("translate", "RUNNING")).toBe(2);
      expect(mapStageToFiveStageIndex("recap-script", "RUNNING")).toBe(2);
      expect(mapStageToFiveStageIndex("dubbing-script", "RUNNING")).toBe(2);
      expect(mapStageToFiveStageIndex("tts", "RUNNING")).toBe(3);
      expect(mapStageToFiveStageIndex("captions", "RUNNING")).toBe(4);
      expect(mapStageToFiveStageIndex("render", "RUNNING")).toBe(4);
      expect(mapStageToFiveStageIndex(null, "AWAITING_REVIEW")).toBe(2);
      expect(mapStageToFiveStageIndex(null, "AWAITING_BROWSER_RENDER")).toBe(4);
      expect(mapStageToFiveStageIndex(null, "DONE")).toBe(4);

      const states = resolveFiveStageStates({ stage: "tts", status: "RUNNING" });
      expect(states.map((s) => s.state)).toEqual([
        "done",
        "done",
        "done",
        "active",
        "pending",
      ]);

      const doneStates = resolveFiveStageStates({ stage: "render", status: "DONE" });
      expect(doneStates.every((s) => s.state === "done")).toBe(true);

      const failedStates = resolveFiveStageStates({ stage: "transcribe", status: "FAILED" });
      expect(failedStates.map((s) => s.state)).toEqual([
        "done",
        "error",
        "pending",
        "pending",
        "pending",
      ]);
    });

    it("computes smooth overall progress percentages and dynamic ETA ~mm:ss", () => {
      expect(
        computeOverallProgressPct({
          jobStatus: "RUNNING",
          jobProgress: 42,
        }),
      ).toBe(42);

      expect(
        computeOverallProgressPct({
          jobStatus: "AWAITING_BROWSER_RENDER",
          jobProgress: 77,
          browserRenderPct: 50,
        }),
      ).toBe(88);

      expect(
        computeOverallProgressPct({
          jobStatus: "DONE",
          jobProgress: 95,
        }),
      ).toBe(100);

      expect(formatClockMmSs(0)).toBe("00:00");
      expect(formatClockMmSs(84)).toBe("01:24");
      expect(formatClockMmSs(3661)).toBe("1:01:01");

      const startupEta = computePipelineEta({
        progressPct: 3,
        elapsedSec: 5,
        sourceSeconds: 120,
        status: "RUNNING",
      });
      expect(startupEta.statusKind).toBe("starting");
      expect(startupEta.remainingSeconds).toBeNull();

      const oneTransitionEta = computePipelineEta({
        progressPct: 8,
        elapsedSec: 5,
        sourceSeconds: 120,
        status: "RUNNING",
        progressTransitions: 1,
      });
      expect(oneTransitionEta.statusKind).toBe("starting");
      expect(oneTransitionEta.remainingSeconds).toBeNull();

      const twoTransitionEta = computePipelineEta({
        progressPct: 8,
        elapsedSec: 5,
        sourceSeconds: 120,
        status: "RUNNING",
        progressTransitions: 2,
      });
      expect(twoTransitionEta.statusKind).toBe("active");
      expect(twoTransitionEta.remainingSeconds).not.toBeNull();

      const earlyEta = computePipelineEta({
        progressPct: 10,
        elapsedSec: 5,
        sourceSeconds: 120,
        status: "RUNNING",
      });
      expect(earlyEta.statusKind).toBe("active");
      expect(earlyEta.remainingSeconds).toBeGreaterThan(10);
      expect(earlyEta.formattedMmSs).toMatch(/^\d{2}:\d{2}$/);

      const pausedEta = computePipelineEta({
        progressPct: 52,
        elapsedSec: 25,
        status: "AWAITING_REVIEW",
      });
      expect(pausedEta.statusKind).toBe("paused");

      const doneEta = computePipelineEta({
        progressPct: 100,
        elapsedSec: 40,
        status: "DONE",
      });
      expect(doneEta).toEqual({
        remainingSeconds: 0,
        statusKind: "done",
        formattedMmSs: "00:00",
      });

      const failedEta = computePipelineEta({
        progressPct: 35,
        elapsedSec: 20,
        status: "FAILED",
      });
      expect(failedEta.statusKind).toBe("error");
      expect(failedEta.formattedMmSs).toBe("--:--");
    });

    it("parses real-time yt-dlp stdout progress lines into % / speed / ETA telemetry", () => {
      const mid = parseYtDlpProgressLine(
        "[download]  42.3% of ~120.4MiB at  3.21MiB/s ETA 00:21",
      );
      expect(mid).toMatchObject({
        percent: 42.3,
        percentLabel: "42.3%",
        size: "~120.4MiB",
        speed: "3.21MiB/s",
        eta: "00:21",
      });
      expect(mid?.formatted).toContain("42.3%");
      expect(mid?.formatted).toContain("3.21MiB/s");
      expect(mid?.formatted).toContain("ETA 00:21");

      const complete = parseYtDlpProgressLine(
        "[download] 100% of 45.12MiB in 00:12 at 3.76MiB/s",
      );
      expect(complete).toMatchObject({
        percent: 100,
        percentLabel: "100%",
        speed: "3.76MiB/s",
        eta: "00:00",
      });

      expect(parseYtDlpProgressLine("[youtube] Extracting URL")).toBeNull();
    });

    it("sanitizes pasted URLs when formatting 1-click yt-dlp CLI command", () => {
      expect(
        buildLocalYtDlpCommand("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      ).toBe(
        'yt-dlp -P "$HOME\\Downloads" -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]" "https://www.youtube.com/watch?v=dQw4w9WgXcQ"',
      );
      expect(buildLocalYtDlpCommand("")).toBe(
        'yt-dlp -P "$HOME\\Downloads" -f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]" "<VIDEO_URL>"',
      );
    });
  });

  describe("2. PipelineProgressPanel SSR rendering in EN and MY", () => {
    it("shows the output-ready completion label for DONE jobs instead of the current stage", () => {
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          status: "DONE",
          stage: "tts",
          progress: 74,
          processingActive: false,
        }),
      );
      expect(html).toContain("Completed — Output ready for download");
      expect(html).not.toContain("Generating captions");
      expect(html).toContain("100%");
    });

    it("renders progress percentage, 5 stages, elapsed/ETA timers, and timestamped terminal logs in EN", () => {
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobTitle: "demo-recap.mp4",
          status: "RUNNING",
          stage: "tts",
          progress: 64,
          sourceSeconds: 90,
          elapsedSec: 18,
          logs: [
            {
              id: "ev-1",
              at: "2026-11-16T08:30:12.000Z",
              stage: "transcribe",
              level: "ok",
              message: "Whisper transcribed 24 cues",
            },
            {
              id: "ev-2",
              at: "2026-11-16T08:30:25.000Z",
              stage: "tts",
              level: "info",
              message: "Synthesizing Burmese Edge TTS voiceover",
            },
          ],
        }),
      );

      expect(html).toContain('data-testid="pipeline-progress-panel"');
      expect(html).toContain('<details data-testid="pipeline-log-console"');
      expect(html).not.toMatch(/<details data-testid="pipeline-log-console"[^>]* open=/);
      expect(html).toContain('data-testid="pipeline-progress-pct"');
      expect(html).toContain("64%");
      expect(html).toContain("Elapsed 00:18");
      expect(html).toContain("ETA ~Est.");
      expect(html).toContain("1. Source Ready");
      expect(html).toContain("2. Audio &amp; Whisper STT");
      expect(html).toContain("3. Burmese AI Script &amp; Glossary");
      expect(html).toContain("4. Edge TTS Voiceover");
      expect(html).toContain("5. MP4 Render &amp; Mux");
      expect(html).toContain("Whisper transcribed 24 cues");
      expect(html).toContain(">OK</span>");
      expect(html).toContain("min-h-[260px]");
      expect(html).toContain("max-h-[480px]");
      expect(html).toContain("whitespace-pre-wrap");
      expect(html).not.toContain("pipeline-log-toggle");
      expect(html).toContain("Copy Logs");

      const startupHtml = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobId: "job-starting",
          status: "RUNNING",
          progress: 3,
          elapsedSec: 2,
        }),
      );
      expect(startupHtml).toContain(dictionary("en")["studio.startingPipeline"]);
      expect(startupHtml).not.toContain("ETA ~Est.");
    });

    it("places pause/resume, segmented browser-engine selection, and Stage 5 retry in the progress-panel header", () => {
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobId: "job-paused",
          status: "PAUSED",
          stage: "render",
          progress: 82,
          renderEngine: "wasm",
          onPause: () => {},
          onResume: () => {},
          onRetryRender: () => {},
        }),
      );
      expect(html).toContain("Restart / Resume");
      expect(html).toContain("Browser Hardware (WebCodecs)");
      expect(html).toContain("Browser WASM (ffmpeg.wasm)");
      expect(html).toContain('aria-label="Browser render engine"');
      expect(html).toMatch(/<button[^>]*>Retry Render<\/button>/);
      expect(html.match(/· Activity log/g)).toHaveLength(1);
    });

    it("guards Retry Render until Stage 5 MP4 Render", () => {
      const stageFourHtml = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          status: "RUNNING",
          stage: "tts",
          onRetryRender: () => {},
        }),
      );
      expect(stageFourHtml).toContain("Available during Stage 5 MP4 Render");
      expect(stageFourHtml).toMatch(/<button[^>]*disabled=""[^>]*>Retry Render<\/button>/);

      const stageFiveHtml = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          status: "AWAITING_BROWSER_RENDER",
          stage: "render",
          onRetryRender: () => {},
        }),
      );
      expect(stageFiveHtml).not.toContain("Available during Stage 5 MP4 Render");
      expect(stageFiveHtml).toMatch(/<button[^>]*>Retry Render<\/button>/);
    });

    it("shows inline original-video re-attach recovery only when requested for Stage 5", () => {
      const recoverable = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobId: "audio-job",
          status: "AWAITING_BROWSER_RENDER",
          stage: "render",
          showVideoReattach: true,
          onReattachVideo: () => {},
        }),
      );
      expect(recoverable).toContain('data-testid="stage-five-video-reattach"');
      expect(recoverable).toContain("Re-attach Original Video (.mp4) &amp; Render");
      expect(recoverable).toContain('accept="video/mp4,.mp4"');
      expect(recoverable).toContain("Stages 1–4 will not run again");

      const ordinary = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, { locale: "en", status: "RUNNING" }),
      );
      expect(ordinary).not.toContain('data-testid="stage-five-video-reattach"');
    });

    it("keeps the Stage 4 Ready Assets & Quick Edit bar visible during Stage 5 rendering", () => {
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "en",
          jobId: "stage-four-job",
          status: "AWAITING_BROWSER_RENDER",
          stage: "render",
          stage4AssetsReady: true,
          hasNarration: true,
          hasSubtitles: true,
          hasScript: true,
          onDownloadAsset: () => {},
        }),
      );
      expect(html).toContain('data-testid="stage-four-assets-action-bar"');
      expect(html).toContain("Download TTS Audio (.wav)");
      expect(html).toContain("Download Subtitles (.srt)");
      expect(html).toContain("Download Script (script.txt)");
      expect(html).toContain('href="/editor?jobId=stage-four-job"');
      expect(html).toContain("Open Web Video Editor");
      expect(html).toContain("Editor URL settings");
    });

    it("renders Burmese localization & clear error diagnostics in MY when stalled or failed", () => {
      const myDict = dictionary("my");
      const html = renderToStaticMarkup(
        React.createElement(PipelineProgressPanel, {
          locale: "my",
          jobTitle: "movie.mp4",
          status: "FAILED",
          stage: "transcribe",
          progress: 28,
          elapsedSec: 45,
          errorDiagnostic: "Speech recognition timed out on segment 4.",
          logs: [],
        }),
      );

      expect(html).toContain(myDict["studio.progressPanelTitle"]);
      expect(html).toContain(myDict["studio.p5.source"]);
      expect(html).toContain(myDict["studio.p5.stt"]);
      expect(html).toContain(myDict["studio.p5.render"]);
      expect(html).toContain('data-testid="pipeline-error-diagnostic"');
      expect(html).toMatch(/<details data-testid="pipeline-log-console"[^>]* open=/);
      expect(html).toContain("Speech recognition timed out on segment 4.");
      expect(html).toContain("28%");
    });

    it("replaces broken Cobalt link in StudioWizard with Local / External Download Options & 1500ms polling", async () => {
      const htmlLink = renderToStaticMarkup(
        React.createElement(StudioWizard, { locale: "en", initialSourceTab: "link" }),
      );
      expect(htmlLink).not.toContain("cobalt.tools");
      expect(htmlLink).not.toContain("Open Cobalt");
      expect(htmlLink).toContain('data-testid="copy-ytdlp-cmd-btn"');
      expect(htmlLink).toContain("Local / External Download Options");
      expect(htmlLink).toContain("https://snaptik.app/");

      const srcText = await fs.readFile(
        path.resolve(__dirname, "../components/StudioWizard.tsx"),
        "utf8",
      );
      expect(srcText).toContain("PipelineProgressPanel");
      expect(srcText).toContain("activeJobPollInFlightRef.current");
      expect(srcText).toContain("Promise.allSettled(requests)");
      expect(srcText).toContain("scheduleNextPoll(4000)");
      expect(srcText).toContain("setTimeout(() => void poll(), delayMs)");
    });
  });

  describe("3. LOCAL_SOLO_MODE & dev P1001 offline-DB fallback for localhost:3000", () => {
    it("detects LOCAL_SOLO_MODE flag and Prisma connectivity errors cleanly", () => {
      expect(isLocalSoloModeEnabled({ LOCAL_SOLO_MODE: "true" })).toBe(true);
      expect(isLocalSoloModeEnabled({ LOCAL_SOLO_MODE: "1" })).toBe(true);
      expect(isLocalSoloModeEnabled({ LOCAL_SOLO_MODE: "false" })).toBe(false);
      expect(isLocalSoloModeEnabled({})).toBe(false);

      expect(
        isPrismaConnectivityError({
          code: "P1001",
          message: "Can't reach database server at `localhost:5432`",
        }),
      ).toBe(true);
      expect(
        isPrismaConnectivityError(new Error("connect ECONNREFUSED 127.0.0.1:5432")),
      ).toBe(true);
      expect(isPrismaConnectivityError(new Error("Validation error"))).toBe(false);
    });

    it("enforces auth when DB is online, but falls back cleanly under LOCAL_SOLO_MODE=true or dev P1001", async () => {
      // Online DB + unauthenticated -> strict 401 AUTH_REQUIRED
      const reqNoCookie = new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
      });
      await expect(requireLocalSoloOrAuth(reqNoCookie)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
      });

      // LOCAL_SOLO_MODE=true -> local solo user context
      process.env.LOCAL_SOLO_MODE = "true";
      const soloCtx = await requireLocalSoloOrAuth(reqNoCookie);
      expect(soloCtx.user.id).toBe(LOCAL_SOLO_USER_ID);
      expect(soloCtx.wallet.unlimited).toBe(true);

      // Dev mode + Prisma P1001 offline DB -> local solo fallback even without LOCAL_SOLO_MODE
      delete process.env.LOCAL_SOLO_MODE;
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";
      dbMock.throwConnectivityOnFind = true;
      const offlineCtx = await requireLocalSoloOrAuth(reqNoCookie);
      expect(offlineCtx.user.id).toBe(LOCAL_SOLO_USER_ID);

      // Production mode + P1001 -> must NOT silently activate local solo fallback
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      await expect(requireLocalSoloOrAuth(reqNoCookie)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
      });
    });

    it("allows POST /api/sources/link and polling GET /api/sources/link/:id under LOCAL_SOLO_MODE & dev offline DB instead of HTTP 500", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";
      dbMock.throwConnectivityOnFind = true;

      const postRes = await linkPOST(
        new NextRequest("http://localhost:3000/api/sources/link", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `${CSRF_COOKIE}=${CSRF}`,
            [CSRF_HEADER]: CSRF,
          },
          body: JSON.stringify({
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            action: "download",
          }),
        }),
      );
      expect(postRes.status).toBe(202);
      const postBody = (await postRes.json()) as { sourceId: string; status: string };
      expect(postBody.sourceId).toMatch(/^src_/);

      // Poll source status under offline DB fallback
      const pollRes = await linkGET(
        new NextRequest(`http://localhost:3000/api/sources/link/${postBody.sourceId}`, {
          method: "GET",
        }),
        { params: Promise.resolve({ sourceId: postBody.sourceId }) },
      );
      expect(pollRes.status).toBe(200);
      const pollBody = (await pollRes.json()) as {
        source: { sourceId: string; platform: string };
      };
      expect(pollBody.source.sourceId).toBe(postBody.sourceId);
      expect(pollBody.source.platform).toBe("YouTube");
    });
  });
});

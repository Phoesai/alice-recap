import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@alice/core/ai-gateway-server", () => ({
  fetchWithPublicDnsPinning: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}));

const dbMock = vi.hoisted(() => ({
  throwConnectivityError: true,
  connectivityError: Object.assign(
    new Error("Can't reach database server at `localhost:5432`"),
    { code: "P1001" },
  ),
}));

vi.mock("@alice/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async ({ where }: { where?: { id?: string } }) => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        if (where?.id === "sess_creator_1") {
          return {
            id: "sess_creator_1",
            userId: "usr_creator_1",
            expiresAt: new Date(Date.now() + 60_000),
            user: {
              id: "usr_creator_1",
              email: "creator@example.com",
              role: "USER",
              planId: "pro",
              credits: 20,
              banned: false,
            },
          };
        }
        return null;
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    user: {
      findUnique: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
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
    job: {
      create: vi.fn(async () => {
        if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
        return null;
      }),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
    $transaction: vi.fn(async () => {
      if (dbMock.throwConnectivityError) throw dbMock.connectivityError;
      return null;
    }),
  },
}));

import { ByokLocalDrawer } from "@/components/ByokLocalDrawer";
import { StudioWizard } from "@/components/StudioWizard";
import { normalizeAiEngineChoice } from "@/lib/studio-draft";
import { createLocalSoloJob, deleteLocalSoloJob, readLocalSoloJob } from "@/lib/local-solo-jobs";
import {
  __resetSourcePrepGuardsForTests,
  copySourcePrepToJob,
  readSourcePrep,
  startSourcePrep,
  toPublicPrep,
} from "@/lib/source-prep";
import { deleteLinkSource, sourceRelPaths } from "@/lib/link-sources";
import { storage } from "@/lib/storage";

const ENV_BACKUP = { ...process.env };
const TMP_ROOT = path.join(os.tmpdir(), `alice-ai-engine-test-${process.pid}`);
const CLEANUP_JOBS: Array<{ userId: string; jobId: string }> = [];
const CLEANUP_SOURCES: Array<{ userId: string; sourceId: string }> = [];

function restoreEnv() {
  for (const k of Object.keys(process.env)) {
    if (!(k in ENV_BACKUP)) {
      delete process.env[k];
    }
  }
  Object.assign(process.env, ENV_BACKUP);
}

describe("Step 2 AI Engine Picker, BYOK Placeholder, Source Prep & Web Routes (Part 3)", () => {
  afterEach(async () => {
    __resetSourcePrepGuardsForTests();
    vi.restoreAllMocks();
    restoreEnv();
    dbMock.throwConnectivityError = true;
    while (CLEANUP_JOBS.length > 0) {
      const item = CLEANUP_JOBS.pop();
      if (item) await deleteLocalSoloJob(item.userId, item.jobId).catch(() => {});
    }
    while (CLEANUP_SOURCES.length > 0) {
      const item = CLEANUP_SOURCES.pop();
      if (item) await deleteLinkSource(item.userId, item.sourceId).catch(() => {});
    }
  });

  afterAll(async () => {
    await fs.rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
  });

  it("normalizes AI engine choice and renders step2-ai-engine-picker cleanly in EN & MY", () => {
    expect(normalizeAiEngineChoice("auto")).toBe("auto");
    expect(normalizeAiEngineChoice("groq")).toBe("groq");
    expect(normalizeAiEngineChoice("openai-compat")).toBe("openai");
    expect(normalizeAiEngineChoice("invalid-value")).toBe("auto");

    const wizardStep2En = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "en", initialStep: 2 }),
    );
    const wizardStep2My = renderToStaticMarkup(
      React.createElement(StudioWizard, { locale: "my", initialStep: 2 }),
    );
    expect(wizardStep2En).toContain('data-testid="step2-ai-engine-picker"');
    expect(wizardStep2En).toContain("AI Engine");
    expect(wizardStep2My).toContain('data-testid="step2-ai-engine-picker"');
    expect(wizardStep2My).toContain("AI Engine ရွေးရန်");

    const byokHtml = renderToStaticMarkup(
      React.createElement(ByokLocalDrawer, { locale: "en", open: true }),
    );
    expect(byokHtml).toContain('placeholder="AIza... or AQ...."');
  });

  it("propagates aiProvider across source-prep, toPublicPrep, /api/sources/[id]/prepare, copySourcePrepToJob, and /api/jobs", async () => {
    process.env.AI_MOCK = "true";
    process.env.LOCAL_SOLO_MODE = "true";
    dbMock.throwConnectivityError = true;

    const userId = "local_solo_user";
    const sourceId = "src_ai_engine_01";
    CLEANUP_SOURCES.push({ userId, sourceId });

    const { metaRel, mediaRel } = sourceRelPaths(userId, sourceId);
    await storage.writeFile(
      mediaRel,
      Buffer.concat([
        Buffer.from("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42"),
        Buffer.alloc(2048),
      ]),
      { contentType: "video/mp4" },
    );
    await storage.writeFile(
      metaRel,
      JSON.stringify({
        sourceId,
        userId,
        kind: "UPLOAD",
        sourceKind: "VIDEO",
        url: "",
        platform: "Upload",
        title: "Test Movie",
        status: "READY",
        durationSeconds: 30,
        bytes: 2072,
        format: "mp4",
        errorCode: null,
        errorMessage: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );

    const manifest = await startSourcePrep({
      userId,
      sourceId,
      mode: "AI",
      lang: "my",
      aiProvider: "groq",
    });
    expect(manifest.aiProvider).toBe("groq");
    expect(toPublicPrep(manifest)?.aiProvider).toBe("groq");

    let readyManifest = manifest;
    for (let i = 0; i < 60; i += 1) {
      const cur = await readSourcePrep(userId, sourceId);
      if (cur?.status === "READY" || cur?.status === "FAILED") {
        readyManifest = cur;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(readyManifest.errorMessage).toBeNull();
    expect(readyManifest.status).toBe("READY");
    expect(readyManifest.aiProvider).toBe("groq");

    const { POST: preparePOST } = await import("@/app/api/sources/[sourceId]/prepare/route");
    const prepReq = new NextRequest(
      `http://localhost:3000/api/sources/${sourceId}/prepare`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "alice_csrf=test_csrf_token_001",
          "x-csrf-token": "test_csrf_token_001",
        },
        body: JSON.stringify({
          mode: "AI",
          lang: "my",
          aiProvider: "groq",
        }),
      },
    );
    const prepRes = await preparePOST(prepReq, {
      params: Promise.resolve({ sourceId }),
    });
    expect(prepRes.status).toBe(200);
    const prepJson = (await prepRes.json()) as {
      prep?: { aiProvider?: string; status?: string };
    };
    expect(prepJson.prep?.aiProvider).toBe("groq");
    expect(prepJson.prep?.status).toBe("READY");

    const job = await createLocalSoloJob({
      userId,
      mode: "AI",
      sourceKind: "VIDEO",
      sourceName: "test.mp4",
      aiProvider: "groq",
      preparedSourceId: sourceId,
      preparedMediaRel: mediaRel,
      preparedBytes: 2072,
    });
    CLEANUP_JOBS.push({ userId, jobId: job.id });
    const reloaded = await readLocalSoloJob(userId, job.id);
    expect(reloaded?.script?.aiProvider).toBe("groq");

    const copiedStandalone = await copySourcePrepToJob({
      userId,
      sourceId,
      jobId: "local_copycheck1",
      mode: "AI",
      lang: "my",
      aiProvider: "openrouter",
    });
    expect(copiedStandalone.script?.aiProvider).toBe("openrouter");

    const { POST: jobsPOST } = await import("@/app/api/jobs/route");
    const jobReq = new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "alice_csrf=test_csrf_token_001",
        "x-csrf-token": "test_csrf_token_001",
      },
      body: JSON.stringify({
        mode: "AI",
        sourceKind: "LINK",
        sourceUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        sourceName: "video.mp4",
        aiProvider: "openrouter",
      }),
    });
    const jobRes = await jobsPOST(jobReq);
    expect(jobRes.status).toBe(201);
    const jobJson = (await jobRes.json()) as { job?: { id: string } };
    expect(jobJson.job?.id).toBeTruthy();
    CLEANUP_JOBS.push({ userId, jobId: jobJson.job!.id });
    const persistedSolo = await readLocalSoloJob(userId, jobJson.job!.id);
    expect(persistedSolo?.script?.aiProvider).toBe("openrouter");
  });

  it("POST /api/music-video/prompt and POST /api/creator/generate honor aiProvider & failover without a Gemini key", async () => {
    process.env.AI_MOCK = "false";
    process.env.LOCAL_SOLO_MODE = "true";
    dbMock.throwConnectivityError = false;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    process.env.GROQ_API_KEY = "gsk_mv_test_failover_key_001";

    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
      if (String(url).includes("api.groq.com")) {
        const bodyStr = String(init?.body ?? "");
        const content = bodyStr.includes("Rainy Yangon Topic")
          ? JSON.stringify({
              titles: ["Rainy Yangon Story", "Midnight Monologue"],
              badgeSuggestion: "Story Recap",
              characterBible: [
                {
                  name: "Min",
                  visualTraits: "Short black hair",
                  clothing: "Blue hoodie",
                  role: "Lead",
                },
              ],
              scenes: [
                {
                  sceneNumber: 1,
                  durationSec: 10,
                  narration: "မိုးရွာညမှာ စတင်ခဲ့တယ်။",
                  imagePrompt: "Cinematic rainy Yangon street",
                  motionPrompt: "Slow push in",
                },
              ],
              posterPrompt: "Dramatic neon rainy Yangon skyline poster",
            })
          : "Cinematic neon rainy Yangon street portrait with moody blue rim light";
        return new Response(
          JSON.stringify({
            choices: [{ message: { content } }],
          }),
          { status: 200 },
        );
      }
      return new Response("Unexpected", { status: 500 });
    });

    try {
      const { POST: mvPromptPOST } = await import("@/app/api/music-video/prompt/route");
      const mvReq = new NextRequest("http://localhost:3000/api/music-video/prompt", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "alice_csrf=test_csrf_token_001",
          "x-csrf-token": "test_csrf_token_001",
        },
        body: JSON.stringify({
          idea: "Yangon rainy night portrait",
          moodId: "yangon-boombap",
          target: "cover",
          aiProvider: "groq",
        }),
      });
      const mvRes = await mvPromptPOST(mvReq);
      expect(mvRes.status).toBe(200);
      const mvJson = (await mvRes.json()) as { prompt: string; providerUsed?: string };
      expect(mvJson.providerUsed).toBe("groq");
      expect(mvJson.prompt).toContain("Yangon");

      const { POST: creatorPOST } = await import("@/app/api/creator/generate/route");
      const crReq = new NextRequest("http://localhost:3000/api/creator/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "alice_csrf=test_csrf_token_001; alice_session=sess_creator_1",
          "x-csrf-token": "test_csrf_token_001",
        },
        body: JSON.stringify({
          mode: "story",
          topic: "Rainy Yangon Topic",
          language: "my",
          aiProvider: "groq",
        }),
      });
      const crRes = await creatorPOST(crReq);
      expect(crRes.status).toBe(200);
      const crJson = (await crRes.json()) as {
        provider?: string;
        result?: { titles?: string[] };
      };
      expect(crJson.provider).toBe("groq");
      expect(crJson.result?.titles?.[0]).toBe("Rainy Yangon Story");
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });
});

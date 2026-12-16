import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_LOOK } from "@alice/core/look";
import { hashPassword } from "@alice/core/passwords";
import { createAiRegistry } from "@alice/ai";
import { runJobPipeline, storage } from "@alice/pipeline";
import enJson from "@alice/core/i18n/en.json";
import myJson from "@alice/core/i18n/my.json";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { getRuntimeEnvValue: async (name: string) => process.env[name], prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as keysGET } from "@/app/api/keys/route";
import { PUT as keyPUT, DELETE as keyDELETE } from "@/app/api/keys/[provider]/route";
import { POST as keyTestPOST } from "@/app/api/keys/[provider]/test/route";
import { GET as quoteGET } from "@/app/api/manual/quote/route";
import { GET as usageGET } from "@/app/api/manual/usage/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { POST as translateWithKeyPOST } from "@/app/api/jobs/[id]/manual/translate-with-key/route";
import { POST as manualTranslationPOST } from "@/app/api/jobs/[id]/manual/translation/route";
import { POST as rerenderPOST } from "@/app/api/jobs/[id]/rerender/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { POST as voicePreviewPOST } from "@/app/api/voices/preview/route";
import { GET as prefsGET, PUT as prefsPUT } from "@/app/api/me/preferences/route";
import { GET as storageGET } from "@/app/api/storage/route";
import { POST as storageCleanupPOST } from "@/app/api/storage/cleanup/route";
import { POST as browserFallbackPOST } from "@/app/api/jobs/[id]/render/fallback/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef0123456789abcdef0123456789";

function buildFakeMp4(size = 4096): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

async function seedSessionUser(opts: { email: string; planId: string; credits: number }) {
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
        note: "Seeded balance",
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
  return {
    user,
    headers: {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    },
    rawHeaders: {
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    },
  };
}

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenKeys(v as Record<string, unknown>, key));
    } else {
      out.push(key);
    }
  }
  return out.sort();
}

describe("M6 Studio Wizard, Voice Preview, Re-render, BYOK Manual Mode, & Retention", () => {
  const jobIds: string[] = [];
  const origEncKey = process.env.ENCRYPTION_KEY;

  beforeEach(() => {
    mockPrisma.__reset();
    process.env.ENCRYPTION_KEY = "m6-test-encryption-secret-32-bytes";
  });

  afterEach(async () => {
    process.env.ENCRYPTION_KEY = origEncKey;
    for (const id of jobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("keeps BYOK keys browser-local, proves request BYOK is ephemeral, and completes Gemini copy-paste", async () => {
    const u = await seedSessionUser({ email: "byok@example.com", planId: "free", credits: 0 });

    // 1. The retired server-side save endpoint rejects BYOK persistence.
    const badPut = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/groq", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ key: "invalid-groq-key-1234" }),
      }),
      { params: Promise.resolve({ provider: "groq" }) },
    );
    expect(badPut.status).toBe(410);
    expect((await badPut.json()).code).toBe("BYOK_LOCAL_ONLY");

    // 2. Valid-looking server-side key saves are also rejected; GET remains empty.
    const putGroq = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/groq", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ key: "gsk_userSecretKey9876" }),
      }),
      { params: Promise.resolve({ provider: "groq" }) },
    );
    expect(putGroq.status).toBe(410);

    const putGemini = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/gemini", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ key: "AIzaSyUserGeminiKey4321" }),
      }),
      { params: Promise.resolve({ provider: "gemini" }) },
    );
    expect(putGemini.status).toBe(410);

    const listKeys = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers: u.rawHeaders }),
    );
    expect(listKeys.status).toBe(200);
    const listBody = (await listKeys.json()) as {
      keys: {
        groq: { set: boolean; last4: string | null };
        gemini: { set: boolean; last4: string | null };
      };
      storage: string;
    };
    expect(listBody.storage).toBe("local-only");
    expect(listBody.keys.groq.set).toBe(false);
    expect(listBody.keys.groq.last4).toBeNull();
    expect(listBody.keys.gemini.set).toBe(false);
    expect(listBody.keys.gemini.last4).toBeNull();
    expect(JSON.stringify(listBody)).not.toContain("gsk_userSecretKey9876");
    expect(JSON.stringify(listBody)).not.toContain("AIzaSyUserGeminiKey4321");

    // The current key-list API exposes no server-side BYOK rows or plaintext secrets.
    const testGroq = await keyTestPOST(
      new NextRequest("http://localhost:3000/api/keys/groq/test", {
        method: "POST",
        headers: u.rawHeaders,
      }),
      { params: Promise.resolve({ provider: "groq" }) },
    );
    expect(testGroq.status).toBe(410);

    // 3. Create MANUAL job on free plan -> upload -> transcribe with real-key fetch proving ONLY user key is sent
    const mp4 = buildFakeMp4();
    const jobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceName: "manual-byok.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 180,
          lang: "my",
          localByokKeys: { geminiApiKey: "AIzaSyUserGeminiKey4321", groqKey: "gsk_userSecretKey9876", sttProvider: "groq", sttApiKey: "gsk_userSecretKey9876" },
        }),
      }),
    );
    expect(jobRes.status).toBe(201);
    const { job } = (await jobRes.json()) as { job: { id: string } };
    jobIds.push(job.id);

    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...u.rawHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    const seenAuthHeaders: string[] = [];
    const customFetch = (async (_url: unknown, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (auth) seenAuthHeaders.push(auth);
      return new Response(
        JSON.stringify({
          language: "en",
          segments: [{ start: 0, end: 3, text: "First BYOK segment" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const customAi = createAiRegistry({ aiMock: false, fetchImpl: customFetch });
    const out = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, ai: customAi, aiMock: true },
    });
    expect(out.status).toBe("AWAITING_TRANSLATION");
    expect(seenAuthHeaders).toContain("Bearer gsk_userSecretKey9876");

    const evs = await mockPrisma.jobEvent.findMany({ where: { jobId: job.id } });
    expect(
      evs.some(
        (e) =>
          e.stage === "transcribe" &&
          (e.meta as { provider?: string; usedUserKey?: boolean } | null)?.provider === "user-groq" &&
          (e.meta as { usedUserKey?: boolean } | null)?.usedUserKey === true,
      ),
    ).toBe(true);

    // 4. Gemini copy-paste prompt + submit manual translation -> DONE with translated SRT
    const promptRes = await translateWithKeyPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/manual/translate-with-key`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ style: "literal", localByokKeys: { geminiApiKey: "AIzaSyUserGeminiKey4321" } }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(promptRes.status).toBe(200);
    const promptBody = (await promptRes.json()) as { prompt: string; input: { segments: unknown[] } };
    expect(promptBody.prompt).toContain("First BYOK segment");
    expect(promptBody.input.segments).toHaveLength(1);

    const pasteRes = await manualTranslationPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/manual/translation`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          rawJson: '```json\n{"segments":[{"i":0,"text":"ပထမဆုံး BYOK စာကြောင်း"}]}\n```',
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(pasteRes.status).toBe(200);
    const doneBody = (await pasteRes.json()) as { job: { status: string; hasSrt: boolean; hasPostKit: boolean } };
    expect(doneBody.job.status).toBe("DONE");
    expect(doneBody.job.hasSrt).toBe(true);
    expect(doneBody.job.hasPostKit).toBe(true);

    // 5. Manual quote & usage endpoints + key delete
    const qRes = await quoteGET(
      new NextRequest("http://localhost:3000/api/manual/quote?seconds=300", {
        headers: u.rawHeaders,
      }),
    );
    expect(qRes.status).toBe(200);
    expect((await qRes.json()).creditsIfManaged).toBe(5);

    const useRes = await usageGET(
      new NextRequest("http://localhost:3000/api/manual/usage", { headers: u.rawHeaders }),
    );
    expect(useRes.status).toBe(200);
    expect((await useRes.json()).month.jobs).toBe(1);

    const delGroq = await keyDELETE(
      new NextRequest("http://localhost:3000/api/keys/groq", {
        method: "DELETE",
        headers: u.rawHeaders,
      }),
      { params: Promise.resolve({ provider: "groq" }) },
    );
    expect(delGroq.status).toBe(200);
    const keysAfterDelete = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers: u.rawHeaders }),
    );
    expect(keysAfterDelete.status).toBe(200);
    expect((await keysAfterDelete.json()).keys.groq.set).toBe(false);
  });

  it("supports all modes and re-render without credit deductions", async () => {
    const u = await seedSessionUser({ email: "studio@example.com", planId: "studio", credits: 40 });

    // Voice preview returns playable audio bytes
    const vRes = await voicePreviewPOST(
      new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ voiceId: "my-nilar", lang: "my" }),
      }),
    );
    expect(vRes.status).toBe(200);
    expect(vRes.headers.get("content-type")).toMatch(/^audio\//);
    expect((await vRes.arrayBuffer()).byteLength).toBeGreaterThan(44);

    // Save & read Studio Look preferences
    const putPref = await prefsPUT(
      new NextRequest("http://localhost:3000/api/me/preferences", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ locale: "en", font: "pyidaungsu", quality: "720p" }),
      }),
    );
    expect(putPref.status).toBe(200);
    const getPref = await prefsGET(
      new NextRequest("http://localhost:3000/api/me/preferences", { headers: u.rawHeaders }),
    );
    expect((await getPref.json()).prefs.font).toBe("pyidaungsu");

    // Run PRO job to DONE via server render fallback
    const mp4 = buildFakeMp4();
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          mode: "PRO",
          sourceKind: "VIDEO",
          sourceName: "pro-rerender.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 120,
          lang: "my",
          voiceId: "my-nilar",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };
    jobIds.push(job.id);

    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...u.rawHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    const reviewOut = await runJobPipeline(job.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(reviewOut.status).toBe("AWAITING_REVIEW");

    await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    const pipeOut = await runJobPipeline(job.id, {
      startStage: "tts",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(pipeOut.status).toBe("AWAITING_BROWSER_RENDER");

    await browserFallbackPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/render/fallback`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ reason: "TEST_SERVER", failedPath: "browser-hw" }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );

    const renderDone = await runJobPipeline(job.id, {
      startStage: "render",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(renderDone.status).toBe("DONE");

    const creditsBeforeRerender = (await mockPrisma.user.findUnique({ where: { id: u.user.id } }))?.credits;
    expect(creditsBeforeRerender).toBe(40); // Job lifecycle no longer debits credits.

    // Re-render Look -> 9:16 + 720p + pyidaungsu + zero extra credit deduction
    const rerenderRes = await rerenderPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/rerender`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          look: {
            ...DEFAULT_LOOK,
            ratio: "9:16",
            quality: "720p",
            fontId: "pyidaungsu",
          },
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(rerenderRes.status).toBe(200);
    const rerenderBody = (await rerenderRes.json()) as { job: { status: string; look: { ratio: string } } };
    expect(rerenderBody.job.status).toBe("DONE");
    expect(rerenderBody.job.look.ratio).toBe("9:16");
    expect((await mockPrisma.user.findUnique({ where: { id: u.user.id } }))?.credits).toBe(40);

    // Storage listing & cleanup on expired job -> RERENDER_UNAVAILABLE (409)
    const stRes = await storageGET(
      new NextRequest("http://localhost:3000/api/storage", { headers: u.rawHeaders }),
    );
    expect(stRes.status).toBe(200);
    expect((await stRes.json()).videos).toHaveLength(1);

    await mockPrisma.job.update({
      where: { id: job.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const cleanRes = await storageCleanupPOST(
      new NextRequest("http://localhost:3000/api/storage/cleanup", {
        method: "POST",
        headers: u.rawHeaders,
      }),
    );
    expect(cleanRes.status).toBe(200);
    expect((await cleanRes.json()).cleanedJobs).toBe(1);

    const failRerender = await rerenderPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/rerender`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ look: DEFAULT_LOOK }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(failRerender.status).toBe(409);
    expect((await failRerender.json()).code).toBe("RERENDER_UNAVAILABLE");
  });

  it("runs SUBTITLE and AI modes and accepts request-local BYOK in MANUAL mode", async () => {
    const u = await seedSessionUser({ email: "allmodes@example.com", planId: "starter", credits: 20 });
    const g1 = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/groq", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ key: "gsk_shouldNeverBeUsedInAiMode1234" }),
      }),
      { params: Promise.resolve({ provider: "groq" }) },
    );
    expect(g1.status).toBe(410);
    const g2 = await keyPUT(
      new NextRequest("http://localhost:3000/api/keys/gemini", {
        method: "PUT",
        headers: u.headers,
        body: JSON.stringify({ key: "AIzaSySavedManualKey9999" }),
      }),
      { params: Promise.resolve({ provider: "gemini" }) },
    );
    expect(g2.status).toBe(410);

    const mp4 = buildFakeMp4();

    // 1. SUBTITLE mode completes straight to DONE
    const subRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          sourceName: "sub.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 60,
          lang: "my",
        }),
      }),
    );
    const { job: subJob } = (await subRes.json()) as { job: { id: string } };
    jobIds.push(subJob.id);
    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${subJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...u.rawHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: subJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${subJob.id}/source/complete`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: subJob.id }) },
    );
    const subOut = await runJobPipeline(subJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(subOut.status).toBe("DONE");
    const subRow = await mockPrisma.job.findUnique({ where: { id: subJob.id } });
    expect(subRow?.srtPath).toBeTruthy();
    expect(subRow?.outputPath).toBeTruthy();

    // 2. AI mode never records usedUserKey=true even when user has BYOK keys saved (Invariant I2)
    const aiRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          sourceName: "ai.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 60,
          lang: "my",
          voiceId: "my-nilar",
        }),
      }),
    );
    const { job: aiJob } = (await aiRes.json()) as { job: { id: string } };
    jobIds.push(aiJob.id);
    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...u.rawHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/source/complete`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    const aiReviewOut = await runJobPipeline(aiJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(aiReviewOut.status).toBe("AWAITING_REVIEW");

    await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/review`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );

    const aiOut = await runJobPipeline(aiJob.id, {
      startStage: "tts",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(aiOut.status).toBe("AWAITING_BROWSER_RENDER");
    const aiEvs = await mockPrisma.jobEvent.findMany({ where: { jobId: aiJob.id } });
    expect(
      aiEvs.some((e) => (e.meta as { usedUserKey?: boolean } | null)?.usedUserKey === true),
    ).toBe(false);

    // 3. MANUAL mode with runWithSavedKey=true translates & finishes DONE
    const manRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceName: "manual-auto.mp4",
          sourceSize: mp4.byteLength,
          sourceSeconds: 60,
          lang: "my",
          localByokKeys: { geminiApiKey: "AIzaSySavedManualKey9999", groqKey: "gsk_shouldNeverBeUsedInAiMode1234", sttProvider: "groq", sttApiKey: "gsk_shouldNeverBeUsedInAiMode1234" },
        }),
      }),
    );
    const { job: manJob } = (await manRes.json()) as { job: { id: string } };
    jobIds.push(manJob.id);
    await sourcePUT(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/source?offset=0`, {
        method: "PUT",
        headers: { ...u.rawHeaders, "Content-Type": "application/octet-stream" },
        body: mp4,
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );
    await sourceCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/source/complete`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ size: mp4.byteLength }),
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );
    const manPaused = await runJobPipeline(manJob.id, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(manPaused.status).toBe("AWAITING_TRANSLATION");

    const autoRes = await translateWithKeyPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/manual/translate-with-key`, {
        method: "POST",
        headers: u.headers,
        body: JSON.stringify({ style: "recap", runWithSavedKey: true, localByokKeys: { geminiApiKey: "AIzaSySavedManualKey9999" } }),
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );
    const autoBody = (await autoRes.json()) as { job: { status: string; hasSrt: boolean }; usedUserKey: boolean };
    expect({ status: autoRes.status, body: autoBody }).toMatchObject({
      status: 200,
      body: { usedUserKey: true, job: { status: "DONE", hasSrt: true } },
    });
  });

  it("keeps 100% i18n key parity across my and en locales (Q18)", () => {
    const enKeys = flattenKeys(enJson as unknown as Record<string, unknown>);
    const myKeys = flattenKeys(myJson as unknown as Record<string, unknown>);
    expect(myKeys).toEqual(enKeys);
  });
});

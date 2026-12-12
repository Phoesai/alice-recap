import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { createAiRegistry } from "@alice/ai";
import { resolveSafeStoragePath, runJobPipeline, storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { getRuntimeEnvValue: async (name: string) => process.env[name], prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as voicesGET } from "@/app/api/voices/route";
import {
  GET as voiceProfilesGET,
  POST as voiceProfilesPOST,
} from "@/app/api/voices/profiles/route";
import { DELETE as voiceProfileDELETE } from "@/app/api/voices/profiles/[id]/route";
import { POST as voicePreviewPOST } from "@/app/api/voices/preview/route";
import { POST as uploadInitPOST } from "@/app/api/sources/upload/route";
import { PUT as uploadChunkPUT } from "@/app/api/sources/upload/[sourceId]/route";
import {
  GET as sourcePrepareGET,
  POST as sourcePreparePOST,
} from "@/app/api/sources/[sourceId]/prepare/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobGET } from "@/app/api/jobs/[id]/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { POST as manualTranslatePOST } from "@/app/api/jobs/[id]/manual/translation/route";
import { POST as renderFallbackPOST } from "@/app/api/jobs/[id]/render/fallback/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "aa11bb22cc33dd44ee55ff6677889900";

function fakeMp4Bytes(len = 4096): Buffer {
  const buf = Buffer.alloc(len);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

async function seedUser(opts: { email: string; planId?: string; credits?: number }) {
  const user = await mockPrisma.user.create({
    data: {
      email: opts.email,
      passwordHash: await hashPassword("Password123!"),
      planId: opts.planId ?? "starter",
      credits: opts.credits ?? 30,
    },
  });
  if ((opts.credits ?? 30) > 0) {
    await mockPrisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: "TOPUP",
        amount: opts.credits ?? 30,
        balanceAfter: opts.credits ?? 30,
        idempotencyKey: `seed:${user.id}`,
        note: "Test opening credits",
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
    sid,
    cookieHeader: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
    jsonHeaders: {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    },
  };
}

describe("All 5 modes (SUBTITLE, AI, PRO, MANUAL, DUBBING) + UserVoiceProfile CRUD & preview", () => {
  const createdJobs: string[] = [];
  const createdUsers: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const jid of createdJobs.splice(0)) {
      await storage.removeJobDir(jid);
    }
    for (const uid of createdUsers.splice(0)) {
      await fs
        .rm(resolveSafeStoragePath(`sources/${uid}`), { recursive: true, force: true })
        .catch(() => {});
    }
  });

  async function uploadPreparedVideo(auth: Awaited<ReturnType<typeof seedUser>>, name: string) {
    const mp4 = fakeMp4Bytes();
    const initRes = await uploadInitPOST(
      new NextRequest("http://localhost:3000/api/sources/upload", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          fileName: name,
          size: mp4.byteLength,
          sourceKind: "VIDEO",
          durationSeconds: 120,
        }),
      }),
    );
    expect(initRes.status).toBe(201);
    const { source } = (await initRes.json()) as { source: { sourceId: string } };

    const putRes = await uploadChunkPUT(
      new NextRequest(
        `http://localhost:3000/api/sources/upload/${encodeURIComponent(source.sourceId)}?offset=0&complete=1`,
        {
          method: "PUT",
          headers: {
            Cookie: auth.cookieHeader,
            [CSRF_HEADER]: CSRF,
            "Content-Type": "application/octet-stream",
          },
          body: new Uint8Array(mp4),
        },
      ),
      { params: Promise.resolve({ sourceId: source.sourceId }) },
    );
    expect(putRes.status).toBe(200);
    return source.sourceId;
  }

  it("supports UserVoiceProfile CRUD, IDOR isolation, /api/voices listing, and /api/voices/preview", async () => {
    const owner = await seedUser({ email: "vp-owner@example.com" });
    const other = await seedUser({ email: "vp-other@example.com" });
    createdUsers.push(owner.user.id, other.user.id);

    // Create saved profile
    const createRes = await voiceProfilesPOST(
      new NextRequest("http://localhost:3000/api/voices/profiles", {
        method: "POST",
        headers: owner.jsonHeaders,
        body: JSON.stringify({
          name: "Heroine Clone",
          gender: "FEMALE",
          provider: "edge",
          externalVoiceId: "my-MM-NilarNeural",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { voiceProfile: { id: string; name: string } };
    expect(created.voiceProfile.name).toBe("Heroine Clone");

    // GET /api/voices/profiles lists owner's profiles
    const listOwn = await voiceProfilesGET(
      new NextRequest("http://localhost:3000/api/voices/profiles", {
        headers: { Cookie: owner.cookieHeader },
      }),
    );
    expect(listOwn.status).toBe(200);
    const ownData = (await listOwn.json()) as { voiceProfiles: Array<{ id: string }> };
    expect(ownData.voiceProfiles.some((p) => p.id === created.voiceProfile.id)).toBe(true);

    // GET /api/voices includes voiceProfiles when authenticated, empty when unauthenticated
    const voicesAuth = await voicesGET(
      new NextRequest("http://localhost:3000/api/voices?lang=my", {
        headers: { Cookie: owner.cookieHeader },
      }),
    );
    const voicesAuthJson = (await voicesAuth.json()) as {
      voices: Array<{ id: string }>;
      voiceProfiles: Array<{ id: string }>;
    };
    expect(voicesAuthJson.voices.length).toBeGreaterThan(0);
    expect(voicesAuthJson.voiceProfiles.some((p) => p.id === created.voiceProfile.id)).toBe(true);

    const voicesAnon = await voicesGET(new NextRequest("http://localhost:3000/api/voices?lang=my"));
    const voicesAnonJson = (await voicesAnon.json()) as { voiceProfiles: unknown[] };
    expect(voicesAnonJson.voiceProfiles).toEqual([]);

    // POST /api/voices/preview works with saved profile ID
    const previewRes = await voicePreviewPOST(
      new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: owner.jsonHeaders,
        body: JSON.stringify({ voiceId: created.voiceProfile.id, lang: "my" }),
      }),
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("content-type")).toMatch(/^audio\//);

    // Other user cannot delete owner's voice profile (IDOR -> 404)
    const idorDelete = await voiceProfileDELETE(
      new NextRequest(`http://localhost:3000/api/voices/profiles/${created.voiceProfile.id}`, {
        method: "DELETE",
        headers: other.jsonHeaders,
      }),
      { params: Promise.resolve({ id: created.voiceProfile.id }) },
    );
    expect(idorDelete.status).toBe(404);

    // Owner deletes cleanly
    const okDelete = await voiceProfileDELETE(
      new NextRequest(`http://localhost:3000/api/voices/profiles/${created.voiceProfile.id}`, {
        method: "DELETE",
        headers: owner.jsonHeaders,
      }),
      { params: Promise.resolve({ id: created.voiceProfile.id }) },
    );
    expect(okDelete.status).toBe(200);
  });

  async function runAndWaitSourcePrep(
    auth: Awaited<ReturnType<typeof seedUser>>,
    sourceId: string,
    mode: "DUBBING" | "PRO",
    lang: "my" | "en" = "my",
  ) {
    const prepRes = await sourcePreparePOST(
      new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({ mode, lang }),
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect([200, 202]).toContain(prepRes.status);
    let prepPayload = (await prepRes.json()) as {
      prep: {
        status: string;
        clipCount?: number;
        dubbingCues?: Array<{
          index: number;
          start: number;
          end: number;
          speaker: "MALE" | "FEMALE" | "NARRATOR";
          originalText: string;
          translatedText: string;
        }>;
      };
    };
    for (
      let i = 0;
      i < 60 && (!prepPayload.prep || prepPayload.prep.status === "RUNNING");
      i += 1
    ) {
      await new Promise((r) => setTimeout(r, 30));
      const pollRes = await sourcePrepareGET(
        new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`, {
          headers: { Cookie: auth.cookieHeader },
        }),
        { params: Promise.resolve({ sourceId }) },
      );
      if (pollRes.ok) {
        const nextPayload = (await pollRes.json()) as typeof prepPayload;
        if (nextPayload?.prep) {
          prepPayload = nextPayload;
        }
      }
    }
    return prepPayload.prep!;
  }

  it("prepares & runs DUBBING mode end-to-end with Male/Female speakers, review edits, and 1 credit/min charge", async () => {
    const auth = await seedUser({ email: "dub-user@example.com", credits: 20 });
    createdUsers.push(auth.user.id);
    const sourceId = await uploadPreparedVideo(auth, "drama-scene.mp4");

    // Step 2/3 prep generates dubbingCues
    const prep = await runAndWaitSourcePrep(auth, sourceId, "DUBBING", "my");
    expect(prep.status).toBe("READY");
    expect(Array.isArray(prep.dubbingCues)).toBe(true);
    expect(prep.dubbingCues!.length).toBeGreaterThan(0);

    // Submit DUBBING job
    const cues = prep.dubbingCues!;
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          mode: "DUBBING",
          sourceKind: "VIDEO",
          preparedSourceId: sourceId,
          sourceName: "drama-scene.mp4",
          sourceSeconds: 120,
          lang: "my",
          dubbingVoices: {
            maleVoiceId: "my-MM-ThihaNeural",
            femaleVoiceId: "my-MM-NilarNeural",
            duckOriginalAudio: true,
          },
          dubbingCues: cues,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string; mode: string; creditsHeld: number } };
    createdJobs.push(job.id);
    expect(job.mode).toBe("DUBBING");
    expect(job.creditsHeld).toBe(2); // 120s * 1 credit/min = 2

    const ai = createAiRegistry({ aiMock: true });
    const spySynth = vi.spyOn(ai, "synthesizeTts");
    const result = await runJobPipeline(job.id, {
      deps: { db: prisma as never, ai, aiMock: true },
    });
    expect(result.status).toBe("DONE");
    expect(spySynth).toHaveBeenCalled();

    const detailRes = await jobGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, {
        headers: { Cookie: auth.cookieHeader },
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    const detail = (await detailRes.json()) as {
      job: { status: string; creditsCharged: number; hasVideo: boolean; hasSrt: boolean };
      dubbingCues: Array<{ speaker: string }>;
    };
    expect(detail.job.status).toBe("DONE");
    expect(detail.job.creditsCharged).toBe(2);
    expect(detail.job.hasVideo).toBe(true);
    expect(detail.job.hasSrt).toBe(true);
    expect(detail.dubbingCues.length).toBe(cues.length);
  });

  it("audits SUBTITLE, AI, PRO (clipCount + server fallback), and MANUAL modes in one matrix", async () => {
    const auth = await seedUser({ email: "all-modes@example.com", credits: 30 });
    createdUsers.push(auth.user.id);

    // 1. SUBTITLE (0.5 credits/min, keeps original audio, server renders captions + Look)
    const subSrc = await uploadPreparedVideo(auth, "sub-test.mp4");
    const subCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          preparedSourceId: subSrc,
          sourceSeconds: 120,
          lang: "my",
        }),
      }),
    );
    const { job: subJob } = (await subCreate.json()) as { job: { id: string } };
    createdJobs.push(subJob.id);
    const subDone = await runJobPipeline(subJob.id, { deps: { db: prisma as never, aiMock: true } });
    expect(subDone.status).toBe("DONE");
    const subRow = await mockPrisma.job.findUnique({ where: { id: subJob.id } });
    expect(subRow?.creditsCharged).toBe(1); // ceil(2 * 0.5) = 1

    // 2. AI (1 credit/min, AWAITING_REVIEW -> approve -> AWAITING_BROWSER_RENDER -> server fallback DONE)
    const aiSrc = await uploadPreparedVideo(auth, "ai-test.mp4");
    const aiCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          preparedSourceId: aiSrc,
          sourceSeconds: 120,
          lang: "my",
          voiceId: "my-nilar",
        }),
      }),
    );
    const { job: aiJob } = (await aiCreate.json()) as { job: { id: string } };
    createdJobs.push(aiJob.id);
    const aiReviewPause = await runJobPipeline(aiJob.id, { deps: { db: prisma as never, aiMock: true } });
    expect(aiReviewPause.status).toBe("AWAITING_REVIEW");

    const aiApprove = await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/review`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    expect(aiApprove.status).toBe(200);
    const aiBrowser = await runJobPipeline(aiJob.id, {
      startStage: "tts",
      deps: { db: prisma as never, aiMock: true },
    });
    expect(aiBrowser.status).toBe("AWAITING_BROWSER_RENDER");
    const aiFallbackRes = await renderFallbackPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${aiJob.id}/render/fallback`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({ reason: "TEST_SERVER_RENDER", failedPath: "unknown" }),
      }),
      { params: Promise.resolve({ id: aiJob.id }) },
    );
    expect(aiFallbackRes.status).toBe(202);
    const aiDone = await runJobPipeline(aiJob.id, {
      startStage: "render",
      deps: { db: prisma as never, aiMock: true },
    });
    expect(aiDone.status).toBe("DONE");
    const aiRow = await mockPrisma.job.findUnique({ where: { id: aiJob.id } });
    expect(aiRow?.creditsCharged).toBe(2);

    // 3. PRO (1 credit/min, exposes clipCount in prep + PublicJob)
    const proSrc = await uploadPreparedVideo(auth, "pro-test.mp4");
    const proPrep = await runAndWaitSourcePrep(auth, proSrc, "PRO", "my");
    expect(proPrep.clipCount).toBeGreaterThan(0);

    const proCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          mode: "PRO",
          sourceKind: "VIDEO",
          preparedSourceId: proSrc,
          sourceSeconds: 120,
          lang: "my",
          voiceId: "my-nilar",
        }),
      }),
    );
    const { job: proJob } = (await proCreate.json()) as { job: { id: string } };
    createdJobs.push(proJob.id);
    const proPause = await runJobPipeline(proJob.id, { deps: { db: prisma as never, aiMock: true } });
    expect(proPause.status).toBe("AWAITING_REVIEW");
    await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${proJob.id}/review`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: proJob.id }) },
    );
    const proBrowser = await runJobPipeline(proJob.id, {
      startStage: "tts",
      deps: { db: prisma as never, aiMock: true },
    });
    expect(proBrowser.status).toBe("AWAITING_BROWSER_RENDER");
    const proFallbackRes = await renderFallbackPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${proJob.id}/render/fallback`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({ reason: "TEST_SERVER_RENDER", failedPath: "unknown" }),
      }),
      { params: Promise.resolve({ id: proJob.id }) },
    );
    expect(proFallbackRes.status).toBe(202);
    const proDone = await runJobPipeline(proJob.id, {
      startStage: "render",
      deps: { db: prisma as never, aiMock: true },
    });
    expect(proDone.status).toBe("DONE");
    const proDetailRes = await jobGET(
      new NextRequest(`http://localhost:3000/api/jobs/${proJob.id}`, {
        headers: { Cookie: auth.cookieHeader },
      }),
      { params: Promise.resolve({ id: proJob.id }) },
    );
    const proDetail = (await proDetailRes.json()) as { job: { clipCount: number; creditsCharged: number } };
    expect(proDetail.job.clipCount).toBeGreaterThan(0);
    expect(proDetail.job.creditsCharged).toBe(2);

    // 4. MANUAL (0 credits, AWAITING_TRANSLATION -> submit translated SRT -> DONE)
    const manSrc = await uploadPreparedVideo(auth, "manual-test.mp4");
    const manCreate = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          mode: "MANUAL",
          sourceKind: "VIDEO",
          preparedSourceId: manSrc,
          sourceSeconds: 120,
          lang: "my",
        }),
      }),
    );
    const { job: manJob } = (await manCreate.json()) as { job: { id: string } };
    createdJobs.push(manJob.id);
    const manPause = await runJobPipeline(manJob.id, { deps: { db: prisma as never, aiMock: true } });
    expect(manPause.status).toBe("AWAITING_TRANSLATION");
    const transRes = await manualTranslatePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${manJob.id}/manual/translation`, {
        method: "POST",
        headers: auth.jsonHeaders,
        body: JSON.stringify({
          rawJson: "1\n00:00:00,000 --> 00:00:03,000\nမင်္ဂလာပါ\n",
        }),
      }),
      { params: Promise.resolve({ id: manJob.id }) },
    );
    expect(transRes.status).toBe(200);
    const transJson = (await transRes.json()) as { job: { status: string; creditsCharged: number } };
    expect(transJson.job.status).toBe("DONE");
    expect(transJson.job.creditsCharged).toBe(0);
  });
});

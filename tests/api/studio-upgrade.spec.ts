import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_LOOK } from "@alice/core/look";
import { hashPassword } from "@alice/core/passwords";
import { resolveBgmInputSpec, storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as movieContextPOST } from "@/app/api/sources/movie-context/route";
import { GET as bgmPreviewGET } from "@/app/api/bgm/preview/route";
import { POST as voicePreviewPOST } from "@/app/api/voices/preview/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobDetailGET } from "@/app/api/jobs/[id]/route";
import { GET as keysGET } from "@/app/api/keys/route";
import { POST as jobCondensePOST } from "@/app/api/jobs/[id]/condense/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

async function mkAuth(email: string, credits = 30) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      planId: "studio",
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

describe("Studio UX & Pipeline Upgrade APIs", () => {
  const createdJobIds: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const id of createdJobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("resolves bundled royalty-free BGM WAV files and serves /api/bgm/preview", async () => {
    for (const preset of [
      "horror-ambient",
      "romance-piano",
      "action-pulse",
      "mystery-pad",
    ] as const) {
      const spec = await resolveBgmInputSpec(preset, 0.25, 20);
      expect(spec?.type).toBe("file");

      const res = await bgmPreviewGET(
        new NextRequest(`http://localhost:3000/api/bgm/preview?preset=${preset}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("audio/wav");
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
    }

    const legacy = await bgmPreviewGET(
      new NextRequest("http://localhost:3000/api/bgm/preview?preset=suspense"),
    );
    expect(legacy.status).toBe(200);

    const invalid = await bgmPreviewGET(
      new NextRequest("http://localhost:3000/api/bgm/preview?preset=none"),
    );
    expect(invalid.status).toBe(400);
  });

  it("supports movie context lookup and genre-aware /api/voices/preview", async () => {
    const auth = await mkAuth("vibe@example.com");

    const ctxRes = await movieContextPOST(
      new NextRequest("http://localhost:3000/api/sources/movie-context", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({ title: "The.Room.Below.2026.1080p.mp4" }),
      }),
    );
    expect(ctxRes.status).toBe(200);
    const ctxBody = (await ctxRes.json()) as {
      movieContext: { title: string; suggestedTone: string; suggestedBgm: string };
    };
    expect(ctxBody.movieContext.title).toBe("The Room Below 2026");
    expect(ctxBody.movieContext.suggestedTone).toBe("horror");
    expect(ctxBody.movieContext.suggestedBgm).toBe("horror-ambient");

    const horrorPreview = await voicePreviewPOST(
      new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          voiceId: "my-nilar",
          lang: "my",
          voiceGenre: "horror",
          speechRate: 1.0,
        }),
      }),
    );
    expect(horrorPreview.status).toBe(200);
    expect(horrorPreview.headers.get("X-Voice-Genre")).toBe("horror");
    expect(horrorPreview.headers.get("X-Voice-Pitch")).toBe("0");
    expect(horrorPreview.headers.get("X-Voice-Rate")).toBe("0.92");
    const horrorBuf = await horrorPreview.arrayBuffer();

    const enHorrorPreview = await voicePreviewPOST(
      new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          voiceId: "en-jenny",
          lang: "en",
          voiceGenre: "horror",
          speechRate: 1.0,
        }),
      }),
    );
    expect(enHorrorPreview.status).toBe(200);
    expect(enHorrorPreview.headers.get("X-Voice-Genre")).toBe("horror");
    expect(enHorrorPreview.headers.get("X-Voice-Pitch")).toBe("-8");

    const actionPreview = await voicePreviewPOST(
      new NextRequest("http://localhost:3000/api/voices/preview", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          voiceId: "my-nilar",
          lang: "my",
          voiceGenre: "action",
          speechRate: 1.25,
        }),
      }),
    );
    expect(actionPreview.status).toBe(200);
    expect(actionPreview.headers.get("X-Voice-Genre")).toBe("action");
    expect(Number(actionPreview.headers.get("X-Voice-Rate"))).toBeGreaterThan(1.2);
    expect(horrorBuf.byteLength).not.toBe((await actionPreview.arrayBuffer()).byteLength);
  });

  it("blocks expired licenses and a third device on protected job creation", async () => {
    const expired = await mkAuth("expired-license@example.com");
    await mockPrisma.user.update({
      where: { id: expired.user.id },
      data: { licenseStatus: "ACTIVE", licensePlan: "PASS_30D", licenseExpiresAt: new Date(Date.now() - 1_000) },
    });
    const expiredRes = await jobsPOST(new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST", headers: expired.headers, body: JSON.stringify({ mode: "AI", sourceKind: "VIDEO" }),
    }));
    expect(expiredRes.status).toBe(403);
    expect((await expiredRes.json()).code).toBe("LICENSE_EXPIRED");
    expect((await mockPrisma.user.findUnique({ where: { id: expired.user.id } }))?.licenseStatus).toBe("EXPIRED");

    const third = await mkAuth("third-device@example.com");
    await mockPrisma.user.update({
      where: { id: third.user.id },
      data: { registeredDevices: [
        { deviceId: "device-one", label: "one", lastSeenAt: new Date().toISOString() },
        { deviceId: "device-two", label: "two", lastSeenAt: new Date().toISOString() },
      ] },
    });
    const thirdRes = await jobsPOST(new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST", headers: { ...third.headers, "x-alice-device-id": "device-three" },
      body: JSON.stringify({ mode: "AI", sourceKind: "VIDEO" }),
    }));
    expect(thirdRes.status).toBe(403);
    expect((await thirdRes.json()).code).toBe("DEVICE_LIMIT_REACHED");
  });

  it("admits licensed zero-credit BYOK jobs without charging or persisting keys", async () => {
    const auth = await mkAuth("zero-credit-byok@example.com", 0);
    const response = await jobsPOST(new NextRequest("http://localhost:3000/api/jobs", {
      method: "POST",
      headers: auth.headers,
      body: JSON.stringify({
        mode: "AI", accountMode: "byok", sourceKind: "VIDEO", sourceName: "byok.mp4", sourceSize: 2048,
        localByokKeys: { geminiApiKey: "ephemeral-gemini-key-not-persisted", sttProvider: "none" },
      }),
    }));
    expect(response.status).toBe(201);
    const { job } = await response.json();
    expect(job.creditsHeld).toBe(0);
    expect((await mockPrisma.user.findUnique({ where: { id: auth.user.id } }))?.credits).toBe(0);
    expect(await mockPrisma.ledgerEntry.findMany({ where: { userId: auth.user.id } })).toHaveLength(0);

    const keysRes = await keysGET(
      new NextRequest("http://localhost:3000/api/keys", { headers: auth.headers }),
    );
    expect(keysRes.status).toBe(200);
    const keysData = await keysRes.json();
    expect(keysData.storage).toBe("local-only");
    expect(keysData.keys.gemini.set).toBe(false);
    expect(JSON.stringify(keysData)).not.toContain("ephemeral-gemini-key-not-persisted");
  });

  it("detects duration mismatch in review, condenses script, and saves extend_video mode", async () => {
    const auth = await mkAuth("advisor@example.com");

    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          sourceName: "long-narration.mp4",
          sourceSize: 4096,
          sourceSeconds: 20,
          lang: "my",
          voiceId: "my-nilar",
          movieTitle: "The Room Below (2026)",
          look: {
            ...DEFAULT_LOOK,
            subtitleLang: "dual",
            voiceGenre: "horror",
            speechRate: 1.0,
            bgm: { preset: "horror-ambient", volume: 0.25, autoDuck: true },
          },
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };
    createdJobIds.push(job.id);

    const longLine = "ဒီဇာတ်ကားထဲမှာ အဓိကဇာတ်ကောင်ဟာ အောက်ထပ်အခန်းထဲကို ဝင်သွားခဲ့ပြီး ထူးဆန်းတဲ့အသံတွေ ကြားခဲ့ရပါတယ်။ ".repeat(4);
    await mockPrisma.job.update({
      where: { id: job.id },
      data: {
        status: "AWAITING_REVIEW",
        stage: "tts",
        script: {
          movieTitle: "The Room Below (2026)",
          segments: [
            { start: 0, end: 10, text: "He enters the room below.", translated: longLine },
            { start: 10, end: 20, text: "Strange voices echo.", translated: longLine },
          ],
          recap: {
            keep: [{ start: 0, end: 20 }],
            order: [0],
            title: "အောက်ထပ်အခန်း (၂၀၂၆)",
            hook: "မထင်မှတ်ထားတဲ့ အဖြစ်အပျက်",
          },
          reviewed: false,
        },
      },
    });

    const detailRes = await jobDetailGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, { headers: auth.rawHeaders }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      reviewSummary: {
        estimatedSeconds: number;
        durationMismatch: { exceedsThreshold: boolean; recommendedSpeechRate: number };
      };
    };
    expect(detail.reviewSummary.durationMismatch.exceedsThreshold).toBe(true);
    expect(detail.reviewSummary.durationMismatch.recommendedSpeechRate).toBeGreaterThanOrEqual(1.1);

    const condenseRes = await jobCondensePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/condense`, {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({ targetDurationSec: 20 }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(condenseRes.status).toBe(200);
    const condensed = (await condenseRes.json()) as {
      job: { status: string };
      segments: Array<{ translated?: string }>;
      reviewSummary: { estimatedSeconds: number };
    };
    expect(condensed.job.status).toBe("AWAITING_REVIEW");
    expect((condensed.segments[0]?.translated ?? "").length).toBeLessThan(longLine.length);
    expect(condensed.reviewSummary.estimatedSeconds).toBeLessThan(detail.reviewSummary.estimatedSeconds);

    const saveRes = await jobReviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          action: "save",
          speechRate: 1.25,
          durationFitMode: "extend_video",
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(saveRes.status).toBe(200);
    const savedBody = (await saveRes.json()) as {
      job: { look: { speechRate: number; durationFitMode: string } };
    };
    expect(savedBody.job.look.speechRate).toBe(1.25);
    expect(savedBody.job.look.durationFitMode).toBe("extend_video");
  });
});

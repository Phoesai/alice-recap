import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as jobsGET, POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as jobGET, DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import { POST as jobCancelPOST } from "@/app/api/jobs/[id]/cancel/route";
import { GET as sourceGET, PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";
import { GET as jobEventsGET } from "@/app/api/jobs/[id]/events/route";
import { POST as jobProcessPOST } from "@/app/api/jobs/[id]/process/route";
import { POST as jobRetryPOST } from "@/app/api/jobs/[id]/retry/route";
import { POST as jobReviewPOST } from "@/app/api/jobs/[id]/review/route";
import { GET as jobDownloadUrlGET } from "@/app/api/jobs/[id]/download-url/route";
import { GET as jobDownloadGET } from "@/app/api/jobs/[id]/download/route";
import { GET as jobSourceUrlGET } from "@/app/api/jobs/[id]/source-url/route";
import { GET as jobSourceMediaGET } from "@/app/api/jobs/[id]/source-media/route";
import { POST as jobRenderFallbackPOST } from "@/app/api/jobs/[id]/render/fallback/route";
import { POST as browserUploadPOST } from "@/app/api/jobs/[id]/browser-render/upload/route";
import { POST as browserCompletePOST } from "@/app/api/jobs/[id]/browser-render/complete/route";
import { POST as ordersPOST } from "@/app/api/orders/route";
import { POST as orderProofPOST } from "@/app/api/orders/[id]/proof/route";
import { POST as orderMockPOST } from "@/app/api/orders/[id]/card-mock/route";
import { POST as jobRerenderPOST } from "@/app/api/jobs/[id]/rerender/route";
import { POST as manualTranslationPOST } from "@/app/api/jobs/[id]/manual/translation/route";
import { POST as manualTranslateKeyPOST } from "@/app/api/jobs/[id]/manual/translate-with-key/route";
import { DEFAULT_LOOK } from "@alice/core/look";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

async function mkUserSession(email: string) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
    },
  });
  const sid = createHash("sha256").update(email).digest("hex");
  await mockPrisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { user, sid };
}

describe("IDOR protection on /api/jobs/* (§15.3(3))", () => {
  beforeEach(() => {
    mockPrisma.__reset();
  });

  it("returns 404 when User B reads, uploads to, completes, cancels, or deletes User A's job", async () => {
    const a = await mkUserSession("alice@example.com");
    const b = await mkUserSession("bob@example.com");

    // Even if caller injects userId: b.user.id in body, server binds job to authenticated User A
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          userId: b.user.id,
          mode: "MANUAL",
          sourceKind: "VIDEO",
          sourceSeconds: 60,
          lang: "my",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string } };
    const storedJob = await mockPrisma.job.findUnique({ where: { id: job.id } });
    expect(storedJob?.userId).toBe(a.user.id);

    const bHeaders = {
      Cookie: `${SESSION_COOKIE}=${b.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // User B lists jobs -> sees 0
    const bList = await jobsGET(
      new NextRequest("http://localhost:3000/api/jobs", { headers: bHeaders }),
    );
    expect((await bList.json()).items).toHaveLength(0);

    // Every single [id] route returns 404 JOB_NOT_FOUND to User B even when
    // server fallback is disabled; ownership must be checked before capability flags.
    const previousServerFfmpegFlag = process.env.ENABLE_SERVER_FFMPEG;
    process.env.ENABLE_SERVER_FFMPEG = "false";
    const params = Promise.resolve({ id: job.id });
    let idorResponses: Response[];
    try {
      idorResponses = await Promise.all([
      jobGET(new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, { headers: bHeaders }), {
        params,
      }),
      jobDELETE(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}`, {
          method: "DELETE",
          headers: bHeaders,
        }),
        { params },
      ),
      jobCancelPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/cancel`, {
          method: "POST",
          headers: bHeaders,
        }),
        { params },
      ),
      sourceGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source`, { headers: bHeaders }),
        { params },
      ),
      sourcePUT(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source?offset=0`, {
          method: "PUT",
          headers: { ...bHeaders, "Content-Type": "application/octet-stream" },
          body: Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
        }),
        { params },
      ),
      sourceCompletePOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source/complete`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ size: 12 }),
        }),
        { params },
      ),
      jobEventsGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/events`, { headers: bHeaders }),
        { params },
      ),
      jobProcessPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/process`, {
          method: "POST",
          headers: bHeaders,
        }),
        { params },
      ),
      jobRetryPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/retry`, {
          method: "POST",
          headers: bHeaders,
        }),
        { params },
      ),
      jobReviewPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "approve" }),
        }),
        { params },
      ),
      jobDownloadUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=part&part=1`, {
          headers: bHeaders,
        }),
        { params },
      ),
      jobDownloadUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=srt`, {
          headers: bHeaders,
        }),
        { params },
      ),
      jobSourceUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source-url`, {
          headers: bHeaders,
        }),
        { params },
      ),
      jobRenderFallbackPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/render/fallback`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "idor" }),
        }),
        { params },
      ),
      browserUploadPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/browser-render/upload`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "video/mp4" },
          body: Buffer.from([1, 2, 3, 4]),
        }),
        { params },
      ),
      browserCompletePOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/browser-render/complete`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ bytes: 4, sha256: "a".repeat(64) }),
        }),
        { params },
      ),
      ]);
    } finally {
      if (previousServerFfmpegFlag === undefined) delete process.env.ENABLE_SERVER_FFMPEG;
      else process.env.ENABLE_SERVER_FFMPEG = previousServerFfmpegFlag;
    }
    for (const res of idorResponses) {
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("JOB_NOT_FOUND");
    }

    // §15.3 #6: User A creates a real signed download URL; User B steals it -> 403 FORBIDDEN
    await mockPrisma.job.update({
      where: { id: job.id },
      data: { srtPath: `jobs/${job.id}/subtitles.srt`, status: "AWAITING_BROWSER_RENDER" },
    });
    const aUrlRes = await jobDownloadUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=srt`, {
        headers: { Cookie: `${SESSION_COOKIE}=${a.sid}` },
      }),
      { params },
    );
    expect(aUrlRes.status).toBe(200);
    const { url } = (await aUrlRes.json()) as { url: string };

    const stolenRes = await jobDownloadGET(
      new NextRequest(`http://localhost:3000${url}`, { headers: bHeaders }),
      { params },
    );
    expect(stolenRes.status).toBe(403);
    expect((await stolenRes.json()).code).toBe("FORBIDDEN");

    const aSrcRes = await jobSourceUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source-url`, {
        headers: { Cookie: `${SESSION_COOKIE}=${a.sid}` },
      }),
      { params },
    );
    expect(aSrcRes.status).toBe(200);
    const { videoUrl } = (await aSrcRes.json()) as { videoUrl: string };

    const stolenSrc = await jobSourceMediaGET(
      new NextRequest(`http://localhost:3000${videoUrl}`, { headers: bHeaders }),
      { params },
    );
    expect(stolenSrc.status).toBe(403);
    expect((await stolenSrc.json()).code).toBe("FORBIDDEN");

    // User B cannot upload proof or mock-pay User A's order (404 ORDER_NOT_FOUND)
    const ordRes = await ordersPOST(
      new NextRequest("http://localhost:3000/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ planId: "starter", method: "KPAY", currency: "MMK" }),
      }),
    );
    expect(ordRes.status).toBe(201);
    const { order } = (await ordRes.json()) as { order: { id: string } };

    const bProof = await orderProofPOST(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/proof`, {
        method: "POST",
        headers: bHeaders,
        body: new FormData(),
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    expect(bProof.status).toBe(404);
    expect((await bProof.json()).code).toBe("ORDER_NOT_FOUND");

    process.env.PAYMENTS_MOCK = "true";
    const bMock = await orderMockPOST(
      new NextRequest(`http://localhost:3000/api/orders/${order.id}/card-mock`, {
        method: "POST",
        headers: bHeaders,
      }),
      { params: Promise.resolve({ id: order.id }) },
    );
    delete process.env.PAYMENTS_MOCK;
    expect(bMock.status).toBe(404);
    expect((await bMock.json()).code).toBe("ORDER_NOT_FOUND");

    // User B cannot re-render, translate, or export prompt for User A's job (404 JOB_NOT_FOUND)
    for (const m6Res of await Promise.all([
      jobRerenderPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/rerender`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ look: DEFAULT_LOOK }),
        }),
        { params },
      ),
      manualTranslationPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/manual/translation`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ rawJson: '{"segments":[{"i":0,"text":"hijack"}]}' }),
        }),
        { params },
      ),
      manualTranslateKeyPOST(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/manual/translate-with-key`, {
          method: "POST",
          headers: { ...bHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ style: "literal" }),
        }),
        { params },
      ),
    ])) {
      expect(m6Res.status).toBe(404);
      expect((await m6Res.json()).code).toBe("JOB_NOT_FOUND");
    }
  });
});

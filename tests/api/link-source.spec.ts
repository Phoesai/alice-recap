import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { detectLinkPlatform } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as jobsPOST } from "@/app/api/jobs/route";
import { DELETE as jobDELETE } from "@/app/api/jobs/[id]/route";
import { POST as linkPOST } from "@/app/api/sources/link/route";
import { GET as linkSourceGET, DELETE as linkSourceDELETE } from "@/app/api/sources/link/[sourceId]/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "0123456789abcdef0123456789abcdef";

async function mkSession(email: string, credits = 20) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "starter",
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
  return { user, sid };
}

describe("Step 1 Video Link Inspection, Pre-Download, Preview & IDOR", () => {
  let tmpStorage: string;
  const createdJobIds: string[] = [];

  beforeEach(async () => {
    mockPrisma.__reset();
    tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), "alice-link-src-"));
    process.env.STORAGE_ROOT = tmpStorage;
    process.env.AI_MOCK = "true";
  });

  afterAll(async () => {
    if (tmpStorage) {
      await fs.rm(tmpStorage, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("detects YouTube, TikTok, and Facebook URLs accurately", () => {
    expect(detectLinkPlatform("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("YouTube");
    expect(detectLinkPlatform("https://youtu.be/dQw4w9WgXcQ")).toBe("YouTube");
    expect(detectLinkPlatform("https://www.tiktok.com/@alice/video/123456")).toBe("TikTok");
    expect(detectLinkPlatform("https://fb.watch/abc123/")).toBe("Facebook");
  });

  it("inspects link, downloads in Step 1, streams preview with Range 206, enforces IDOR, and creates job with preparedSourceId", async () => {
    const a = await mkSession("link-alice@example.com", 20);
    const b = await mkSession("link-bob@example.com", 20);

    const aHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${a.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };
    const bHeaders = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${b.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // 1. Inspect before download confirmation
    const inspectRes = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          action: "inspect",
        }),
      }),
    );
    expect(inspectRes.status).toBe(200);
    const inspectJson = (await inspectRes.json()) as { platform: string; title: string | null };
    expect(inspectJson.platform).toBe("YouTube");

    // 2. Confirm download in Step 1
    const dlRes = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          action: "download",
        }),
      }),
    );
    expect(dlRes.status).toBe(202);
    const { source } = (await dlRes.json()) as { source: { sourceId: string; status: string } };
    expect(source.sourceId).toMatch(/^src_/);

    // A burst of immediate Node/Vitest polls must see the durable initial record,
    // even while the background download may be refreshing its metadata.
    const initialPolls = await Promise.all(
      Array.from({ length: 8 }, () =>
        linkSourceGET(
          new NextRequest(`http://localhost:3000/api/sources/link/${source.sourceId}`, {
            headers: aHeaders,
          }),
          { params: Promise.resolve({ sourceId: source.sourceId }) },
        ),
      ),
    );
    expect(initialPolls.map((poll) => poll.status)).toEqual(Array(8).fill(200));

    // Wait briefly for async mock download to complete
    let readySource: { status: string; bytes: number | null; durationSeconds: number | null } | null = null;
    for (let i = 0; i < 30; i += 1) {
      const poll = await linkSourceGET(
        new NextRequest(`http://localhost:3000/api/sources/link/${source.sourceId}`, {
          headers: aHeaders,
        }),
        { params: Promise.resolve({ sourceId: source.sourceId }) },
      );
      expect(poll.status).toBe(200);
      const body = (await poll.json()) as {
        source: { status: string; bytes: number | null; durationSeconds: number | null };
      };
      if (body.source.status === "READY") {
        readySource = body.source;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(readySource?.status).toBe("READY");
    expect((readySource?.bytes ?? 0) > 0).toBe(true);

    // 3. Stream Step 1 video preview with HTTP 206 Range
    const previewRes = await linkSourceGET(
      new NextRequest(`http://localhost:3000/api/sources/link/${source.sourceId}?preview=1`, {
        headers: { ...aHeaders, Range: "bytes=0-127" },
      }),
      { params: Promise.resolve({ sourceId: source.sourceId }) },
    );
    expect(previewRes.status).toBe(206);
    expect(previewRes.headers.get("content-range")).toMatch(/^bytes 0-127\//);

    // 4. IDOR: User B cannot view, preview, delete, or submit User A's prepared source
    const bGet = await linkSourceGET(
      new NextRequest(`http://localhost:3000/api/sources/link/${source.sourceId}`, {
        headers: bHeaders,
      }),
      { params: Promise.resolve({ sourceId: source.sourceId }) },
    );
    expect(bGet.status).toBe(404);

    const bDelete = await linkSourceDELETE(
      new NextRequest(`http://localhost:3000/api/sources/link/${source.sourceId}`, {
        method: "DELETE",
        headers: bHeaders,
      }),
      { params: Promise.resolve({ sourceId: source.sourceId }) },
    );
    expect(bDelete.status).toBe(404);

    const bJob = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: bHeaders,
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          preparedSourceId: source.sourceId,
          lang: "my",
        }),
      }),
    );
    expect(bJob.status).toBe(404);

    // 5. User A proceeds from Step 2 (e.g. SUBTITLE) through Step 5 using preparedSourceId
    const createRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: aHeaders,
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          preparedSourceId: source.sourceId,
          lang: "my",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      job: { id: string; status: string; sourceKind: string; sourceSize: number | null };
      upload: { mode: string };
    };
    createdJobIds.push(created.job.id);
    expect(created.upload.mode).toBe("prepared");
    expect(created.job.sourceKind).toBe("VIDEO");
    expect(created.job.status).toBe("QUEUED");
    expect((created.job.sourceSize ?? 0) > 0).toBe(true);

    // Wait briefly for inline runner and clean up job cleanly
    await new Promise((r) => setTimeout(r, 150));
    await jobDELETE(
      new NextRequest(`http://localhost:3000/api/jobs/${created.job.id}`, {
        method: "DELETE",
        headers: aHeaders,
      }),
      { params: Promise.resolve({ id: created.job.id }) },
    );
  });

  it("canonicalizes Step 1 links, returns resolvedUrl in inspect & download JSON, and rejects SSRF targets with 422", async () => {
    const u = await mkSession("link-canon@example.com", 20);
    const headers = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${u.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    const inspectXhs = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "https://www.xiaohongshu.com/discovery/item/65a1b2c3d4?xsec_token=tok_keep&xhsshare=drop",
          action: "inspect",
        }),
      }),
    );
    expect(inspectXhs.status).toBe(200);
    const inspectBody = (await inspectXhs.json()) as {
      url: string;
      resolvedUrl: string;
      platform: string;
    };
    expect(inspectBody.platform).toBe("RedNote");
    expect(inspectBody.resolvedUrl).toBe(
      "https://www.xiaohongshu.com/explore/65a1b2c3d4?xsec_token=tok_keep",
    );
    expect(inspectBody.url).toBe(inspectBody.resolvedUrl);

    const dlTikTok = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "https://www.tiktok.com/@creator/video/7400001?_t=tracking&_r=1",
          action: "download",
        }),
      }),
    );
    expect(dlTikTok.status).toBe(202);
    const dlBody = (await dlTikTok.json()) as {
      resolvedUrl: string;
      source: { sourceId: string; url: string; resolvedUrl: string };
    };
    expect(dlBody.resolvedUrl).toBe("https://www.tiktok.com/@creator/video/7400001");
    expect(dlBody.source.url).toBe("https://www.tiktok.com/@creator/video/7400001");
    expect(dlBody.source.resolvedUrl).toBe("https://www.tiktok.com/@creator/video/7400001");

    // Wait briefly so background mock completes cleanly before tmp cleanup
    await new Promise((r) => setTimeout(r, 80));

    const ssrfRes = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "http://127.0.0.1:8080/internal",
          action: "inspect",
        }),
      }),
    );
    expect(ssrfRes.status).toBe(422);
    const ssrfJson = (await ssrfRes.json()) as {
      logs?: Array<{ level: string; step: string; detail: string }>;
    };
    expect(Array.isArray(ssrfJson.logs)).toBe(true);
    expect((ssrfJson.logs ?? []).some((l) => l.level === "error")).toBe(true);
  });

  it("streams structured sanitized logs during link download polling and on failure", async () => {
    const u = await mkSession("link-logs@example.com", 20);
    const headers = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE}=${u.sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
    };

    // Inspect returns telemetry logs without leaking cookies
    const inspectRes = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          action: "inspect",
          cookiesText: "SAPISID=super_secret_sapisid_999",
        }),
      }),
    );
    expect(inspectRes.status).toBe(200);
    const inspectData = (await inspectRes.json()) as {
      logs?: Array<{ ts: string; level: string; step: string; detail: string }>;
    };
    expect(Array.isArray(inspectData.logs)).toBe(true);
    expect(JSON.stringify(inspectData.logs)).not.toContain("super_secret_sapisid_999");

    // Trigger mocked IP-blocked failure and verify FAILED state + logs
    const failRes = await linkPOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=ip-blocked",
          action: "download",
          cookiesText: "SAPISID=secret_should_never_appear_in_logs",
        }),
      }),
    );
    expect(failRes.status).toBe(202);
    const { source: initialFailSrc } = (await failRes.json()) as {
      source: { sourceId: string };
    };

    let failedBody: {
      logs?: Array<{ ts: string; level: string; step: string; detail: string }>;
      source: {
        status: string;
        errorCode: string | null;
        errorMessage: string | null;
        logs?: Array<{ ts: string; level: string; step: string; detail: string }>;
      };
    } | null = null;

    for (let i = 0; i < 30; i += 1) {
      const poll = await linkSourceGET(
        new NextRequest(`http://localhost:3000/api/sources/link/${initialFailSrc.sourceId}`, {
          headers,
        }),
        { params: Promise.resolve({ sourceId: initialFailSrc.sourceId }) },
      );
      const body = (await poll.json()) as typeof failedBody;
      if (body?.source.status === "FAILED") {
        failedBody = body;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(failedBody?.source.status).toBe("FAILED");
    expect(failedBody?.source.errorCode).toBe("LINK_IP_BLOCKED");
    expect(Array.isArray(failedBody?.logs)).toBe(true);
    expect((failedBody?.logs ?? []).some((l) => l.level === "error")).toBe(true);
    expect(JSON.stringify(failedBody)).not.toContain("secret_should_never_appear_in_logs");
  });
});

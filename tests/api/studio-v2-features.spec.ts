import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { renderThumbnailJpeg, resolveSafeStoragePath } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as cookiesGET, POST as cookiesPOST, DELETE as cookiesDELETE } from "@/app/api/sources/cookies/route";
import { POST as hooksPOST } from "@/app/api/studio/hooks/route";
import { POST as backgroundPOST } from "@/app/api/studio/background/route";
import { POST as coverPOST } from "@/app/api/studio/cover/route";
import { GET as posterGET } from "@/app/api/look/poster/route";
import { GET as jobDownloadGET } from "@/app/api/jobs/[id]/download/route";
import { createDownloadToken } from "@/lib/download-token";
import { clearUserSourceCookies } from "@/lib/source-cookies";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

function webpBytes(): Uint8Array {
  return Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x00\x00\x00\x00");
}

describe("Studio Step 1 cookies + Step 4 hooks, background & AI cover APIs", () => {
  const createdUsers: string[] = [];
  const createdJobs: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const uid of createdUsers.splice(0)) {
      await clearUserSourceCookies(uid);
      await fs.rm(resolveSafeStoragePath(`posters/${uid}`), { recursive: true, force: true }).catch(() => {});
    }
    for (const jid of createdJobs.splice(0)) {
      await fs.rm(resolveSafeStoragePath(`jobs/${jid}`), { recursive: true, force: true }).catch(() => {});
    }
  });

  async function mkSession(email: string) {
    const user = await mockPrisma.user.create({
      data: { email, passwordHash: await hashPassword("Password123!"), role: "USER" },
    });
    createdUsers.push(user.id);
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
      sid,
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

  it("saves, checks status without leaking secrets, and clears temporary user cookies", async () => {
    const auth = await mkSession("cookie-user@example.com");

    const initGet = await cookiesGET(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        headers: { Cookie: `${SESSION_COOKIE}=${auth.sid}` },
      }),
    );
    expect(initGet.status).toBe(200);
    expect(await initGet.json()).toMatchObject({
      hasCookies: false,
      updatedAt: null,
      savedPlatforms: {
        youtube: false,
        tiktok: false,
        bilibili: false,
        rednote: false,
      },
    });

    const saveRes = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({ cookiesText: "SESSDATA=topsecret123; a1=abc" }),
      }),
    );
    expect(saveRes.status).toBe(200);
    expect(await saveRes.json()).toMatchObject({
      hasCookies: true,
      platform: "bilibili",
      savedPlatforms: { bilibili: true },
    });

    const statusRes = await cookiesGET(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        headers: { Cookie: `${SESSION_COOKIE}=${auth.sid}` },
      }),
    );
    const statusText = await statusRes.text();
    expect(statusText).not.toContain("topsecret123");
    expect(JSON.parse(statusText).hasCookies).toBe(true);

    const delRes = await cookiesDELETE(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "DELETE",
        headers: auth.rawHeaders,
      }),
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).hasCookies).toBe(false);
  });

  it("generates contextual 9:16 hooks via /api/studio/hooks and uploads WebP background via /api/studio/background", async () => {
    const auth = await mkSession("hooks-bg@example.com");

    const hookRes = await hooksPOST(
      new NextRequest("http://localhost:3000/api/studio/hooks", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          title: "The Room Below",
          lang: "my",
          variation: 0,
          movieContext: {
            title: "The Room Below",
            genre: "horror",
            vibeSummary: "Tense basement horror",
            toneKeywords: ["dark", "suspense"],
            suggestedTone: "horror",
            suggestedBgm: "horror-ambient",
            characters: ["Elena"],
            source: "mock",
          },
        }),
      }),
    );
    expect(hookRes.status).toBe(200);
    const hookJson = (await hookRes.json()) as {
      titleTag: string;
      hookLine1: string;
      hookLine2: string;
    };
    expect(hookJson.titleTag).toBe("The Room Below");
    expect(hookJson.hookLine1.length).toBeGreaterThan(4);
    expect(hookJson.hookLine2.length).toBeGreaterThan(4);

    const form = new FormData();
    form.append("file", new File([webpBytes()], "bg.webp", { type: "image/webp" }));
    const bgRes = await backgroundPOST(
      new NextRequest("http://localhost:3000/api/studio/background", {
        method: "POST",
        headers: auth.rawHeaders,
        body: form,
      }),
    );
    expect(bgRes.status).toBe(201);
    const bgJson = (await bgRes.json()) as {
      bgImagePath: string;
      previewUrl: string;
      format: string;
    };
    expect(bgJson.format).toBe("webp");
    expect(bgJson.bgImagePath).toMatch(new RegExp(`^posters/${auth.user.id}/bg_.+\\.webp$`));

    const previewGet = await posterGET(
      new NextRequest(`http://localhost:3000${bgJson.previewUrl}`, {
        headers: { Cookie: `${SESSION_COOKIE}=${auth.sid}` },
      }),
    );
    expect(previewGet.status).toBe(200);
    expect(previewGet.headers.get("content-type")).toBe("image/webp");
  });

  it("generates AI cover via /api/studio/cover and saves it as downloadable job Cover Thumbnail", async () => {
    const auth = await mkSession("aicover@example.com");

    const coverRes = await coverPOST(
      new NextRequest("http://localhost:3000/api/studio/cover", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          title: "The Room Below",
          lang: "my",
          hookLine1: "တံခါးနောက်ကွယ်က လျှို့ဝှက်ချက်",
          customPrompt: "foggy red cellar doorway",
          movieContext: {
            title: "The Room Below",
            genre: "horror",
            vibeSummary: "Dark haunted house mystery",
            toneKeywords: ["dark", "suspense"],
            suggestedTone: "horror",
            suggestedBgm: "horror-ambient",
            characters: ["Elena"],
            source: "mock",
          },
        }),
      }),
    );
    expect(coverRes.status).toBe(201);
    const coverJson = (await coverRes.json()) as {
      bgImagePath: string;
      previewUrl: string;
      provider: string;
    };
    expect(coverJson.bgImagePath).toMatch(new RegExp(`^posters/${auth.user.id}/cover_.+\\.png$`));

    const jobId = `job_cover_${Date.now()}`;
    createdJobs.push(jobId);
    const thumbRel = `jobs/${jobId}/thumb.jpg`;
    await renderThumbnailJpeg({
      sourceAbsPath: null,
      outThumbAbsPath: resolveSafeStoragePath(thumbRel),
      coverBgAbsPath: resolveSafeStoragePath(coverJson.bgImagePath),
      aiMock: true,
    });

    await mockPrisma.job.create({
      data: {
        id: jobId,
        userId: auth.user.id,
        mode: "AI",
        status: "DONE",
        sourceKind: "VIDEO",
        sourceName: "the-room-below.mp4",
        thumbPath: thumbRel,
      },
    });

    const { token: dlToken } = createDownloadToken({
      jobId,
      userId: auth.user.id,
      kind: "thumb",
    });
    const dlRes = await jobDownloadGET(
      new NextRequest(
        `http://localhost:3000/api/jobs/${jobId}/download?kind=thumb&token=${encodeURIComponent(dlToken)}`,
        { headers: { Cookie: `${SESSION_COOKIE}=${auth.sid}` } },
      ),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("image/png");
    const dlBytes = Buffer.from(await dlRes.arrayBuffer());
    const coverDiskBytes = await fs.readFile(resolveSafeStoragePath(coverJson.bgImagePath));
    expect(dlBytes.equals(coverDiskBytes)).toBe(true);
  });
});

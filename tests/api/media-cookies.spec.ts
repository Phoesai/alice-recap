import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { defaultMediaTools } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import {
  DELETE as cookiesDELETE,
  GET as cookiesGET,
  POST as cookiesPOST,
} from "@/app/api/sources/cookies/route";
import { POST as linkPOST } from "@/app/api/sources/link/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import { clearUserSourceCookies, readUserSourceCookies } from "@/lib/source-cookies";

const CSRF = "0123456789abcdef0123456789abcdef";

describe("Persistent multi-platform UserMediaCookie DB storage & /api/sources/cookies", () => {
  const createdUsers: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const TRACKED_ENV = [
    "YOUTUBE_COOKIES_B64",
    "TIKTOK_COOKIES_B64",
    "BILIBILI_COOKIES_B64",
    "REDNOTE_COOKIES_B64",
    "MEDIA_COOKIES_B64",
  ] as const;

  beforeEach(() => {
    mockPrisma.__reset();
    for (const k of TRACKED_ENV) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(async () => {
    for (const uid of createdUsers.splice(0)) {
      await clearUserSourceCookies(uid);
    }
    for (const k of TRACKED_ENV) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  async function mkSession(email: string) {
    const user = await mockPrisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword("secret-pass-123"),
        credits: 20,
        planId: "starter",
      },
    });
    createdUsers.push(user.id);
    const sid = `sess_${user.id}_${Date.now()}`;
    await mockPrisma.session.create({
      data: {
        id: sid,
        userId: user.id,
        expiresAt: new Date(Date.now() + 3600_000),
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

  it("persists encrypted per-platform cookies in DB, exposes saved/env badges, and enforces auth + CSRF", async () => {
    // Requires authentication & CSRF
    const unauthGet = await cookiesGET(new NextRequest("http://localhost:3000/api/sources/cookies"));
    expect(unauthGet.status).toBe(401);

    const auth = await mkSession("persistent-cookies@example.com");

    const noCsrfPost = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${auth.sid}`,
        },
        body: JSON.stringify({ cookieText: "sessionid=tt_secret" }),
      }),
    );
    expect(noCsrfPost.status).toBe(403);

    // Server env badge reflection
    process.env.YOUTUBE_COOKIES_B64 = Buffer.from("SAPISID=yt_env_1", "utf8").toString("base64");

    const initStatus = await cookiesGET(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        headers: { Cookie: `${SESSION_COOKIE}=${auth.sid}` },
      }),
    );
    expect(initStatus.status).toBe(200);
    expect(await initStatus.json()).toMatchObject({
      hasCookies: false,
      savedPlatforms: { youtube: false, tiktok: false, bilibili: false, rednote: false },
      envConfigured: { youtube: true, tiktok: false, bilibili: false, rednote: false },
    });

    // Save TikTok cookie persistently via { platform: "auto", cookieText }
    const ttSave = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          platform: "auto",
          cookieText: "sessionid=tt_super_secret; tt_webid=987654",
          persist: true,
        }),
      }),
    );
    expect(ttSave.status).toBe(200);
    const ttSaveJson = await ttSave.json();
    expect(ttSaveJson).toMatchObject({
      hasCookies: true,
      platform: "tiktok",
      persisted: true,
      savedPlatforms: { youtube: false, tiktok: true, bilibili: false, rednote: false },
      envConfigured: { youtube: true, tiktok: false, bilibili: false, rednote: false },
    });

    // DB stores ciphertext only (never plaintext)
    const dbRow = await mockPrisma.userMediaCookie.findUnique({
      where: { userId_platform: { userId: auth.user.id, platform: "tiktok" } },
    });
    expect(dbRow).not.toBeNull();
    expect(dbRow!.encryptedValue.startsWith("v1:")).toBe(true);
    expect(dbRow!.encryptedValue).not.toContain("tt_super_secret");

    // Round-trip read decrypts properly for TikTok URLs and returns null for unconfigured RedNote
    const decryptedTikTok = await readUserSourceCookies(
      auth.user.id,
      "https://www.tiktok.com/@creator/video/7400001",
    );
    expect(decryptedTikTok).toContain(".tiktok.com\tTRUE\t/\tTRUE\t");
    expect(decryptedTikTok).toContain("\tsessionid\ttt_super_secret");
    expect(
      await readUserSourceCookies(auth.user.id, "https://www.xiaohongshu.com/explore/123"),
    ).toBeNull();

    // Save temporary (persist: false) RedNote cookie without writing UserMediaCookie DB row
    const xhsSave = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: auth.headers,
        body: JSON.stringify({
          platform: "auto",
          cookieText: "a1=xhs_temp_only; web_session=ws_temp",
          persist: false,
        }),
      }),
    );
    expect(xhsSave.status).toBe(200);
    expect(await xhsSave.json()).toMatchObject({
      hasCookies: true,
      platform: "rednote",
      persisted: false,
      savedPlatforms: { youtube: false, tiktok: true, bilibili: false, rednote: true },
    });
    const xhsDbRow = await mockPrisma.userMediaCookie.findUnique({
      where: { userId_platform: { userId: auth.user.id, platform: "rednote" } },
    });
    expect(xhsDbRow).toBeNull();

    // Delete single platform (rednote) leaves tiktok intact
    const delRedNote = await cookiesDELETE(
      new NextRequest("http://localhost:3000/api/sources/cookies?platform=rednote", {
        method: "DELETE",
        headers: auth.rawHeaders,
      }),
    );
    expect(delRedNote.status).toBe(200);
    expect(await delRedNote.json()).toMatchObject({
      hasCookies: true,
      savedPlatforms: { youtube: false, tiktok: true, bilibili: false, rednote: false },
    });

    // Delete all
    const delAll = await cookiesDELETE(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "DELETE",
        headers: auth.rawHeaders,
      }),
    );
    expect(delAll.status).toBe(200);
    expect(await delAll.json()).toMatchObject({
      hasCookies: false,
      savedPlatforms: { youtube: false, tiktok: false, bilibili: false, rednote: false },
    });
  });

  it("supports multipart cookies.txt upload with multi-platform Netscape splitting", async () => {
    const auth = await mkSession("multipart-cookies@example.com");
    const netscapeContent = [
      "# Netscape HTTP Cookie File",
      ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tyt_multi",
      ".bilibili.com\tTRUE\t/\tTRUE\t1999999999\tSESSDATA\tbili_multi",
    ].join("\n");

    const form = new FormData();
    form.append("file", new File([netscapeContent], "cookies.txt", { type: "text/plain" }));
    form.append("platform", "auto");
    form.append("persist", "true");

    const uploadRes = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: auth.rawHeaders,
        body: form,
      }),
    );
    expect(uploadRes.status).toBe(200);
    expect(await uploadRes.json()).toMatchObject({
      hasCookies: true,
      savedPlatforms: { youtube: true, tiktok: false, bilibili: true, rednote: false },
    });

    expect(
      await readUserSourceCookies(auth.user.id, "https://www.youtube.com/watch?v=1"),
    ).toContain("yt_multi");
    expect(
      await readUserSourceCookies(auth.user.id, "https://www.bilibili.com/video/BV1"),
    ).toContain("bili_multi");
  });

  it("applies cookie precedence (1) request -> (2) DB -> (3) env in /api/sources/link without clobbering DB", async () => {
    const auth = await mkSession("precedence-link@example.com");
    process.env.TIKTOK_COOKIES_B64 = Buffer.from("sessionid=env_tt", "utf8").toString("base64");

    const calls: Array<{ cookiesText?: string | null; dbCookiesText?: string | null }> = [];
    const spy = vi.spyOn(defaultMediaTools, "downloadLink").mockImplementation(async (opts) => {
      calls.push({ cookiesText: opts.cookiesText, dbCookiesText: opts.dbCookiesText });
      const fsMod = await import("node:fs/promises");
      const pathMod = await import("node:path");
      await fsMod.mkdir(pathMod.dirname(opts.outAbsPath), { recursive: true });
      await fsMod.writeFile(opts.outAbsPath, Buffer.alloc(64));
      return { durationSeconds: 45, hasAudio: true, hasVideo: true, format: "mp4" };
    });

    try {
      // Case A: Only env var configured -> request=null, db=null (env resolved inside downloadLink)
      const resEnv = await linkPOST(
        new NextRequest("http://localhost:3000/api/sources/link", {
          method: "POST",
          headers: auth.headers,
          body: JSON.stringify({
            url: "https://www.tiktok.com/@creator/video/7400001",
            action: "download",
          }),
        }),
      );
      expect(resEnv.status).toBe(202);
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 1_000 });
      expect(calls.at(-1)?.cookiesText).toBeNull();
      expect(calls.at(-1)?.dbCookiesText).toBeNull();

      // Case B: Save encrypted DB cookie -> dbCookiesText populated
      await cookiesPOST(
        new NextRequest("http://localhost:3000/api/sources/cookies", {
          method: "POST",
          headers: auth.headers,
          body: JSON.stringify({
            platform: "tiktok",
            cookieText: "sessionid=db_tt_secret",
            persist: true,
          }),
        }),
      );

      const resDb = await linkPOST(
        new NextRequest("http://localhost:3000/api/sources/link", {
          method: "POST",
          headers: auth.headers,
          body: JSON.stringify({
            url: "https://www.tiktok.com/@creator/video/7400002",
            action: "download",
          }),
        }),
      );
      expect(resDb.status).toBe(202);
      await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 1_000 });
      expect(calls.at(-1)?.cookiesText).toBeNull();
      expect(calls.at(-1)?.dbCookiesText).toContain("db_tt_secret");

      // Case C: One-off Step 1 request cookie overrides DB cookie AND does not overwrite DB
      const resReq = await linkPOST(
        new NextRequest("http://localhost:3000/api/sources/link", {
          method: "POST",
          headers: auth.headers,
          body: JSON.stringify({
            url: "https://www.tiktok.com/@creator/video/7400003",
            action: "download",
            cookiesText: "  sessionid=oneoff_tt_req  ",
          }),
        }),
      );
      expect(resReq.status).toBe(202);
      await vi.waitFor(() => expect(calls).toHaveLength(3), { timeout: 1_000 });
      expect(calls.at(-1)?.cookiesText).toBe("sessionid=oneoff_tt_req");
      expect(calls.at(-1)?.dbCookiesText).toBeNull();

      // DB cookie remains intact (still db_tt_secret, not overwritten by oneoff_tt_req)
      const persisted = await readUserSourceCookies(
        auth.user.id,
        "https://www.tiktok.com/@creator/video/7400003",
      );
      expect(persisted).toContain("db_tt_secret");
      expect(persisted).not.toContain("oneoff_tt_req");
    } finally {
      spy.mockRestore();
    }
  });
});

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { runJobPipeline, storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return {
    prisma: createMockPrisma(),
    getRuntimeEnvValue: async (name: string) => process.env[name],
  };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as jobsGET } from "@/app/api/jobs/route";
import { DELETE as tgLinkDELETE, GET as tgLinkGET, POST as tgLinkPOST } from "@/app/api/telegram/link/route";
import { POST as tgWebhookPOST } from "@/app/api/telegram/webhook/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "abcdef9876543210abcdef9876543210";
const TG_SECRET = "tg-webhook-test-secret-012345";

function buildFakeMp4(size = 4096): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

async function seedUser(email: string, credits = 20, planId = "starter") {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      planId,
      credits,
    },
  });
  await mockPrisma.ledgerEntry.create({
    data: {
      userId: user.id,
      type: "TOPUP",
      amount: credits,
      balanceAfter: credits,
      idempotencyKey: `seed:${user.id}`,
      note: "Seed credits",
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
      Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
      [CSRF_HEADER]: CSRF,
      "Content-Type": "application/json",
    },
  };
}

describe("Telegram Bot Webhook & Web Sync Integration", () => {
  const jobIds: string[] = [];
  const origEnv = { ...process.env };
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    mockPrisma.__reset();
    process.env.TELEGRAM_WEBHOOK_SECRET = TG_SECRET;
    process.env.TELEGRAM_BOT_TOKEN = "123456:mock-bot-token";
    process.env.TELEGRAM_BOT_USERNAME = "AliceRecapTestBot";
    process.env.AI_MOCK = "true";
  });

  afterEach(async () => {
    globalThis.fetch = origFetch;
    process.env = { ...origEnv };
    for (const id of jobIds.splice(0)) {
      await storage.removeJobDir(id);
    }
  });

  it("rejects missing or invalid X-Telegram-Bot-Api-Secret-Token", async () => {
    const badRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong-secret",
        },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(badRes.status).toBe(403);
    expect((await badRes.json()).code).toBe("AUTH_INVALID");
  });

  it("pairs Telegram chat to Web account, creates synced link/video jobs, enforces IDOR, and completes auto-server render", async () => {
    const fetchCalls: Array<{ url: string; body?: string }> = [];
    const fakeMp4 = buildFakeMp4();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
      if (url.includes("/getFile")) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { file_path: "videos/sample.mp4", file_size: fakeMp4.byteLength },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/file/bot")) {
        return new Response(new Uint8Array(fakeMp4), {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        });
      }
      return new Response(JSON.stringify({ ok: true, result: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const alice = await seedUser("tg-alice@example.com", 20);
    const bob = await seedUser("tg-bob@example.com", 20);

    // 1. Alice generates link token on Web Settings
    const tokenRes = await tgLinkPOST(
      new NextRequest("http://localhost:3000/api/telegram/link", {
        method: "POST",
        headers: alice.headers,
        body: JSON.stringify({ action: "token" }),
      }),
    );
    expect(tokenRes.status).toBe(200);
    const { token, deepLink } = (await tokenRes.json()) as { token: string; deepLink: string };
    expect(deepLink).toContain(`https://t.me/AliceRecapTestBot?start=${token}`);

    // 2. Alice sends /start <token> to Telegram Bot webhook
    const pairRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 100,
          message: {
            message_id: 1,
            chat: { id: 777001, type: "private", username: "alice_tg", first_name: "Alice" },
            text: `/start ${token}`,
          },
        }),
      }),
    );
    expect(pairRes.status).toBe(200);
    expect(await pairRes.json()).toMatchObject({ ok: true, paired: true, userId: alice.user.id });

    // Token is single-use
    const reuseRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 101,
          message: {
            message_id: 2,
            chat: { id: 888002, type: "private", username: "attacker" },
            text: `/start ${token}`,
          },
        }),
      }),
    );
    expect(await reuseRes.json()).toMatchObject({ ok: true, paired: false });

    // Web GET /api/telegram/link confirms connection
    const getLink = await tgLinkGET(
      new NextRequest("http://localhost:3000/api/telegram/link", { headers: alice.headers }),
    );
    expect((await getLink.json()).telegram).toMatchObject({
      chatId: "777001",
      username: "alice_tg",
      mode: "PRO",
    });

    // 3. Alice sends a YouTube link in Telegram -> job created & synced to Web Library
    const linkJobRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 102,
          message: {
            message_id: 10,
            chat: { id: 777001, type: "private" },
            text: "Check this out https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          },
        }),
      }),
    );
    const linkJobJson = (await linkJobRes.json()) as { ok: boolean; jobId: string };
    expect(linkJobJson.ok).toBe(true);
    jobIds.push(linkJobJson.jobId);

    // Job appears in Web /api/jobs immediately
    const webList = await jobsGET(
      new NextRequest("http://localhost:3000/api/jobs", { headers: alice.headers }),
    );
    expect((await webList.json()).items.some((j: { id: string }) => j.id === linkJobJson.jobId)).toBe(
      true,
    );

    // 4. Pipeline pauses at AWAITING_REVIEW
    const reviewPause = await runJobPipeline(linkJobJson.jobId, {
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(reviewPause.status).toBe("AWAITING_REVIEW");

    // 5. Bob links his own chat (888002) and tries IDOR callback_query against Alice's job -> denied!
    const bobTokenRes = await tgLinkPOST(
      new NextRequest("http://localhost:3000/api/telegram/link", {
        method: "POST",
        headers: bob.headers,
        body: JSON.stringify({ action: "token" }),
      }),
    );
    const { token: bobToken } = (await bobTokenRes.json()) as { token: string };
    await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 103,
          message: { message_id: 3, chat: { id: 888002, type: "private" }, text: `/start ${bobToken}` },
        }),
      }),
    );

    await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 104,
          callback_query: {
            id: "cb_idor",
            data: `approve:${linkJobJson.jobId}`,
            message: { message_id: 11, chat: { id: 888002 } },
          },
        }),
      }),
    );
    const stillWaiting = await mockPrisma.job.findUnique({ where: { id: linkJobJson.jobId } });
    expect(stillWaiting?.status).toBe("AWAITING_REVIEW");

    // 6. Alice approves via Telegram inline button -> transitions RUNNING & finishes DONE via autoServerRender
    const approveRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 105,
          callback_query: {
            id: "cb_alice_ok",
            data: `approve:${linkJobJson.jobId}`,
            message: { message_id: 11, chat: { id: 777001 } },
          },
        }),
      }),
    );
    expect(await approveRes.json()).toMatchObject({ ok: true, action: "approved" });

    const doneOut = await runJobPipeline(linkJobJson.jobId, {
      startStage: "tts",
      retryDelayMs: 0,
      deps: { db: prisma, aiMock: true },
    });
    expect(doneOut.status).toBe("DONE");

    // 7. Forwarded Telegram video file creates VIDEO job & downloads bytes into storage
    const videoRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 106,
          message: {
            message_id: 20,
            chat: { id: 777001, type: "private" },
            video: {
              file_id: "tg_file_abc123",
              file_name: "forwarded-clip.mp4",
              file_size: fakeMp4.byteLength,
              duration: 95,
              mime_type: "video/mp4",
            },
          },
        }),
      }),
    );
    const videoJson = (await videoRes.json()) as { ok: boolean; jobId: string };
    expect(videoJson.ok).toBe(true);
    jobIds.push(videoJson.jobId);
    expect(await storage.stat(`jobs/${videoJson.jobId}/source.bin`)).not.toBeNull();

    // Cancel via Telegram refunds credits cleanly
    const cancelRes = await tgWebhookPOST(
      new NextRequest("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": TG_SECRET,
        },
        body: JSON.stringify({
          update_id: 107,
          callback_query: {
            id: "cb_cancel",
            data: `cancel:${videoJson.jobId}`,
            message: { message_id: 21, chat: { id: 777001 } },
          },
        }),
      }),
    );
    expect(await cancelRes.json()).toMatchObject({ ok: true, action: "cancelled" });
    const refundedUser = await mockPrisma.user.findUnique({ where: { id: alice.user.id } });
    expect(refundedUser?.credits).toBe(20); // Telegram job lifecycle does not debit or refund credits.

    // Unlink cleanly removes pairing
    const delRes = await tgLinkDELETE(
      new NextRequest("http://localhost:3000/api/telegram/link", {
        method: "DELETE",
        headers: alice.headers,
      }),
    );
    expect(delRes.status).toBe(200);
    expect(fetchCalls.some((c) => c.url.includes("sendMessage"))).toBe(true);
  });
});

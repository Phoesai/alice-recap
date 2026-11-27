import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { vi } from "vitest";
import { encryptApiKey } from "@alice/core/crypto";
import { hashPassword } from "@alice/core/passwords";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import {
  GET as prepGET,
  POST as prepPOST,
} from "@/app/api/sources/[sourceId]/prepare/route";
import { getEncryptionSecret } from "@/lib/keys";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import { __resetSourcePrepGuardsForTests } from "@/lib/source-prep";

const CSRF = "0123456789abcdef0123456789abcdef";

function buildFakeMp4Bytes(size = 1024): Buffer {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write("ftypmp42", 4, "ascii");
  return buf;
}

async function mkSession(email: string, credits = 30, planId = "starter") {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId,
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

async function seedReadySource(storageRoot: string, userId: string, sourceId: string) {
  const dir = path.join(storageRoot, "sources", userId);
  await fs.mkdir(dir, { recursive: true });
  const mediaBuf = buildFakeMp4Bytes(2048);
  await fs.writeFile(path.join(dir, `${sourceId}.mp4`), mediaBuf);
  const now = new Date().toISOString();
  await fs.writeFile(
    path.join(dir, `${sourceId}.json`),
    JSON.stringify({
      sourceId,
      userId,
      kind: "UPLOAD",
      sourceKind: "VIDEO",
      url: "upload://sample.mp4",
      platform: "Upload",
      title: "sample.mp4",
      status: "READY",
      durationSeconds: 120,
      bytes: mediaBuf.byteLength,
      totalBytes: mediaBuf.byteLength,
      receivedBytes: mediaBuf.byteLength,
      uploadedRanges: [[0, mediaBuf.byteLength]],
      format: "mp4",
      errorCode: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    }),
    "utf8",
  );
}

function authHeaders(sid: string) {
  return {
    "Content-Type": "application/json",
    Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
    [CSRF_HEADER]: CSRF,
  };
}

async function waitPrepReady(sourceId: string, sid: string) {
  for (let i = 0; i < 200; i += 1) {
    const res = await prepGET(
      new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`, {
        headers: authHeaders(sid),
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    const body = (await res.json()) as {
      prep?: { status?: string; mode?: string; errorMessage?: string | null } | null;
    };
    if (body.prep?.status === "READY") return body.prep;
    if (body.prep?.status === "FAILED") {
      throw new Error(
        `Prep FAILED on ${sourceId}: ${body.prep.errorMessage ?? "unknown error"}`,
      );
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for prep READY on ${sourceId}`);
}

describe("Step 2/3 source-prep daily quota, cooldown, coalescing & BYOK exemption", () => {
  let tmpStorage: string;
  const origLimit = process.env.SOURCE_PREP_DAILY_LIMIT;
  const origCooldown = process.env.SOURCE_PREP_COOLDOWN_MS;

  beforeEach(async () => {
    __resetSourcePrepGuardsForTests();
    mockPrisma.__reset();
    tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), "alice-prep-quota-"));
    process.env.STORAGE_ROOT = tmpStorage;
    process.env.AI_MOCK = "true";
    process.env.SOURCE_PREP_DAILY_LIMIT = "15";
    process.env.SOURCE_PREP_COOLDOWN_MS = "1500";
  });

  afterEach(async () => {
    __resetSourcePrepGuardsForTests();
    await new Promise((r) => setTimeout(r, 30));
    if (tmpStorage) {
      await fs.rm(tmpStorage, { recursive: true, force: true }).catch(() => {});
    }
    if (origLimit === undefined) delete process.env.SOURCE_PREP_DAILY_LIMIT;
    else process.env.SOURCE_PREP_DAILY_LIMIT = origLimit;
    if (origCooldown === undefined) delete process.env.SOURCE_PREP_COOLDOWN_MS;
    else process.env.SOURCE_PREP_COOLDOWN_MS = origCooldown;
  });

  afterAll(() => {
    __resetSourcePrepGuardsForTests();
  });

  it("coalesces duplicate concurrent in-flight prep requests without double-charging quota", async () => {
    process.env.SOURCE_PREP_DAILY_LIMIT = "2";
    const { user, sid } = await mkSession("coalesce@example.com", 30);
    const srcId = "src_coalesce0001";
    await seedReadySource(tmpStorage, user.id, srcId);

    const reqA = prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${srcId}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: srcId }) },
    );
    const reqB = prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${srcId}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: srcId }) },
    );

    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect([200, 202]).toContain(resA.status);
    expect([200, 202]).toContain(resB.status);

    // Repeating same mode+lang while RUNNING also coalesces cleanly
    const resC = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${srcId}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: srcId }) },
    );
    expect([200, 202]).toContain(resC.status);

    await waitPrepReady(srcId, sid);

    // Verify daily quota only incremented once
    const day = new Date().toISOString().slice(0, 10);
    const quota = await mockPrisma.setting.findUnique({
      where: { key: `prep_quota:${user.id}:${day}` },
    });
    expect((quota?.value as { count?: number })?.count).toBe(1);

    // Re-requesting finished READY cache costs 0 quota too
    const cachedRes = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${srcId}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: srcId }) },
    );
    expect(cachedRes.status).toBe(200);
    const quotaAfterCache = await mockPrisma.setting.findUnique({
      where: { key: `prep_quota:${user.id}:${day}` },
    });
    expect((quotaAfterCache?.value as { count?: number })?.count).toBe(1);
  });

  it("enforces short same-source rapid toggle cooldown with 429 + Retry-After", async () => {
    process.env.SOURCE_PREP_COOLDOWN_MS = "5000";
    const { user, sid } = await mkSession("cooldown@example.com", 30);
    const src1 = "src_cooldown0001";
    const src2 = "src_cooldown0002";
    await seedReadySource(tmpStorage, user.id, src1);
    await seedReadySource(tmpStorage, user.id, src2);

    const first = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${src1}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "PRO", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: src1 }) },
    );
    expect([200, 202]).toContain(first.status);

    // Immediate toggle on the SAME source hits 429 cooldown
    const rapidToggle = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${src1}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "en" }),
      }),
      { params: Promise.resolve({ sourceId: src1 }) },
    );
    expect(rapidToggle.status).toBe(429);
    expect(rapidToggle.headers.get("Retry-After")).toBeTruthy();
    const toggleJson = (await rapidToggle.json()) as { code: string };
    expect(toggleJson.code).toBe("RATE_LIMITED");

    // Different source is unaffected by src1 toggle cooldown
    const otherSource = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${src2}/prepare`, {
        method: "POST",
        headers: authHeaders(sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: src2 }) },
    );
    expect([200, 202]).toContain(otherSource.status);

    await waitPrepReady(src1, sid);
    await waitPrepReady(src2, sid);
  });

  it("returns 429 PREP_QUOTA_EXCEEDED when daily per-user cap is exceeded while BYOK MANUAL stays exempt", async () => {
    process.env.SOURCE_PREP_DAILY_LIMIT = "2";
    process.env.SOURCE_PREP_COOLDOWN_MS = "0";

    const alice = await mkSession("quota-alice@example.com", 30);
    const bob = await mkSession("quota-bob@example.com", 30);

    const s1 = "src_quota0000001";
    const s2 = "src_quota0000002";
    const s3 = "src_quota0000003";
    const sBob = "src_quota0000bob";

    await seedReadySource(tmpStorage, alice.user.id, s1);
    await seedReadySource(tmpStorage, alice.user.id, s2);
    await seedReadySource(tmpStorage, alice.user.id, s3);
    await seedReadySource(tmpStorage, bob.user.id, sBob);

    // 1 & 2 succeed
    const r1 = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${s1}/prepare`, {
        method: "POST",
        headers: authHeaders(alice.sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: s1 }) },
    );
    expect([200, 202]).toContain(r1.status);

    const r2 = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${s2}/prepare`, {
        method: "POST",
        headers: authHeaders(alice.sid),
        body: JSON.stringify({ mode: "AI", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: s2 }) },
    );
    expect([200, 202]).toContain(r2.status);

    await waitPrepReady(s1, alice.sid);
    await waitPrepReady(s2, alice.sid);

    // 3rd platform-funded prep exceeds SOURCE_PREP_DAILY_LIMIT=2 -> 429 PREP_QUOTA_EXCEEDED
    const r3 = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${s3}/prepare`, {
        method: "POST",
        headers: authHeaders(alice.sid),
        body: JSON.stringify({ mode: "PRO", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: s3 }) },
    );
    expect(r3.status).toBe(429);
    const r3Body = (await r3.json()) as {
      code: string;
      details?: { limit?: number; used?: number };
    };
    expect(r3Body.code).toBe("PREP_QUOTA_EXCEEDED");
    expect(r3Body.details?.limit).toBe(2);
    expect(r3Body.details?.used).toBe(2);

    // Bob's quota is isolated and succeeds
    const rBob = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${sBob}/prepare`, {
        method: "POST",
        headers: authHeaders(bob.sid),
        body: JSON.stringify({ mode: "SUBTITLE", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: sBob }) },
    );
    expect([200, 202]).toContain(rBob.status);
    await waitPrepReady(sBob, bob.sid);

    // MANUAL without any BYOK keys still counts against platform cap -> 429
    const rManualNoKey = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${s3}/prepare`, {
        method: "POST",
        headers: authHeaders(alice.sid),
        body: JSON.stringify({ mode: "MANUAL", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: s3 }) },
    );
    expect(rManualNoKey.status).toBe(429);
    expect(((await rManualNoKey.json()) as { code: string }).code).toBe("PREP_QUOTA_EXCEEDED");

    // Alice saves a BYOK Groq key -> MANUAL mode on s3 is exempt from platform cap and tracks separately
    const enc = encryptApiKey("test-groq-byok-key-123456", getEncryptionSecret());
    await mockPrisma.userKey.upsert({
      where: { userId_provider: { userId: alice.user.id, provider: "GROQ" } },
      create: {
        userId: alice.user.id,
        provider: "GROQ",
        cipherText: enc.cipherText,
        last4: enc.last4,
      },
      update: {
        cipherText: enc.cipherText,
        last4: enc.last4,
      },
    });

    const rByok = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${s3}/prepare`, {
        method: "POST",
        headers: authHeaders(alice.sid),
        body: JSON.stringify({ mode: "MANUAL", lang: "my" }),
      }),
      { params: Promise.resolve({ sourceId: s3 }) },
    );
    expect([200, 202]).toContain(rByok.status);
    await waitPrepReady(s3, alice.sid);

    // Platform count stays capped at 2 while BYOK count increments separately to 1
    const day = new Date().toISOString().slice(0, 10);
    const quota = await mockPrisma.setting.findUnique({
      where: { key: `prep_quota:${alice.user.id}:${day}` },
    });
    expect((quota?.value as { count?: number; byokCount?: number })?.count).toBe(2);
    expect((quota?.value as { count?: number; byokCount?: number })?.byokCount).toBe(1);
  });
});

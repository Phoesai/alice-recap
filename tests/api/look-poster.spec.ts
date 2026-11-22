import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { resolveSafeStoragePath } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as posterGET, POST as posterPOST } from "@/app/api/look/poster/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "fedcba9876543210fedcba9876543210";

function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

describe("POST/GET /api/look/poster (v4 FB Poster-BG upload & IDOR isolation)", () => {
  const createdUsers: string[] = [];

  beforeEach(() => {
    mockPrisma.__reset();
  });

  afterEach(async () => {
    for (const userId of createdUsers.splice(0)) {
      await fs.rm(resolveSafeStoragePath(`posters/${userId}`), { recursive: true, force: true }).catch(() => {});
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
    return { user, sid };
  }

  it("uploads valid JPEG/PNG poster, rejects spoofed bytes, and blocks cross-user reads", async () => {
    const alice = await mkSession("alice-poster@example.com");
    const bob = await mkSession("bob-poster@example.com");

    const badForm = new FormData();
    badForm.append("file", new File([Buffer.from("MZ-NOT-IMG")], "bad.png", { type: "image/png" }));
    const badRes = await posterPOST(
      new NextRequest("http://localhost:3000/api/look/poster", {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${alice.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: badForm,
      }),
    );
    expect(badRes.status).toBe(415);

    const goodForm = new FormData();
    goodForm.append("file", new File([pngBytes()], "poster.png", { type: "image/png" }));
    const upRes = await posterPOST(
      new NextRequest("http://localhost:3000/api/look/poster", {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${alice.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: goodForm,
      }),
    );
    expect(upRes.status).toBe(201);
    const { bgImagePath } = (await upRes.json()) as { bgImagePath: string };
    expect(bgImagePath).toMatch(new RegExp(`^posters/${alice.user.id}/.+\\.png$`));

    // Owner can read
    const okGet = await posterGET(
      new NextRequest(`http://localhost:3000/api/look/poster?path=${encodeURIComponent(bgImagePath)}`, {
        headers: { Cookie: `${SESSION_COOKIE}=${alice.sid}` },
      }),
    );
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get("content-type")).toBe("image/png");

    // Cross-user IDOR blocked with 404 (prevents existence enumeration)
    const crossGet = await posterGET(
      new NextRequest(`http://localhost:3000/api/look/poster?path=${encodeURIComponent(bgImagePath)}`, {
        headers: { Cookie: `${SESSION_COOKIE}=${bob.sid}` },
      }),
    );
    expect(crossGet.status).toBe(404);
  });
});

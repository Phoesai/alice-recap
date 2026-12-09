import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({
  LOCAL_SOLO_USER_ID: "local-solo",
  requireLocalSoloOrAuth: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: () => ({ AI_MOCK: true }) }));
vi.mock("@/lib/link-sources", () => ({
  startLinkSourceDownload: vi.fn(),
  toPublicSourceRecord: vi.fn(),
}));

import { POST } from "@/app/api/sources/bridge/route";

const originalNodeEnv = (process.env as Record<string, string | undefined>).NODE_ENV;
const originalBridgeSecret = process.env.LOCAL_BRIDGE_SECRET;

afterEach(() => {
  if (originalNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
  else (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  if (originalBridgeSecret === undefined) delete process.env.LOCAL_BRIDGE_SECRET;
  else process.env.LOCAL_BRIDGE_SECRET = originalBridgeSecret;
  vi.clearAllMocks();
});

describe("POST /api/sources/bridge production secret requirement", () => {
  it("rejects the request with 503 when production has no LOCAL_BRIDGE_SECRET", async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.LOCAL_BRIDGE_SECRET;
    const req = new NextRequest("https://studio.example/api/sources/bridge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://youtube.com/watch?v=video123" }),
    });

    const response = await POST(req);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "LOCAL_BRIDGE_SECRET_REQUIRED",
      error: expect.stringContaining("LOCAL_BRIDGE_SECRET is required in production"),
    });
  });
});

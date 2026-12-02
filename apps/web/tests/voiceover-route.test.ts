import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

vi.mock("@alice/db", () => ({ prisma: {} }));

import { GET, POST } from "@/app/api/tools/voiceover/route";

const csrfToken = "alice-part3-voiceover-csrf-token-12345";
let storageRoot = "";
const previousEnv = new Map<string, string | undefined>();
const envKeys = ["LOCAL_SOLO_MODE", "AI_MOCK", "STORAGE_ROOT", "STORAGE_DRIVER"] as const;

function setTestEnv(key: (typeof envKeys)[number], value: string) {
  if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
  process.env[key] = value;
}

function makeRequest(pathname: string, method: "GET" | "POST", body?: string) {
  const headers = new Headers({ cookie: `${CSRF_COOKIE}=${csrfToken}` });
  if (method === "POST") {
    headers.set(CSRF_HEADER, csrfToken);
    headers.set("content-type", "application/json");
  }
  return new NextRequest(`http://localhost:3000${pathname}`, {
    method,
    headers,
    ...(body ? { body } : {}),
  });
}

beforeEach(async () => {
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-voiceover-route-test-"));
  setTestEnv("LOCAL_SOLO_MODE", "true");
  setTestEnv("AI_MOCK", "true");
  setTestEnv("STORAGE_DRIVER", "local");
  setTestEnv("STORAGE_ROOT", storageRoot);
});

afterEach(async () => {
  await fs.rm(storageRoot, { recursive: true, force: true });
  for (const [key, value] of previousEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv.clear();
});

describe("Voiceover API in Local Solo mode", () => {
  it("synthesizes a script, saves history and serves playable/downloadable audio without Prisma", async () => {
    const postResponse = await POST(makeRequest(
      "/api/tools/voiceover",
      "POST",
      JSON.stringify({
        script: "မင်္ဂလာပါ။ ဒီဇာတ်လမ်းကို အတူနားထောင်ကြရအောင်။",
        voiceId: "my-yay-yint",
        language: "my",
        rate: 1,
        style: "warm",
      }),
    ));
    expect(postResponse.status).toBe(201);
    const generated = (await postResponse.json()).voiceover;
    expect(generated).toMatchObject({
      voiceId: "my-yay-yint",
      language: "my",
      style: "warm",
      extension: "wav",
      contentType: "audio/wav",
    });
    expect(generated.userId).toBeUndefined();
    expect(generated.chunkCount).toBeGreaterThan(0);

    const historyResponse = await GET(makeRequest("/api/tools/voiceover", "GET"));
    expect(historyResponse.status).toBe(200);
    const history = (await historyResponse.json()).history;
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(generated.id);
    expect(history[0].userId).toBeUndefined();

    const audioResponse = await GET(makeRequest(generated.audioUrl, "GET"));
    expect(audioResponse.status).toBe(200);
    expect(audioResponse.headers.get("content-type")).toBe("audio/wav");
    expect(audioResponse.headers.get("content-disposition")).toContain("inline");
    const audioBytes = Buffer.from(await audioResponse.arrayBuffer());
    expect(audioBytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(audioBytes.byteLength).toBeGreaterThan(44);

    const downloadUrl = new URL(generated.downloadUrl, "http://localhost:3000");
    const downloadResponse = await GET(makeRequest(`${downloadUrl.pathname}${downloadUrl.search}`, "GET"));
    expect(downloadResponse.status).toBe(200);
    expect(downloadResponse.headers.get("content-disposition")).toContain("attachment");
  });
});

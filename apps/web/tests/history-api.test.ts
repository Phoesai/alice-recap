import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

vi.mock("@alice/db", () => ({
  prisma: {
    job: { findMany: async () => [] },
  },
}));

import { GET as getHistory } from "@/app/api/history/route";
import { DELETE as deleteHistoryItem } from "@/app/api/history/[id]/route";
import { storage } from "@/lib/storage";

const csrfToken = "alice-history-csrf-token-123456789";
let storageRoot = "";
const previousEnv = new Map<string, string | undefined>();
const envKeys = ["LOCAL_SOLO_MODE", "STORAGE_ROOT", "STORAGE_DRIVER"] as const;

function setTestEnv(key: (typeof envKeys)[number], value: string) {
  if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
  process.env[key] = value;
}

function makeRequest(pathname: string, method: "GET" | "DELETE" = "GET") {
  const headers = new Headers({ cookie: `${CSRF_COOKIE}=${csrfToken}` });
  if (method === "DELETE") headers.set(CSRF_HEADER, csrfToken);
  return new NextRequest(`http://localhost:3000${pathname}`, { method, headers });
}

beforeEach(async () => {
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-history-api-test-"));
  setTestEnv("LOCAL_SOLO_MODE", "true");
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

describe("Unified History API", () => {
  it("lists, filters, downloads and deletes owned voiceover and analyzer records", async () => {
    const owner = "local_solo_user";
    const voiceoverId = "vo_history0123456789";
    const analyzerId = "va_history0123456789";
    const voicePrefix = `voiceovers/${owner}/`;
    const analyzerPrefix = `video-analyzer/${owner}/`;

    await storage.writeFile(`${voicePrefix}${voiceoverId}.mp3`, Buffer.from("mock audio"), {
      contentType: "audio/mpeg",
    });
    await storage.writeFile(`${voicePrefix}${voiceoverId}.json`, JSON.stringify({
      id: voiceoverId,
      userId: owner,
      voiceName: "Narrator",
      scriptPreview: "An opening line for the saved voiceover.",
      createdAt: "2026-10-12T10:00:00.000Z",
      durationSeconds: 8,
      extension: "mp3",
    }), { contentType: "application/json; charset=utf-8" });

    await storage.writeFile(`${analyzerPrefix}${analyzerId}.json`, JSON.stringify({
      id: analyzerId,
      userId: owner,
      sourceName: "sample.mp4",
      title: "A Market Mystery",
      durationSeconds: 90,
      transcript: "A mock transcript",
      transcriptLanguage: "en",
      provider: "mock",
      characters: [{ id: "c1" }],
      scenes: [{ id: "s1" }, { id: "s2" }],
      createdAt: "2026-10-13T10:00:00.000Z",
      updatedAt: "2026-10-13T10:00:00.000Z",
      transcriptionProvider: "mock",
    }), { contentType: "application/json; charset=utf-8" });

    const response = await getHistory(makeRequest("/api/history?limit=200&sort=name"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.map((item: { category: string }) => item.category)).toEqual(["analyzer", "voiceover"]);
    expect(body.items[0]).toMatchObject({
      id: analyzerId,
      title: "A Market Mystery",
      hasDownload: true,
      downloadUrl: `/api/tools/video-analyzer?id=${analyzerId}&download=1`,
    });
    expect(body.items[1]).toMatchObject({
      id: voiceoverId,
      title: "Narrator",
      hasDownload: true,
      downloadUrl: `/api/tools/voiceover?id=${voiceoverId}&download=1`,
    });
    expect(body.storage).toMatchObject({ projectCount: 2, categories: { voiceovers: 1, analyzers: 1 } });
    expect(body.storage.usedBytes).toBeGreaterThan(0);

    const filtered = await getHistory(makeRequest("/api/history?category=voiceover&limit=10"));
    expect((await filtered.json()).items.map((item: { category: string }) => item.category)).toEqual(["voiceover"]);

    const voiceDelete = await deleteHistoryItem(makeRequest(`/api/history/${voiceoverId}`, "DELETE"), {
      params: Promise.resolve({ id: voiceoverId }),
    });
    expect(voiceDelete.status).toBe(200);
    expect(await storage.readFile(`${voicePrefix}${voiceoverId}.mp3`).catch(() => null)).toBeNull();

    const analyzerDelete = await deleteHistoryItem(makeRequest(`/api/history/${analyzerId}`, "DELETE"), {
      params: Promise.resolve({ id: analyzerId }),
    });
    expect(analyzerDelete.status).toBe(200);
    expect(await storage.readFile(`${analyzerPrefix}${analyzerId}.json`).catch(() => null)).toBeNull();

    const empty = await getHistory(makeRequest("/api/history?limit=200"));
    expect((await empty.json()).items).toHaveLength(0);
  });
});

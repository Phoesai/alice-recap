import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CSRF_COOKIE, CSRF_HEADER } from "@/lib/session";

vi.mock("@alice/db", () => ({ prisma: {} }));

import { GET, POST } from "@/app/api/tools/video-analyzer/route";
import { POST as replaceCharacter } from "@/app/api/tools/video-analyzer/replace/route";

const csrfToken = "alice-part3-video-analyzer-csrf-token-12345";
let storageRoot = "";
const previousEnv = new Map<string, string | undefined>();
const envKeys = ["LOCAL_SOLO_MODE", "AI_MOCK", "STORAGE_ROOT", "STORAGE_DRIVER"] as const;

function setTestEnv(key: (typeof envKeys)[number], value: string) {
  if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
  process.env[key] = value;
}

function makeRequest(pathname: string, method: "GET" | "POST", body?: BodyInit, contentType?: string) {
  const headers = new Headers({
    cookie: `${CSRF_COOKIE}=${csrfToken}`,
  });
  if (method === "POST") {
    headers.set(CSRF_HEADER, csrfToken);
    if (contentType) headers.set("content-type", contentType);
  }
  return new NextRequest(`http://localhost:3000${pathname}`, {
    method,
    headers,
    ...(body ? { body } : {}),
  });
}

beforeEach(async () => {
  storageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-analyzer-route-test-"));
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

describe("Video analyzer API in Local Solo mode", () => {
  it("analyzes an upload, persists recent history, and applies a character replacement without Prisma", async () => {
    const header = Buffer.alloc(64);
    header.writeUInt32BE(24, 0);
    header.write("ftyp", 4, "ascii");
    header.write("isom", 8, "ascii");
    header.write("isomiso2", 16, "ascii");
    const form = new FormData();
    form.append("file", new Blob([header], { type: "video/mp4" }), "sample.mp4");
    form.append("title", "Local Solo sample");

    const postResponse = await POST(makeRequest("/api/tools/video-analyzer", "POST", form));
    expect(postResponse.status).toBe(201);
    const postBody = await postResponse.json();
    expect(postBody.project).toMatchObject({
      title: "Local Solo sample",
      durationSeconds: 120,
      provider: "mock-fallback",
      sourceName: "sample.mp4",
    });
    expect(postBody.project.userId).toBeUndefined();
    expect(postBody.project.characters).toHaveLength(1);
    expect(postBody.project.scenes.length).toBeGreaterThan(0);
    const projectId = postBody.project.id as string;
    const characterId = postBody.project.characters[0].id as string;

    const recentResponse = await GET(makeRequest("/api/tools/video-analyzer", "GET"));
    expect(recentResponse.status).toBe(200);
    expect((await recentResponse.json()).recentProjects[0]).toMatchObject({
      id: projectId,
      title: "Local Solo sample",
      characterCount: 1,
    });

    const replaceResponse = await replaceCharacter(makeRequest(
      "/api/tools/video-analyzer/replace",
      "POST",
      JSON.stringify({
        projectId,
        characterId,
        replacementName: "Blue-haired explorer",
        replacementDescription: "A blue-haired explorer wearing a green jacket and round glasses.",
      }),
      "application/json",
    ));
    expect(replaceResponse.status).toBe(200);
    const replaced = (await replaceResponse.json()).project;
    expect(replaced.characters[0].name).toBe("Blue-haired explorer");
    expect(replaced.scenes[0].characterDetail).toContain("green jacket");
    expect(replaced.scenes[0].imagePrompt).toContain("green jacket");
    expect(replaced.userId).toBeUndefined();

    const projectResponse = await GET(makeRequest(`/api/tools/video-analyzer?id=${projectId}`, "GET"));
    expect(projectResponse.status).toBe(200);
    const loaded = (await projectResponse.json()).project;
    expect(loaded.characters[0].name).toBe("Blue-haired explorer");
    expect(loaded.userId).toBeUndefined();

    const downloadResponse = await GET(makeRequest(`/api/tools/video-analyzer?id=${projectId}&download=1`, "GET"));
    expect(downloadResponse.status).toBe(200);
    expect(downloadResponse.headers.get("content-disposition")).toContain(`alice-analyzer-${projectId}.json`);
    expect((await downloadResponse.json()).id).toBe(projectId);
  });
});

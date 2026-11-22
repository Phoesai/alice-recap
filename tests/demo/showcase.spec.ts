import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as demoVoiceGET } from "@/app/api/demo/voice/route";

describe("Landing Page Demo Showcase Assets & Voice API", () => {
  it("bundles real playable WebM demo videos, JPEG scene stills, and MP3 fallback audio", async () => {
    const demoDir = path.resolve(process.cwd(), "apps/web/public/demo");

    const recap = await fs.readFile(path.join(demoDir, "recap-demo.webm"));
    expect(recap.subarray(0, 4).toString("hex")).toBe("1a45dfa3"); // EBML / WebM magic
    expect(recap.byteLength).toBeGreaterThan(100_000);

    const orig = await fs.readFile(path.join(demoDir, "original-clip.webm"));
    expect(orig.subarray(0, 4).toString("hex")).toBe("1a45dfa3");

    const s1 = await fs.readFile(path.join(demoDir, "scene-1.jpg"));
    expect(s1.subarray(0, 3).toString("hex")).toBe("ffd8ff");

    const bgm = await fs.readFile(path.join(demoDir, "bgm-preview.mp3"));
    expect(bgm.byteLength).toBeGreaterThan(5_000);
  });

  it("serves playable demo audio from GET /api/demo/voice across showcase voices", async () => {
    for (const voiceId of ["my-nilar", "my-thiha", "th-premwadee", "en-jenny"]) {
      const res = await demoVoiceGET(
        new NextRequest(`http://localhost:3000/api/demo/voice?voiceId=${voiceId}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^audio\//);
      const buf = Buffer.from(await res.arrayBuffer());
      expect(buf.byteLength).toBeGreaterThan(5_000);
    }
  });
});

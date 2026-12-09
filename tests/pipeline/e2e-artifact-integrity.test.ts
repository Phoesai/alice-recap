import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_LOOK } from "@alice/core/look";
import { hashPassword } from "@alice/core/passwords";
import { buildServerFfmpegFilter } from "@alice/core/render";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
import { renderServerVideo, runJobPipeline, storage } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { PUT as sourcePUT } from "@/app/api/jobs/[id]/source/route";
import { POST as sourceCompletePOST } from "@/app/api/jobs/[id]/source/complete/route";

const db = prisma as unknown as MockPrisma;
const csrf = "11223344556677889900aabbccddeeff";

function validMp4Fixture() {
  const bytes = Buffer.alloc(8192);
  bytes.writeUInt32BE(24, 0);
  bytes.write("ftypisom", 4, "ascii");
  return bytes;
}

describe("pipeline end-to-end artifact integrity", () => {
  const jobIds: string[] = [];

  beforeEach(() => db.__reset());
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const id of jobIds.splice(0)) await storage.removeJobDir(id);
  });

  it("stores valid non-empty MP4 and SRT artifacts before DONE after every processing stage", async () => {
    const email = "artifact-integrity@example.com";
    const user = await db.user.create({ data: { email, passwordHash: await hashPassword("Password123!"), planId: "starter", credits: 100 } });
    const sid = createHash("sha256").update(email).digest("hex");
    await db.session.create({ data: { id: sid, userId: user.id, ip: "127.0.0.1", userAgent: "vitest", expiresAt: new Date(Date.now() + 60_000) } });
    const authHeaders = { Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${csrf}`, [CSRF_HEADER]: csrf };
    const source = validMp4Fixture();
    const createResponse = await jobsPOST(new NextRequest("http://localhost/api/jobs", {
      method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "SUBTITLE", sourceKind: "VIDEO", sourceName: "source.mp4", sourceSize: source.length, sourceSeconds: 18, lang: "my" }),
    }));
    expect(createResponse.status).toBe(201);
    const { job } = await createResponse.json() as { job: { id: string } };
    jobIds.push(job.id);
    const upload = await sourcePUT(new NextRequest(`http://localhost/api/jobs/${job.id}/source?offset=0`, {
      method: "PUT", headers: { ...authHeaders, "Content-Type": "application/octet-stream" }, body: source,
    }), { params: Promise.resolve({ id: job.id }) });
    expect(upload.status).toBe(200);
    const complete = await sourceCompletePOST(new NextRequest(`http://localhost/api/jobs/${job.id}/source/complete`, {
      method: "POST", headers: { ...authHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ size: source.length }),
    }), { params: Promise.resolve({ id: job.id }) });
    expect(complete.status).toBe(200);

    const outcome = await runJobPipeline(job.id, { retryDelayMs: 0, deps: { db, aiMock: true } });
    expect(outcome.status).toBe("DONE");
    const record = await db.job.findUnique({ where: { id: job.id } });
    expect(record?.status).toBe("DONE");
    expect(record?.outputPath).toBeTruthy();
    expect(record?.srtPath).toBeTruthy();
    const [mp4, srt] = await Promise.all([
      storage.readFile(record!.outputPath!),
      storage.readFile(record!.srtPath!),
    ]);
    expect(mp4.length).toBeGreaterThan(0);
    expect(mp4.subarray(4, 8).toString("ascii")).toBe("ftyp");
    expect(srt.length).toBeGreaterThan(0);
    expect(srt.toString("utf8")).toMatch(/\d{2}:\d{2}:\d{2},\d{3} -->/);

    const events = await db.jobEvent.findMany({ where: { jobId: job.id } });
    const recorded = events.map((event) => String(event.stage).toLowerCase());
    const expectedStages = ["probe", "extract", "transcribe", "translate", "render"];
    let lastIndex = -1;
    for (const stage of expectedStages) {
      const index = recorded.indexOf(stage, lastIndex + 1);
      expect(index, `expected stage ${stage} after the prior stage`).toBeGreaterThan(lastIndex);
      lastIndex = index;
    }
    expect(record?.status).toBe("DONE");
    expect((await db.user.findUnique({ where: { id: user.id } }))?.credits).toBeGreaterThanOrEqual(0);
  });

  it("handles a silent video and empty transcript without constructing a broken audio filter graph", async () => {
    const filter = buildServerFfmpegFilter({
      look: DEFAULT_LOOK,
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
      hasSourceAudio: false,
      bgmInputIndex: null,
      posterInputIndex: null,
    });
    expect(filter.audioFilter).toBeNull();
    expect(filter.videoFilter).toContain("[vo]");

    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "alice-silent-render-test-"));
    try {
      const sourceAbsPath = path.join(temp, "silent.mp4");
      const outputAbsPath = path.join(temp, "silent-out.mp4");
      await fs.writeFile(sourceAbsPath, validMp4Fixture());
      const calls: string[][] = [];
      const execFn = async (_command: string, args: string[]) => {
        calls.push(args);
        if (args.includes("-show_streams")) {
          return { stdout: JSON.stringify({ streams: [{ codec_type: "video" }] }), stderr: "" };
        }
        await fs.writeFile(outputAbsPath, validMp4Fixture());
        return { stdout: "", stderr: "" };
      };
      const rendered = await renderServerVideo({
        sourceAbsPath,
        narrationAbsPath: null,
        assAbsPath: path.join(temp, "empty.ass"),
        userId: "silent-test",
        assSegments: [],
        outVideoAbsPath: outputAbsPath,
        look: DEFAULT_LOOK,
        dims: { width: 1280, height: 720 },
        durationSeconds: 2,
        aiMock: false,
        execFn: execFn as never,
      });
      expect(rendered.bytes).toBeGreaterThan(0);
      const ffmpegArgs = calls.find((args) => args.includes("-filter_complex"))!;
      expect(ffmpegArgs).toBeDefined();
      const graph = ffmpegArgs[ffmpegArgs.indexOf("-filter_complex") + 1]!;
      expect(graph).not.toContain("[0:a]");
      expect(graph).not.toContain("[ao]");
      expect(ffmpegArgs).toContain("-an");
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  });
});

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storage } from "../src/storage";
import { resolveCheckpointResumeStage } from "../src/runner";

vi.mock("@alice/db", () => ({ prisma: {} }));

const jobIds: string[] = [];
afterEach(async () => {
  for (const jobId of jobIds.splice(0)) await storage.removeJobDir(jobId);
});

describe("TTS checkpoint resume planning", () => {
  it.each([
    ["FAILED", "tts"],
    ["PAUSED", "render"],
  ])("resumes a %s job at %s when recap and translation checkpoints are saved", async (status, stage) => {
    const id = `tts_resume_${randomUUID().replaceAll("-", "")}`;
    jobIds.push(id);
    const sourcePath = `jobs/${id}/source.bin`;
    await storage.writeFile(sourcePath, Buffer.from("source"));
    await storage.writeFile(`jobs/${id}/audio.wav`, Buffer.from("wav"));

    const plan = await resolveCheckpointResumeStage({
      id,
      mode: "PRO",
      status,
      stage,
      sourceKind: "VIDEO",
      sourcePath,
      script: {
        sourceSegments: [{ start: 0, end: 2, text: "source words" }],
        segments: [{ start: 0, end: 2, text: "source words", translated: "ဘာသာပြန်ထားသော စာသား" }],
        reviewed: true,
        recap: {
          keep: [{ start: 0, end: 2, narration: "ဇာတ်ဝင်ခန်း" }],
          order: [0],
          title: "Approved recap",
          hook: "",
        },
      },
    });

    expect(plan.startStage).toBe("tts");
    expect(plan.completedCheckpoints).toEqual([
      "sourcePath",
      "wavPath",
      "sttSegments",
      "translatedSegments",
      "recapScript",
    ]);
  });
});

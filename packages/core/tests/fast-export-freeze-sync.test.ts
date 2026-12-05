import { describe, expect, it } from "vitest";
import { computeFreezeSyncPlan, lookSchema } from "../src/look";

describe("Fast Export & Freeze-Only Smart Sync", () => {
  it("defaults exportMode to full_mp4, syncMode to freeze, and maxFreezeSec to 2.5", () => {
    const parsed = lookSchema.parse({});
    expect(parsed.exportMode).toBe("full_mp4");
    expect(parsed.syncMode).toBe("freeze");
    expect(parsed.maxFreezeSec).toBe(2.5);
  });

  it("accepts script_srt and audio_srt export modes", () => {
    expect(lookSchema.parse({ exportMode: "script_srt" }).exportMode).toBe("script_srt");
    expect(lookSchema.parse({ exportMode: "audio_srt" }).exportMode).toBe("audio_srt");
  });

  it("clamps freezeSec to maxFreezeSec in freeze mode without slow-motion stretching", () => {
    const plan = computeFreezeSyncPlan({
      clipDuration: 4.0,
      ttsDuration: 8.0,
      syncMode: "freeze",
      maxFreezeSec: 2.5,
    });
    expect(plan.videoSpeed).toBe(1.0);
    expect(plan.freezeSec).toBe(2.5);
    expect(plan.atempo).toBeGreaterThan(1.0);
    expect(plan.atempo).toBeLessThanOrEqual(1.25);
  });

  it("uses slow-motion stretching only when syncMode is slowmo", () => {
    const plan = computeFreezeSyncPlan({
      clipDuration: 4.0,
      ttsDuration: 8.0,
      syncMode: "slowmo",
    });
    expect(plan.freezeSec).toBe(0);
    expect(plan.videoSpeed).toBe(0.5);
    expect(plan.atempo).toBe(1.0);
  });
});

import { describe, expect, it } from "vitest";
import {
  buildFailedByStepStats,
  buildFunnelStats,
  computeDiskUsageSummary,
  mergeBreakerStatuses,
} from "../src/ops";

describe("@alice/core/ops", () => {
  it("builds 7-day funnel statistics and ignores older events", () => {
    const now = new Date("2026-11-16T12:00:00Z");
    const recent = new Date("2026-11-15T12:00:00Z");
    const stale = new Date("2026-11-01T12:00:00Z");

    const res = buildFunnelStats(
      [
        { step: "visit", at: recent },
        { step: "visit", at: recent },
        { step: "signup", at: recent },
        { step: "plan_view", at: recent },
        { step: "order_created", at: recent },
        { step: "order_paid", at: recent },
        { step: "job_created", at: recent },
        { step: "job_done", at: recent },
        { step: "visit", at: stale },
        { step: "audit:admin_login", at: recent },
      ],
      { days: 7, now },
    );

    expect(res.totalEvents).toBe(8);
    expect(res.steps[0]).toMatchObject({ step: "visit", count: 2, conversionFromPrevPct: 100 });
    expect(res.steps[1]).toMatchObject({ step: "signup", count: 1, conversionFromPrevPct: 50 });
    expect(res.steps[6]).toMatchObject({ step: "job_done", count: 1, conversionFromVisitPct: 50 });
  });

  it("groups failed jobs by stage and errorCode sorted descending", () => {
    const rows = buildFailedByStepStats([
      { stage: "transcribe", errorCode: "STT_FAILED" },
      { stage: "transcribe", errorCode: "STT_FAILED" },
      { stage: "render", errorCode: "RENDER_OOM" },
      { stage: null, errorCode: null },
    ]);

    expect(rows[0]).toEqual({ stage: "transcribe", errorCode: "STT_FAILED", count: 2 });
    expect(rows).toHaveLength(3);
  });

  it("computes disk alert threshold at >= 80% and merges breaker states", () => {
    const okDisk = computeDiskUsageSummary({
      storageBytes: 100_000,
      freeBytes: 50_000_000_000,
      totalBytes: 100_000_000_000,
    });
    expect(okDisk.alert).toBe(false);
    expect(okDisk.percentUsed).toBe(50);

    const highDisk = computeDiskUsageSummary({
      storageBytes: 5_000_000_000,
      freeBytes: 15_000_000_000,
      totalBytes: 100_000_000_000,
    });
    expect(highDisk.alert).toBe(true);
    expect(highDisk.percentUsed).toBe(85);

    const breakers = mergeBreakerStatuses(
      { groq: "open", gemini: "closed" },
      [{ id: "translate:gemini", state: "half-open" }],
    );
    expect(breakers.find((b) => b.provider === "groq")?.state).toBe("open");
    expect(breakers.find((b) => b.provider === "gemini")?.state).toBe("half-open");
  });
});

import { describe, expect, it } from "vitest";
import { buildFallbackRecapPlan } from "@alice/core/pipeline";

describe("long-form deterministic recap fallback", () => {
  it("distributes 8–12 proportionally sized ranges across a 10-minute source", () => {
    const plan = buildFallbackRecapPlan(600, "Long-form fallback");
    expect(plan.keep.length).toBeGreaterThanOrEqual(8);
    expect(plan.keep.length).toBeLessThanOrEqual(12);
    expect(plan.keep[0]?.start).toBe(0);
    expect(plan.keep.at(-1)?.end).toBeGreaterThan(540);
    const totalKept = plan.keep.reduce((sum, range) => sum + range.end - range.start, 0);
    expect(totalKept).toBeGreaterThan(17);
    expect(totalKept).toBeLessThanOrEqual(600 * 0.6);
  });
});

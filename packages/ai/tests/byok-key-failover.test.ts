import { describe, expect, it } from "vitest";
import { withUserKeyFailover } from "../src/registry";

describe("BYOK user-key failover", () => {
  it("uses the Tier 2 Gemini key after a retryable 429 from Tier 1", async () => {
    const attempted: string[] = [];
    const result = await withUserKeyFailover(["primary-key", "backup-key"], async (key) => {
      attempted.push(key);
      if (key === "primary-key") throw new Error("429 quota depleted");
      return "script from backup";
    });
    expect(result).toBe("script from backup");
    expect(attempted).toEqual(["primary-key", "backup-key"]);
  });
  it("does not retry a non-transient invalid-key error", async () => {
    const attempted: string[] = [];
    await expect(withUserKeyFailover(["primary-key", "backup-key"], async (key) => {
      attempted.push(key);
      throw new Error("Invalid API key");
    })).rejects.toThrow("Invalid API key");
    expect(attempted).toEqual(["primary-key"]);
  });
});

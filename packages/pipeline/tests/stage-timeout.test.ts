import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@alice/db", () => ({ prisma: {} }));

import { withStageTimeout } from "../src/runner.js";

describe("pipeline stage timeout cancellation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("aborts the stage signal on timeout and waits for operation cleanup before rejecting", async () => {
    let stageSignal: AbortSignal | undefined;
    let cleanupComplete = false;
    const operation = withStageTimeout(
      (signal) => {
        stageSignal = signal;
        return new Promise<never>((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              setTimeout(() => {
                cleanupComplete = true;
                reject(new Error("stage resources cleaned up"));
              }, 20);
            },
            { once: true },
          );
        });
      },
      10,
      "test stage",
    );

    await expect(operation).rejects.toMatchObject({ code: "INTERNAL" });
    expect(stageSignal?.aborted).toBe(true);
    expect(cleanupComplete).toBe(true);
  });

  it("links caller cancellation to the stage-scoped signal", async () => {
    const caller = new AbortController();
    let stageSignal: AbortSignal | undefined;
    const operation = withStageTimeout(
      (signal) => {
        stageSignal = signal;
        return new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      5_000,
      "caller-cancelled stage",
      caller.signal,
    );

    caller.abort(new DOMException("Cancelled", "AbortError"));
    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
    expect(stageSignal?.aborted).toBe(true);
  });
});

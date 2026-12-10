import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@alice/db", () => ({ prisma: {} }));

import { runStage, STAGE_TIMEOUT_MS, withStageTimeout, type PipelineDeps } from "../src/runner.js";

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

describe("probe fast-path and completion guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows the configured long-running extraction, translation, TTS, and render stages", () => {
    expect(STAGE_TIMEOUT_MS.probe).toBeGreaterThanOrEqual(90_000);
    expect(STAGE_TIMEOUT_MS.extract).toBe(120_000);
    expect(STAGE_TIMEOUT_MS.translate).toBe(180_000);
    expect(STAGE_TIMEOUT_MS.tts).toBeGreaterThanOrEqual(240_000);
    expect(STAGE_TIMEOUT_MS.render).toBeGreaterThanOrEqual(300_000);
  });

  function preparedProbeDeps(caller?: AbortController) {
    const job = {
      id: "job_prepared_probe",
      userId: "user_prepared_probe",
      status: "QUEUED",
      stage: "probe",
      sourceKind: "VIDEO",
      sourcePath: "jobs/job_prepared_probe/source.bin",
      sourceSize: BigInt(21_847_608),
      sourceSeconds: 683,
      script: { preparedSourceId: "src_prepared_probe" },
      look: null,
      progress: 0,
    };
    const events: Array<{ message?: string }> = [];
    const updates: Array<Record<string, unknown>> = [];
    const db = {
      job: {
        findUnique: vi.fn(async () => job),
        update: vi.fn(async (args: { data: Record<string, unknown> }) => {
          updates.push(args.data);
          return job;
        }),
      },
      user: { findUnique: vi.fn(async () => ({ id: job.userId, planId: "plan", role: "USER" })) },
      plan: { findUnique: vi.fn(async () => ({ maxLenMin: 15 })) },
      jobEvent: {
        create: vi.fn(async (args: { data: { message?: string } }) => {
          events.push(args.data);
          return args.data;
        }),
      },
    };
    const store = {
      driver: "local",
      stat: vi.fn(async () => {
        if (caller) caller.abort(new DOMException("Cancelled", "AbortError"));
        return { size: 21_847_608 };
      }),
      readFile: vi.fn(async () => {
        throw new Error("the prepared-source fast path must not read prep metadata");
      }),
    };
    const media = {
      probe: vi.fn(async () => {
        throw new Error("the prepared-source fast path must not re-probe the media payload");
      }),
      downloadLink: vi.fn(async () => {
        throw new Error("the prepared-source fast path must not download media");
      }),
    };
    return {
      deps: { db, store, media } as unknown as PipelineDeps,
      events,
      updates,
      store,
      media,
    };
  }

  it("uses verified prepared-source size and duration without reading the prep file or re-probing media", async () => {
    const fixture = preparedProbeDeps();
    const outcome = await runStage("probe", "job_prepared_probe", {
      deps: fixture.deps,
      heartbeatIntervalMs: 0,
    });

    expect(outcome).toEqual({ nextStage: "extract", status: "RUNNING" });
    expect(fixture.store.stat).toHaveBeenCalledWith("jobs/job_prepared_probe/source.bin");
    expect(fixture.store.readFile).not.toHaveBeenCalled();
    expect(fixture.media.probe).not.toHaveBeenCalled();
    expect(fixture.media.downloadLink).not.toHaveBeenCalled();
    expect(fixture.events.some((event) => event.message?.includes("advancing to STT"))).toBe(true);
  });

  it("does not write success diagnostics or completion progress after cancellation", async () => {
    const caller = new AbortController();
    const fixture = preparedProbeDeps(caller);

    await expect(
      runStage("probe", "job_prepared_probe", {
        signal: caller.signal,
        deps: fixture.deps,
        heartbeatIntervalMs: 0,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(fixture.updates.some((update) => update.progress === 15)).toBe(false);
    expect(fixture.events.some((event) => event.message?.includes("advancing to STT"))).toBe(false);
  });
});

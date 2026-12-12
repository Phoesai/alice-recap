import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as healthGET } from "@/app/api/health/route";
import {
  buildWorkerEnv,
  createSupervisor,
  pipePrefixedStream,
  resolveWorkerSpawnSpec,
  shouldSpawnEmbeddedWorker,
  SHUTDOWN_FORCE_KILL_MS,
  WORKER_BACKOFF_MS,
  WORKER_STABLE_UPTIME_MS,
} from "../../scripts/render-start.mjs";

type FakeChild = EventEmitter & {
  pid: number;
  killed: boolean;
  stdout: PassThrough;
  stderr: PassThrough;
  killCalls: Array<string | number | undefined>;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  autoExitOnKill: boolean;
};

type SpawnRecord = {
  command: string;
  args: string[];
  options: Record<string, unknown>;
  child: FakeChild;
};

function makeFakeChild(pid: number, autoExitOnKill = false): FakeChild {
  const ee = new EventEmitter() as FakeChild;
  ee.pid = pid;
  ee.killed = false;
  ee.stdout = new PassThrough();
  ee.stderr = new PassThrough();
  ee.killCalls = [];
  ee.autoExitOnKill = autoExitOnKill;
  ee.kill = (signal?: NodeJS.Signals | number) => {
    ee.killCalls.push(signal);
    if (signal === "SIGKILL") {
      ee.killed = true;
      ee.emit("exit", null, "SIGKILL");
      return true;
    }
    if (ee.autoExitOnKill) {
      ee.killed = true;
      ee.emit("exit", 0, typeof signal === "string" ? signal : null);
    }
    return true;
  };
  return ee;
}

describe("embedded Render worker supervisor & /api/health queueMode", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
  });

  it("evaluates worker spawn gating for REDIS_URL and DISABLE_EMBEDDED_WORKER", () => {
    expect(shouldSpawnEmbeddedWorker({})).toEqual({ spawn: false, reason: "no_redis" });
    expect(shouldSpawnEmbeddedWorker({ REDIS_URL: "   " })).toEqual({
      spawn: false,
      reason: "no_redis",
    });
    expect(
      shouldSpawnEmbeddedWorker({
        REDIS_URL: "redis://localhost:6379",
        DISABLE_EMBEDDED_WORKER: "true",
      }),
    ).toEqual({ spawn: false, reason: "disabled" });
    expect(
      shouldSpawnEmbeddedWorker({
        REDIS_URL: "redis://localhost:6379",
        DISABLE_EMBEDDED_WORKER: "TRUE",
      }),
    ).toEqual({ spawn: false, reason: "disabled" });
    expect(
      shouldSpawnEmbeddedWorker({
        REDIS_URL: "redis://localhost:6379",
        DISABLE_EMBEDDED_WORKER: "false",
      }),
    ).toEqual({ spawn: true, reason: "enabled" });
    expect(
      shouldSpawnEmbeddedWorker({
        REDIS_URL: "redis://localhost:6379",
        INLINE_QUEUE: "true",
      }),
    ).toEqual({ spawn: false, reason: "inline_queue" });
    expect(
      shouldSpawnEmbeddedWorker({
        REDIS_URL: "redis://localhost:6379",
        INLINE_QUEUE: "false",
      }),
    ).toEqual({ spawn: true, reason: "enabled" });
  });

  it("keeps Render on its single-process queue default and preserves bounded worker safeguards", () => {
    const renderConfig = fs.readFileSync(path.resolve(process.cwd(), "render.yaml"), "utf8");
    expect(renderConfig).toContain('key: INLINE_QUEUE\n        value: "true"');
    expect(renderConfig).toContain('key: WORKER_CONCURRENCY\n        value: "1"');
    expect(renderConfig).toContain('key: NODE_OPTIONS\n        value: "--max-old-space-size=256"');
    expect(renderConfig).toContain('key: NODE_WORKER_MAX_OLD_SPACE_MB\n        value: "128"');
  });

  it("defaults embedded worker heap below the web heap and applies the worker-specific override", () => {
    const defaults = buildWorkerEnv({ REDIS_URL: "redis://localhost:6379" }, "/data/storage");
    expect(defaults.STORAGE_ROOT).toBe("/data/storage");
    expect(defaults.CONCURRENCY).toBe("1");
    expect(defaults.WORKER_CONCURRENCY).toBe("1");
    expect(defaults.NODE_OPTIONS).toBe("--max-old-space-size=128");

    const custom = buildWorkerEnv(
      {
        REDIS_URL: "redis://localhost:6379",
        CONCURRENCY: "3",
        WORKER_CONCURRENCY: "4",
        NODE_OPTIONS: "--trace-gc --max-old-space-size=512",
        NODE_WORKER_MAX_OLD_SPACE_MB: "192",
      },
      "/tmp/storage",
    );
    expect(custom.CONCURRENCY).toBe("3");
    expect(custom.WORKER_CONCURRENCY).toBe("4");
    expect(custom.NODE_OPTIONS).toBe("--trace-gc --max-old-space-size=192");
  });

  it("prefers compiled dist/index.mjs when present and falls back to tsx otherwise", () => {
    const compiled = resolveWorkerSpawnSpec("/repo", () => true);
    expect(compiled.compiled).toBe(true);
    expect(compiled.args).toEqual(["dist/index.mjs"]);
    expect(compiled.cwd).toBe(path.join("/repo", "apps", "worker"));

    const fallback = resolveWorkerSpawnSpec("/repo", () => false);
    expect(fallback.compiled).toBe(false);
    expect(fallback.args).toEqual(["--import", "tsx", "src/index.ts"]);
  });

  it("spawns compiled worker with prefixed [worker] logs when REDIS_URL is set", async () => {
    const spawned: SpawnRecord[] = [];
    const logs: string[] = [];
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];

    let nextPid = 100;
    const supervisor = createSupervisor({
      repoRoot: "/repo",
      env: {
        PORT: "3000",
        REDIS_URL: "redis://redis.internal:6379",
      },
      existsSyncFn: (p) => String(p).endsWith(path.join("apps", "worker", "dist", "index.mjs")),
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        const child = makeFakeChild(nextPid++);
        spawned.push({ command, args, options, child });
        return child;
      }) as never,
      logger: {
        log: (msg: string) => logs.push(msg),
        error: (msg: string) => logs.push(msg),
      } as Console,
      stdoutWrite: (chunk: string) => {
        stdoutLines.push(chunk);
        return true;
      },
      stderrWrite: (chunk: string) => {
        stderrLines.push(chunk);
        return true;
      },
      onFatalExit: vi.fn(),
    });

    supervisor.start();

    expect(spawned).toHaveLength(2);
    expect(spawned[0]!.options.cwd).toBe(path.join("/repo", "apps", "web"));
    expect(spawned[1]!.options.cwd).toBe(path.join("/repo", "apps", "worker"));
    expect(spawned[1]!.args).toEqual(["dist/index.mjs"]);
    expect(spawned[1]!.options.stdio).toEqual(["ignore", "pipe", "pipe"]);

    const workerEnv = spawned[1]!.options.env as Record<string, string>;
    expect(workerEnv.CONCURRENCY).toBe("1");
    expect(workerEnv.WORKER_CONCURRENCY).toBe("1");
    expect(workerEnv.NODE_OPTIONS).toBe("--max-old-space-size=128");

    // Partial chunk + multi-line + EOF flush
    const stderrEnded = new Promise<void>((resolve) => {
      spawned[1]!.child.stderr.once("end", resolve);
    });
    spawned[1]!.child.stdout.write("worker up ");
    spawned[1]!.child.stdout.write("· concurrency=1\nnext line\n");
    spawned[1]!.child.stderr.write("redis warning\npartial err");
    spawned[1]!.child.stderr.end();
    await stderrEnded;

    expect(stdoutLines).toEqual([
      "[worker] worker up · concurrency=1\n",
      "[worker] next line\n",
    ]);
    expect(stderrLines).toEqual([
      "[worker] redis warning\n",
      "[worker] partial err\n",
    ]);
    expect(logs.some((l) => l.includes("starting @alice/worker alongside web server"))).toBe(true);
  });

  it("skips spawning worker for no Redis, explicit disable, or inline queue mode", () => {
    const cases = [
      {
        env: { PORT: "3000" },
        expectedLog: "[render-start] REDIS_URL not set — running web server only (inline queue mode).",
      },
      {
        env: { PORT: "3000", REDIS_URL: "redis://localhost:6379", DISABLE_EMBEDDED_WORKER: "true" },
        expectedLog: "[render-start] DISABLE_EMBEDDED_WORKER=true — running web server only.",
      },
      {
        env: { PORT: "3000", REDIS_URL: "redis://localhost:6379", INLINE_QUEUE: "true" },
        expectedLog: "[render-start] INLINE_QUEUE=true — running single-process inline queue mode.",
      },
    ];

    for (const c of cases) {
      const spawned: SpawnRecord[] = [];
      const logs: string[] = [];
      const supervisor = createSupervisor({
        repoRoot: "/repo",
        env: c.env,
        spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
          const child = makeFakeChild(200);
          spawned.push({ command, args, options, child });
          return child;
        }) as never,
        logger: {
          log: (msg: string) => logs.push(msg),
          error: (msg: string) => logs.push(msg),
        } as Console,
        onFatalExit: vi.fn(),
      });

      supervisor.start();
      expect(spawned).toHaveLength(1);
      expect(spawned[0]!.options.cwd).toBe(path.join("/repo", "apps", "web"));
      expect(logs).toContain(c.expectedLog);
      expect(supervisor.getState().workerRunning).toBe(false);
    }
  });

  it("restarts crashed worker with 2s->5s->10s->30s exponential backoff without crashing web, and resets after 60s stability", () => {
    const spawned: SpawnRecord[] = [];
    const fatalExit = vi.fn();
    let pid = 300;

    const supervisor = createSupervisor({
      repoRoot: "/repo",
      env: { PORT: "3000", REDIS_URL: "redis://localhost:6379" },
      existsSyncFn: () => true,
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        const child = makeFakeChild(pid++);
        spawned.push({ command, args, options, child });
        return child;
      }) as never,
      logger: { log: vi.fn(), error: vi.fn() } as unknown as Console,
      onFatalExit: fatalExit,
    });

    supervisor.start();
    expect(spawned).toHaveLength(2); // [web, worker#1]
    expect(WORKER_BACKOFF_MS).toEqual([2_000, 5_000, 10_000, 30_000]);
    expect(WORKER_STABLE_UPTIME_MS).toBe(60_000);

    // Crash 1..5 -> verify exact delays [2s, 5s, 10s, 30s, 30s] and web stays alive
    const expectedDelays = [2_000, 5_000, 10_000, 30_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const currentWorker = spawned[spawned.length - 1]!.child;
      vi.advanceTimersByTime(500);
      currentWorker.emit("exit", 1, null);

      expect(fatalExit).not.toHaveBeenCalled();
      expect(supervisor.getState().webRunning).toBe(true);
      expect(supervisor.getState().restartScheduled).toBe(true);

      const delay = expectedDelays[i]!;
      const countBefore = spawned.length;
      vi.advanceTimersByTime(delay - 1);
      expect(spawned).toHaveLength(countBefore);

      vi.advanceTimersByTime(1);
      expect(spawned).toHaveLength(countBefore + 1);
      expect(supervisor.getState().workerRunning).toBe(true);
    }

    // Worker stays up for >= 60s -> backoff resets back to 2s on next crash
    const stableWorker = spawned[spawned.length - 1]!.child;
    vi.advanceTimersByTime(WORKER_STABLE_UPTIME_MS + 1_000);
    stableWorker.emit("exit", 1, null);

    const countBeforeReset = spawned.length;
    vi.advanceTimersByTime(1_999);
    expect(spawned).toHaveLength(countBeforeReset);
    vi.advanceTimersByTime(1);
    expect(spawned).toHaveLength(countBeforeReset + 1);
    expect(fatalExit).not.toHaveBeenCalled();
  });

  it("forwards SIGTERM/SIGINT to both Next.js and worker cleanly and enforces 8s SIGKILL fallback", async () => {
    // 1. Clean exit before 8s timeout
    const spawnedClean: SpawnRecord[] = [];
    const fatalClean = vi.fn();
    let pid = 400;
    const supClean = createSupervisor({
      repoRoot: "/repo",
      env: { PORT: "3000", REDIS_URL: "redis://localhost:6379" },
      existsSyncFn: () => true,
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        const child = makeFakeChild(pid++, true);
        spawnedClean.push({ command, args, options, child });
        return child;
      }) as never,
      logger: { log: vi.fn(), error: vi.fn() } as unknown as Console,
      onFatalExit: fatalClean,
    });

    supClean.start();
    await supClean.shutdown("SIGINT", 0);

    expect(spawnedClean[0]!.child.killCalls).toEqual(["SIGINT"]);
    expect(spawnedClean[1]!.child.killCalls).toEqual(["SIGINT"]);
    expect(fatalClean).toHaveBeenCalledWith(0);

    // 2. Stubborn worker hangs past 8s -> SIGKILL fallback fires at 8000ms
    const spawnedStuck: SpawnRecord[] = [];
    const fatalStuck = vi.fn();
    const supStuck = createSupervisor({
      repoRoot: "/repo",
      env: { PORT: "3000", REDIS_URL: "redis://localhost:6379" },
      existsSyncFn: () => true,
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        // web exits immediately on SIGTERM, worker hangs
        const autoExit = String(options.cwd).endsWith(path.join("apps", "web"));
        const child = makeFakeChild(pid++, autoExit);
        spawnedStuck.push({ command, args, options, child });
        return child;
      }) as never,
      logger: { log: vi.fn(), error: vi.fn() } as unknown as Console,
      onFatalExit: fatalStuck,
    });

    supStuck.start();
    expect(SHUTDOWN_FORCE_KILL_MS).toBe(8_000);
    const shutdownPromise = supStuck.shutdown("SIGTERM", 0);

    expect(spawnedStuck[0]!.child.killCalls).toEqual(["SIGTERM"]);
    expect(spawnedStuck[1]!.child.killCalls).toEqual(["SIGTERM"]);
    expect(fatalStuck).not.toHaveBeenCalled();

    vi.advanceTimersByTime(SHUTDOWN_FORCE_KILL_MS - 1);
    expect(spawnedStuck[1]!.child.killCalls).toEqual(["SIGTERM"]);
    expect(fatalStuck).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await shutdownPromise;
    expect(spawnedStuck[1]!.child.killCalls).toEqual(["SIGTERM", "SIGKILL"]);
    expect(fatalStuck).toHaveBeenCalledWith(0);
  });

  it("cancels pending worker restart timers if shutdown arrives during backoff wait", async () => {
    const spawned: SpawnRecord[] = [];
    const fatalExit = vi.fn();
    let pid = 500;
    const supervisor = createSupervisor({
      repoRoot: "/repo",
      env: { PORT: "3000", REDIS_URL: "redis://localhost:6379" },
      existsSyncFn: () => true,
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        const child = makeFakeChild(pid++, true);
        spawned.push({ command, args, options, child });
        return child;
      }) as never,
      logger: { log: vi.fn(), error: vi.fn() } as unknown as Console,
      onFatalExit: fatalExit,
    });

    supervisor.start();
    spawned[1]!.child.emit("exit", 1, null);
    expect(supervisor.getState().restartScheduled).toBe(true);

    await supervisor.shutdown("SIGTERM", 0);
    vi.advanceTimersByTime(60_000);

    expect(spawned).toHaveLength(2); // never spawned a 3rd worker during shutdown
    expect(fatalExit).toHaveBeenCalledWith(0);
  });

  it("shuts down worker gracefully and exits with web code if web server crashes unexpectedly", () => {
    const spawned: SpawnRecord[] = [];
    const fatalExit = vi.fn();
    let pid = 600;
    const supervisor = createSupervisor({
      repoRoot: "/repo",
      env: { PORT: "3000", REDIS_URL: "redis://localhost:6379" },
      existsSyncFn: () => true,
      spawnFn: ((command: string, args: string[], options: Record<string, unknown>) => {
        const child = makeFakeChild(pid++, true);
        spawned.push({ command, args, options, child });
        return child;
      }) as never,
      logger: { log: vi.fn(), error: vi.fn() } as unknown as Console,
      onFatalExit: fatalExit,
    });

    supervisor.start();
    spawned[0]!.child.emit("exit", 2, null);

    expect(spawned[1]!.child.killCalls).toEqual(["SIGTERM"]);
    expect(fatalExit).toHaveBeenCalledWith(2);
  });

  it("handles pipePrefixedStream safely on null streams", () => {
    const writes: string[] = [];
    expect(() => pipePrefixedStream(null, "[worker]", (s) => writes.push(s))).not.toThrow();
    expect(writes).toEqual([]);
  });

  it("exposes queueMode in /api/health without leaking REDIS_URL or credentials", async () => {
    delete process.env.DATABASE_URL;
    delete process.env.REDIS_URL;
    delete process.env.INLINE_QUEUE;

    const inlineRes = await healthGET();
    const inlineJson = (await inlineRes.json()) as { ok: boolean; queueMode: string };
    expect(inlineRes.status).toBe(200);
    expect(inlineJson.ok).toBe(true);
    expect(inlineJson.queueMode).toBe("inline");

    const secretRedisUrl = "rediss://default:super-secret-redis-pass@redis.example.com:6379/0";
    process.env.REDIS_URL = secretRedisUrl;
    const redisRes = await healthGET();
    const redisRaw = await redisRes.text();
    const redisJson = JSON.parse(redisRaw) as { ok: boolean; queueMode: string };

    expect(redisRes.status).toBe(200);
    expect(redisJson.ok).toBe(true);
    expect(redisJson.queueMode).toBe("redis");
    expect(redisRaw).not.toContain("super-secret-redis-pass");
    expect(redisRaw).not.toContain("redis.example.com");
    expect(redisRaw).not.toContain("rediss://");

    process.env.INLINE_QUEUE = "true";
    const forcedInlineRes = await healthGET();
    const forcedInlineJson = (await forcedInlineRes.json()) as { queueMode: string };
    expect(forcedInlineJson.queueMode).toBe("inline");
  });

  it("ships compiled worker bundle build scripts and entrypoint", () => {
    const workerPkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "apps/worker/package.json"), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(workerPkg.scripts.build).toContain("build.mjs");
    expect(workerPkg.scripts.start).toBe("node dist/index.mjs");
    expect(fs.existsSync(path.resolve(process.cwd(), "apps/worker/build.mjs"))).toBe(true);
  });
});

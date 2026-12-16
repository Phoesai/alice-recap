import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  findExistingYtDlp,
  installOrUpdateYtDlp,
  prependPathDirs,
} from "./render-build.mjs";

const DEV_SESSION_SECRET = "dev-only-session-secret-change-me";
const INSECURE_DEFAULT_SECRETS = new Set([
  DEV_SESSION_SECRET,
  "dev-only-encryption-key-change-me",
  "change-me-32chars-minimum-length",
  "change-me-32-bytes-base64-0123456789ab",
]);

export const WORKER_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000];
export const WORKER_STABLE_UPTIME_MS = 60_000;
export const SHUTDOWN_FORCE_KILL_MS = 8_000;

function seedAdminBootstrapIssue(rawEnv) {
  const email = rawEnv.SEED_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const password = rawEnv.SEED_ADMIN_PASSWORD ?? "";
  if (!email && !password) return "SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required in production.";
  if (!email || !password) return "SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be configured together.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "SEED_ADMIN_EMAIL must be a valid email address.";
  if (password.length < 12) return "SEED_ADMIN_PASSWORD must be at least 12 characters.";
  const characterClasses = [/[a-z]/.test(password), /[A-Z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)];
  if (characterClasses.filter(Boolean).length < 3) return "SEED_ADMIN_PASSWORD must use at least three character classes.";
  const compact = password.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
  const placeholders = new Set([
    "changeme", "changeme123", "changeme1234", "changeit", "defaultpassword",
    "defaultpassword123", "examplepassword", "password123", "password1234",
    "password12345", "admin123456", "admin1234567", "testpassword123",
    "yourpassword", "yourpasswordhere", "replacewithpassword",
  ]);
  if (placeholders.has(compact) || /^(?:change(?:me|it)?|default|placeholder|replace(?:me|this)?|yourpassword|password|admin|secret|example|sample|testpassword)\d{0,12}$/.test(compact)) {
    return "SEED_ADMIN_PASSWORD cannot use a placeholder value.";
  }
  return null;
}

export function assertProductionSecrets(rawEnv = process.env) {
  if (rawEnv.NODE_ENV !== "production") return;

  const issues = [];
  const localSoloMode = rawEnv.LOCAL_SOLO_MODE?.trim().toLowerCase();
  if (localSoloMode === "true" || localSoloMode === "1") {
    issues.push("LOCAL_SOLO_MODE must be disabled in production.");
  }
  const adminBootstrapIssue = seedAdminBootstrapIssue(rawEnv);
  if (adminBootstrapIssue) issues.push(adminBootstrapIssue);

  const sessionSecret = rawEnv.SESSION_SECRET?.trim() ?? "";
  const encryptionKey = rawEnv.ENCRYPTION_KEY?.trim() ?? "";

  if (!sessionSecret) {
    issues.push("SESSION_SECRET is missing or empty.");
  } else if (sessionSecret === DEV_SESSION_SECRET || INSECURE_DEFAULT_SECRETS.has(sessionSecret)) {
    issues.push("SESSION_SECRET cannot use a hardcoded default placeholder.");
  } else if (sessionSecret.length < 32) {
    issues.push("SESSION_SECRET must be at least 32 characters.");
  }

  if (!encryptionKey) {
    issues.push("ENCRYPTION_KEY is missing or empty.");
  } else if (INSECURE_DEFAULT_SECRETS.has(encryptionKey)) {
    issues.push("ENCRYPTION_KEY cannot use a hardcoded default placeholder.");
  } else if (sessionSecret && encryptionKey === sessionSecret) {
    issues.push("ENCRYPTION_KEY must not match or fall back to SESSION_SECRET.");
  }

  if (issues.length > 0) {
    throw new Error(
      `Fatal startup configuration error (NODE_ENV=production): ${issues.join(" ")}`,
    );
  }
}

export function shouldSpawnEmbeddedWorker(env = process.env) {
  if (!env.REDIS_URL?.trim()) {
    return { spawn: false, reason: "no_redis" };
  }
  if (String(env.DISABLE_EMBEDDED_WORKER ?? "").trim().toLowerCase() === "true") {
    return { spawn: false, reason: "disabled" };
  }
  if (["1", "true", "yes"].includes(String(env.INLINE_QUEUE ?? "").trim().toLowerCase())) {
    return { spawn: false, reason: "inline_queue" };
  }
  return { spawn: true, reason: "enabled" };
}

export function parseHeapMb(raw, fallback) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n >= 128 ? n : fallback;
}

export function buildWorkerEnv(baseEnv = process.env, storageRoot) {
  const resolvedStorageRoot =
    storageRoot ?? (baseEnv.STORAGE_ROOT?.trim() || path.join(process.cwd(), ".storage"));
  const concurrency =
    baseEnv.CONCURRENCY?.trim() || baseEnv.WORKER_CONCURRENCY?.trim() || "1";

  const inheritedNodeOptions = (baseEnv.NODE_OPTIONS?.trim() ?? "")
    .split(/\s+/)
    .filter((option) => option && !/^--max-old-space-size(?:=|$)/.test(option));
  const customWorkerMb = baseEnv.NODE_WORKER_MAX_OLD_SPACE_MB?.trim();
  const parsedMb = customWorkerMb ? Number.parseInt(customWorkerMb, 10) : Number.NaN;
  const heapMb = Number.isFinite(parsedMb) && parsedMb >= 96 ? parsedMb : 128;
  const nodeOptions = [...inheritedNodeOptions, `--max-old-space-size=${heapMb}`].join(" ");

  return {
    ...baseEnv,
    STORAGE_ROOT: resolvedStorageRoot,
    CONCURRENCY: baseEnv.CONCURRENCY?.trim() || concurrency,
    WORKER_CONCURRENCY: baseEnv.WORKER_CONCURRENCY?.trim() || concurrency,
    NODE_OPTIONS: nodeOptions,
  };
}

export function resolveWorkerSpawnSpec(repoRoot, existsSyncFn = fs.existsSync) {
  const workerCwd = path.join(repoRoot, "apps", "worker");
  const distEntry = path.join(workerCwd, "dist", "index.mjs");
  if (existsSyncFn(distEntry)) {
    return {
      cwd: workerCwd,
      args: ["dist/index.mjs"],
      compiled: true,
    };
  }
  return {
    cwd: workerCwd,
    args: ["--import", "tsx", "src/index.ts"],
    compiled: false,
  };
}

export function pipePrefixedStream(stream, prefix, writeLine) {
  if (!stream || typeof stream.on !== "function") return;
  let buffer = "";
  const flushLine = (line) => {
    writeLine(`${prefix} ${line}\n`);
  };
  stream.on("data", (chunk) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      flushLine(line);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      flushLine(buffer);
      buffer = "";
    }
  });
}

export function createSupervisor({
  repoRoot = process.cwd(),
  env = process.env,
  port = env.PORT?.trim() || "3000",
  storageRoot = env.STORAGE_ROOT?.trim() || path.join(repoRoot, ".storage"),
  execPath = process.execPath,
  spawnFn = spawn,
  existsSyncFn = fs.existsSync,
  totalMemBytes = os.totalmem(),
  logger = console,
  stdoutWrite = (chunk) => process.stdout.write(chunk),
  stderrWrite = (chunk) => process.stderr.write(chunk),
  nowFn = () => Date.now(),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  backoffMs = WORKER_BACKOFF_MS,
  stableUptimeMs = WORKER_STABLE_UPTIME_MS,
  forceKillMs = SHUTDOWN_FORCE_KILL_MS,
  onFatalExit = (code) => process.exit(code),
} = {}) {
  const hasAtLeast2GbRam = totalMemBytes >= 1.5 * 1024 * 1024 * 1024;
  // Sized for >= 2 GB Render standard tier; falls back to 256 MB on <= 1.5 GB hosts.
  const webMaxOldSpaceMb = parseHeapMb(
    env.NODE_WEB_MAX_OLD_SPACE_MB,
    hasAtLeast2GbRam ? 768 : 256,
  );

  let shuttingDown = false;
  let shutdownPromise = null;
  let forceKillTimer = null;
  let restartTimer = null;
  let stableTimer = null;
  let crashCount = 0;

  let webState = null;
  let workerState = null;

  function activeProcesses() {
    const list = [];
    if (webState && !webState.exited) list.push(webState);
    if (workerState && !workerState.exited) list.push(workerState);
    return list;
  }

  let resolveShutdownPromise = null;
  let shutdownExitCode = 0;

  function completeShutdown() {
    if (forceKillTimer) {
      clearTimeoutFn(forceKillTimer);
      forceKillTimer = null;
    }
    const resolve = resolveShutdownPromise;
    resolveShutdownPromise = null;
    onFatalExit(shutdownExitCode);
    resolve?.();
  }

  function maybeFinishShutdown() {
    if (!shuttingDown) return;
    if (activeProcesses().length === 0) {
      completeShutdown();
    }
  }

  function shutdown(signal = "SIGTERM", exitCode = 0) {
    if (shuttingDown && shutdownPromise) {
      return shutdownPromise;
    }
    shuttingDown = true;
    shutdownExitCode = exitCode;

    if (restartTimer) {
      clearTimeoutFn(restartTimer);
      restartTimer = null;
    }
    if (stableTimer) {
      clearTimeoutFn(stableTimer);
      stableTimer = null;
    }

    const targets = activeProcesses();
    if (targets.length === 0) {
      onFatalExit(shutdownExitCode);
      shutdownPromise = Promise.resolve();
      return shutdownPromise;
    }

    logger.log(`[render-start] Received ${signal} — shutting down ${targets.length} process(es)...`);

    shutdownPromise = new Promise((resolve) => {
      resolveShutdownPromise = resolve;
    });

    for (const proc of targets) {
      try {
        if (!proc.child.killed) {
          proc.child.kill(signal);
        }
      } catch {
        // ignore if child already exited
      }
    }

    forceKillTimer = setTimeoutFn(() => {
      forceKillTimer = null;
      for (const proc of activeProcesses()) {
        logger.error(
          `[render-start] Process "${proc.name}" did not exit within ${forceKillMs}ms — sending SIGKILL...`,
        );
        try {
          proc.child.kill("SIGKILL");
        } catch {
          // ignore if child already exited
        }
      }
      completeShutdown();
    }, forceKillMs);
    forceKillTimer.unref?.();

    return shutdownPromise;
  }

  function startWorker() {
    if (shuttingDown) return null;

    const spec = resolveWorkerSpawnSpec(repoRoot, existsSyncFn);
    const workerEnv = buildWorkerEnv(env, storageRoot);
    const workerChild = spawnFn(execPath, spec.args, {
      cwd: spec.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: workerEnv,
    });

    pipePrefixedStream(workerChild.stdout, "[worker]", stdoutWrite);
    pipePrefixedStream(workerChild.stderr, "[worker]", stderrWrite);

    const startedAt = nowFn();
    const state = { name: "worker", child: workerChild, exited: false };
    workerState = state;

    if (stableTimer) {
      clearTimeoutFn(stableTimer);
    }
    stableTimer = setTimeoutFn(() => {
      crashCount = 0;
    }, stableUptimeMs);
    stableTimer.unref?.();

    let handledTermination = false;
    const handleWorkerDown = (code, signal) => {
      if (handledTermination) return;
      handledTermination = true;

      if (stableTimer) {
        clearTimeoutFn(stableTimer);
        stableTimer = null;
      }

      state.exited = true;
      if (workerState === state) {
        workerState = null;
      }

      if (shuttingDown) {
        maybeFinishShutdown();
        return;
      }

      const uptimeMs = Math.max(0, nowFn() - startedAt);
      if (uptimeMs >= stableUptimeMs) {
        crashCount = 0;
      }

      const delayMs = backoffMs[Math.min(crashCount, backoffMs.length - 1)];
      crashCount += 1;

      logger.error(
        `[render-start] Worker exited (code=${code ?? "null"}, signal=${signal ?? "none"}, uptime=${uptimeMs}ms). Restarting in ${delayMs}ms (attempt ${crashCount})...`,
      );

      restartTimer = setTimeoutFn(() => {
        restartTimer = null;
        if (!shuttingDown) {
          startWorker();
        }
      }, delayMs);
    };

    workerChild.on("exit", (code, signal) => {
      handleWorkerDown(code, signal);
    });

    workerChild.on("error", (err) => {
      logger.error(
        `[render-start] Worker spawn error: ${err instanceof Error ? err.message : String(err)}`,
      );
      handleWorkerDown(1, null);
    });

    return workerChild;
  }

  function start() {
    const webChild = spawnFn(
      execPath,
      [
        `--max-old-space-size=${webMaxOldSpaceMb}`,
        "node_modules/next/dist/bin/next",
        "start",
        "-H",
        "0.0.0.0",
        "-p",
        port,
      ],
      {
        cwd: path.join(repoRoot, "apps", "web"),
        stdio: "inherit",
        env: {
          ...env,
          PORT: port,
          HOSTNAME: "0.0.0.0",
          STORAGE_ROOT: storageRoot,
        },
      },
    );

    webState = { name: "web", child: webChild, exited: false };

    webChild.on("exit", (code, signal) => {
      if (webState) webState.exited = true;
      if (shuttingDown) {
        maybeFinishShutdown();
        return;
      }
      logger.error(
        `[render-start] Web server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"}).`,
      );
      void shutdown("SIGTERM", code ?? 1);
    });

    const workerMode = shouldSpawnEmbeddedWorker(env);
    if (workerMode.spawn) {
      logger.log("[render-start] REDIS_URL detected — starting @alice/worker alongside web server.");
      startWorker();
    } else if (workerMode.reason === "disabled") {
      logger.log("[render-start] DISABLE_EMBEDDED_WORKER=true — running web server only.");
    } else if (workerMode.reason === "inline_queue") {
      logger.log("[render-start] INLINE_QUEUE=true — running single-process inline queue mode.");
    } else {
      logger.log("[render-start] REDIS_URL not set — running web server only (inline queue mode).");
    }

    return {
      web: webChild,
      get worker() {
        return workerState?.child ?? null;
      },
      workerMode,
    };
  }

  return {
    start,
    shutdown,
    getState: () => ({
      shuttingDown,
      crashCount,
      webRunning: Boolean(webState && !webState.exited),
      workerRunning: Boolean(workerState && !workerState.exited),
      restartScheduled: Boolean(restartTimer),
    }),
  };
}

async function ensureYtDlpAtStartup({ repoRoot, env }) {
  if (["1", "true", "yes"].includes(String(env.YTDLP_SKIP_STARTUP_UPDATE ?? "").trim().toLowerCase())) {
    return;
  }

  const existing = findExistingYtDlp({ repoRoot, env });
  const forceUpdate = ["1", "true", "yes"].includes(
    String(env.YTDLP_FORCE_STARTUP_UPDATE ?? "").trim().toLowerCase(),
  );

  if (!existing || forceUpdate) {
    console.log(
      existing
        ? `[render-start] Refreshing yt-dlp (${existing.version})...`
        : "[render-start] yt-dlp not found — downloading latest standalone release...",
    );
    await installOrUpdateYtDlp({
      repoRoot,
      env,
      timeoutMs: 15_000,
    }).catch((err) => {
      console.warn(
        "[render-start] yt-dlp startup install/update skipped:",
        err instanceof Error ? err.message : String(err),
      );
    });
    return;
  }

  console.log(`[render-start] yt-dlp ready (${existing.version} at ${existing.binPath})`);

  const maxAgeHoursRaw = Number(env.YTDLP_STARTUP_MAX_AGE_HOURS ?? 6);
  const maxAgeMs =
    Number.isFinite(maxAgeHoursRaw) && maxAgeHoursRaw >= 0 ? maxAgeHoursRaw * 3_600_000 : 6 * 3_600_000;
  try {
    if (fs.existsSync(existing.binPath)) {
      const stat = fs.statSync(existing.binPath);
      if (Date.now() - stat.mtimeMs >= maxAgeMs) {
        console.log("[render-start] Scheduling background atomic yt-dlp update...");
        void installOrUpdateYtDlp({
          repoRoot,
          env,
          timeoutMs: 30_000,
        }).catch((err) => {
          console.warn(
            "[render-start] Background yt-dlp update failed:",
            err instanceof Error ? err.message : String(err),
          );
        });
      }
    }
  } catch {
    // ignore stat errors
  }
}

export async function main() {
  assertProductionSecrets(process.env);

  const repoRoot = process.cwd();
  const port = process.env.PORT?.trim() || "3000";
  const storageRoot = process.env.STORAGE_ROOT?.trim() || path.join(repoRoot, ".storage");

  prependPathDirs(process.env, [
    ...(process.env.YTDLP_BIN_DIR?.trim() ? [path.resolve(process.env.YTDLP_BIN_DIR.trim())] : []),
    path.join(repoRoot, "bin"),
    path.join(os.homedir(), ".local", "bin"),
    path.dirname(process.execPath),
  ]);

  await ensureYtDlpAtStartup({ repoRoot, env: process.env });

  fs.mkdirSync(storageRoot, { recursive: true });

  if (process.env.DATABASE_URL?.trim()) {
    try {
      const prismaBin = path.join(repoRoot, "node_modules", ".bin", "prisma");
      if (fs.existsSync(prismaBin)) {
        console.log("[render-start] Syncing Prisma database schema...");
        const pushRes = spawnSync(
          prismaBin,
          ["db", "push", "--schema", "packages/db/prisma/schema.prisma", "--skip-generate"],
          {
            cwd: repoRoot,
            stdio: "inherit",
            env: process.env,
            timeout: 30_000,
          },
        );
        if (pushRes.status !== 0) {
          console.warn(`[render-start] prisma db push exited with code ${pushRes.status ?? 1} (continuing startup)`);
        }
      }
      console.log("[render-start] Syncing database plans & optional bootstrap admin...");
      const seedRes = spawnSync(
        process.execPath,
        ["--import", "tsx", "packages/db/src/seed.ts"],
        {
          cwd: repoRoot,
          stdio: "inherit",
          env: process.env,
          timeout: 20_000,
        },
      );
      if (seedRes.status !== 0) {
        console.warn(`[render-start] Seed exited with code ${seedRes.status ?? 1} (continuing startup)`);
      }
    } catch (err) {
      console.warn("[render-start] Seed skipped:", err);
    }
  }

  const supervisor = createSupervisor({
    repoRoot,
    env: process.env,
    port,
    storageRoot,
  });

  process.on("SIGTERM", () => {
    void supervisor.shutdown("SIGTERM", 0);
  });
  process.on("SIGINT", () => {
    void supervisor.shutdown("SIGINT", 0);
  });

  supervisor.start();
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error("[render-start] Fatal error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

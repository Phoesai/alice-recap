import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function assertProductionSecrets(rawEnv = process.env) {
  if (rawEnv.NODE_ENV !== "production") return;

  const issues = [];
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

async function ensureYtDlpAtStartup() {
  if (["1", "true", "yes"].includes(String(process.env.YTDLP_SKIP_STARTUP_UPDATE ?? "").trim().toLowerCase())) {
    return;
  }

  const existing = findExistingYtDlp({ repoRoot, env: process.env });
  const forceUpdate = ["1", "true", "yes"].includes(
    String(process.env.YTDLP_FORCE_STARTUP_UPDATE ?? "").trim().toLowerCase(),
  );

  if (!existing || forceUpdate) {
    console.log(
      existing
        ? `[render-start] Refreshing yt-dlp (${existing.version})...`
        : "[render-start] yt-dlp not found — downloading latest standalone release...",
    );
    await installOrUpdateYtDlp({
      repoRoot,
      env: process.env,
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

  const maxAgeHoursRaw = Number(process.env.YTDLP_STARTUP_MAX_AGE_HOURS ?? 6);
  const maxAgeMs =
    Number.isFinite(maxAgeHoursRaw) && maxAgeHoursRaw >= 0 ? maxAgeHoursRaw * 3_600_000 : 6 * 3_600_000;
  try {
    if (fs.existsSync(existing.binPath)) {
      const stat = fs.statSync(existing.binPath);
      if (Date.now() - stat.mtimeMs >= maxAgeMs) {
        console.log("[render-start] Scheduling background atomic yt-dlp update...");
        void installOrUpdateYtDlp({
          repoRoot,
          env: process.env,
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

await ensureYtDlpAtStartup();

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
    console.log("[render-start] Syncing database plans & configured admin accounts...");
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

const children = [];
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

const hasAtLeast2GbRam = os.totalmem() >= 1.5 * 1024 * 1024 * 1024;
const parseHeapMb = (raw, fallback) => {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n >= 128 ? n : fallback;
};
// Sized for >= 2 GB Render standard tier (768 MB web + 512 MB worker, leaving headroom for FFmpeg);
// falls back to 256/160 on <= 1.5 GB hosts.
const webMaxOldSpaceMb = parseHeapMb(
  process.env.NODE_WEB_MAX_OLD_SPACE_MB,
  hasAtLeast2GbRam ? 768 : 256,
);
const workerMaxOldSpaceMb = parseHeapMb(
  process.env.NODE_WORKER_MAX_OLD_SPACE_MB,
  hasAtLeast2GbRam ? 512 : 160,
);

const webProc = spawn(
  process.execPath,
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
    cwd: path.join(repoRoot, "apps/web"),
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: port,
      HOSTNAME: "0.0.0.0",
      STORAGE_ROOT: storageRoot,
    },
  },
);
children.push(webProc);

webProc.on("exit", (code) => {
  if (!shuttingDown) {
    console.error(`[render-start] web exited with code ${code ?? 1}`);
    shutdown("SIGTERM");
    process.exit(code ?? 1);
  }
});

if (process.env.REDIS_URL?.trim()) {
  console.log("[render-start] REDIS_URL detected — starting @alice/worker in same container");
  const workerProc = spawn(
    process.execPath,
    [`--max-old-space-size=${workerMaxOldSpaceMb}`, "--import", "tsx", "src/index.ts"],
    {
      cwd: path.join(repoRoot, "apps/worker"),
      stdio: "inherit",
      env: {
        ...process.env,
        STORAGE_ROOT: storageRoot,
      },
    },
  );
  children.push(workerProc);

  workerProc.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`[render-start] worker exited with code ${code ?? 1}`);
      shutdown("SIGTERM");
      process.exit(code ?? 1);
    }
  });
} else {
  console.log("[render-start] REDIS_URL empty — running web with inline pipeline");
}

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const port = process.env.PORT?.trim() || "3000";
const storageRoot = process.env.STORAGE_ROOT?.trim() || path.join(repoRoot, ".storage");

fs.mkdirSync(storageRoot, { recursive: true });

if (process.env.DATABASE_URL?.trim()) {
  try {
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

const webProc = spawn(
  process.execPath,
  ["--max-old-space-size=256", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0", "-p", port],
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
    ["--max-old-space-size=160", "--import", "tsx", "src/index.ts"],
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

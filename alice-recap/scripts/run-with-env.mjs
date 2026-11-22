import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const envPath = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const [target, ...rest] = process.argv.slice(2);
if (!target) {
  console.error("Usage: node scripts/run-with-env.mjs <script.ts> [...args]");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--import", "tsx", target, ...rest], {
  stdio: "inherit",
  env: process.env,
});

process.exit(result.status ?? 1);

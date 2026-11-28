import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const YTDLP_RELEASES_BASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const MIN_STANDALONE_BYTES = 500_000;

export function resolveYtDlpAssetName(platform = process.platform, arch = process.arch) {
  if (platform === "win32") return "yt-dlp.exe";
  if (platform === "darwin") return "yt-dlp_macos";
  if (platform === "linux") {
    if (arch === "x64") return "yt-dlp_linux";
    if (arch === "arm64") return "yt-dlp_linux_aarch64";
    if (arch === "arm") return "yt-dlp_linux_armv7l";
    return "yt-dlp";
  }
  return "yt-dlp";
}

export function resolveYtDlpBinName(platform = process.platform) {
  return platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
}

export function prependPathDirs(env = process.env, extraDirs = []) {
  const existing = String(env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean);
  const merged = [];
  const seen = new Set();

  for (const dir of [...extraDirs, ...existing]) {
    if (!dir) continue;
    const normalized = path.resolve(dir);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    merged.push(normalized);
  }

  const nextPath = merged.join(path.delimiter);
  env.PATH = nextPath;
  return nextPath;
}

export function getYtDlpVersion(binPath, spawnSyncImpl = spawnSync) {
  try {
    const res = spawnSyncImpl(binPath, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    if (res && res.status === 0) {
      const ver = String(res.stdout ?? "").trim().split(/\r?\n/)[0]?.trim();
      return ver || "unknown";
    }
  } catch {
    // ignore missing or non-executable binary
  }
  return null;
}

export function findExistingYtDlp({
  repoRoot = process.cwd(),
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  spawnSyncImpl = spawnSync,
} = {}) {
  const binName = resolveYtDlpBinName(platform);
  const candidates = [];
  if (env.YTDLP_BIN?.trim()) {
    candidates.push(path.resolve(env.YTDLP_BIN.trim()));
  }
  if (env.YTDLP_BIN_DIR?.trim()) {
    candidates.push(path.join(path.resolve(env.YTDLP_BIN_DIR.trim()), binName));
  }
  candidates.push(
    path.join(repoRoot, "bin", binName),
    path.join(homeDir, ".local", "bin", binName),
    binName,
  );

  for (const candidate of candidates) {
    if (candidate !== binName && !fs.existsSync(candidate)) continue;
    const version = getYtDlpVersion(candidate, spawnSyncImpl);
    if (version) {
      return { binPath: candidate, version };
    }
  }
  return null;
}

function resolveWritableTargetDir({
  repoRoot = process.cwd(),
  env = process.env,
  homeDir = os.homedir(),
} = {}) {
  const candidates = [];
  if (env.YTDLP_BIN_DIR?.trim()) {
    candidates.push(path.resolve(env.YTDLP_BIN_DIR.trim()));
  }
  candidates.push(
    path.join(repoRoot, "bin"),
    path.join(homeDir, ".local", "bin"),
  );

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {
      // try next fallback dir
    }
  }
  throw new Error(`No writable yt-dlp binary directory found among: ${candidates.join(", ")}`);
}

async function downloadAndVerifyAsset({
  url,
  targetPath,
  fetchImpl = fetch,
  spawnSyncImpl = spawnSync,
  timeoutMs = 45_000,
  minBytes = MIN_STANDALONE_BYTES,
}) {
  const res = await fetchImpl(url, {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": "alice-recap-render-build/1.0",
      Accept: "application/octet-stream,*/*",
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }

  const contentType = String(res.headers?.get?.("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    throw new Error(`Unexpected HTML response (${contentType}) from ${url}`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength < minBytes) {
    throw new Error(
      `Downloaded yt-dlp payload from ${url} is unexpectedly small (${buf.byteLength} bytes)`,
    );
  }
  const headText = buf.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (headText.startsWith("<!doctype") || headText.startsWith("<html")) {
    throw new Error(`Downloaded HTML payload instead of yt-dlp binary from ${url}`);
  }

  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, buf, { mode: 0o755 });
    fs.chmodSync(tmpPath, 0o755);

    const version = getYtDlpVersion(tmpPath, spawnSyncImpl);
    if (!version) {
      throw new Error(`Verification failed (${tmpPath} --version did not exit 0)`);
    }

    fs.renameSync(tmpPath, targetPath);
    fs.chmodSync(targetPath, 0o755);
    return { targetPath, version, bytes: buf.byteLength };
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export async function installOrUpdateYtDlp({
  repoRoot = process.cwd(),
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
  fetchImpl = fetch,
  spawnSyncImpl = spawnSync,
  timeoutMs = 45_000,
  minBytes = MIN_STANDALONE_BYTES,
  skipAutoUpdate,
  requireBinary,
  logger = console,
} = {}) {
  const localRepoBin = path.join(repoRoot, "bin");
  const localUserBin = path.join(homeDir, ".local", "bin");
  const configuredDir = env.YTDLP_BIN_DIR?.trim()
    ? [path.resolve(env.YTDLP_BIN_DIR.trim())]
    : [];
  const pathEnv = prependPathDirs(env, [
    ...configuredDir,
    localRepoBin,
    localUserBin,
    path.dirname(process.execPath),
  ]);

  const shouldSkip =
    skipAutoUpdate ??
    ["1", "true", "yes"].includes(String(env.YTDLP_SKIP_AUTO_UPDATE ?? "").trim().toLowerCase());
  const mustInstall =
    requireBinary ??
    ["1", "true", "yes"].includes(String(env.YTDLP_REQUIRE_INSTALL ?? "").trim().toLowerCase());

  const existing = findExistingYtDlp({ repoRoot, env, homeDir, platform, spawnSyncImpl });
  if (shouldSkip) {
    if (existing) {
      logger.log?.(
        `[render-build] Skipping yt-dlp download; using ${existing.binPath} (${existing.version})`,
      );
    }
    return {
      ok: Boolean(existing),
      updated: false,
      binPath: existing?.binPath ?? null,
      version: existing?.version ?? null,
      pathEnv,
    };
  }

  let targetDir;
  try {
    targetDir = resolveWritableTargetDir({ repoRoot, env, homeDir });
    prependPathDirs(env, [targetDir]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn?.(`[render-build] ${message}`);
    if (existing) {
      return {
        ok: true,
        updated: false,
        binPath: existing.binPath,
        version: existing.version,
        pathEnv: env.PATH,
      };
    }
    if (mustInstall) throw err;
    return {
      ok: false,
      updated: false,
      binPath: null,
      version: null,
      error: message,
      pathEnv: env.PATH,
    };
  }

  const binName = resolveYtDlpBinName(platform);
  const targetPath = path.join(targetDir, binName);
  const primaryAsset = resolveYtDlpAssetName(platform, arch);
  const assetUrls = [`${YTDLP_RELEASES_BASE}/${primaryAsset}`];
  if (primaryAsset !== "yt-dlp" && platform !== "win32") {
    assetUrls.push(`${YTDLP_RELEASES_BASE}/yt-dlp`);
  }

  let lastError = null;
  for (const url of assetUrls) {
    try {
      const result = await downloadAndVerifyAsset({
        url,
        targetPath,
        fetchImpl,
        spawnSyncImpl,
        timeoutMs,
        minBytes,
      });
      logger.log?.(
        `[render-build] yt-dlp ready (${result.version}, ${(result.bytes / (1024 * 1024)).toFixed(1)} MB) -> ${result.targetPath}`,
      );
      return {
        ok: true,
        updated: true,
        binPath: result.targetPath,
        version: result.version,
        pathEnv: env.PATH,
      };
    } catch (err) {
      lastError = err;
      logger.warn?.(
        `[render-build] Failed downloading ${url}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const fallbackExisting = findExistingYtDlp({ repoRoot, env, homeDir, platform, spawnSyncImpl });
  const errMsg = lastError instanceof Error ? lastError.message : String(lastError ?? "Download failed");
  if (fallbackExisting) {
    logger.warn?.(
      `[render-build] Using existing yt-dlp (${fallbackExisting.version}) at ${fallbackExisting.binPath} after download failure: ${errMsg}`,
    );
    return {
      ok: true,
      updated: false,
      binPath: fallbackExisting.binPath,
      version: fallbackExisting.version,
      error: errMsg,
      pathEnv: env.PATH,
    };
  }

  if (mustInstall) {
    throw lastError ?? new Error(`Unable to install yt-dlp: ${errMsg}`);
  }
  logger.warn?.(
    `[render-build] Could not install yt-dlp (${errMsg}); continuing build cleanly.`,
  );
  return {
    ok: false,
    updated: false,
    binPath: null,
    version: null,
    error: errMsg,
    pathEnv: env.PATH,
  };
}

function runStep(command, args, opts = {}) {
  const res = spawnSync(command, args, {
    cwd: opts.cwd ?? process.cwd(),
    stdio: "inherit",
    env: opts.env ?? process.env,
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${res.status ?? 1}`,
    );
  }
}

async function main() {
  const argv = new Set(process.argv.slice(2));
  const repoRoot = process.cwd();

  await installOrUpdateYtDlp({ repoRoot, env: process.env });

  if (argv.has("--yt-dlp-only")) {
    return;
  }

  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  if (!argv.has("--skip-install") && process.env.SKIP_PNPM_INSTALL !== "1") {
    console.log("[render-build] Installing workspace dependencies (pnpm install --frozen-lockfile)...");
    runStep(pnpmCmd, ["install", "--frozen-lockfile"], { cwd: repoRoot });
  }

  console.log("[render-build] Generating Prisma client...");
  runStep(pnpmCmd, ["db:generate"], { cwd: repoRoot });

  if (!argv.has("--skip-web-build") && process.env.SKIP_WEB_BUILD !== "1") {
    console.log("[render-build] Building @alice/web production bundle...");
    runStep(pnpmCmd, ["--filter", "@alice/web", "build"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    });
  }

  if (!argv.has("--skip-worker-build") && process.env.SKIP_WORKER_BUILD !== "1") {
    console.log("[render-build] Building @alice/worker bundle...");
    runStep(pnpmCmd, ["--filter", "@alice/worker", "build"], {
      cwd: repoRoot,
    });
  }
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error("[render-build] Fatal error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

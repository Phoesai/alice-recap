import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const coreJs = require.resolve("@ffmpeg/core");
const coreDir = path.dirname(coreJs);
const sourceDir = coreDir;
const targetDir = path.join(webRoot, "public", "vendor", "ffmpeg");
const isCloudflareBuild = process.env.CLOUDFLARE === "1" || process.env.CF_PAGES === "1";
const cloudflareAssetLimitBytes = 25 * 1024 * 1024;
fs.mkdirSync(targetDir, { recursive: true });
const copied = [];
// @ffmpeg/core 0.12.10's single-threaded UMD runtime needs only its JS and WASM
// files; unlike @ffmpeg/ffmpeg's multithread build, it has no worker companion.
for (const filename of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) {
  const sourcePath = path.join(sourceDir, filename);
  if (!fs.existsSync(sourcePath)) throw new Error(`Missing @ffmpeg/core asset: ${sourcePath}`);
  const targetPath = path.join(targetDir, filename);
  const size = fs.statSync(sourcePath).size;
  if (isCloudflareBuild && filename === "ffmpeg-core.wasm" && size > cloudflareAssetLimitBytes) {
    fs.rmSync(targetPath, { force: true });
    console.log(`[web-build] skipped oversized ffmpeg-core.wasm (${(size / (1024 * 1024)).toFixed(1)} MiB) for Cloudflare; browser loader uses the pinned CDN fallback`);
    continue;
  }
  fs.copyFileSync(sourcePath, targetPath);
  copied.push(filename);
}
console.log(`[web-build] copied ${copied.join(" and ")} to public/vendor/ffmpeg`);

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = path.join(webRoot, ".open-next", "assets");
const maxAssetBytes = 24 * 1024 * 1024;
const removed = [];

function removeOversizedAssets(directory) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      removeOversizedAssets(absolutePath);
      continue;
    }
    if (entry.isFile() && fs.statSync(absolutePath).size > maxAssetBytes) {
      fs.rmSync(absolutePath, { force: true });
      removed.push(path.relative(webRoot, absolutePath));
    }
  }
}

removeOversizedAssets(assetsRoot);

// Also remove a stale local copy left by a prior non-Cloudflare build.
const publicWasmPath = path.join(webRoot, "public", "vendor", "ffmpeg", "ffmpeg-core.wasm");
if (fs.existsSync(publicWasmPath) && fs.statSync(publicWasmPath).size > maxAssetBytes) {
  fs.rmSync(publicWasmPath, { force: true });
  removed.push(path.relative(webRoot, publicWasmPath));
}

if (removed.length) {
  console.log(`[web-build] removed assets larger than 24 MiB: ${removed.join(", ")}`);
} else {
  console.log("[web-build] no oversized Cloudflare assets found");
}

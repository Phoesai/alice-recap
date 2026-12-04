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
fs.mkdirSync(targetDir, { recursive: true });
for (const filename of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) {
  const sourcePath = path.join(sourceDir, filename);
  if (!fs.existsSync(sourcePath)) throw new Error(`Missing @ffmpeg/core asset: ${sourcePath}`);
  fs.copyFileSync(sourcePath, path.join(targetDir, filename));
}
console.log("[web-build] copied single-thread ffmpeg.wasm assets to public/vendor/ffmpeg");

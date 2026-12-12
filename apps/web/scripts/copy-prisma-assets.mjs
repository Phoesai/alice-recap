import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readdir, realpath, stat } from "node:fs/promises";

const webDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const monorepoRoot = path.resolve(webDir, "../..");
const requireFromDb = createRequire(path.join(monorepoRoot, "packages/db/package.json"));
const prismaClientEntry = requireFromDb.resolve("@prisma/client");
const prismaPackageDir = path.dirname(prismaClientEntry);

const sourceCandidates = [
  path.join(monorepoRoot, "node_modules/.prisma/client"),
  path.join(monorepoRoot, "packages/db/node_modules/.prisma/client"),
  path.resolve(prismaPackageDir, "../../.prisma/client"),
  path.join(webDir, "node_modules/.prisma/client"),
];
const enginePattern = /^(?:libquery_engine-|query_engine-)/;

async function generatedAssetsIn(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const hasSchema = entries.some((entry) => entry.isFile() && entry.name === "schema.prisma");
    const engines = entries.filter((entry) => entry.isFile() && enginePattern.test(entry.name));
    const clientModules = entries.filter(
      (entry) =>
        entry.isFile() &&
        (/^(?:default|edge|index|wasm)(?:\.d\.ts|\.js|\.mjs)$/.test(entry.name) ||
          /^wasm-(?:worker|edge-light)-loader\.mjs$/.test(entry.name) ||
          entry.name.endsWith(".wasm")),
    );
    return hasSchema && engines.length > 0
      ? {
          files: [
            ...new Set([
              ...engines.map((entry) => entry.name),
              ...clientModules.map((entry) => entry.name),
            ]),
          ],
          engineCount: engines.length,
        }
      : null;
  } catch {
    return null;
  }
}

let sourceDir;
let generatedFiles;
let engineCount;
for (const candidate of [...new Set(sourceCandidates)]) {
  const generated = await generatedAssetsIn(candidate);
  if (generated) {
    sourceDir = candidate;
    generatedFiles = generated.files;
    engineCount = generated.engineCount;
    break;
  }
}

if (!sourceDir) {
  throw new Error(
    "Could not find generated Prisma schema.prisma and query engine binaries. Run prisma generate before copying assets.",
  );
}

const assets = ["schema.prisma", ...generatedFiles];
const destinations = [
  path.join(webDir, ".prisma/client"),
  path.join(webDir, "node_modules/.prisma/client"),
];
const sourceRealPath = await realpath(sourceDir);

for (const destinationDir of destinations) {
  await mkdir(destinationDir, { recursive: true });
  let destinationRealPath;
  try {
    destinationRealPath = await realpath(destinationDir);
  } catch {
    destinationRealPath = path.resolve(destinationDir);
  }

  for (const asset of assets) {
    const sourcePath = path.join(sourceDir, asset);
    const destinationPath = path.join(destinationDir, asset);
    if (sourceRealPath === destinationRealPath) continue;
    const sourceInfo = await stat(sourcePath);
    if (!sourceInfo.isFile()) continue;
    await copyFile(sourcePath, destinationPath);
  }
}

console.log(`Copied Prisma schema, generated JS/WASM client entrypoints, and ${engineCount} query engine file(s) into apps/web/.prisma/client and apps/web/node_modules/.prisma/client`);

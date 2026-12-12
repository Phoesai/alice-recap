import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, cp, mkdir, readdir, realpath, stat } from "node:fs/promises";

const webDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const monorepoRoot = path.resolve(webDir, "../..");
const workerDir = path.join(monorepoRoot, "apps/worker");
const requireFromDb = createRequire(path.join(monorepoRoot, "packages/db/package.json"));
const prismaClientEntry = requireFromDb.resolve("@prisma/client");
const prismaPackageDir = path.dirname(await realpath(prismaClientEntry));

const sourceCandidates = [
  path.join(monorepoRoot, "node_modules/.prisma/client"),
  path.join(monorepoRoot, "packages/db/node_modules/.prisma/client"),
  path.resolve(prismaPackageDir, "../../.prisma/client"),
  path.join(webDir, "node_modules/.prisma/client"),
];
const enginePattern = /^(?:libquery_engine-|query_engine-)/;

async function generatedEnginesIn(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const hasSchema = entries.some((entry) => entry.isFile() && entry.name === "schema.prisma");
    const engines = entries.filter((entry) => entry.isFile() && enginePattern.test(entry.name));
    return hasSchema && engines.length > 0 ? engines.map((entry) => entry.name) : null;
  } catch {
    return null;
  }
}

let sourceDir;
let engineFiles;
for (const candidate of [...new Set(sourceCandidates)]) {
  const engines = await generatedEnginesIn(candidate);
  if (engines) {
    sourceDir = candidate;
    engineFiles = engines;
    break;
  }
}

if (!sourceDir) {
  throw new Error(
    "Could not find generated Prisma schema.prisma and query engine binaries. Run prisma generate before copying assets.",
  );
}

const assets = ["schema.prisma", ...engineFiles];
const destinations = [
  path.join(webDir, ".prisma/client"),
  path.join(webDir, "node_modules/.prisma/client"),
];
const sourceRealPath = await realpath(sourceDir);

// The worker bundle loads Prisma at runtime from its own module path. Package
// the client and the complete generated client directory next to that bundle,
// rather than relying on Next.js tracing to include these Node runtime assets.
const workerNodeModules = path.join(workerDir, "node_modules");
const workerPrismaPackage = path.join(workerNodeModules, "@prisma/client");
await mkdir(path.dirname(workerPrismaPackage), { recursive: true });
await cp(prismaPackageDir, workerPrismaPackage, {
  recursive: true,
  dereference: true,
  force: true,
});
const workerGeneratedClient = path.join(workerNodeModules, ".prisma/client");
await mkdir(path.dirname(workerGeneratedClient), { recursive: true });
await cp(sourceDir, workerGeneratedClient, {
  recursive: true,
  dereference: true,
  force: true,
});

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

console.log(
  `Copied Prisma client and generated assets (${engineFiles.length} query engine file(s)) into apps/web and apps/worker runtime directories`,
);

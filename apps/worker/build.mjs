import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const workerDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(workerDir, "../..");

function resolveEsbuild() {
  const requireFromWorker = createRequire(path.join(workerDir, "package.json"));
  const tsxEntry = requireFromWorker.resolve("tsx");
  const requireFromTsx = createRequire(tsxEntry);
  return requireFromTsx("esbuild");
}

function createPrismaClientShimPlugin() {
  return {
    name: "alice-prisma-client-shim",
    setup(build) {
      build.onResolve({ filter: /^@prisma\/client$/ }, () => ({
        path: "@prisma/client",
        namespace: "alice-prisma-shim",
      }));
      build.onLoad({ filter: /.*/, namespace: "alice-prisma-shim" }, () => {
        const dbRequire = createRequire(path.join(repoRoot, "packages/db/package.json"));
        const prismaPkg = dbRequire("@prisma/client");
        const runtimeKeys = Object.keys(prismaPkg).filter(
          (k) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== "default",
        );
        return {
          contents: [
            'import { createRequire as __aliceCreateRequire } from "node:module";',
            'import __alicePath from "node:path";',
            'import { fileURLToPath as __aliceFileURLToPath } from "node:url";',
            "const __aliceDistDir = __alicePath.dirname(__aliceFileURLToPath(import.meta.url));",
            'const __aliceDbReq = __aliceCreateRequire(__alicePath.resolve(__aliceDistDir, "../../../packages/db/package.json"));',
            'const __alicePrismaPkg = __aliceDbReq("@prisma/client");',
            ...runtimeKeys.map((k) => `export const ${k} = __alicePrismaPkg[${JSON.stringify(k)}];`),
            "export default __alicePrismaPkg;",
          ].join("\n"),
          loader: "js",
        };
      });
    },
  };
}

function createWorkspaceAliasPlugin() {
  const aliasMap = new Map([
    ["@alice/core", path.join(repoRoot, "packages/core/src/index.ts")],
    ["@alice/ai", path.join(repoRoot, "packages/ai/src/index.ts")],
    ["@alice/db", path.join(repoRoot, "packages/db/src/index.ts")],
    ["@alice/pipeline", path.join(repoRoot, "packages/pipeline/src/index.ts")],
  ]);

  return {
    name: "alice-workspace-aliases",
    setup(build) {
      build.onResolve({ filter: /^@alice\// }, (args) => {
        const exact = aliasMap.get(args.path);
        if (exact) return { path: exact };

        if (args.path.startsWith("@alice/core/")) {
          const subpath = args.path.slice("@alice/core/".length);
          if (subpath.endsWith(".json")) {
            return { path: path.join(repoRoot, "packages/core", subpath) };
          }
          return { path: path.join(repoRoot, "packages/core/src", `${subpath}.ts`) };
        }
        if (args.path.startsWith("@alice/pipeline/")) {
          const subpath = args.path.slice("@alice/pipeline/".length);
          return { path: path.join(repoRoot, "packages/pipeline/src", `${subpath}.ts`) };
        }
        return undefined;
      });
    },
  };
}

export async function buildWorkerBundle() {
  const esbuild = resolveEsbuild();
  const outfile = path.join(workerDir, "dist", "index.mjs");

  await esbuild.build({
    entryPoints: [path.join(workerDir, "src", "index.ts")],
    outfile,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    logLevel: "info",
    external: ["bullmq", "ioredis"],
    plugins: [createWorkspaceAliasPlugin(), createPrismaClientShimPlugin()],
  });

  return outfile;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  buildWorkerBundle().catch((err) => {
    console.error("[worker:build] Failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

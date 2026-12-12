import { createRequire } from "node:module";
import path from "node:path";
import type { PrismaClient as StandardPrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: StandardPrismaClient };

function isModuleNotFound(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND";
}

function loadPrismaRuntime(
  primaryRequire: NodeJS.Require,
): typeof import("@prisma/client") {
  try {
    return primaryRequire("@prisma/client") as typeof import("@prisma/client");
  } catch (primaryError) {
    if (!isModuleNotFound(primaryError)) throw primaryError;

    // A bundled worker can execute from apps/worker/dist even when Prisma is
    // packaged with the web app or at the monorepo root. Keep the module-local
    // require first so Vitest mocks and tsx/CommonJS resolution remain intact.
    const fallbackRequirePaths = [
      path.join(process.cwd(), "package.json"),
      path.resolve(process.cwd(), "apps/web/package.json"),
      "/app/apps/worker/package.json",
      "/app/apps/web/package.json",
      "/app/package.json",
    ];
    const tried = new Set<string>();
    for (const requirePath of fallbackRequirePaths) {
      if (tried.has(requirePath)) continue;
      tried.add(requirePath);
      try {
        return createRequire(requirePath)("@prisma/client") as typeof import("@prisma/client");
      } catch (fallbackError) {
        if (!isModuleNotFound(fallbackError)) throw fallbackError;
      }
    }

    throw primaryError;
  }
}

/**
 * Load the generated standard Node client synchronously. Keeping this behind
 * createRequire preserves CommonJS/tsx callers without top-level await.
 */
export function getNodePrismaClient(): StandardPrismaClient {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  const requireFromHere = createRequire(
    typeof __filename !== "undefined" ? __filename : import.meta.url,
  );
  const { PrismaClient } = loadPrismaRuntime(requireFromHere);
  const client = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
  if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = client;
  return client;
}

export async function getRuntimeEnvValue(name: string): Promise<string | undefined> {
  return process.env[name]?.trim() || undefined;
}

export const prisma = getNodePrismaClient();

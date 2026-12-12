import { createRequire } from "node:module";
import type { PrismaClient as StandardPrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: StandardPrismaClient };

/**
 * Load the generated standard Node client synchronously. Keeping this behind
 * createRequire preserves CommonJS/tsx callers without top-level await.
 */
export function getNodePrismaClient(): StandardPrismaClient {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  const requireFromHere = createRequire(
    typeof __filename !== "undefined" ? __filename : import.meta.url,
  );
  const { PrismaClient } = requireFromHere("@prisma/client") as typeof import("@prisma/client");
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

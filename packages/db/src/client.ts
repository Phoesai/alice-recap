import { existsSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

if (process.env.VERCEL && !process.env.PRISMA_QUERY_ENGINE_LIBRARY) {
  const engineFilename = "libquery_engine-rhel-openssl-3.0.x.so.node";
  const copiedEngineCandidates = [
    path.resolve(process.cwd(), ".prisma/client", engineFilename),
    path.resolve(process.cwd(), "node_modules/.prisma/client", engineFilename),
  ];
  const copiedEnginePath = copiedEngineCandidates.find((candidate) => existsSync(candidate));
  if (copiedEnginePath) {
    process.env.PRISMA_QUERY_ENGINE_LIBRARY = copiedEnginePath;
  }
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

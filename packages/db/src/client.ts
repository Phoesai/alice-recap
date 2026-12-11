import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";

const isCloudflareWorkers =
  typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
  (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
  process.env.CF_PAGES === "1" ||
  process.env.CLOUDFLARE === "1";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
const workerAdapter = isCloudflareWorkers
  ? new PrismaPg(new Pool({ connectionString: process.env.DATABASE_URL }))
  : undefined;

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(workerAdapter ? { adapter: workerAdapter } : {}),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

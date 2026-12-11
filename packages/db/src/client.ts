import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";

const isCloudflareWorkers =
  typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
  (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
  process.env.CLOUDFLARE === "1" ||
  process.env.CF_PAGES === "1";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * Cloudflare's Worker request context is tied to socket I/O. Never retain a pg
 * Pool between requests: create a max-one-connection pool per operation (or
 * interactive transaction) and disconnect it as soon as that work completes.
 */
async function withRequestScopedPrisma<T>(operation: (client: PrismaClient) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL must be configured to access Prisma from Cloudflare Workers.");
  }

  const pool = new Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 10_000,
  });
  const client = new PrismaClient({
    adapter: new PrismaPg(pool),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

  try {
    return await operation(client);
  } finally {
    await client.$disconnect();
  }
}

function createRequestScopedPrismaProxy(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;

      if (property === "$transaction") {
        return (...args: unknown[]) =>
          withRequestScopedPrisma((client) => {
            const transaction = Reflect.get(client, property) as (...callArgs: unknown[]) => Promise<unknown>;
            return Reflect.apply(transaction, client, args) as Promise<unknown>;
          });
      }

      if (property.startsWith("$")) {
        return (...args: unknown[]) =>
          withRequestScopedPrisma((client) => {
            const method = Reflect.get(client, property) as (...callArgs: unknown[]) => Promise<unknown>;
            return Reflect.apply(method, client, args) as Promise<unknown>;
          });
      }

      return new Proxy({}, {
        get(_delegate, operation) {
          if (typeof operation !== "string") return undefined;
          return (...args: unknown[]) =>
            withRequestScopedPrisma((client) => {
              const delegate = Reflect.get(client, property);
              const method = Reflect.get(delegate, operation) as (...callArgs: unknown[]) => Promise<unknown>;
              return Reflect.apply(method, delegate, args) as Promise<unknown>;
            });
        },
      });
    },
  });
}

const requestScopedPrisma = isCloudflareWorkers ? createRequestScopedPrismaProxy() : null;

export const prisma =
  requestScopedPrisma ??
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (!isCloudflareWorkers && process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

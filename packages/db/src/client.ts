import type { PrismaClient as StandardPrismaClient } from "@prisma/client";
import type { PrismaNeon as PrismaNeonAdapter } from "@prisma/adapter-neon";
import type { PrismaPg as PrismaPgAdapter } from "@prisma/adapter-pg";

export function isCloudflareWorkersRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof globalThis.navigator !== "undefined" && globalThis.navigator?.userAgent === "Cloudflare-Workers") ||
    process.env.CLOUDFLARE === "1" ||
    process.env.CF_PAGES === "1"
  );
}

const isCloudflareWorkers = isCloudflareWorkersRuntime();

// Keep the Node Prisma runtime completely out of the Workers module evaluation
// path. The edge client uses only the driver adapter and never scans for engines.
const prismaRuntime = isCloudflareWorkers
  ? await import("@prisma/client/edge")
  : await import("@prisma/client");
const PrismaClientConstructor = prismaRuntime.PrismaClient;

// Preserve the DB package's generated-client exports while selecting the
// matching runtime entrypoint for this platform.
export const PrismaClient = PrismaClientConstructor;
export const Prisma = prismaRuntime.Prisma;

const globalForPrisma = globalThis as unknown as { prisma?: StandardPrismaClient };

export async function getRuntimeEnvValue(name: string): Promise<string | undefined> {
  const processValue = process.env[name]?.trim();
  if (processValue) return processValue;
  if (!isCloudflareWorkers) return undefined;

  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const cloudflareEnv = getCloudflareContext({ async: false }).env as Record<string, unknown>;
    const contextValue = cloudflareEnv[name];
    if (typeof contextValue === "string" && contextValue.trim()) return contextValue.trim();
  } catch {
    // Outside an OpenNext request context, only process.env is available.
  }
  return undefined;
}

async function resolveWorkerDatabaseUrl(): Promise<string> {
  const connectionString = await getRuntimeEnvValue("DATABASE_URL");
  if (connectionString) return connectionString;
  throw new Error("DATABASE_URL must be configured to access Prisma from Cloudflare Workers.");
}

function isNeonConnectionString(connectionString: string): boolean {
  try {
    const hostname = new URL(connectionString).hostname.toLowerCase();
    return hostname.endsWith(".neon.tech") || hostname.endsWith(".neon.database.azure.com");
  } catch {
    return false;
  }
}

/**
 * Cloudflare request context must not share sockets across requests. Build a
 * fresh Prisma client/adapter for each query (or interactive transaction), and
 * close its one-connection pool immediately after the operation finishes.
 */
async function withRequestScopedPrisma<T>(operation: (client: StandardPrismaClient) => Promise<T>): Promise<T> {
  const connectionString = await resolveWorkerDatabaseUrl();
  let adapter: PrismaNeonAdapter | PrismaPgAdapter;

  if (isNeonConnectionString(connectionString) || isCloudflareWorkers) {
    const [{ PrismaNeon }, { neonConfig }] = await Promise.all([
      import("@prisma/adapter-neon"),
      import("@neondatabase/serverless"),
    ]);
    const WebSocketConstructor = globalThis.WebSocket;
    if (!WebSocketConstructor) {
      throw new Error("WebSocket is unavailable in the Cloudflare Workers runtime.");
    }
    neonConfig.webSocketConstructor = WebSocketConstructor;
    adapter = new PrismaNeon({ connectionString, max: 1, idleTimeoutMillis: 0 });
  } else {
    const [{ PrismaPg }, { Pool }] = await Promise.all([
      import("@prisma/adapter-pg"),
      import("pg"),
    ]);
    adapter = new PrismaPg(
      new Pool({
        connectionString,
        ssl: { rejectUnauthorized: false },
        max: 1,
        idleTimeoutMillis: 0,
        connectionTimeoutMillis: 10_000,
      }),
    );
  }

  const client = new PrismaClientConstructor({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  }) as StandardPrismaClient;

  try {
    return await operation(client);
  } finally {
    await client.$disconnect();
  }
}

function createRequestScopedPrismaProxy(): StandardPrismaClient {
  return new Proxy({} as StandardPrismaClient, {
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
  new PrismaClientConstructor({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  }) as StandardPrismaClient;

if (!isCloudflareWorkers && process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

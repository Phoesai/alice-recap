import { createRequire } from "node:module";
import type { PrismaClient as StandardPrismaClient } from "@prisma/client";

export function isCloudflareWorkersRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof globalThis.navigator !== "undefined" && globalThis.navigator?.userAgent === "Cloudflare-Workers") ||
    process.env.CLOUDFLARE === "1" ||
    process.env.CF_PAGES === "1"
  );
}

const isCloudflareWorkers = isCloudflareWorkersRuntime();
let workerRuntimeEnv: Record<string, unknown> = {};
const globalForPrisma = globalThis as unknown as { prisma?: StandardPrismaClient };

/**
 * Load the generated Node client synchronously and only when requested. This
 * preserves CommonJS/tsx callers while keeping its library runtime out of the
 * Cloudflare Worker module graph.
 */
export function getNodePrismaClient(): StandardPrismaClient {
  if (isCloudflareWorkers) {
    throw new Error("The Node Prisma client cannot be loaded in Cloudflare Workers.");
  }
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
  const processValue = process.env[name]?.trim();
  if (processValue) return processValue;
  if (!isCloudflareWorkers) return undefined;

  return cloudflareEnvValue(workerRuntimeEnv, name);
}

function cloudflareEnvValue(env: Record<string, unknown>, name: string): string | undefined {
  const value = env[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Create one Wasm Prisma client for a Worker request; no Node runtime is loaded. */
async function createWorkerPrismaClient(): Promise<StandardPrismaClient> {
  // Keep this as a literal import for Next/Webpack bundling. Prisma Client 6.19.3's
  // package export points the ESM condition at a missing wasm.mjs; next.config
  // aliases it to the shipped CommonJS wasm.js dispatcher, which loads the
  // generated .prisma/client/wasm client (not the Accelerate-only /edge client).
  const [wasmClientModule, neonAdapterModule, neonModule, openNextModule] = await Promise.all([
    import("@prisma/client/wasm"),
    import("@prisma/adapter-neon"),
    import("@neondatabase/serverless"),
    import("@opennextjs/cloudflare"),
  ]);
  const { getCloudflareContext } = openNextModule;
  let cloudflareEnv: Record<string, unknown> = {};
  try {
    cloudflareEnv = getCloudflareContext({ async: false }).env as Record<string, unknown>;
  } catch {
    // Keep process.env as a fallback for local Worker emulation and tests.
  }
  workerRuntimeEnv = cloudflareEnv;

  const connectionString =
    process.env.DATABASE_URL?.trim() || cloudflareEnvValue(cloudflareEnv, "DATABASE_URL");
  if (!connectionString) {
    throw new Error("DATABASE_URL must be configured to access Prisma from Cloudflare Workers.");
  }

  const WebSocketConstructor = globalThis.WebSocket;
  if (!WebSocketConstructor) {
    throw new Error("WebSocket is unavailable in the Cloudflare Workers runtime.");
  }
  neonModule.neonConfig.webSocketConstructor = WebSocketConstructor;
  const adapter = new neonAdapterModule.PrismaNeon({
    connectionString,
    max: 1,
    idleTimeoutMillis: 0,
  });
  const client = new wasmClientModule.PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
  return client as unknown as StandardPrismaClient;
}

async function withRequestScopedPrisma<T>(
  client: StandardPrismaClient,
  operation: (client: StandardPrismaClient) => Promise<T>,
): Promise<T> {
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
        return async (...args: unknown[]) => {
          const client = await createWorkerPrismaClient();
          return withRequestScopedPrisma(client, (workerClient) => {
            const transaction = Reflect.get(workerClient, property) as (...callArgs: unknown[]) => Promise<unknown>;
            return Reflect.apply(transaction, workerClient, args) as Promise<unknown>;
          });
        };
      }

      if (property.startsWith("$")) {
        return async (...args: unknown[]) => {
          const client = await createWorkerPrismaClient();
          return withRequestScopedPrisma(client, (workerClient) => {
            const method = Reflect.get(workerClient, property) as (...callArgs: unknown[]) => Promise<unknown>;
            return Reflect.apply(method, workerClient, args) as Promise<unknown>;
          });
        };
      }

      return new Proxy({}, {
        get(_delegate, operation) {
          if (typeof operation !== "string") return undefined;
          return async (...args: unknown[]) => {
            const client = await createWorkerPrismaClient();
            return withRequestScopedPrisma(client, (workerClient) => {
              const delegate = Reflect.get(workerClient, property);
              const method = Reflect.get(delegate, operation) as (...callArgs: unknown[]) => Promise<unknown>;
              return Reflect.apply(method, delegate, args) as Promise<unknown>;
            });
          };
        },
      });
    },
  });
}

export const prisma = isCloudflareWorkers
  ? createRequestScopedPrismaProxy()
  : getNodePrismaClient();

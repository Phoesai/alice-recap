import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const workerMocks = vi.hoisted(() => ({
  edgeOptions: [] as unknown[],
  edgeQuery: vi.fn(async () => "edge-result"),
  edgeDisconnect: vi.fn(async () => undefined),
  neonOptions: [] as unknown[],
  neonConfig: {} as Record<string, unknown>,
}));

vi.mock("@prisma/client/edge", () => ({
  PrismaClient: class MockEdgePrismaClient {
    constructor(options: unknown) {
      workerMocks.edgeOptions.push(options);
    }
    $queryRaw = workerMocks.edgeQuery;
    $disconnect = workerMocks.edgeDisconnect;
  },
}));

vi.mock("@prisma/client", () => {
  throw new Error("The standard Node Prisma runtime must not load in a Worker.");
});

vi.mock("@prisma/adapter-neon", () => ({
  PrismaNeon: class MockPrismaNeon {
    constructor(options: unknown) {
      workerMocks.neonOptions.push(options);
    }
  },
}));

vi.mock("@neondatabase/serverless", () => ({ neonConfig: workerMocks.neonConfig }));

const originalCloudflare = process.env.CLOUDFLARE;
const originalCfPages = process.env.CF_PAGES;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalWebSocket = globalThis.WebSocket;
const originalWebSocketPair = (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair;

function clearEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(async () => {
  clearEnv("CLOUDFLARE", originalCloudflare);
  clearEnv("CF_PAGES", originalCfPages);
  clearEnv("DATABASE_URL", originalDatabaseUrl);
  globalThis.WebSocket = originalWebSocket;
  if (originalWebSocketPair === undefined) {
    delete (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair;
  } else {
    (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair = originalWebSocketPair;
  }
  vi.restoreAllMocks();
  await vi.resetModules();
});

describe("Prisma client runtime selection", () => {
  it("uses the edge client and PrismaNeon without scanning the filesystem on Workers", async () => {
    process.env.CLOUDFLARE = "1";
    process.env.DATABASE_URL = "postgres://worker-user:worker-pass@example.neon.tech/alice";
    class WorkerWebSocket {}
    class WorkerWebSocketPair {}
    globalThis.WebSocket = WorkerWebSocket as unknown as WebSocket;
    (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair = WorkerWebSocketPair;

    workerMocks.edgeOptions.length = 0;
    workerMocks.neonOptions.length = 0;
    workerMocks.edgeQuery.mockClear();
    workerMocks.edgeDisconnect.mockClear();
    const readdir = vi.spyOn(fs, "readdir");
    const readdirSync = vi.spyOn(fs, "readdirSync");

    const { prisma } = await import("../src/client");
    const result = await prisma.$queryRaw`SELECT 1`;

    expect(result).toBe("edge-result");
    expect(workerMocks.neonOptions).toEqual([
      { connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 0 },
    ]);
    expect(workerMocks.edgeOptions).toHaveLength(1);
    expect((workerMocks.edgeOptions[0] as { adapter: unknown }).adapter).toBeInstanceOf(
      (await import("@prisma/adapter-neon")).PrismaNeon,
    );
    expect(workerMocks.neonConfig.webSocketConstructor).toBe(WorkerWebSocket);
    expect(workerMocks.edgeDisconnect).toHaveBeenCalledOnce();
    expect(readdir).not.toHaveBeenCalled();
    expect(readdirSync).not.toHaveBeenCalled();
  });
});

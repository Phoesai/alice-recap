import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const workerMocks = vi.hoisted(() => ({
  edgeOptions: [] as unknown[],
  edgeQuery: vi.fn(async () => "edge-result"),
  edgeDisconnect: vi.fn(async () => undefined),
  neonOptions: [] as unknown[],
  nodeConstructor: vi.fn(),
  neonConfig: {} as Record<string, unknown>,
}));

vi.mock("@prisma/client/edge", () => ({
  Prisma: { runtime: "edge" },
  PrismaClient: class MockEdgePrismaClient {
    constructor(options: unknown) {
      workerMocks.edgeOptions.push(options);
    }
    $queryRaw = workerMocks.edgeQuery;
    $disconnect = workerMocks.edgeDisconnect;
  },
}));

vi.mock("@prisma/client", () => ({
  Prisma: { runtime: "node" },
  PrismaClient: class MockNodePrismaClient {
    constructor(options: unknown) {
      workerMocks.nodeConstructor(options);
    }
  },
}));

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
    workerMocks.nodeConstructor.mockClear();
    workerMocks.edgeQuery.mockClear();
    workerMocks.edgeDisconnect.mockClear();
    const readdir = vi.spyOn(fs, "readdir");
    const readdirSync = vi.spyOn(fs, "readdirSync");

    const { Prisma, PrismaClient, prisma } = await import("../src/client");
    const result = await prisma.$queryRaw`SELECT 1`;

    expect(Prisma).toEqual({ runtime: "edge" });
    expect(PrismaClient.name).toBe("MockEdgePrismaClient");
    expect(result).toBe("edge-result");
    expect(workerMocks.nodeConstructor).not.toHaveBeenCalled();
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

  it("keeps using the standard Prisma client in Node.js", async () => {
    clearEnv("CLOUDFLARE", undefined);
    clearEnv("CF_PAGES", undefined);
    delete (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair;
    workerMocks.edgeOptions.length = 0;
    workerMocks.nodeConstructor.mockClear();

    const { Prisma, PrismaClient, prisma } = await import("../src/client");

    expect(Prisma).toEqual({ runtime: "node" });
    expect(PrismaClient.name).toBe("MockNodePrismaClient");
    expect(prisma).toBeDefined();
    expect(workerMocks.nodeConstructor).toHaveBeenCalledOnce();
    expect(workerMocks.edgeOptions).toHaveLength(0);
  });
});

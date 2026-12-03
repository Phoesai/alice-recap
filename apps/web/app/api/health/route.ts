import { NextResponse } from "next/server";
import { getActiveStorageDriver, isInlineQueueMode } from "@alice/pipeline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type DbState = "up" | "down" | "skipped";
type StorageDriverState = "r2" | "local" | "misconfigured";
type QueueModeState = "redis" | "inline";

async function checkDb(): Promise<DbState> {
  if (!process.env.DATABASE_URL) return "skipped";
  try {
    const { prisma } = await import("@alice/db");
    if (typeof prisma?.$queryRaw !== "function") return "skipped";
    await prisma.$queryRaw`SELECT 1`;
    return "up";
  } catch {
    return "down";
  }
}

function checkStorageDriver(): StorageDriverState {
  try {
    return getActiveStorageDriver();
  } catch {
    return "misconfigured";
  }
}

async function handleGet() {
  const startedAt = Date.now();
  const [db, storageDriver] = await Promise.all([
    checkDb(),
    Promise.resolve(checkStorageDriver()),
  ]);

  const queueMode: QueueModeState = isInlineQueueMode(process.env) ? "inline" : "redis";

  return NextResponse.json(
    {
      ok: db !== "down" && storageDriver !== "misconfigured",
      service: "alice-web",
      version: process.env.npm_package_version ?? "0.1.0",
      db,
      aiMock: process.env.AI_MOCK !== "false",
      storageDriver,
      queueMode,
      uptimeSeconds: Math.round(process.uptime()),
      latencyMs: Date.now() - startedAt,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

const SPLASH_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: SPLASH_CORS_HEADERS });
}

export async function GET() {
  const response = await handleGet();
  Object.entries(SPLASH_CORS_HEADERS).forEach(([key, value]) => {
    response.headers.set(key, value);
  });
  return response;
}
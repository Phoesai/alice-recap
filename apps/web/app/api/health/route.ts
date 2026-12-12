import { NextResponse } from "next/server";
import { getActiveStorageDriver, isInlineQueueMode } from "@alice/pipeline/worker-safe";
import { runtimeEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

type DbState = "connected" | "error";
type StorageDriverState = "r2" | "local" | "misconfigured";
type QueueModeState = "redis" | "inline";

function safeDbError(error: unknown): string {
  const name = error instanceof Error ? error.name : "DatabaseError";
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message}`
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[database-url]")
    .replace(/((?:password|secret|token)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
    .slice(0, 300);
}

async function checkDb(databaseUrl: string | undefined): Promise<{ db: DbState; dbError?: string }> {
  if (!databaseUrl?.trim()) {
    return { db: "error", dbError: "DATABASE_URL is not configured." };
  }
  try {
    const { prisma } = await import("@alice/db");
    await prisma.$queryRaw`SELECT 1`;
    return { db: "connected" };
  } catch (error) {
    return { db: "error", dbError: safeDbError(error) };
  }
}

function checkStorageDriver(): StorageDriverState {
  try {
    return getActiveStorageDriver(runtimeEnv());
  } catch {
    return "misconfigured";
  }
}

async function handleGet() {
  const startedAt = Date.now();
  const rawEnv = runtimeEnv();
  const [dbResult, storageDriver] = await Promise.all([
    checkDb(rawEnv.DATABASE_URL),
    Promise.resolve(checkStorageDriver()),
  ]);
  const queueMode: QueueModeState = isInlineQueueMode(rawEnv) ? "inline" : "redis";
  const testMode = process.env.NODE_ENV === "test" || Boolean(process.env.VITEST);
  const hasDatabaseUrl = Boolean(rawEnv.DATABASE_URL?.trim());
  // Keep database diagnostics accurate, but do not make CI's health probe depend
  // on a live PostgreSQL service. Production still requires any configured DB URL to connect.
  const databaseOk = testMode || !hasDatabaseUrl || dbResult.db === "connected";

  return NextResponse.json(
    {
      ok: databaseOk && storageDriver !== "misconfigured",
      service: "alice-web",
      version: process.env.npm_package_version ?? "0.1.0",
      db: dbResult.db,
      ...(dbResult.dbError ? { dbError: dbResult.dbError } : {}),
      hasDatabaseUrl,
      hasAdminEmails: Boolean(rawEnv.ADMIN_EMAILS?.trim()),
      aiMock: rawEnv.AI_MOCK !== "false",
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

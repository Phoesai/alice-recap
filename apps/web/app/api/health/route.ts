import { NextResponse } from "next/server";
import { getActiveStorageDriver } from "@alice/pipeline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type DbState = "up" | "down" | "skipped";
type StorageDriverState = "r2" | "local" | "misconfigured";

async function checkDb(): Promise<DbState> {
  if (!process.env.DATABASE_URL) return "skipped";
  try {
    const { prisma } = await import("@alice/db");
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

export async function GET() {
  const startedAt = Date.now();
  const [db, storageDriver] = await Promise.all([
    checkDb(),
    Promise.resolve(checkStorageDriver()),
  ]);

  return NextResponse.json(
    {
      ok: db !== "down" && storageDriver !== "misconfigured",
      service: "alice-web",
      version: process.env.npm_package_version ?? "0.1.0",
      db,
      aiMock: process.env.AI_MOCK !== "false",
      storageDriver,
      uptimeSeconds: Math.round(process.uptime()),
      latencyMs: Date.now() - startedAt,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

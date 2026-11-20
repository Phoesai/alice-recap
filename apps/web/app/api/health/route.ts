import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type DbState = "up" | "down" | "skipped";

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

export async function GET() {
  const startedAt = Date.now();
  const db = await checkDb();

  return NextResponse.json(
    {
      ok: db !== "down",
      service: "alice-web",
      version: process.env.npm_package_version ?? "0.1.0",
      db,
      aiMock: process.env.AI_MOCK !== "false",
      uptimeSeconds: Math.round(process.uptime()),
      latencyMs: Date.now() - startedAt,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

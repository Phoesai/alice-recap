import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const [dbUser, ledger] = await Promise.all([
      prisma.user.findUnique({ where: { id: ctx.user.id } }),
      prisma.ledgerEntry.findMany({
        where: { userId: ctx.user.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    return NextResponse.json(
      {
        credits: ctx.wallet.credits,
        planId: ctx.wallet.planId,
        planSince: dbUser?.planSince ?? null,
        maxLenMin: ctx.wallet.maxLenMin,
        unlimited: ctx.wallet.unlimited,
        adminTest: false,
        ledger,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

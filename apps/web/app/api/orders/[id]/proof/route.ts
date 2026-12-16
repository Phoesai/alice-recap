import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { legacyCreditsRetiredResponse } from "@/lib/legacy-credits";
import { storage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const order = await prisma.order.findUnique({ where: { id } });
    if (!order || (order.userId !== ctx.user.id && ctx.user.role !== "ADMIN")) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }
    if (!order.proofPath) {
      throw new ApiError("NOT_FOUND", "No proof uploaded yet.");
    }

    const buf = await storage.readFile(order.proofPath);
    const mime = order.proofPath.endsWith(".pdf")
      ? "application/pdf"
      : order.proofPath.endsWith(".png")
        ? "image/png"
        : "image/jpeg";

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Content-Disposition": `inline; filename="order-${order.id}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export function POST(
  _request: NextRequest,
  _context: { params: Promise<{ id: string }> },
) {
  return legacyCreditsRetiredResponse();
}

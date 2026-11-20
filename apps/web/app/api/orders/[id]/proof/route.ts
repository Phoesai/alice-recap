import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { canResolveOrderStatus, detectProofFormat, MAX_PROOF_BYTES } from "@alice/core/payments";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { id } = await context.params;

    const order = await prisma.order.findUnique({ where: { id } });
    if (!order || order.userId !== ctx.user.id) {
      throw new ApiError("ORDER_NOT_FOUND", "Order not found.");
    }
    if (!canResolveOrderStatus(order.status)) {
      throw new ApiError("ORDER_ALREADY_RESOLVED", "Order was already resolved.");
    }

    const ct = request.headers.get("content-type") ?? "";
    if (!ct.includes("multipart/form-data")) {
      throw new ApiError("PROOF_REQUIRED", "Upload transfer slip as multipart form data.");
    }

    const form = await request.formData();
    const file = form.get("file");
    const reference = String(form.get("reference") ?? "").trim().slice(0, 120);
    const senderName = String(form.get("senderName") ?? "").trim().slice(0, 120);
    const senderPhone = String(form.get("senderPhone") ?? "").trim().slice(0, 40);

    if (!(file instanceof File) || file.size === 0) {
      throw new ApiError("PROOF_REQUIRED", "Please attach the transfer slip file.");
    }
    if (file.size > MAX_PROOF_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Transfer slip exceeds 5 MB limit.");
    }
    if (!reference && !senderName) {
      throw new ApiError("VALIDATION_FAILED", "Please include transfer reference or sender name.");
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const fmt = detectProofFormat(bytes);
    if (!fmt) {
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        "Transfer slip must be a valid JPG, PNG, or PDF file.",
      );
    }

    const relPath = `orders/${order.id}/proof.${fmt}`;
    await storage.writeFile(relPath, bytes);

    const updated = await prisma.order.update({
      where: { id: order.id },
      data: {
        proofPath: relPath,
        reference: reference || order.reference,
        senderName: senderName || order.senderName,
        senderPhone: senderPhone || order.senderPhone,
        status: "PROOF_UPLOADED",
      },
    });

    return NextResponse.json(
      { order: updated },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { resolveOrderByAdmin } from "@/lib/payments";

export const dynamic = "force-dynamic";

const resolveSchema = z.object({
  action: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).default(""),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const { id } = await context.params;
    const body = await parseJson(request, resolveSchema);

    const res = await resolveOrderByAdmin({
      orderId: id,
      adminId: admin.user.id,
      action: body.action,
      note: body.note ?? "",
    });

    return NextResponse.json(res, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}

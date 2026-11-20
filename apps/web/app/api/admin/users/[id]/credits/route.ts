import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { adjustUserCreditsByAdmin } from "@/lib/payments";

export const dynamic = "force-dynamic";

const adjustSchema = z.object({
  amount: z.number().int().refine((v) => v !== 0, "Amount cannot be 0"),
  note: z.string().trim().min(1).max(300),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const { id } = await context.params;
    const body = await parseJson(request, adjustSchema);

    const res = await adjustUserCreditsByAdmin({
      targetUserId: id,
      adminId: admin.user.id,
      amount: body.amount,
      note: body.note,
    });

    return NextResponse.json(res, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return jsonError(err);
  }
}

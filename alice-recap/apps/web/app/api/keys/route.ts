import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { listPublicKeysForUser } from "@/lib/keys";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const keys = await listPublicKeysForUser(ctx.user.id);
    return NextResponse.json(
      { keys },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

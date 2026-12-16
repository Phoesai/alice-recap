import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Retired: testing keys must happen from the browser with the ephemeral BYOK API. */
export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    return NextResponse.json({ ok: false, code: "BYOK_LOCAL_ONLY", storage: "local-only", message: "Use the local BYOK health check." }, { status: 410, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

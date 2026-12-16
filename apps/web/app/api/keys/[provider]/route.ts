import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Saved-key endpoints are retired; clients should retain keys in local storage. */
export async function PUT(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    return NextResponse.json({ ok: false, code: "BYOK_LOCAL_ONLY", storage: "local-only", message: "API keys are stored only in this browser." }, { status: 410, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAuth(request);
    return NextResponse.json({ ok: true, storage: "local-only", message: "No server-side key is stored." }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

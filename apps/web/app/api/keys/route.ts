import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Legacy compatibility only. BYOK keys live exclusively in browser storage. */
export async function GET(request: NextRequest) {
  try {
    await requireAuth(request);
    return NextResponse.json({ keys: { groq: empty(), assemblyai: empty(), gemini: empty(), openrouter: empty() }, storage: "local-only" }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

function empty() {
  return { set: false, last4: null, lastTestedAt: null };
}

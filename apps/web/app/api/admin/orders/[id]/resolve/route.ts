import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { legacyCreditsRetiredResponse } from "@/lib/legacy-credits";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  _context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    await requireAdmin(request);
    return legacyCreditsRetiredResponse();
  } catch (err) {
    return jsonError(err);
  }
}

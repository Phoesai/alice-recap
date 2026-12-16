import type { NextRequest } from "next/server";
import { legacyCreditsRetiredResponse } from "@/lib/legacy-credits";

export const dynamic = "force-dynamic";

export function POST(
  _request: NextRequest,
  _context: { params: Promise<{ id: string }> },
) {
  return legacyCreditsRetiredResponse();
}

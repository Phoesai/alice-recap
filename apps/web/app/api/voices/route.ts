import { NextResponse, type NextRequest } from "next/server";
import { VOICES_CATALOG } from "@alice/core/render";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const lang = request.nextUrl.searchParams.get("lang")?.trim().toLowerCase();
  const voices = lang
    ? VOICES_CATALOG.filter((v) => v.lang === lang)
    : VOICES_CATALOG;

  return NextResponse.json(
    { voices },
    { status: 200, headers: { "Cache-Control": "public, max-age=300" } },
  );
}

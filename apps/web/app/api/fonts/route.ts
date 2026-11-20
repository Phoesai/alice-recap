import { NextResponse } from "next/server";
import { FONTS_CATALOG } from "@alice/core/render";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { fonts: FONTS_CATALOG },
    { status: 200, headers: { "Cache-Control": "public, max-age=300" } },
  );
}

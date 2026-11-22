import { NextResponse, type NextRequest } from "next/server";
import { estimateManualSelfCost } from "@alice/core/manual";
import { requireAuth } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { getPricingSettings } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAuth(request);
    const rawSeconds = Number.parseFloat(request.nextUrl.searchParams.get("seconds") ?? "60");
    const pricing = await getPricingSettings();
    const quote = estimateManualSelfCost(
      Number.isFinite(rawSeconds) && rawSeconds > 0 ? rawSeconds : 60,
      pricing.creditsPerMinute,
    );

    return NextResponse.json(quote, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}

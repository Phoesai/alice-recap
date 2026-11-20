import { NextResponse } from "next/server";
import { buildPublicPaymentConfig, getPaymentSettings } from "@/lib/payments";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cfg = await getPaymentSettings();
    return NextResponse.json(buildPublicPaymentConfig(cfg), {
      status: 200,
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch (err) {
    return jsonError(err);
  }
}

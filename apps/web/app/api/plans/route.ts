import { NextResponse } from "next/server";
import { prisma } from "@alice/db";
import { getSystemFlags } from "@/lib/auth";
import { getPaymentSettings, getPricingSettings } from "@/lib/payments";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [plans, pricing, payments, flags] = await Promise.all([
      prisma.plan.findMany({ where: { active: true }, orderBy: { sort: "asc" } }),
      getPricingSettings(),
      getPaymentSettings(),
      getSystemFlags(),
    ]);

    return NextResponse.json(
      {
        creditsPerMinute: pricing.creditsPerMinute,
        freeJobsPerDay: pricing.freeJobsPerDay,
        plans: plans.map((p) => ({
          id: p.id,
          credits: p.credits,
          price: {
            MMK: p.priceMmk,
            USD: p.priceUsd,
          },
          maxLenMin: p.maxLenMin,
          priority: p.priority,
          popular: p.popular,
          manualOnly: p.manualOnly,
          perDay: p.perDay,
        })),
        payments: {
          kpay: payments.kpay.enabled,
          ayapay: payments.ayapay.enabled,
          mmqr: payments.mmqr.enabled,
          wavemoney: payments.wavemoney.enabled,
          stripe: payments.stripe.enabled,
          mock: payments.mock,
        },
        maintenance: flags.maintenance,
      },
      { status: 200, headers: { "Cache-Control": "public, max-age=60" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

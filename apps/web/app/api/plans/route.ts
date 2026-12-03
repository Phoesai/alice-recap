import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@alice/db";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { getAuthContext, getSystemFlags } from "@/lib/auth";
import { getPaymentSettings, getPricingSettings } from "@/lib/payments";
import { jsonError } from "@/lib/http";
import { readCookie } from "@/lib/auth";
import { translate } from "@/lib/i18n";
import { isPrismaConnectivityError } from "@/lib/auth";
import { isLocalSoloModeEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

const DEFAULT_PLANS = [
  { id: "free", credits: 0, priceMmk: 0, priceUsd: 0, maxLenMin: 10, priority: false, popular: false, manualOnly: true, perDay: 3 },
  { id: "starter", credits: 30, priceMmk: 5000, priceUsd: 2, maxLenMin: 15, priority: false, popular: false, manualOnly: false, perDay: null },
  { id: "standard", credits: 90, priceMmk: 12000, priceUsd: 5, maxLenMin: 15, priority: false, popular: true, manualOnly: false, perDay: null },
  { id: "studio", credits: 240, priceMmk: 28000, priceUsd: 11, maxLenMin: 15, priority: true, popular: false, manualOnly: false, perDay: null },
] as const;

function planName(locale: "my" | "en", id: string): string {
  const key = `plans.plan.${id}.name`;
  const value = translate(locale, key);
  return value === key ? id : value;
}

function localizedPlan(locale: "my" | "en", plan: (typeof DEFAULT_PLANS)[number] | Record<string, any>) {
  const key = `plans.plan.${plan.id}`;
  const featureKeys = [
    "plans.feature.credits",
    "plans.feature.maxMinutes",
    plan.manualOnly ? "plans.feature.manualOnly" : "plans.feature.neverExpire",
    ...(plan.priority ? ["plans.feature.priority"] : []),
    ...(plan.perDay ? ["plans.feature.dailyJobs"] : []),
  ];
  const features = featureKeys.map((featureKey) =>
    translate(locale, featureKey, { credits: plan.credits, min: plan.maxLenMin, count: plan.perDay ?? 0 }),
  );
  return {
    id: plan.id,
    name: planName(locale, plan.id),
    description: translate(locale, `${key}.description`),
    features,
    credits: plan.credits,
    price: { MMK: plan.priceMmk, USD: plan.priceUsd },
    maxLenMin: plan.maxLenMin,
    priority: plan.priority,
    popular: plan.popular,
    manualOnly: plan.manualOnly,
    perDay: plan.perDay,
  };
}

export async function GET(request: NextRequest) {
  const req = request ?? new NextRequest("http://localhost/api/plans");
  try {
    const ctx = await getAuthContext(req, { allowOfflineDevFallback: true }).catch(() => null);
    const locale = normaliseLocale(
      req.nextUrl.searchParams.get("locale") ?? ctx?.user.locale ?? readCookie(req, LOCALE_COOKIE),
    );
    const [plansResult, pricingResult, paymentsResult, flags] = await Promise.allSettled([
      prisma.plan.findMany({ where: { active: true }, orderBy: { sort: "asc" } }),
      getPricingSettings(),
      getPaymentSettings(),
      getSystemFlags(),
    ]);
    const plans = plansResult.status === "fulfilled" ? plansResult.value : DEFAULT_PLANS;
    if (plansResult.status === "rejected" && !isLocalSoloModeEnabled() && !isPrismaConnectivityError(plansResult.reason)) {
      throw plansResult.reason;
    }
    const pricing = pricingResult.status === "fulfilled"
      ? pricingResult.value
      : { creditsPerMinute: 1, freeJobsPerDay: 3 };
    const payments = paymentsResult.status === "fulfilled"
      ? paymentsResult.value
      : {
          kpay: { enabled: false }, ayapay: { enabled: false }, mmqr: { enabled: false },
          wavemoney: { enabled: false }, stripe: { enabled: false }, mock: false,
        };
    const systemFlags = flags.status === "fulfilled" ? flags.value : { maintenance: false, banner: "" };
    const user = ctx ? {
      tier: ctx.wallet.planId,
      credits: ctx.wallet.credits,
      role: ctx.user.role,
      unlimited: ctx.wallet.unlimited,
      localSolo: ctx.user.id === "local_solo_user" || isLocalSoloModeEnabled(),
    } : null;

    return NextResponse.json(
      {
        locale,
        creditsPerMinute: pricing.creditsPerMinute,
        freeJobsPerDay: pricing.freeJobsPerDay,
        plans: plans.map((plan) => localizedPlan(locale, plan)),
        user,
        payments: {
          kpay: payments.kpay.enabled,
          ayapay: payments.ayapay.enabled,
          mmqr: payments.mmqr.enabled,
          wavemoney: payments.wavemoney.enabled,
          stripe: payments.stripe.enabled,
          mock: payments.mock,
        },
        maintenance: systemFlags.maintenance,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

import { NextResponse } from "next/server";

export const LEGACY_CREDITS_RETIRED_PAYLOAD = {
  error: "LEGACY_CREDITS_RETIRED",
  message: "Credit packs and Stripe checkout are retired; accounts use 30-Day or Lifetime BYOK licenses.",
} as const;

export function legacyCreditsRetiredResponse(): NextResponse {
  return NextResponse.json(LEGACY_CREDITS_RETIRED_PAYLOAD, {
    status: 410,
    headers: { "Cache-Control": "no-store" },
  });
}

import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { verifyStripeWebhookSignature } from "@alice/core/payments";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { completeOrderIdempotent } from "@/lib/payments";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const secret = env().STRIPE_WEBHOOK_SECRET;
    if (!secret) {
      throw new ApiError("PAYMENTS_DISABLED", "Stripe webhook secret is not configured.");
    }

    const rawBody = await request.text();
    const sig = request.headers.get("stripe-signature");

    const valid = verifyStripeWebhookSignature({
      rawBody,
      signatureHeader: sig,
      webhookSecret: secret,
    });
    if (!valid) {
      throw new ApiError("AUTH_INVALID", "Invalid Stripe webhook signature.");
    }

    const event = JSON.parse(rawBody) as {
      id?: string;
      type?: string;
      data?: {
        object?: {
          id?: string;
          payment_status?: string;
          metadata?: { orderId?: string };
        };
      };
    };

    if (event.type === "checkout.session.completed") {
      const session = event.data?.object;
      const orderId = session?.metadata?.orderId;
      const stripeSessionId = session?.id;

      if (orderId || stripeSessionId) {
        const res = await completeOrderIdempotent({
          orderId,
          stripeSessionId,
          actorId: "stripe-webhook",
          source: "stripe",
          note: `Stripe checkout completed (${event.id ?? stripeSessionId ?? "evt"})`,
        });
        return NextResponse.json(
          { ok: true, alreadyResolved: res.alreadyResolved, creditsAdded: res.creditsAdded },
          { status: 200 },
        );
      }
    }

    return NextResponse.json({ ok: true, ignored: true }, { status: 200 });
  } catch (err) {
    return jsonError(err);
  }
}

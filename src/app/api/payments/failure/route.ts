import { NextRequest, NextResponse } from "next/server";
import { verifyCheckoutSessionFromCookies } from "@/lib/checkoutSession";
import { recordCheckoutPaymentFailure } from "@/lib/orderPaymentService";
import {
  checkRateLimit,
  getClientIpHash,
  verifySameOriginRequest,
} from "@/lib/paymentSecurity";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const originCheck = verifySameOriginRequest(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: originCheck.reason || "Forbidden cross-origin request." },
      { status: 403 }
    );
  }

  const ipHash = getClientIpHash(request);
  const rl = checkRateLimit(`payment_failure:${ipHash}`, 20, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const session = await verifyCheckoutSessionFromCookies(request);
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized: Invalid or expired checkout session." },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || !body.razorpay_order_id) {
      return NextResponse.json(
        { error: "razorpay_order_id is required." },
        { status: 400 }
      );
    }

    const result = await recordCheckoutPaymentFailure({
      session,
      razorpayOrderId: String(body.razorpay_order_id),
      razorpayPaymentId: body.razorpay_payment_id
        ? String(body.razorpay_payment_id)
        : null,
      errorCode: body.error_code ? String(body.error_code) : null,
      errorDescription: body.error_description
        ? String(body.error_description)
        : null,
      reason: body.reason === "cancelled" ? "cancelled" : "failed",
      ipHash,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to record payment status.";
    const status = message.startsWith("Forbidden") ? 403 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

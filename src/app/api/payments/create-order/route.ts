import { NextRequest, NextResponse } from "next/server";
import { verifyCheckoutSessionFromCookies } from "@/lib/checkoutSession";
import { createCheckoutRazorpayOrder } from "@/lib/orderPaymentService";
import { getRazorpayConfigStatus } from "@/lib/razorpay";
import {
  checkRateLimit,
  getClientIpHash,
  logPaymentEvent,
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
  const rl = checkRateLimit(`create_order:${ipHash}`, 15, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many checkout attempts. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const rzpConfig = getRazorpayConfigStatus();
  if (!rzpConfig.configured) {
    return NextResponse.json(
      { error: "Online payment gateway is currently unavailable. Please configure Razorpay credentials." },
      { status: 503 }
    );
  }

  const session = await verifyCheckoutSessionFromCookies(request);
  if (!session) {
    await logPaymentEvent({
      eventType: "create_order_unauthorized",
      severity: "security",
      ipHash,
      message: "Rejected order creation without valid checkout session.",
    });
    return NextResponse.json(
      { error: "Checkout session missing or expired. Please refresh and try again." },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
    }

    const result = await createCheckoutRazorpayOrder({
      session,
      items: Array.isArray(body.items) ? body.items : [],
      shipping: body.shipping || {},
      couponCode: body.couponCode ? String(body.couponCode) : null,
      currency: body.currency ? String(body.currency) : "INR",
      idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : null,
      ipHash,
    });

    return NextResponse.json({
      success: true,
      order: result,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to initialize payment order.";
    await logPaymentEvent({
      eventType: "create_order_rejected",
      severity: "warn",
      userId: session.userId,
      ipHash,
      message,
    });
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

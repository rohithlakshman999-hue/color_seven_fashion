import { NextRequest, NextResponse } from "next/server";
import { verifyCheckoutSessionFromCookies } from "@/lib/checkoutSession";
import { verifyAndConfirmCheckoutPayment } from "@/lib/orderPaymentService";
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
  const rl = checkRateLimit(`verify_payment:${ipHash}`, 20, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many verification requests. Please wait shortly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const rzpConfig = getRazorpayConfigStatus();
  if (!rzpConfig.configured) {
    return NextResponse.json(
      { error: "Payment gateway credentials are not configured." },
      { status: 503 }
    );
  }

  const session = await verifyCheckoutSessionFromCookies(request);
  if (!session) {
    await logPaymentEvent({
      eventType: "verify_unauthorized",
      severity: "security",
      ipHash,
      message: "Rejected payment verification without valid checkout session.",
    });
    return NextResponse.json(
      { error: "Unauthorized: Invalid or expired checkout session." },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
    }

    const razorpayOrderId = String(body.razorpay_order_id || "").trim();
    const razorpayPaymentId = String(body.razorpay_payment_id || "").trim();
    const razorpaySignature = String(body.razorpay_signature || "").trim();

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return NextResponse.json(
        { error: "Missing required Razorpay verification fields." },
        { status: 400 }
      );
    }

    const result = await verifyAndConfirmCheckoutPayment({
      session,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      ipHash,
    });

    return NextResponse.json({
      success: result.paid,
      ...result,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Payment verification failed.";
    const status = message.startsWith("Forbidden")
      ? 403
      : message.includes("already paid")
        ? 409
        : 400;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { processRazorpayWebhook } from "@/lib/orderPaymentService";
import { getClientIpHash } from "@/lib/paymentSecurity";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    return NextResponse.json(
      { error: "Webhook secret is not configured." },
      { status: 503 }
    );
  }

  const ipHash = getClientIpHash(request);

  try {
    // Read exact raw request body string BEFORE any parsing
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("x-razorpay-signature");
    const eventIdHeader = request.headers.get("x-razorpay-event-id");

    const result = await processRazorpayWebhook({
      rawBody,
      signatureHeader,
      eventIdHeader,
      ipHash,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Webhook error";
    if (message === "INVALID_WEBHOOK_SIGNATURE") {
      return NextResponse.json(
        { error: "Invalid webhook signature." },
        { status: 401 }
      );
    }

    console.error("[api/webhooks/razorpay] Error:", err);
    return NextResponse.json(
      { error: "Webhook processing failed." },
      { status: 500 }
    );
  }
}

import { NextRequest, NextResponse } from "next/server";
import {
  issueOrderAccessOtp,
  verifyCheckoutSessionFromCookies,
} from "@/lib/checkoutSession";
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
  const rl = checkRateLimit(`otp_send:${ipHash}`, 5, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many OTP requests. Please wait before requesting another code." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  const session = await verifyCheckoutSessionFromCookies(request);
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized: Valid checkout session required." },
      { status: 401 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    const orderId = String(body?.orderId || "").trim();
    const channel = body?.channel === "phone" ? "phone" : "email";

    if (!orderId) {
      return NextResponse.json(
        { error: "orderId is required." },
        { status: 400 }
      );
    }

    const result = await issueOrderAccessOtp({
      session,
      orderId,
      channel,
      ipHash,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to send OTP.";
    const status = message.startsWith("Forbidden")
      ? 403
      : message.includes("not found")
        ? 404
        : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

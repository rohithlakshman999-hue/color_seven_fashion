import { NextRequest, NextResponse } from "next/server";
import {
  verifyCheckoutSessionFromCookies,
  verifyOrderAccessOtp,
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
  const rl = checkRateLimit(`otp_verify:${ipHash}`, 10, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many OTP verification attempts." },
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
    const otp = String(body?.otp || "").trim();

    if (!orderId || !otp) {
      return NextResponse.json(
        { error: "orderId and 6-digit otp are required." },
        { status: 400 }
      );
    }

    const result = await verifyOrderAccessOtp({
      session,
      orderId,
      otp,
      ipHash,
    });

    return NextResponse.json({
      success: true,
      verified: result.verified,
      channel: result.channel,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "OTP verification failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

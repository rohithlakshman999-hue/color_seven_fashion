import { NextRequest, NextResponse } from "next/server";
import {
  CHECKOUT_SESSION_COOKIE,
  createGuestCheckoutSession,
  getCheckoutCookieOptions,
  revokeCheckoutSession,
  verifyCheckoutSessionFromCookies,
} from "@/lib/checkoutSession";
import {
  checkRateLimit,
  getClientIpHash,
  verifySameOriginRequest,
} from "@/lib/paymentSecurity";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const session = await verifyCheckoutSessionFromCookies(request);
    if (!session) {
      return NextResponse.json({ authenticated: false }, { status: 200 });
    }

    return NextResponse.json({
      authenticated: true,
      expiresAt: session.expiresAt,
      otpVerified: Boolean(session.otpVerifiedAt),
    });
  } catch {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }
}

export async function POST(request: NextRequest) {
  const originCheck = verifySameOriginRequest(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: originCheck.reason || "Invalid request origin." },
      { status: 403 }
    );
  }

  const ipHash = getClientIpHash(request);
  const rl = checkRateLimit(`checkout_session:${ipHash}`, 20, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many session requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const existing = await verifyCheckoutSessionFromCookies(request);
    if (existing) {
      return NextResponse.json({
        authenticated: true,
        expiresAt: existing.expiresAt,
        otpVerified: Boolean(existing.otpVerifiedAt),
      });
    }

    const created = await createGuestCheckoutSession({
      userAgent: request.headers.get("user-agent"),
      ipHash,
    });

    const response = NextResponse.json({
      authenticated: true,
      expiresAt: created.session.expiresAt,
      otpVerified: false,
    });

    response.cookies.set(
      CHECKOUT_SESSION_COOKIE,
      created.cookieValue,
      getCheckoutCookieOptions(created.expiresAt)
    );

    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    console.error("[api/checkout/session] POST error:", msg);
    if (
      msg.includes("Could not find the table") ||
      msg.includes("does not exist") ||
      msg.includes("customer_sessions")
    ) {
      return NextResponse.json(
        {
          error:
            "Payment database migration not applied yet. Run supabase/migrations/006_create_razorpay_payments.sql in Supabase SQL Editor.",
        },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { error: "Unable to initialize secure checkout session." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const originCheck = verifySameOriginRequest(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: originCheck.reason || "Invalid request origin." },
      { status: 403 }
    );
  }

  try {
    const existing = await verifyCheckoutSessionFromCookies(request);
    if (existing) {
      await revokeCheckoutSession(existing.sessionId);
    }

    const response = NextResponse.json({ success: true });
    response.cookies.set(CHECKOUT_SESSION_COOKIE, "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch {
    return NextResponse.json(
      { error: "Failed to invalidate session." },
      { status: 500 }
    );
  }
}

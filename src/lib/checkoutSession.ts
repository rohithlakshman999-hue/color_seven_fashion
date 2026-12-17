import crypto from "crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { supabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabaseAdmin";
import {
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqualStr,
  logPaymentEvent,
} from "@/lib/paymentSecurity";

export const CHECKOUT_SESSION_COOKIE = "colour_seven_checkout_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface VerifiedCheckoutSession {
  sessionId: string;
  userId: string;
  verifiedEmail: string | null;
  verifiedPhone: string | null;
  otpVerifiedAt: string | null;
  expiresAt: string;
}

function getCheckoutSessionSecret(): string {
  const secret =
    process.env.CHECKOUT_SESSION_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.RAZORPAY_KEY_SECRET;

  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "CHECKOUT_SESSION_SECRET (or ADMIN_SESSION_SECRET) must be configured in production."
      );
    }
    return "colour-seven-local-dev-checkout-session-secret-only";
  }

  return secret;
}

export function getCheckoutCookieOptions(expiresAt?: Date) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    expires: expiresAt || new Date(Date.now() + SESSION_TTL_MS),
  };
}

function signSessionToken(sessionId: string, nonce: string): string {
  const payload = `${sessionId}.${nonce}`;
  const sig = hmacSha256Hex(payload, getCheckoutSessionSecret());
  return `${payload}.${sig}`;
}

function parseAndVerifySignedCookie(
  rawCookie: string | undefined
): { sessionId: string; tokenHash: string } | null {
  if (!rawCookie) return null;
  const parts = rawCookie.split(".");
  if (parts.length !== 3) return null;

  const [sessionId, nonce, signature] = parts;
  if (!sessionId || !nonce || !signature) return null;

  const expectedSig = hmacSha256Hex(
    `${sessionId}.${nonce}`,
    getCheckoutSessionSecret()
  );
  if (!timingSafeEqualStr(signature, expectedSig)) {
    return null;
  }

  return {
    sessionId,
    tokenHash: sha256Hex(rawCookie),
  };
}

/**
 * Create a cryptographically secure, server-backed guest checkout session
 * associated with a newly created guest customer record in `users`.
 */
export async function createGuestCheckoutSession(params?: {
  userAgent?: string | null;
  ipHash?: string | null;
}): Promise<{
  session: VerifiedCheckoutSession;
  cookieValue: string;
  expiresAt: Date;
}> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database admin connection is not configured.");
  }

  const userId = crypto.randomUUID();
  const guestEmail = `guest+${userId}@checkout.colourseven.local`;

  const { error: userErr } = await supabaseAdmin.from("users").insert({
    id: userId,
    email: guestEmail,
    role: "customer",
    is_active: true,
  });

  if (userErr) {
    throw new Error(`Failed to initialize customer session user: ${userErr.message}`);
  }

  const sessionId = crypto.randomUUID();
  const nonce = crypto.randomBytes(32).toString("hex");
  const cookieValue = signSessionToken(sessionId, nonce);
  const tokenHash = sha256Hex(cookieValue);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const { error: sessErr } = await supabaseAdmin
    .from("customer_sessions")
    .insert({
      id: sessionId,
      user_id: userId,
      token_hash: tokenHash,
      user_agent_hash: params?.userAgent ? sha256Hex(params.userAgent) : null,
      expires_at: expiresAt.toISOString(),
    });

  if (sessErr) {
    throw new Error(`Failed to create checkout session: ${sessErr.message}`);
  }

  return {
    session: {
      sessionId,
      userId,
      verifiedEmail: null,
      verifiedPhone: null,
      otpVerifiedAt: null,
      expiresAt: expiresAt.toISOString(),
    },
    cookieValue,
    expiresAt,
  };
}

/**
 * Verify the HttpOnly checkout session cookie against the server-side `customer_sessions` table.
 * Rejects missing, tampered, expired, or revoked sessions.
 */
export async function verifyCheckoutSessionFromCookies(
  request?: NextRequest
): Promise<VerifiedCheckoutSession | null> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    return null;
  }

  let rawCookie: string | undefined;
  if (request) {
    rawCookie = request.cookies.get(CHECKOUT_SESSION_COOKIE)?.value;
  } else {
    const cookieStore = await cookies();
    rawCookie = cookieStore.get(CHECKOUT_SESSION_COOKIE)?.value;
  }

  const parsed = parseAndVerifySignedCookie(rawCookie);
  if (!parsed) return null;

  const { data: row, error } = await supabaseAdmin
    .from("customer_sessions")
    .select(
      "id, user_id, token_hash, verified_email, verified_phone, otp_verified_at, expires_at, revoked_at"
    )
    .eq("id", parsed.sessionId)
    .maybeSingle();

  if (error || !row) return null;
  if (!timingSafeEqualStr(row.token_hash, parsed.tokenHash)) return null;
  if (row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  await supabaseAdmin
    .from("customer_sessions")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", row.id);

  return {
    sessionId: row.id,
    userId: row.user_id,
    verifiedEmail: row.verified_email || null,
    verifiedPhone: row.verified_phone || null,
    otpVerifiedAt: row.otp_verified_at || null,
    expiresAt: row.expires_at,
  };
}

/**
 * Revoke an active checkout session on the server.
 */
export async function revokeCheckoutSession(sessionId: string): Promise<void> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) return;
  await supabaseAdmin
    .from("customer_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", sessionId);
}

/**
 * Send a 6-digit OTP to the order's stored email or phone before allowing access to full order details.
 * Never trusts an unverified email/phone supplied by the client: checks against the order record.
 */
export async function issueOrderAccessOtp(params: {
  session: VerifiedCheckoutSession;
  orderId: string;
  channel: "email" | "phone";
  ipHash?: string | null;
}): Promise<{
  sent: boolean;
  maskedDestination: string;
  expiresInSeconds: number;
  deliveryMode: "resend" | "webhook" | "dev_log";
}> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, user_id, customer_email, customer_phone, order_number")
    .eq("id", params.orderId)
    .maybeSingle();

  if (error || !order) {
    throw new Error("Order not found.");
  }

  if (order.user_id !== params.session.userId) {
    await logPaymentEvent({
      eventType: "otp_unauthorized_order_access",
      severity: "security",
      orderId: order.id,
      userId: params.session.userId,
      ipHash: params.ipHash,
      message: "Session attempted to request OTP for an order it does not own.",
    });
    throw new Error("Forbidden: You do not own this order.");
  }

  const destination =
    params.channel === "email" ? order.customer_email : order.customer_phone;
  if (!destination) {
    throw new Error(`No ${params.channel} recorded for this order.`);
  }

  const otpCode = String(crypto.randomInt(100000, 1000000));
  const otpHash = hmacSha256Hex(
    `${params.session.sessionId}:${order.id}:${otpCode}`,
    getCheckoutSessionSecret()
  );
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  const { error: insertErr } = await supabaseAdmin.from("customer_otps").insert({
    session_id: params.session.sessionId,
    order_id: order.id,
    channel: params.channel,
    destination,
    otp_hash: otpHash,
    expires_at: expiresAt.toISOString(),
  });

  if (insertErr) {
    throw new Error(`Failed to generate OTP: ${insertErr.message}`);
  }

  let deliveryMode: "resend" | "webhook" | "dev_log" = "dev_log";
  const otpWebhookUrl =
    params.channel === "phone"
      ? process.env.OTP_SMS_WEBHOOK_URL?.trim()
      : process.env.OTP_DELIVERY_WEBHOOK_URL?.trim() ||
        process.env.ORDER_EMAIL_WEBHOOK_URL?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();

  if (otpWebhookUrl) {
    const res = await fetch(otpWebhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.OTP_DELIVERY_WEBHOOK_SECRET
          ? { "x-otp-secret": process.env.OTP_DELIVERY_WEBHOOK_SECRET }
          : {}),
      },
      body: JSON.stringify({
        channel: params.channel,
        destination,
        to: params.channel === "email" ? destination : undefined,
        otp: otpCode,
        orderNumber: order.order_number,
        expiresInMinutes: 10,
      }),
    });
    if (!res.ok) {
      throw new Error("Failed to dispatch OTP notification.");
    }
    deliveryMode = "webhook";
  } else if (params.channel === "email" && resendKey) {
    const fromEmail =
      process.env.ORDER_NOTIFICATION_FROM_EMAIL?.trim() ||
      "Colour Seven <onboarding@resend.dev>";
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [destination],
        subject: `Your Colour Seven Verification OTP (${order.order_number || "Order"})`,
        text: `Your 6-digit verification OTP to view order ${order.order_number || order.id} is: ${otpCode}\n\nThis code expires in 10 minutes.`,
      }),
    });
    if (!res.ok) {
      throw new Error("Failed to send OTP email.");
    }
    deliveryMode = "resend";
  } else if (process.env.NODE_ENV !== "production") {
    console.info(
      `[DEV OTP] Order ${order.order_number || order.id} (${params.channel} -> ${destination}): ${otpCode}`
    );
  } else {
    throw new Error(
      "OTP delivery provider is not configured. Set OTP_DELIVERY_WEBHOOK_URL in environment."
    );
  }

  const maskedDestination =
    params.channel === "email"
      ? destination.replace(/(^.).*(@.*$)/, "$1***$2")
      : destination.replace(
          /^(\+?\d{2,3})?\d+(\d{4})$/,
          (_: string, p: string | undefined, tail: string) =>
            `${p || ""}****${tail}`
        );

  await logPaymentEvent({
    eventType: "otp_issued",
    severity: "info",
    orderId: order.id,
    userId: params.session.userId,
    ipHash: params.ipHash,
    message: `OTP issued via ${params.channel} to ${maskedDestination}.`,
  });

  return {
    sent: true,
    maskedDestination,
    expiresInSeconds: OTP_TTL_MS / 1000,
    deliveryMode,
  };
}

/**
 * Verify a submitted OTP for the current checkout session and order.
 */
export async function verifyOrderAccessOtp(params: {
  session: VerifiedCheckoutSession;
  orderId: string;
  otp: string;
  ipHash?: string | null;
}): Promise<{ verified: boolean; channel: "email" | "phone"; destination: string }> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  const normalizedOtp = params.otp.trim();
  if (!/^\d{6}$/.test(normalizedOtp)) {
    throw new Error("Invalid OTP format. Enter the 6-digit code.");
  }

  const { data: otpRow, error } = await supabaseAdmin
    .from("customer_otps")
    .select("*")
    .eq("session_id", params.session.sessionId)
    .eq("order_id", params.orderId)
    .is("verified_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !otpRow) {
    throw new Error("No active OTP challenge found. Request a new OTP.");
  }

  if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
    throw new Error("OTP has expired. Request a new OTP.");
  }

  if (otpRow.attempts >= otpRow.max_attempts) {
    throw new Error("Too many invalid OTP attempts. Request a new OTP.");
  }

  const expectedHash = hmacSha256Hex(
    `${params.session.sessionId}:${params.orderId}:${normalizedOtp}`,
    getCheckoutSessionSecret()
  );

  if (!timingSafeEqualStr(otpRow.otp_hash, expectedHash)) {
    await supabaseAdmin
      .from("customer_otps")
      .update({ attempts: otpRow.attempts + 1 })
      .eq("id", otpRow.id);

    await logPaymentEvent({
      eventType: "otp_verification_failed",
      severity: "warn",
      orderId: params.orderId,
      userId: params.session.userId,
      ipHash: params.ipHash,
      message: "Invalid OTP submitted for order details access.",
    });

    throw new Error("Incorrect OTP code.");
  }

  const nowIso = new Date().toISOString();
  await supabaseAdmin
    .from("customer_otps")
    .update({ verified_at: nowIso })
    .eq("id", otpRow.id);

  await supabaseAdmin
    .from("customer_sessions")
    .update({
      otp_verified_at: nowIso,
      ...(otpRow.channel === "email"
        ? { verified_email: otpRow.destination }
        : { verified_phone: otpRow.destination }),
    })
    .eq("id", params.session.sessionId);

  await logPaymentEvent({
    eventType: "otp_verified",
    severity: "info",
    orderId: params.orderId,
    userId: params.session.userId,
    ipHash: params.ipHash,
    message: `Order access OTP verified via ${otpRow.channel}.`,
  });

  return {
    verified: true,
    channel: otpRow.channel,
    destination: otpRow.destination,
  };
}

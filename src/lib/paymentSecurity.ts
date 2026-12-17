import crypto from "crypto";
import type { NextRequest } from "next/server";
import { supabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabaseAdmin";

const RATE_LIMIT_STORE = new Map<string, { count: number; resetAt: number }>();

/**
 * Constant-time comparison for two UTF-8 strings or hex digests.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Hash a sensitive identifier (IP, token, User-Agent) with SHA-256 so raw values are never persisted in logs.
 */
export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/**
 * Compute HMAC-SHA256 hex digest.
 */
export function hmacSha256Hex(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Extract and hash the client IP address for rate limiting and audit logging.
 */
export function getClientIpHash(request: NextRequest | Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const realIp = request.headers.get("x-real-ip");
  const rawIp = forwardedFor?.split(",")[0]?.trim() || realIp?.trim() || "unknown";
  return sha256Hex(rawIp);
}

/**
 * Enforce sliding-window rate limiting per key.
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = RATE_LIMIT_STORE.get(key);

  if (!existing || now > existing.resetAt) {
    RATE_LIMIT_STORE.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  RATE_LIMIT_STORE.set(key, existing);
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * CSRF / Same-Origin check for state-changing browser API requests.
 * Rejects requests whose Origin (or Referer) does not match the request Host.
 */
export function verifySameOriginRequest(request: NextRequest | Request): {
  ok: boolean;
  reason?: string;
} {
  const host =
    request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) {
    return { ok: false, reason: "Missing host header" };
  }

  const normalizedHost = host.split(",")[0].trim().toLowerCase();
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const fetchSite = request.headers.get("sec-fetch-site");

  if (fetchSite && fetchSite === "cross-site") {
    return { ok: false, reason: "Cross-site request rejected" };
  }

  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== normalizedHost) {
        return { ok: false, reason: "Origin mismatch" };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: "Invalid origin header" };
    }
  }

  if (referer) {
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      if (refererHost !== normalizedHost) {
        return { ok: false, reason: "Referer mismatch" };
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: "Invalid referer header" };
    }
  }

  // Require Origin/Referer in production browser requests unless explicitly tested without one
  if (process.env.NODE_ENV === "production") {
    return { ok: false, reason: "Missing Origin header" };
  }

  return { ok: true };
}

const REDACTED_KEYS = new Set([
  "secret",
  "key_secret",
  "webhook_secret",
  "token",
  "password",
  "authorization",
  "cookie",
  "otp",
  "signature",
  "razorpay_signature",
]);

function sanitizeLogDetails(
  details?: Record<string, unknown>
): Record<string, unknown> {
  if (!details) return {};
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(details)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = "[REDACTED]";
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      clean[key] = sanitizeLogDetails(val as Record<string, unknown>);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

/**
 * Write a sanitized security / payment audit event to payment_logs (and server console).
 */
export async function logPaymentEvent(params: {
  eventType: string;
  severity?: "info" | "warn" | "error" | "security";
  orderId?: string | null;
  userId?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  ipHash?: string | null;
  message: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  const safeDetails = sanitizeLogDetails(params.details);
  const severity = params.severity || "info";

  const logPrefix = `[payment:${severity}] ${params.eventType}: ${params.message}`;
  if (severity === "error" || severity === "security") {
    console.error(logPrefix, safeDetails);
  } else if (severity === "warn") {
    console.warn(logPrefix, safeDetails);
  } else {
    console.info(logPrefix, safeDetails);
  }

  if (!isSupabaseAdminConfigured || !supabaseAdmin) return;

  try {
    await supabaseAdmin.from("payment_logs").insert({
      event_type: params.eventType,
      severity,
      order_id: params.orderId || null,
      user_id: params.userId || null,
      razorpay_order_id: params.razorpayOrderId || null,
      razorpay_payment_id: params.razorpayPaymentId || null,
      ip_hash: params.ipHash || null,
      message: params.message.slice(0, 500),
      details: safeDetails,
    });
  } catch {
    // Never break payment flow if audit logging fails
  }
}

import Razorpay from "razorpay";
import { hmacSha256Hex, timingSafeEqualStr } from "@/lib/paymentSecurity";

export interface RazorpayConfigStatus {
  configured: boolean;
  publicKeyConfigured: boolean;
  webhookConfigured: boolean;
  isLiveMode: boolean;
  missing: string[];
}

export function getRazorpayConfigStatus(): RazorpayConfigStatus {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || "";
  const publicKeyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() || "";
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || "";

  const missing: string[] = [];
  if (!keyId) missing.push("RAZORPAY_KEY_ID");
  if (!keySecret) missing.push("RAZORPAY_KEY_SECRET");
  if (!publicKeyId) missing.push("NEXT_PUBLIC_RAZORPAY_KEY_ID");

  return {
    configured: Boolean(keyId && keySecret),
    publicKeyConfigured: Boolean(publicKeyId),
    webhookConfigured: Boolean(webhookSecret),
    isLiveMode: keyId.startsWith("rzp_live_"),
    missing,
  };
}

export function getRazorpayClient(): Razorpay {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();

  if (!keyId || !keySecret) {
    throw new Error(
      "Razorpay server credentials are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET."
    );
  }

  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
}

/**
 * Timing-safe HMAC-SHA256 verification of Razorpay Checkout payment signature.
 * Official formula: HMAC_SHA256(razorpay_order_id + "|" + razorpay_payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyRazorpayPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}): boolean {
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!keySecret) {
    throw new Error("RAZORPAY_KEY_SECRET is not configured.");
  }

  const payload = `${params.razorpayOrderId}|${params.razorpayPaymentId}`;
  const expectedSignature = hmacSha256Hex(payload, keySecret);
  return timingSafeEqualStr(expectedSignature, params.razorpaySignature.trim());
}

/**
 * Timing-safe HMAC-SHA256 verification of Razorpay Webhook signature against the exact raw request body.
 */
export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret || !signatureHeader || !rawBody) {
    return false;
  }

  const expectedSignature = hmacSha256Hex(rawBody, webhookSecret);
  return timingSafeEqualStr(expectedSignature, signatureHeader.trim());
}

export type NormalizedPaymentStatus =
  | "pending"
  | "authorized"
  | "captured"
  | "failed"
  | "refunded";

export interface IndependentPaymentVerificationResult {
  valid: boolean;
  reason?: string;
  paymentId: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  razorpayStatus: string;
  normalizedStatus: NormalizedPaymentStatus;
  method: string | null;
  captured: boolean;
  refundStatus: string | null;
  amountRefundedPaise: number;
  errorCode: string | null;
  errorDescription: string | null;
}

export function normalizeRazorpayPaymentStatus(
  status: string,
  amountRefunded = 0,
  totalAmount = 0
): NormalizedPaymentStatus {
  const s = (status || "").toLowerCase();
  if (s === "refunded" || (amountRefunded > 0 && totalAmount > 0 && amountRefunded >= totalAmount)) {
    return "refunded";
  }
  if (s === "captured") return "captured";
  if (s === "authorized") return "authorized";
  if (s === "failed") return "failed";
  return "pending";
}

/**
 * Independently fetch payment details from Razorpay's server-side API and verify
 * order association, amount, currency, and capture status.
 */
export async function fetchAndVerifyRazorpayPayment(params: {
  razorpayPaymentId: string;
  expectedRazorpayOrderId: string;
  expectedAmountPaise: number;
  expectedCurrency: string;
}): Promise<IndependentPaymentVerificationResult> {
  const client = getRazorpayClient();
  const payment = (await client.payments.fetch(params.razorpayPaymentId)) as unknown as Record<
    string,
    unknown
  >;

  const paymentId = String(payment.id || params.razorpayPaymentId);
  const orderId = payment.order_id ? String(payment.order_id) : null;
  const amountPaise = Number(payment.amount || 0);
  const currency = String(payment.currency || "").toUpperCase();
  const razorpayStatus = String(payment.status || "").toLowerCase();
  const method = payment.method ? String(payment.method) : null;
  const amountRefundedPaise = Number(payment.amount_refunded || 0);
  const refundStatus = payment.refund_status ? String(payment.refund_status) : null;
  const captured = Boolean(payment.captured) || razorpayStatus === "captured";
  const errorCode = payment.error_code ? String(payment.error_code) : null;
  const errorDescription = payment.error_description
    ? String(payment.error_description)
    : null;

  const normalizedStatus = normalizeRazorpayPaymentStatus(
    razorpayStatus,
    amountRefundedPaise,
    amountPaise
  );

  if (orderId !== params.expectedRazorpayOrderId) {
    return {
      valid: false,
      reason: "Payment does not belong to the expected Razorpay order.",
      paymentId,
      orderId,
      amountPaise,
      currency,
      razorpayStatus,
      normalizedStatus,
      method,
      captured,
      refundStatus,
      amountRefundedPaise,
      errorCode,
      errorDescription,
    };
  }

  if (amountPaise !== params.expectedAmountPaise) {
    return {
      valid: false,
      reason: "Payment amount mismatch detected.",
      paymentId,
      orderId,
      amountPaise,
      currency,
      razorpayStatus,
      normalizedStatus,
      method,
      captured,
      refundStatus,
      amountRefundedPaise,
      errorCode,
      errorDescription,
    };
  }

  if (currency !== params.expectedCurrency.toUpperCase()) {
    return {
      valid: false,
      reason: "Payment currency mismatch detected.",
      paymentId,
      orderId,
      amountPaise,
      currency,
      razorpayStatus,
      normalizedStatus,
      method,
      captured,
      refundStatus,
      amountRefundedPaise,
      errorCode,
      errorDescription,
    };
  }

  return {
    valid: true,
    paymentId,
    orderId,
    amountPaise,
    currency,
    razorpayStatus,
    normalizedStatus,
    method,
    captured,
    refundStatus,
    amountRefundedPaise,
    errorCode,
    errorDescription,
  };
}

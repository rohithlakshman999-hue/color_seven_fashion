import { NextRequest, NextResponse } from "next/server";
import { verifyCheckoutSessionFromCookies } from "@/lib/checkoutSession";
import { supabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabaseAdmin";
import { getClientIpHash, logPaymentEvent } from "@/lib/paymentSecurity";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const ipHash = getClientIpHash(request);

  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    return NextResponse.json(
      { error: "Database not configured." },
      { status: 503 }
    );
  }

  const session = await verifyCheckoutSessionFromCookies(request);
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized: Valid checkout session required." },
      { status: 401 }
    );
  }

  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select(
      "id, user_id, order_number, customer_name, customer_email, customer_phone, shipping_address, shipping_city, shipping_pincode, subtotal_amount, discount_amount, delivery_charge, total_amount, coupon_code, currency, status, payment_status, payment_method, razorpay_order_id, razorpay_payment_id, refund_status, refund_amount, paid_at, refunded_at, created_at"
    )
    .eq("id", id)
    .maybeSingle();

  if (error || !order) {
    return NextResponse.json({ error: "Order not found." }, { status: 404 });
  }

  if (order.user_id !== session.userId) {
    await logPaymentEvent({
      eventType: "order_access_forbidden",
      severity: "security",
      orderId: order.id,
      userId: session.userId,
      ipHash,
      message: "Blocked attempt to access another customer's order.",
    });
    return NextResponse.json(
      { error: "Forbidden: You cannot access another customer's order." },
      { status: 403 }
    );
  }

  // Enforce OTP verification before exposing full order & customer shipping details
  const emailVerified =
    Boolean(session.otpVerifiedAt) &&
    Boolean(session.verifiedEmail) &&
    session.verifiedEmail === order.customer_email;
  const phoneVerified =
    Boolean(session.otpVerifiedAt) &&
    Boolean(session.verifiedPhone) &&
    session.verifiedPhone === order.customer_phone;

  if (!emailVerified && !phoneVerified) {
    return NextResponse.json(
      {
        error: "OTP verification required before viewing full order details.",
        requiresOtp: true,
        orderId: order.id,
        orderNumber: order.order_number,
      },
      { status: 403 }
    );
  }

  const { data: items } = await supabaseAdmin
    .from("order_items")
    .select("id, product_id, product_name, variant_label, quantity, unit_price, line_total")
    .eq("order_id", order.id);

  return NextResponse.json({
    success: true,
    order: {
      id: order.id,
      orderNumber: order.order_number,
      customerName: order.customer_name,
      customerEmail: order.customer_email,
      customerPhone: order.customer_phone,
      shippingAddress: order.shipping_address,
      shippingCity: order.shipping_city,
      shippingPincode: order.shipping_pincode,
      subtotalAmount: Number(order.subtotal_amount || 0),
      discountAmount: Number(order.discount_amount || 0),
      deliveryCharge: Number(order.delivery_charge || 0),
      totalAmount: Number(order.total_amount || 0),
      couponCode: order.coupon_code,
      currency: order.currency,
      status: order.status,
      paymentStatus: order.payment_status,
      paymentMethod: order.payment_method,
      razorpayOrderId: order.razorpay_order_id,
      razorpayPaymentId: order.razorpay_payment_id,
      refundStatus: order.refund_status,
      refundAmount: Number(order.refund_amount || 0),
      paidAt: order.paid_at,
      refundedAt: order.refunded_at,
      createdAt: order.created_at,
      items: items || [],
    },
  });
}

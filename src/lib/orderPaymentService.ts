import crypto from "crypto";
import { supabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabaseAdmin";
import { calculateDiscount } from "@/lib/pricing";
import { validateCouponForCheckout, recordCouponUsage } from "@/lib/couponsStore";
import {
  getRazorpayClient,
  verifyRazorpayPaymentSignature,
  fetchAndVerifyRazorpayPayment,
  verifyRazorpayWebhookSignature,
  normalizeRazorpayPaymentStatus,
} from "@/lib/razorpay";
import { sha256Hex, logPaymentEvent } from "@/lib/paymentSecurity";
import {
  sendOrderConfirmedNotifications,
  type OrderNotificationResult,
} from "@/lib/orderNotifications";
import type { VerifiedCheckoutSession } from "@/lib/checkoutSession";

export interface CheckoutCartItemInput {
  productId: string;
  size?: string | null;
  color?: string | null;
  quantity: number;
}

export interface CheckoutShippingInput {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  pincode: string;
  notes?: string;
}

interface ValidatedOrderLine {
  productId: string;
  productName: string;
  variantId: string | null;
  variantLabel: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeText(value: unknown, maxLen: number): string {
  return String(value ?? "").trim().slice(0, maxLen);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15;
}

async function getServerShippingSettings(): Promise<{
  deliveryCharge: number;
  freeDeliveryThreshold: number;
  deliveryLabel: string;
}> {
  if (!supabaseAdmin) {
    return {
      deliveryCharge: 0,
      freeDeliveryThreshold: 0,
      deliveryLabel: "Pan-India Delivery",
    };
  }

  const { data } = await supabaseAdmin
    .from("site_settings")
    .select("setting_value")
    .eq("setting_key", "shipping_settings")
    .maybeSingle();

  const val = (data?.setting_value || {}) as Record<string, unknown>;
  const charge = Math.max(0, Number(val.delivery_charge) || 0);
  const threshold = Math.max(0, Number(val.free_delivery_threshold) || 0);
  const label =
    typeof val.delivery_label === "string" && val.delivery_label.trim()
      ? val.delivery_label.trim()
      : "Pan-India Delivery";

  return {
    deliveryCharge: charge,
    freeDeliveryThreshold: threshold,
    deliveryLabel: label,
  };
}

/**
 * Server-side order & Razorpay order creation.
 * Never trusts prices, discounts, shipping, or totals from the client.
 */
export async function createCheckoutRazorpayOrder(params: {
  session: VerifiedCheckoutSession;
  items: CheckoutCartItemInput[];
  shipping: CheckoutShippingInput;
  couponCode?: string | null;
  currency?: string;
  idempotencyKey?: string | null;
  ipHash?: string | null;
}) {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database admin connection is not configured.");
  }

  const requestedCurrency = (params.currency || "INR").toUpperCase();
  if (requestedCurrency !== "INR") {
    throw new Error("Unsupported currency. Only INR is supported.");
  }

  // Validate shipping fields
  const customerName = normalizeText(params.shipping.name, 120);
  const customerEmail = normalizeText(params.shipping.email, 255).toLowerCase();
  const customerPhone = normalizeText(params.shipping.phone, 30);
  const address = normalizeText(params.shipping.address, 400);
  const city = normalizeText(params.shipping.city, 120);
  const pincode = normalizeText(params.shipping.pincode, 20);
  const notes = normalizeText(params.shipping.notes || "", 500);

  if (!customerName || customerName.length < 2) {
    throw new Error("Full name is required for checkout.");
  }
  if (!isValidEmail(customerEmail)) {
    throw new Error("A valid email address is required for order verification.");
  }
  if (!isValidPhone(customerPhone)) {
    throw new Error("A valid phone number (at least 10 digits) is required.");
  }
  if (!address || !city || !pincode) {
    throw new Error("Complete delivery address, city, and pincode are required.");
  }

  // Validate cart items structure
  if (!Array.isArray(params.items) || params.items.length === 0) {
    throw new Error("Your shopping bag is empty.");
  }
  if (params.items.length > 50) {
    throw new Error("Too many line items in a single order.");
  }

  // Fetch products & variants from trusted Supabase DB
  const validatedLines: ValidatedOrderLine[] = [];
  const requestedQtyByVariant = new Map<string, number>();

  for (const item of params.items) {
    const productId = String(item?.productId || "").trim();
    const quantity = Number(item?.quantity);

    if (!UUID_REGEX.test(productId)) {
      throw new Error("Invalid product reference in cart.");
    }
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 20) {
      throw new Error("Invalid item quantity. Quantity must be between 1 and 20.");
    }

    const { data: product, error: prodErr } = await supabaseAdmin
      .from("products")
      .select("id, name, original_price, discount_price, is_active, stock")
      .eq("id", productId)
      .maybeSingle();

    if (prodErr || !product) {
      throw new Error("One or more products in your cart no longer exist.");
    }
    if (product.is_active === false) {
      throw new Error(`Product "${product.name}" is currently unavailable.`);
    }

    const pricing = calculateDiscount(product.original_price, product.discount_price);
    const unitPrice = pricing.sellingPrice;
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      throw new Error(`Product "${product.name}" does not have a valid selling price.`);
    }

    // Check variants & stock
    const { data: variants } = await supabaseAdmin
      .from("product_variants")
      .select("id, size, color, stock_quantity, stock_status")
      .eq("product_id", productId);

    let chosenVariantId: string | null = null;
    let variantLabel: string | null = null;

    if (variants && variants.length > 0) {
      const wantSize = item.size ? String(item.size).trim() : null;
      const wantColor = item.color ? String(item.color).trim() : null;

      let matched = variants.find((v) => {
        const sizeOk = !wantSize || (v.size || "").trim() === wantSize;
        const colorOk = !wantColor || (v.color || "").trim() === wantColor;
        return sizeOk && colorOk;
      });

      if (!matched && !wantSize && !wantColor) {
        matched = variants.find((v) => Number(v.stock_quantity || 0) >= quantity) || variants[0];
      }

      if (!matched) {
        throw new Error(
          `Selected option for "${product.name}" is unavailable.`
        );
      }

      const newAccumQty = (requestedQtyByVariant.get(matched.id) || 0) + quantity;
      if (
        matched.stock_status === "out_of_stock" ||
        Number(matched.stock_quantity || 0) < newAccumQty
      ) {
        throw new Error(
          `Insufficient stock for "${product.name}"${wantSize || wantColor ? ` (${[wantSize, wantColor].filter(Boolean).join(", ")})` : ""}.`
        );
      }

      requestedQtyByVariant.set(matched.id, newAccumQty);
      chosenVariantId = matched.id;
      variantLabel = [matched.size, matched.color].filter(Boolean).join(" / ") || null;
    } else if (typeof product.stock === "number" && product.stock > 0 && product.stock < quantity) {
      throw new Error(`Insufficient stock for "${product.name}".`);
    }

    const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
    validatedLines.push({
      productId: product.id,
      productName: product.name,
      variantId: chosenVariantId,
      variantLabel,
      quantity,
      unitPrice,
      lineTotal,
    });
  }

  const subtotalAmount =
    Math.round(validatedLines.reduce((sum, l) => sum + l.lineTotal, 0) * 100) / 100;
  if (subtotalAmount <= 0) {
    throw new Error("Order subtotal must be greater than zero.");
  }

  // Server-side coupon validation
  let appliedCouponCode: string | null = null;
  let discountAmount = 0;

  if (params.couponCode && params.couponCode.trim()) {
    const couponCheck = await validateCouponForCheckout(
      params.couponCode.trim(),
      validatedLines.map((l) => ({
        productId: l.productId,
        price: l.unitPrice,
        quantity: l.quantity,
        name: l.productName,
      }))
    );

    if (!couponCheck.valid || !couponCheck.coupon) {
      throw new Error(couponCheck.error || "Invalid or expired coupon code.");
    }

    appliedCouponCode = couponCheck.coupon.code;
    discountAmount = Math.round(couponCheck.discountAmount * 100) / 100;
  }

  // Server-side shipping calculation
  const shippingCfg = await getServerShippingSettings();
  let deliveryCharge = 0;
  if (shippingCfg.deliveryCharge > 0) {
    if (
      shippingCfg.freeDeliveryThreshold > 0 &&
      subtotalAmount >= shippingCfg.freeDeliveryThreshold
    ) {
      deliveryCharge = 0;
    } else {
      deliveryCharge = shippingCfg.deliveryCharge;
    }
  }

  const totalAmount =
    Math.round((Math.max(0, subtotalAmount - discountAmount) + deliveryCharge) * 100) /
    100;

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    throw new Error("Calculated payable order amount must be greater than zero.");
  }

  const amountPaise = Math.round(totalAmount * 100);

  // Idempotency check to prevent duplicate order creation on double-click / retries
  const cleanIdempotencyKey = params.idempotencyKey
    ? `${params.session.userId}:${params.idempotencyKey.trim().slice(0, 80)}`
    : null;

  if (cleanIdempotencyKey) {
    const { data: existingOrder } = await supabaseAdmin
      .from("orders")
      .select(
        "id, order_number, total_amount, currency, payment_status, razorpay_order_id"
      )
      .eq("idempotency_key", cleanIdempotencyKey)
      .eq("user_id", params.session.userId)
      .maybeSingle();

    if (existingOrder && existingOrder.razorpay_order_id) {
      if (
        existingOrder.payment_status === "captured" ||
        existingOrder.payment_status === "refunded"
      ) {
        throw new Error("This order has already been paid.");
      }

      if (Math.round(Number(existingOrder.total_amount) * 100) === amountPaise) {
        return {
          reused: true,
          internalOrderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
          razorpayOrderId: existingOrder.razorpay_order_id,
          amountPaise,
          amountRupees: Number(existingOrder.total_amount),
          currency: existingOrder.currency,
          keyId: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || "",
        };
      }
    }
  }

  // Update guest customer record contact details (for receipt/admin/OTP only, never for auth)
  await supabaseAdmin
    .from("users")
    .update({
      name: customerName,
      phone: customerPhone,
    })
    .eq("id", params.session.userId);

  const internalOrderId = crypto.randomUUID();
  const orderNumber = `CS-${Date.now().toString().slice(-6)}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;
  const fullShippingAddress = `${address}, ${city} - ${pincode}`;

  // Create internal pending order BEFORE Razorpay order so receipt/notes reference it
  const { error: orderInsertErr } = await supabaseAdmin.from("orders").insert({
    id: internalOrderId,
    user_id: params.session.userId,
    order_number: orderNumber,
    customer_name: customerName,
    customer_email: customerEmail,
    customer_phone: customerPhone,
    shipping_address: fullShippingAddress,
    shipping_city: city,
    shipping_pincode: pincode,
    notes: notes || null,
    subtotal_amount: subtotalAmount,
    discount_amount: discountAmount,
    delivery_charge: deliveryCharge,
    total_amount: totalAmount,
    coupon_code: appliedCouponCode,
    currency: requestedCurrency,
    status: "pending",
    payment_status: "pending",
    refund_status: "none",
    idempotency_key: cleanIdempotencyKey,
  });

  if (orderInsertErr) {
    throw new Error(`Failed to create pending order: ${orderInsertErr.message}`);
  }

  const { error: itemsErr } = await supabaseAdmin.from("order_items").insert(
    validatedLines.map((l) => ({
      order_id: internalOrderId,
      product_id: l.productId,
      variant_id: l.variantId,
      product_name: l.productName,
      variant_label: l.variantLabel,
      quantity: l.quantity,
      price: l.unitPrice,
      unit_price: l.unitPrice,
      line_total: l.lineTotal,
    }))
  );

  if (itemsErr) {
    await supabaseAdmin.from("orders").delete().eq("id", internalOrderId);
    throw new Error(`Failed to store order items: ${itemsErr.message}`);
  }

  // Create Razorpay Order on server
  let razorpayOrder: { id: string; amount: number; currency: string };
  try {
    const client = getRazorpayClient();
    const created = await client.orders.create({
      amount: amountPaise,
      currency: requestedCurrency,
      receipt: orderNumber,
      notes: {
        internal_order_id: internalOrderId,
        order_number: orderNumber,
      },
    });
    razorpayOrder = {
      id: created.id,
      amount: Number(created.amount),
      currency: String(created.currency),
    };
  } catch (rzpErr) {
    await supabaseAdmin
      .from("orders")
      .update({
        status: "cancelled",
        payment_status: "failed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", internalOrderId);

    await logPaymentEvent({
      eventType: "razorpay_order_creation_failed",
      severity: "error",
      orderId: internalOrderId,
      userId: params.session.userId,
      ipHash: params.ipHash,
      message: "Failed to create Razorpay order.",
      details: {
        error: rzpErr instanceof Error ? rzpErr.message : "Razorpay API error",
      },
    });

    throw new Error("Payment gateway initialization failed. Please try again.");
  }

  // Store Razorpay order ID on internal order & initial transaction record
  await supabaseAdmin
    .from("orders")
    .update({
      razorpay_order_id: razorpayOrder.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", internalOrderId);

  await supabaseAdmin.from("payment_transactions").insert({
    order_id: internalOrderId,
    user_id: params.session.userId,
    razorpay_order_id: razorpayOrder.id,
    amount: totalAmount,
    amount_paise: amountPaise,
    currency: requestedCurrency,
    status: "pending",
  });

  await logPaymentEvent({
    eventType: "order_created",
    severity: "info",
    orderId: internalOrderId,
    userId: params.session.userId,
    razorpayOrderId: razorpayOrder.id,
    ipHash: params.ipHash,
    message: `Pending order ${orderNumber} initialized for ₹${totalAmount}.`,
    details: {
      itemCount: validatedLines.length,
      subtotalAmount,
      discountAmount,
      deliveryCharge,
      totalAmount,
      couponCode: appliedCouponCode,
    },
  });

  return {
    reused: false,
    internalOrderId,
    orderNumber,
    razorpayOrderId: razorpayOrder.id,
    amountPaise: razorpayOrder.amount,
    amountRupees: totalAmount,
    currency: razorpayOrder.currency,
    keyId:
      process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() ||
      process.env.RAZORPAY_KEY_ID?.trim() ||
      "",
  };
}

/**
 * Atomically mark an order as captured (paid), decrement variant stock, and record coupon redemption.
 * Concurrent invocations (e.g. frontend verify + webhook) are safe: only the winning atomic update
 * decrements stock and redeems the coupon.
 */
async function markOrderAsCapturedAtomic(params: {
  order: Record<string, unknown>;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  method: string | null;
  amountPaise: number;
  currency: string;
  signatureVerified: boolean;
  razorpayStatusVerified: boolean;
  source: "verify_api" | "webhook";
  ipHash?: string | null;
}): Promise<{ transitioned: boolean; notifications?: OrderNotificationResult }> {
  if (!supabaseAdmin) throw new Error("Database not configured.");

  const orderId = String(params.order.id);
  const userId = String(params.order.user_id);
  const nowIso = new Date().toISOString();

  // Atomic conditional state transition: only transition if not already captured or refunded
  const { data: updatedRows, error: updateErr } = await supabaseAdmin
    .from("orders")
    .update({
      payment_status: "captured",
      status: "confirmed",
      razorpay_payment_id: params.razorpayPaymentId,
      payment_method: params.method,
      paid_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", orderId)
    .eq("razorpay_order_id", params.razorpayOrderId)
    .not("payment_status", "in", '("captured","refunded")')
    .select("id");

  if (updateErr) {
    throw new Error(`Failed to finalize captured order: ${updateErr.message}`);
  }

  const transitioned = Boolean(updatedRows && updatedRows.length === 1);

  // Upsert payment_transactions row
  await supabaseAdmin.from("payment_transactions").upsert(
    {
      order_id: orderId,
      user_id: userId,
      razorpay_order_id: params.razorpayOrderId,
      razorpay_payment_id: params.razorpayPaymentId,
      amount: params.amountPaise / 100,
      amount_paise: params.amountPaise,
      currency: params.currency,
      status: "captured",
      method: params.method,
      signature_verified: params.signatureVerified,
      razorpay_status_verified: params.razorpayStatusVerified,
      updated_at: nowIso,
    },
    { onConflict: "razorpay_payment_id" }
  );

  let notifications: OrderNotificationResult | undefined;

  if (transitioned) {
    // Decrement variant stock atomically for each item
    const { data: items } = await supabaseAdmin
      .from("order_items")
      .select("product_id, variant_id, product_name, variant_label, quantity, price, line_total")
      .eq("order_id", orderId);

    if (items && items.length > 0) {
      for (const item of items) {
        if (item.variant_id) {
          const { data: decremented } = await supabaseAdmin.rpc(
            "decrement_variant_stock_safe",
            {
              p_variant_id: item.variant_id,
              p_qty: item.quantity,
            }
          );
          if (!decremented) {
            await logPaymentEvent({
              eventType: "stock_decrement_warning",
              severity: "warn",
              orderId,
              userId,
              razorpayOrderId: params.razorpayOrderId,
              razorpayPaymentId: params.razorpayPaymentId,
              message: `Variant ${item.variant_id} had insufficient stock during post-payment decrement.`,
            });
          }
        }
      }
    }

    // Record coupon redemption ONLY after verified captured payment
    const couponCode = params.order.coupon_code
      ? String(params.order.coupon_code)
      : null;
    if (couponCode) {
      const { data: coupon } = await supabaseAdmin
        .from("discount_coupons")
        .select("id, code")
        .eq("code", couponCode)
        .maybeSingle();

      if (coupon) {
        await recordCouponUsage({
          couponId: coupon.id,
          couponCode: coupon.code,
          orderId: String(params.order.order_number || orderId),
          customerName: String(params.order.customer_name || "Customer"),
          customerPhone: String(params.order.customer_phone || "N/A"),
          originalAmount: Number(params.order.subtotal_amount || 0),
          discountAmount: Number(params.order.discount_amount || 0),
          finalAmount: Number(params.order.total_amount || 0),
        });
      }
    }

    await logPaymentEvent({
      eventType: "payment_captured_confirmed",
      severity: "info",
      orderId,
      userId,
      razorpayOrderId: params.razorpayOrderId,
      razorpayPaymentId: params.razorpayPaymentId,
      ipHash: params.ipHash,
      message: `Order ${params.order.order_number || orderId} marked captured via ${params.source}.`,
      details: {
        method: params.method,
        amountPaise: params.amountPaise,
        currency: params.currency,
      },
    });

    // Automatically dispatch WhatsApp & Email order notifications (once per captured order)
    notifications = await sendOrderConfirmedNotifications({
      order: {
        ...params.order,
        razorpay_payment_id: params.razorpayPaymentId,
      },
      items: (items || []).map((i) => ({
        product_name: i.product_name || null,
        variant_label: i.variant_label || null,
        quantity: Number(i.quantity || 1),
        line_total: Number(i.line_total ?? Number(i.price || 0) * Number(i.quantity || 1)),
      })),
    });
  }

  return { transitioned, notifications };
}

/**
 * Verify Razorpay checkout callback signature + independently fetch payment status from Razorpay API.
 */
export async function verifyAndConfirmCheckoutPayment(params: {
  session: VerifiedCheckoutSession;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  ipHash?: string | null;
}): Promise<{
  verified: boolean;
  paid: boolean;
  paymentStatus: string;
  orderId: string;
  orderNumber: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  amount: number;
  currency: string;
  paidAt: string | null;
  message: string;
  notifications?: OrderNotificationResult;
}> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  const rzpOrderId = params.razorpayOrderId.trim();
  const rzpPaymentId = params.razorpayPaymentId.trim();
  const rzpSignature = params.razorpaySignature.trim();

  if (!rzpOrderId || !rzpPaymentId || !rzpSignature) {
    throw new Error("Missing Razorpay payment verification parameters.");
  }

  // 1. Retrieve stored order by Razorpay order ID
  const { data: order, error: orderErr } = await supabaseAdmin
    .from("orders")
    .select("*")
    .eq("razorpay_order_id", rzpOrderId)
    .maybeSingle();

  if (orderErr || !order) {
    await logPaymentEvent({
      eventType: "verify_unknown_order",
      severity: "security",
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: "Verification attempted for unknown Razorpay order ID.",
    });
    throw new Error("Order not found for verification.");
  }

  // 2. Verify order belongs to authenticated session user
  if (order.user_id !== params.session.userId) {
    await logPaymentEvent({
      eventType: "verify_unauthorized_owner",
      severity: "security",
      orderId: order.id,
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: "Verification attempted by a session that does not own the order.",
    });
    throw new Error("Forbidden: Order does not belong to your session.");
  }

  // 3. Replay / duplicate payment protection
  if (order.payment_status === "captured" || order.payment_status === "refunded") {
    if (order.razorpay_payment_id && order.razorpay_payment_id !== rzpPaymentId) {
      await logPaymentEvent({
        eventType: "verify_replay_different_payment",
        severity: "security",
        orderId: order.id,
        userId: params.session.userId,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        ipHash: params.ipHash,
        message: "Duplicate/replayed verification with a different payment ID.",
      });
      throw new Error("Order is already paid with a different payment reference.");
    }

    return {
      verified: true,
      paid: order.payment_status === "captured",
      paymentStatus: order.payment_status,
      orderId: order.id,
      orderNumber: order.order_number || order.id,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: order.razorpay_payment_id || rzpPaymentId,
      amount: Number(order.total_amount),
      currency: order.currency || "INR",
      paidAt: order.paid_at || null,
      message: "Payment already verified.",
    };
  }

  // 4. Verify HMAC-SHA256 signature using server secret & timing-safe comparison
  const signatureOk = verifyRazorpayPaymentSignature({
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    razorpaySignature: rzpSignature,
  });

  if (!signatureOk) {
    await logPaymentEvent({
      eventType: "verify_invalid_signature",
      severity: "security",
      orderId: order.id,
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: "Invalid Razorpay payment signature rejected.",
    });
    throw new Error("Invalid payment signature. Verification failed.");
  }

  // 5. Independently verify payment details & capture status via Razorpay API
  const expectedAmountPaise = Math.round(Number(order.total_amount) * 100);
  const expectedCurrency = String(order.currency || "INR");

  const rzpCheck = await fetchAndVerifyRazorpayPayment({
    razorpayPaymentId: rzpPaymentId,
    expectedRazorpayOrderId: rzpOrderId,
    expectedAmountPaise,
    expectedCurrency,
  });

  if (!rzpCheck.valid) {
    await logPaymentEvent({
      eventType: "verify_razorpay_mismatch",
      severity: "security",
      orderId: order.id,
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: rzpCheck.reason || "Razorpay payment validation mismatch.",
      details: {
        fetchedOrderId: rzpCheck.orderId,
        fetchedAmountPaise: rzpCheck.amountPaise,
        expectedAmountPaise,
        fetchedCurrency: rzpCheck.currency,
        expectedCurrency,
      },
    });
    throw new Error(rzpCheck.reason || "Payment details mismatch.");
  }

  const nowIso = new Date().toISOString();

  // Do NOT treat 'authorized' as paid — only 'captured' confirms payment
  if (rzpCheck.normalizedStatus === "authorized") {
    await supabaseAdmin
      .from("orders")
      .update({
        payment_status: "authorized",
        razorpay_payment_id: rzpPaymentId,
        payment_method: rzpCheck.method,
        updated_at: nowIso,
      })
      .eq("id", order.id)
      .not("payment_status", "in", '("captured","refunded")');

    await supabaseAdmin.from("payment_transactions").upsert(
      {
        order_id: order.id,
        user_id: order.user_id,
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: rzpPaymentId,
        amount: Number(order.total_amount),
        amount_paise: expectedAmountPaise,
        currency: expectedCurrency,
        status: "authorized",
        method: rzpCheck.method,
        signature_verified: true,
        razorpay_status_verified: true,
        updated_at: nowIso,
      },
      { onConflict: "razorpay_payment_id" }
    );

    await logPaymentEvent({
      eventType: "payment_authorized_awaiting_capture",
      severity: "info",
      orderId: order.id,
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: "Payment is authorized but not yet captured.",
    });

    return {
      verified: true,
      paid: false,
      paymentStatus: "authorized",
      orderId: order.id,
      orderNumber: order.order_number || order.id,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      amount: Number(order.total_amount),
      currency: expectedCurrency,
      paidAt: null,
      message:
        "Payment is authorized and awaiting capture confirmation. Your order will confirm automatically once captured.",
    };
  }

  if (rzpCheck.normalizedStatus === "failed") {
    await supabaseAdmin
      .from("orders")
      .update({
        payment_status: "failed",
        razorpay_payment_id: rzpPaymentId,
        payment_method: rzpCheck.method,
        updated_at: nowIso,
      })
      .eq("id", order.id)
      .not("payment_status", "in", '("captured","refunded")');

    await supabaseAdmin.from("payment_transactions").upsert(
      {
        order_id: order.id,
        user_id: order.user_id,
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: rzpPaymentId,
        amount: Number(order.total_amount),
        amount_paise: expectedAmountPaise,
        currency: expectedCurrency,
        status: "failed",
        method: rzpCheck.method,
        signature_verified: true,
        razorpay_status_verified: true,
        error_code: rzpCheck.errorCode,
        error_description: rzpCheck.errorDescription,
        updated_at: nowIso,
      },
      { onConflict: "razorpay_payment_id" }
    );

    await logPaymentEvent({
      eventType: "payment_failed_during_verify",
      severity: "warn",
      orderId: order.id,
      userId: params.session.userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: rzpCheck.errorDescription || "Payment failed at Razorpay.",
    });

    throw new Error(
      rzpCheck.errorDescription || "Payment failed. Please try again."
    );
  }

  if (!rzpCheck.captured || rzpCheck.normalizedStatus !== "captured") {
    return {
      verified: true,
      paid: false,
      paymentStatus: rzpCheck.normalizedStatus,
      orderId: order.id,
      orderNumber: order.order_number || order.id,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      amount: Number(order.total_amount),
      currency: expectedCurrency,
      paidAt: null,
      message: "Payment is still pending confirmation.",
    };
  }

  // 6. Payment is captured — finalize order atomically
  const finalized = await markOrderAsCapturedAtomic({
    order,
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    method: rzpCheck.method,
    amountPaise: expectedAmountPaise,
    currency: expectedCurrency,
    signatureVerified: true,
    razorpayStatusVerified: true,
    source: "verify_api",
    ipHash: params.ipHash,
  });

  return {
    verified: true,
    paid: true,
    paymentStatus: "captured",
    orderId: order.id,
    orderNumber: order.order_number || order.id,
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    amount: Number(order.total_amount),
    currency: expectedCurrency,
    paidAt: nowIso,
    message: "Payment verified and order confirmed!",
    notifications: finalized.notifications,
  };
}

/**
 * Record failed or cancelled checkout attempt safely without creating duplicate orders or marking paid.
 */
export async function recordCheckoutPaymentFailure(params: {
  session: VerifiedCheckoutSession;
  razorpayOrderId: string;
  razorpayPaymentId?: string | null;
  errorCode?: string | null;
  errorDescription?: string | null;
  reason?: "failed" | "cancelled";
  ipHash?: string | null;
}): Promise<{ recorded: boolean; paymentStatus: string }> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  const { data: order } = await supabaseAdmin
    .from("orders")
    .select("id, user_id, payment_status, total_amount, currency")
    .eq("razorpay_order_id", params.razorpayOrderId.trim())
    .maybeSingle();

  if (!order) {
    throw new Error("Order not found.");
  }
  if (order.user_id !== params.session.userId) {
    throw new Error("Forbidden: Order does not belong to your session.");
  }
  if (order.payment_status === "captured" || order.payment_status === "refunded") {
    return { recorded: false, paymentStatus: order.payment_status };
  }

  const nextStatus = params.reason === "cancelled" ? "pending" : "failed";
  const nowIso = new Date().toISOString();

  await supabaseAdmin
    .from("orders")
    .update({
      payment_status: nextStatus,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .not("payment_status", "in", '("captured","refunded")');

  if (params.razorpayPaymentId) {
    await supabaseAdmin.from("payment_transactions").upsert(
      {
        order_id: order.id,
        user_id: order.user_id,
        razorpay_order_id: params.razorpayOrderId.trim(),
        razorpay_payment_id: params.razorpayPaymentId.trim(),
        amount: Number(order.total_amount),
        amount_paise: Math.round(Number(order.total_amount) * 100),
        currency: order.currency || "INR",
        status: nextStatus,
        error_code: params.errorCode?.slice(0, 100) || null,
        error_description: params.errorDescription?.slice(0, 500) || null,
        updated_at: nowIso,
      },
      { onConflict: "razorpay_payment_id" }
    );
  }

  await logPaymentEvent({
    eventType:
      params.reason === "cancelled" ? "payment_checkout_cancelled" : "payment_failed",
    severity: params.reason === "cancelled" ? "info" : "warn",
    orderId: order.id,
    userId: params.session.userId,
    razorpayOrderId: params.razorpayOrderId,
    razorpayPaymentId: params.razorpayPaymentId || null,
    ipHash: params.ipHash,
    message:
      params.errorDescription ||
      (params.reason === "cancelled"
        ? "Customer dismissed Razorpay checkout."
        : "Customer payment failed."),
    details: { errorCode: params.errorCode || null },
  });

  return { recorded: true, paymentStatus: nextStatus };
}

/**
 * Idempotent Razorpay Webhook processor.
 * Verifies signature strictly against exact raw request body BEFORE JSON parsing.
 */
export async function processRazorpayWebhook(params: {
  rawBody: string;
  signatureHeader: string | null;
  eventIdHeader: string | null;
  ipHash?: string | null;
}): Promise<{
  ok: boolean;
  deduplicated?: boolean;
  eventType?: string;
  message: string;
}> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  // 1. Verify signature against EXACT raw request body before parsing
  const sigValid = verifyRazorpayWebhookSignature(
    params.rawBody,
    params.signatureHeader
  );
  if (!sigValid) {
    await logPaymentEvent({
      eventType: "webhook_invalid_signature",
      severity: "security",
      ipHash: params.ipHash,
      message: "Rejected Razorpay webhook with invalid or missing signature.",
    });
    throw new Error("INVALID_WEBHOOK_SIGNATURE");
  }

  // 2. Parse payload after verification
  const payload = JSON.parse(params.rawBody) as Record<string, unknown>;
  const eventType = String(payload.event || "unknown");
  const payloadHash = sha256Hex(params.rawBody);

  const payloadEntity = (payload.payload || {}) as Record<string, unknown>;
  const paymentEntity = (
    (payloadEntity.payment as Record<string, unknown> | undefined)?.entity || {}
  ) as Record<string, unknown>;
  const orderEntity = (
    (payloadEntity.order as Record<string, unknown> | undefined)?.entity || {}
  ) as Record<string, unknown>;
  const refundEntity = (
    (payloadEntity.refund as Record<string, unknown> | undefined)?.entity || {}
  ) as Record<string, unknown>;

  const rzpPaymentId = paymentEntity.id
    ? String(paymentEntity.id)
    : refundEntity.payment_id
      ? String(refundEntity.payment_id)
      : null;
  const rzpOrderId = paymentEntity.order_id
    ? String(paymentEntity.order_id)
    : orderEntity.id
      ? String(orderEntity.id)
      : null;

  const eventId =
    params.eventIdHeader?.trim() ||
    `${eventType}:${rzpOrderId || "no_order"}:${rzpPaymentId || refundEntity.id || "no_payment"}:${String(payload.created_at || payloadHash.slice(0, 16))}`;

  // 3. Deduplicate webhook event ID atomically using unique constraint
  const { error: dedupErr } = await supabaseAdmin
    .from("razorpay_webhook_events")
    .insert({
      event_id: eventId,
      event_type: eventType,
      razorpay_order_id: rzpOrderId,
      razorpay_payment_id: rzpPaymentId,
      payload_hash: payloadHash,
      status: "processing",
    });

  if (dedupErr) {
    if (dedupErr.code === "23505") {
      await logPaymentEvent({
        eventType: "webhook_deduplicated",
        severity: "info",
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        ipHash: params.ipHash,
        message: `Duplicate webhook event ${eventId} ignored safely.`,
      });
      return {
        ok: true,
        deduplicated: true,
        eventType,
        message: "Event already processed.",
      };
    }
    throw new Error(`Webhook deduplication error: ${dedupErr.message}`);
  }

  try {
    // Look up matching order
    let order: Record<string, unknown> | null = null;
    if (rzpOrderId) {
      const { data } = await supabaseAdmin
        .from("orders")
        .select("*")
        .eq("razorpay_order_id", rzpOrderId)
        .maybeSingle();
      order = data;
    } else if (rzpPaymentId) {
      const { data } = await supabaseAdmin
        .from("orders")
        .select("*")
        .eq("razorpay_payment_id", rzpPaymentId)
        .maybeSingle();
      order = data;
    }

    if (!order) {
      await supabaseAdmin
        .from("razorpay_webhook_events")
        .update({
          status: "ignored",
          processed_at: new Date().toISOString(),
          error_message: "No matching internal order found",
        })
        .eq("event_id", eventId);

      return { ok: true, eventType, message: "No matching internal order." };
    }

    const expectedAmountPaise = Math.round(Number(order.total_amount) * 100);
    const expectedCurrency = String(order.currency || "INR").toUpperCase();
    const nowIso = new Date().toISOString();

    if (eventType === "payment.authorized") {
      const amt = Number(paymentEntity.amount || 0);
      const curr = String(paymentEntity.currency || "").toUpperCase();
      if (amt === expectedAmountPaise && curr === expectedCurrency) {
        await supabaseAdmin
          .from("orders")
          .update({
            payment_status: "authorized",
            razorpay_payment_id: rzpPaymentId,
            payment_method: paymentEntity.method
              ? String(paymentEntity.method)
              : null,
            updated_at: nowIso,
          })
          .eq("id", order.id)
          .not("payment_status", "in", '("captured","refunded")');
      }
    } else if (eventType === "payment.captured" || eventType === "order.paid") {
      if (rzpPaymentId && rzpOrderId) {
        const amt = Number(
          paymentEntity.amount || orderEntity.amount_paid || expectedAmountPaise
        );
        const curr = String(
          paymentEntity.currency || orderEntity.currency || expectedCurrency
        ).toUpperCase();

        if (amt !== expectedAmountPaise || curr !== expectedCurrency) {
          throw new Error(
            `Webhook amount/currency mismatch: got ${amt} ${curr}, expected ${expectedAmountPaise} ${expectedCurrency}`
          );
        }

        await markOrderAsCapturedAtomic({
          order,
          razorpayOrderId: String(order.razorpay_order_id || rzpOrderId),
          razorpayPaymentId: rzpPaymentId,
          method: paymentEntity.method ? String(paymentEntity.method) : null,
          amountPaise: amt,
          currency: curr,
          signatureVerified: true,
          razorpayStatusVerified: true,
          source: "webhook",
          ipHash: params.ipHash,
        });
      }
    } else if (eventType === "payment.failed") {
      await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "failed",
          razorpay_payment_id: rzpPaymentId || order.razorpay_payment_id,
          payment_method: paymentEntity.method
            ? String(paymentEntity.method)
            : order.payment_method,
          updated_at: nowIso,
        })
        .eq("id", order.id)
        .not("payment_status", "in", '("captured","refunded")');

      if (rzpPaymentId) {
        await supabaseAdmin.from("payment_transactions").upsert(
          {
            order_id: String(order.id),
            user_id: String(order.user_id),
            razorpay_order_id: String(order.razorpay_order_id || rzpOrderId),
            razorpay_payment_id: rzpPaymentId,
            amount: Number(order.total_amount),
            amount_paise: expectedAmountPaise,
            currency: expectedCurrency,
            status: "failed",
            method: paymentEntity.method ? String(paymentEntity.method) : null,
            error_code: paymentEntity.error_code
              ? String(paymentEntity.error_code)
              : null,
            error_description: paymentEntity.error_description
              ? String(paymentEntity.error_description)
              : null,
            updated_at: nowIso,
          },
          { onConflict: "razorpay_payment_id" }
        );
      }
    } else if (eventType === "refund.processed") {
      const refundId = refundEntity.id ? String(refundEntity.id) : null;
      const refundAmtPaise = Number(refundEntity.amount || 0);
      const refundAmtRupees = Math.round((refundAmtPaise / 100) * 100) / 100;
      const isFullRefund = refundAmtPaise >= expectedAmountPaise;

      await supabaseAdmin
        .from("orders")
        .update({
          refund_status: isFullRefund ? "processed" : "partial",
          refund_id: refundId,
          refund_amount: refundAmtRupees,
          ...(isFullRefund
            ? { payment_status: "refunded", status: "cancelled", refunded_at: nowIso }
            : {}),
          updated_at: nowIso,
        })
        .eq("id", order.id);

      if (rzpPaymentId) {
        await supabaseAdmin
          .from("payment_transactions")
          .update({
            status: isFullRefund ? "refunded" : "captured",
            refund_id: refundId,
            refund_status: isFullRefund ? "processed" : "partial",
            refund_amount: refundAmtRupees,
            updated_at: nowIso,
          })
          .eq("razorpay_payment_id", rzpPaymentId);
      }
    }

    await supabaseAdmin
      .from("razorpay_webhook_events")
      .update({
        status: "processed",
        processed_at: nowIso,
      })
      .eq("event_id", eventId);

    await logPaymentEvent({
      eventType: "webhook_processed",
      severity: "info",
      orderId: String(order.id),
      userId: String(order.user_id),
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: `Processed webhook event ${eventType} (${eventId}).`,
    });

    return { ok: true, eventType, message: "Webhook processed." };
  } catch (err) {
    await supabaseAdmin
      .from("razorpay_webhook_events")
      .update({
        status: "failed",
        error_message: err instanceof Error ? err.message : "Webhook processing error",
      })
      .eq("event_id", eventId);

    await logPaymentEvent({
      eventType: "webhook_processing_error",
      severity: "error",
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      ipHash: params.ipHash,
      message: err instanceof Error ? err.message : "Webhook processing failed",
    });

    throw err;
  }
}

/**
 * Admin-only server refund initiation via Razorpay Refunds API.
 */
export async function initiateAdminOrderRefund(params: {
  orderId: string;
  amountRupees?: number | null;
  reason?: string;
  ipHash?: string | null;
}): Promise<{
  refundId: string;
  refundStatus: string;
  refundAmount: number;
  paymentStatus: string;
}> {
  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    throw new Error("Database not configured.");
  }

  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("*")
    .eq("id", params.orderId)
    .maybeSingle();

  if (error || !order) {
    throw new Error("Order not found.");
  }

  if (order.payment_status === "refunded") {
    throw new Error("Order has already been fully refunded.");
  }

  if (order.payment_status !== "captured" || !order.razorpay_payment_id) {
    throw new Error("Only captured payments with a valid Razorpay payment ID can be refunded.");
  }

  const totalPaise = Math.round(Number(order.total_amount) * 100);
  const alreadyRefundedPaise = Math.round(Number(order.refund_amount || 0) * 100);
  const remainingPaise = totalPaise - alreadyRefundedPaise;

  if (remainingPaise <= 0) {
    throw new Error("No refundable balance remains on this order.");
  }

  const requestedPaise =
    params.amountRupees !== undefined && params.amountRupees !== null
      ? Math.round(Number(params.amountRupees) * 100)
      : remainingPaise;

  if (!Number.isFinite(requestedPaise) || requestedPaise <= 0 || requestedPaise > remainingPaise) {
    throw new Error(
      `Invalid refund amount. Maximum refundable amount is ₹${(remainingPaise / 100).toFixed(2)}.`
    );
  }

  const client = getRazorpayClient();
  const refundResp = (await client.payments.refund(order.razorpay_payment_id, {
    amount: requestedPaise,
    notes: {
      internal_order_id: order.id,
      order_number: order.order_number || order.id,
      reason: (params.reason || "Admin initiated refund").slice(0, 200),
    },
  })) as unknown as Record<string, unknown>;

  const refundId = String(refundResp.id || "");
  const rzpRefundStatus = String(refundResp.status || "processed").toLowerCase();
  const newTotalRefundedPaise = alreadyRefundedPaise + requestedPaise;
  const newTotalRefundedRupees = Math.round((newTotalRefundedPaise / 100) * 100) / 100;
  const isFullRefund = newTotalRefundedPaise >= totalPaise;
  const nextRefundStatus =
    rzpRefundStatus === "processed"
      ? isFullRefund
        ? "processed"
        : "partial"
      : "pending";
  const nextPaymentStatus = isFullRefund ? "refunded" : "captured";
  const nowIso = new Date().toISOString();

  await supabaseAdmin
    .from("orders")
    .update({
      refund_id: refundId,
      refund_status: nextRefundStatus,
      refund_amount: newTotalRefundedRupees,
      payment_status: nextPaymentStatus,
      ...(isFullRefund ? { status: "cancelled", refunded_at: nowIso } : {}),
      updated_at: nowIso,
    })
    .eq("id", order.id);

  await supabaseAdmin
    .from("payment_transactions")
    .update({
      status: nextPaymentStatus,
      refund_id: refundId,
      refund_status: nextRefundStatus,
      refund_amount: newTotalRefundedRupees,
      updated_at: nowIso,
    })
    .eq("razorpay_payment_id", order.razorpay_payment_id);

  await logPaymentEvent({
    eventType: "admin_refund_initiated",
    severity: "info",
    orderId: order.id,
    userId: order.user_id,
    razorpayOrderId: order.razorpay_order_id,
    razorpayPaymentId: order.razorpay_payment_id,
    ipHash: params.ipHash,
    message: `Admin refunded ₹${(requestedPaise / 100).toFixed(2)} (${nextRefundStatus}).`,
    details: { refundId, requestedPaise, isFullRefund },
  });

  return {
    refundId,
    refundStatus: nextRefundStatus,
    refundAmount: newTotalRefundedRupees,
    paymentStatus: nextPaymentStatus,
  };
}

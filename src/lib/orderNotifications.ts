import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logPaymentEvent } from "@/lib/paymentSecurity";

export interface OrderNotificationItem {
  product_name: string | null;
  variant_label: string | null;
  quantity: number;
  line_total: number | null;
}

export interface OrderNotificationResult {
  whatsappSent: boolean;
  emailSent: boolean;
  whatsappProvider: "meta_cloud" | "webhook" | "unconfigured";
  emailProvider: "resend" | "webhook" | "unconfigured";
}

/**
 * Normalize Indian/international phone numbers to E.164 digits without '+'.
 * Example: "9876543210" or "09876543210" -> "919876543210"
 */
function normalizeWhatsappDigits(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  let digits = rawPhone.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

function buildOrderMessageText(params: {
  orderNumber: string;
  customerName: string;
  amount: number;
  currency: string;
  paymentId: string;
  items: OrderNotificationItem[];
}): string {
  const itemLines = params.items
    .map(
      (i, idx) =>
        `${idx + 1}. ${i.product_name || "Item"}${
          i.variant_label ? ` (${i.variant_label})` : ""
        } x ${i.quantity} - Rs. ${Number(i.line_total || 0).toLocaleString("en-IN")}`
    )
    .join("\n");

  return [
    `Thank you for shopping with COLOUR SEVEN, ${params.customerName}!`,
    ``,
    `Your order *${params.orderNumber}* is CONFIRMED.`,
    `Amount Paid: Rs. ${params.amount.toLocaleString("en-IN")} (${params.currency})`,
    `Payment ID: ${params.paymentId}`,
    ``,
    itemLines ? `Items:\n${itemLines}\n` : "",
    `We will notify you with tracking details once dispatched.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Dispatch automatic WhatsApp & Email notifications once an order payment is captured.
 * Fails softly so a notification provider error never blocks payment confirmation.
 */
export async function sendOrderConfirmedNotifications(params: {
  order: Record<string, unknown>;
  items: OrderNotificationItem[];
}): Promise<OrderNotificationResult> {
  const orderId = String(params.order.id);
  const orderNumber = String(params.order.order_number || orderId);
  const customerName = String(params.order.customer_name || "Customer");
  const customerEmail = params.order.customer_email
    ? String(params.order.customer_email)
    : null;
  const customerPhone = params.order.customer_phone
    ? String(params.order.customer_phone)
    : null;
  const amount = Number(params.order.total_amount || 0);
  const currency = String(params.order.currency || "INR");
  const paymentId = String(params.order.razorpay_payment_id || "");

  const result: OrderNotificationResult = {
    whatsappSent: Boolean(params.order.whatsapp_notified_at),
    emailSent: Boolean(params.order.email_notified_at),
    whatsappProvider: "unconfigured",
    emailProvider: "unconfigured",
  };

  const messageText = buildOrderMessageText({
    orderNumber,
    customerName,
    amount,
    currency,
    paymentId,
    items: params.items,
  });

  // 1. Automatic WhatsApp notification to customer phone
  const waPhone = normalizeWhatsappDigits(customerPhone);
  const waToken = process.env.WHATSAPP_CLOUD_API_TOKEN?.trim();
  const waPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const waTemplateName = process.env.WHATSAPP_ORDER_TEMPLATE_NAME?.trim();
  const waWebhookUrl = process.env.WHATSAPP_NOTIFICATION_WEBHOOK_URL?.trim();

  if (!params.order.whatsapp_notified_at && waPhone) {
    if (waToken && waPhoneNumberId) {
      result.whatsappProvider = "meta_cloud";
      try {
        const bodyPayload = waTemplateName
          ? {
              messaging_product: "whatsapp",
              to: waPhone,
              type: "template",
              template: {
                name: waTemplateName,
                language: { code: "en" },
                components: [
                  {
                    type: "body",
                    parameters: [
                      { type: "text", text: customerName },
                      { type: "text", text: orderNumber },
                      { type: "text", text: `Rs. ${amount.toLocaleString("en-IN")}` },
                    ],
                  },
                ],
              },
            }
          : {
              messaging_product: "whatsapp",
              to: waPhone,
              type: "text",
              text: { body: messageText },
            };

        const res = await fetch(
          `https://graph.facebook.com/v21.0/${waPhoneNumberId}/messages`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${waToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(bodyPayload),
          }
        );

        if (res.ok) {
          result.whatsappSent = true;
          if (supabaseAdmin) {
            await supabaseAdmin
              .from("orders")
              .update({ whatsapp_notified_at: new Date().toISOString() })
              .eq("id", orderId);
          }
          await logPaymentEvent({
            eventType: "whatsapp_notification_sent",
            severity: "info",
            orderId,
            razorpayPaymentId: paymentId,
            message: `WhatsApp confirmation sent via Meta Cloud API for ${orderNumber}.`,
          });
        } else {
          const errBody = await res.text().catch(() => "");
          await logPaymentEvent({
            eventType: "whatsapp_notification_failed",
            severity: "warn",
            orderId,
            razorpayPaymentId: paymentId,
            message: `Meta WhatsApp API returned ${res.status}.`,
            details: { body: errBody.slice(0, 200) },
          });
        }
      } catch (err) {
        await logPaymentEvent({
          eventType: "whatsapp_notification_error",
          severity: "warn",
          orderId,
          razorpayPaymentId: paymentId,
          message: err instanceof Error ? err.message : "WhatsApp Cloud API error",
        });
      }
    } else if (waWebhookUrl) {
      result.whatsappProvider = "webhook";
      try {
        const res = await fetch(waWebhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(process.env.WHATSAPP_NOTIFICATION_WEBHOOK_SECRET
              ? { "x-webhook-secret": process.env.WHATSAPP_NOTIFICATION_WEBHOOK_SECRET }
              : {}),
          },
          body: JSON.stringify({
            to: waPhone,
            orderId,
            orderNumber,
            customerName,
            amount,
            currency,
            paymentId,
            message: messageText,
            items: params.items,
          }),
        });

        if (res.ok) {
          result.whatsappSent = true;
          if (supabaseAdmin) {
            await supabaseAdmin
              .from("orders")
              .update({ whatsapp_notified_at: new Date().toISOString() })
              .eq("id", orderId);
          }
          await logPaymentEvent({
            eventType: "whatsapp_notification_sent",
            severity: "info",
            orderId,
            razorpayPaymentId: paymentId,
            message: `WhatsApp confirmation dispatched via webhook for ${orderNumber}.`,
          });
        }
      } catch (err) {
        await logPaymentEvent({
          eventType: "whatsapp_notification_error",
          severity: "warn",
          orderId,
          razorpayPaymentId: paymentId,
          message: err instanceof Error ? err.message : "WhatsApp webhook error",
        });
      }
    }
  }

  // 2. Automatic Email notification to customer email
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail =
    process.env.ORDER_NOTIFICATION_FROM_EMAIL?.trim() ||
    "Colour Seven <onboarding@resend.dev>";
  const emailWebhookUrl = process.env.ORDER_EMAIL_WEBHOOK_URL?.trim();

  if (!params.order.email_notified_at && customerEmail) {
    if (resendKey) {
      result.emailProvider = "resend";
      try {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromEmail,
            to: [customerEmail],
            subject: `Order Confirmed: ${orderNumber} — Colour Seven`,
            text: messageText,
          }),
        });

        if (res.ok) {
          result.emailSent = true;
          if (supabaseAdmin) {
            await supabaseAdmin
              .from("orders")
              .update({ email_notified_at: new Date().toISOString() })
              .eq("id", orderId);
          }
          await logPaymentEvent({
            eventType: "email_notification_sent",
            severity: "info",
            orderId,
            razorpayPaymentId: paymentId,
            message: `Order confirmation email sent via Resend for ${orderNumber}.`,
          });
        }
      } catch (err) {
        await logPaymentEvent({
          eventType: "email_notification_error",
          severity: "warn",
          orderId,
          razorpayPaymentId: paymentId,
          message: err instanceof Error ? err.message : "Resend email error",
        });
      }
    } else if (emailWebhookUrl) {
      result.emailProvider = "webhook";
      try {
        const res = await fetch(emailWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: customerEmail,
            subject: `Order Confirmed: ${orderNumber} — Colour Seven`,
            orderId,
            orderNumber,
            customerName,
            amount,
            currency,
            paymentId,
            message: messageText,
            items: params.items,
          }),
        });
        if (res.ok) {
          result.emailSent = true;
          if (supabaseAdmin) {
            await supabaseAdmin
              .from("orders")
              .update({ email_notified_at: new Date().toISOString() })
              .eq("id", orderId);
          }
        }
      } catch (err) {
        await logPaymentEvent({
          eventType: "email_notification_error",
          severity: "warn",
          orderId,
          razorpayPaymentId: paymentId,
          message: err instanceof Error ? err.message : "Email webhook error",
        });
      }
    }
  }

  return result;
}

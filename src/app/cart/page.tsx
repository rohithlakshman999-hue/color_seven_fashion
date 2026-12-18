"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ShoppingBag,
  Trash2,
  Plus,
  Minus,
  ArrowLeft,
  ArrowRight,
  MessageCircle,
  Truck,
  ShieldCheck,
  CheckCircle2,
  Tag,
  TicketPercent,
  X,
  RefreshCw,
  AlertCircle,
  CreditCard,
  Lock,
} from "lucide-react";
import { useCart, type CartItem } from "@/context/CartContext";
import { useContactInfo } from "@/context/ContactInfoContext";
import { formatInrPrice } from "@/lib/pricing";

const BUY_NOW_STORAGE_KEY = "colour_seven_buy_now_v1";

export default function CartPage() {
  const {
    items,
    totalCount,
    updateQuantity,
    removeFromCart,
    clearCart,
    appliedCoupon,
    discountAmount,
    finalTotal,
    couponLoading,
    couponError,
    couponSuccessMessage,
    applyCoupon,
    removeCoupon,
    deliveryCharge,
    baseDeliveryCharge,
    freeDeliveryThreshold,
    deliveryLabel,
  } = useCart();
  const { contactInfo } = useContactInfo();

  // Direct single-product Buy Now state (reads from sessionStorage when ?buyNow=1)
  const [buyNowItem, setBuyNowItem] = useState<CartItem | null>(null);
  const [buyNowCoupon, setBuyNowCoupon] = useState<{ code: string; name?: string } | null>(null);
  const [buyNowCouponDiscount, setBuyNowCouponDiscount] = useState<number>(0);
  const [buyNowCouponLoading, setBuyNowCouponLoading] = useState(false);
  const [buyNowCouponError, setBuyNowCouponError] = useState<string | null>(null);
  const [buyNowCouponSuccess, setBuyNowCouponSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isBuyNow = new URLSearchParams(window.location.search).get("buyNow") === "1";
    if (!isBuyNow) return;
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const raw = sessionStorage.getItem(BUY_NOW_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as CartItem;
          if (parsed?.productId) {
            setBuyNowItem(parsed);
          }
        }
      } catch {
        // ignore storage read errors
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const isBuyNowMode = Boolean(buyNowItem);
  const checkoutItems = useMemo(
    () => (buyNowItem ? [buyNowItem] : items),
    [buyNowItem, items]
  );
  const checkoutCount = useMemo(
    () => checkoutItems.reduce((sum, item) => sum + item.quantity, 0),
    [checkoutItems]
  );
  const checkoutSubtotal = useMemo(
    () => checkoutItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [checkoutItems]
  );
  const checkoutDeliveryCharge = useMemo(() => {
    if (!isBuyNowMode) return deliveryCharge;
    if (checkoutItems.length === 0 || baseDeliveryCharge <= 0) return 0;
    if (freeDeliveryThreshold > 0 && checkoutSubtotal >= freeDeliveryThreshold) {
      return 0;
    }
    return baseDeliveryCharge;
  }, [isBuyNowMode, deliveryCharge, checkoutItems.length, baseDeliveryCharge, freeDeliveryThreshold, checkoutSubtotal]);
  const checkoutIsFreeDelivery = checkoutDeliveryCharge === 0;
  const effectiveCoupon = isBuyNowMode ? buyNowCoupon : appliedCoupon;
  const effectiveDiscountAmount = isBuyNowMode ? buyNowCouponDiscount : discountAmount;
  const effectiveCouponLoading = isBuyNowMode ? buyNowCouponLoading : couponLoading;
  const effectiveCouponError = isBuyNowMode ? buyNowCouponError : couponError;
  const effectiveCouponSuccess = isBuyNowMode ? buyNowCouponSuccess : couponSuccessMessage;
  const checkoutFinalTotal = useMemo(() => {
    if (!isBuyNowMode) return finalTotal;
    if (checkoutItems.length === 0) return 0;
    return Math.max(0, checkoutSubtotal - effectiveDiscountAmount) + checkoutDeliveryCharge;
  }, [isBuyNowMode, finalTotal, checkoutItems.length, checkoutSubtotal, effectiveDiscountAmount, checkoutDeliveryCharge]);

  const exitBuyNowMode = () => {
    setBuyNowItem(null);
    setBuyNowCoupon(null);
    setBuyNowCouponDiscount(0);
    setBuyNowCouponError(null);
    setBuyNowCouponSuccess(null);
    if (typeof window !== "undefined") {
      try {
        sessionStorage.removeItem(BUY_NOW_STORAGE_KEY);
      } catch { }
      window.history.replaceState({}, "", "/cart");
    }
  };

  // Revalidate Buy Now coupon if quantity changes
  const buyNowCouponCode = buyNowCoupon?.code;
  useEffect(() => {
    if (!isBuyNowMode || !buyNowItem || !buyNowCouponCode) return;
    let active = true;
    fetch("/api/coupons/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: buyNowCouponCode,
        items: [
          {
            productId: buyNowItem.productId,
            price: buyNowItem.price,
            quantity: buyNowItem.quantity,
            name: buyNowItem.name,
          },
        ],
      }),
    })
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        if (json.success && json.valid) {
          setBuyNowCouponDiscount(Number(json.discountAmount || 0));
          setBuyNowCouponError(null);
        } else {
          setBuyNowCoupon(null);
          setBuyNowCouponDiscount(0);
          setBuyNowCouponError(json.error || "Coupon is no longer valid.");
        }
      })
      .catch(() => { });
    return () => {
      active = false;
    };
  }, [isBuyNowMode, buyNowItem, buyNowCouponCode]);

  const updateCheckoutQuantity = (id: string, nextQty: number) => {
    if (buyNowItem && buyNowItem.id === id) {
      if (nextQty <= 0) {
        exitBuyNowMode();
        return;
      }
      const updated = { ...buyNowItem, quantity: nextQty };
      setBuyNowItem(updated);
      try {
        sessionStorage.setItem(BUY_NOW_STORAGE_KEY, JSON.stringify(updated));
      } catch { }
      return;
    }
    updateQuantity(id, nextQty);
  };

  const removeCheckoutItem = (id: string) => {
    if (buyNowItem && buyNowItem.id === id) {
      exitBuyNowMode();
      return;
    }
    removeFromCart(id);
  };

  // Coupon input state
  const [couponCodeInput, setCouponCodeInput] = useState("");

  // Customer shipping information for quick order
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [customerCity, setCustomerCity] = useState("");
  const [customerPincode, setCustomerPincode] = useState("");
  const [orderNotes, setOrderNotes] = useState("");

  // Razorpay payment state
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const [confirmedOrder, setConfirmedOrder] = useState<{
    orderId: string;
    orderNumber: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    amount: number;
    currency: string;
    paymentStatus: string;
    paidAt: string | null;
    whatsappSent: boolean;
    emailSent: boolean;
    browserNotified: boolean;
    whatsappReceiptUrl: string;
  } | null>(null);

  // OTP verification state for viewing full order details
  const [otpChannel, setOtpChannel] = useState<"email" | "phone">("email");
  const [otpRequestedTo, setOtpRequestedTo] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState("");
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [verifiedOrderDetails, setVerifiedOrderDetails] = useState<{
    orderNumber: string;
    customerName: string;
    customerEmail: string;
    customerPhone: string;
    shippingAddress: string;
    subtotalAmount: number;
    discountAmount: number;
    deliveryCharge: number;
    totalAmount: number;
    paymentStatus: string;
    items: {
      id: string;
      product_name: string;
      variant_label: string | null;
      quantity: number;
      unit_price: number;
      line_total: number;
    }[];
  } | null>(null);

  const fallbackWhatsapp = "8122228386";
  const whatsappNumber = (contactInfo?.whatsapp_number || fallbackWhatsapp).replace(
    /\D/g,
    ""
  );

  const handleApplyCouponSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponCodeInput.trim()) return;
    if (isBuyNowMode && buyNowItem) {
      setBuyNowCouponLoading(true);
      setBuyNowCouponError(null);
      setBuyNowCouponSuccess(null);
      try {
        const res = await fetch("/api/coupons/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: couponCodeInput.trim(),
            items: [
              {
                productId: buyNowItem.productId,
                price: buyNowItem.price,
                quantity: buyNowItem.quantity,
                name: buyNowItem.name,
              },
            ],
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success || !json.valid) {
          setBuyNowCoupon(null);
          setBuyNowCouponDiscount(0);
          setBuyNowCouponError(json.error || "Failed to apply coupon.");
          return;
        }
        setBuyNowCoupon({ code: json.coupon.code, name: json.coupon.name });
        setBuyNowCouponDiscount(Number(json.discountAmount || 0));
        setBuyNowCouponSuccess(json.message || `Coupon '${json.coupon.code}' applied!`);
        setCouponCodeInput("");
      } catch (err) {
        setBuyNowCouponError(
          err instanceof Error ? err.message : "Error validating coupon."
        );
      } finally {
        setBuyNowCouponLoading(false);
      }
      return;
    }
    const res = await applyCoupon(couponCodeInput);
    if (res.success) {
      setCouponCodeInput("");
    }
  };

  const handleRemoveEffectiveCoupon = () => {
    if (isBuyNowMode) {
      setBuyNowCoupon(null);
      setBuyNowCouponDiscount(0);
      setBuyNowCouponError(null);
      setBuyNowCouponSuccess(null);
      return;
    }
    removeCoupon();
  };

  const handleCheckoutClick = () => {
    // If a coupon is applied, record redemption in the background
    if (effectiveCoupon && checkoutItems.length > 0) {
      fetch("/api/coupons/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          couponCode: effectiveCoupon.code,
          items: checkoutItems.map((i) => ({
            productId: i.productId,
            price: i.price,
            quantity: i.quantity,
          })),
          customerName: customerName.trim() || undefined,
          customerPhone: customerPhone.trim() || undefined,
        }),
      }).catch((e) => console.warn("Coupon redemption log error:", e));
    }
  };

  const loadRazorpayScript = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if (typeof window === "undefined") {
        resolve(false);
        return;
      }
      if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
        resolve(true);
        return;
      }
      const existing = document.querySelector(
        'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
      );
      if (existing) {
        existing.addEventListener("load", () => resolve(true));
        existing.addEventListener("error", () => resolve(false));
        return;
      }
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const handleRazorpayCheckout = async () => {
    setPaymentError(null);
    setPaymentNotice(null);

    if (checkoutItems.length === 0) {
      setPaymentError("Your shopping bag is empty.");
      return;
    }

    if (
      !customerName.trim() ||
      !customerEmail.trim() ||
      !customerPhone.trim() ||
      !customerAddress.trim() ||
      !customerCity.trim() ||
      !customerPincode.trim()
    ) {
      setPaymentError(
        "Please fill in your name, email, phone, address, city, and pincode before paying online."
      );
      return;
    }

    // Request browser notification permission during user click gesture
    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      Notification.requestPermission().catch(() => {});
    }

    setPaymentLoading(true);
    try {
      // 1. Ensure signed HttpOnly checkout session cookie is active
      const sessRes = await fetch("/api/checkout/session", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!sessRes.ok) {
        const sessErr = await sessRes.json().catch(() => ({}));
        throw new Error(sessErr.error || "Unable to initialize secure checkout session.");
      }

      // 2. Create server-validated order & Razorpay order (never send prices/totals)
      const orderRes = await fetch("/api/payments/create-order", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: checkoutItems.map((i) => ({
            productId: i.productId,
            size: i.size || null,
            color: i.color || null,
            quantity: i.quantity,
          })),
          shipping: {
            name: customerName.trim(),
            email: customerEmail.trim(),
            phone: customerPhone.trim(),
            address: customerAddress.trim(),
            city: customerCity.trim(),
            pincode: customerPincode.trim(),
            notes: orderNotes.trim(),
          },
          couponCode: effectiveCoupon?.code || null,
          currency: "INR",
          idempotencyKey,
        }),
      });

      const orderJson = await orderRes.json();
      if (!orderRes.ok || !orderJson.success || !orderJson.order) {
        throw new Error(orderJson.error || "Unable to start Razorpay checkout.");
      }

      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded) {
        throw new Error("Failed to load Razorpay Checkout SDK. Please check your connection.");
      }

      const RazorpayCtor = (window as unknown as {
        Razorpay: new (opts: Record<string, unknown>) => {
          open: () => void;
          on: (event: string, cb: (resp: Record<string, unknown>) => void) => void;
        };
      }).Razorpay;

      const rzpOrder = orderJson.order;
      const keyId =
        rzpOrder.keyId || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
      if (!keyId) {
        throw new Error("Razorpay public key is not configured.");
      }

      const rzp = new RazorpayCtor({
        key: keyId,
        amount: rzpOrder.amountPaise,
        currency: rzpOrder.currency,
        name: "COLOUR SEVEN",
        description: `Order ${rzpOrder.orderNumber}`,
        order_id: rzpOrder.razorpayOrderId,
        prefill: {
          name: customerName.trim(),
          email: customerEmail.trim(),
          contact: customerPhone.trim(),
        },
        notes: {
          order_number: rzpOrder.orderNumber,
        },
        theme: {
          color: "#c9a227",
        },
        modal: {
          ondismiss: async () => {
            setPaymentLoading(false);
            setPaymentNotice(
              "Payment window closed before completion. You can safely retry without duplicate charges."
            );
            await fetch("/api/payments/failure", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: rzpOrder.razorpayOrderId,
                reason: "cancelled",
              }),
            }).catch(() => { });
          },
        },
        handler: async (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) => {
          setPaymentLoading(true);
          setPaymentError(null);
          try {
            const verifyRes = await fetch("/api/payments/verify", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyJson = await verifyRes.json();

            if (!verifyRes.ok) {
              throw new Error(
                verifyJson.error || "Payment verification failed on server."
              );
            }

            if (verifyJson.paid) {
              // Trigger normal browser notification if granted
              let browserNotified = false;
              if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted"
              ) {
                try {
                  new Notification(`Order Confirmed: ${verifyJson.orderNumber}`, {
                    body: `₹${Number(verifyJson.amount).toLocaleString("en-IN")} paid via Razorpay (Payment ID: ${verifyJson.razorpayPaymentId}).`,
                    icon: "/images/colour_seven_logo.png",
                  });
                  browserNotified = true;
                } catch {
                  browserNotified = false;
                }
              }

              // Build pre-filled WhatsApp confirmation message for customer/store
              const itemsText = checkoutItems
                .map(
                  (it, idx) =>
                    `${idx + 1}. ${it.name}${it.size ? ` (${it.size})` : ""}${
                      it.color ? ` [${it.color}]` : ""
                    } x ${it.quantity} - Rs. ${(it.price * it.quantity).toLocaleString("en-IN")}`
                )
                .join("\n");
              const waReceiptMsg = [
                `✅ *PAID ORDER CONFIRMED - COLOUR SEVEN*`,
                `*Order Number:* ${verifyJson.orderNumber}`,
                `*Payment ID:* ${verifyJson.razorpayPaymentId}`,
                `*Amount Paid:* Rs. ${Number(verifyJson.amount).toLocaleString("en-IN")} (${verifyJson.currency})`,
                `*Customer:* ${customerName.trim()} (${customerPhone.trim()})`,
                `*Address:* ${customerAddress.trim()}, ${customerCity.trim()} - ${customerPincode.trim()}`,
                ``,
                `*Items:*`,
                itemsText,
              ].join("\n");
              const whatsappReceiptUrl = `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(
                waReceiptMsg
              )}`;

              setConfirmedOrder({
                orderId: verifyJson.orderId,
                orderNumber: verifyJson.orderNumber,
                razorpayOrderId: verifyJson.razorpayOrderId,
                razorpayPaymentId: verifyJson.razorpayPaymentId,
                amount: verifyJson.amount,
                currency: verifyJson.currency,
                paymentStatus: verifyJson.paymentStatus,
                paidAt: verifyJson.paidAt,
                whatsappSent: Boolean(verifyJson.notifications?.whatsappSent),
                emailSent: Boolean(verifyJson.notifications?.emailSent),
                browserNotified,
                whatsappReceiptUrl,
              });
              if (isBuyNowMode) {
                exitBuyNowMode();
              } else {
                clearCart();
              }
              setIdempotencyKey(
                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                  ? crypto.randomUUID()
                  : `${Date.now()}-${Math.random().toString(36).slice(2)}`
              );
            } else {
              setPaymentNotice(
                verifyJson.message ||
                "Payment is authorized and awaiting capture confirmation."
              );
            }
          } catch (err) {
            setPaymentError(
              err instanceof Error
                ? err.message
                : "Unable to verify payment. Contact support with your payment ID."
            );
          } finally {
            setPaymentLoading(false);
          }
        },
      });

      rzp.on("payment.failed", async (resp: Record<string, unknown>) => {
        const errObj = (resp.error || {}) as Record<string, unknown>;
        const meta = (errObj.metadata || {}) as Record<string, unknown>;
        setPaymentLoading(false);
        setPaymentError(
          String(errObj.description || "Payment failed. Please try again.")
        );
        await fetch("/api/payments/failure", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            razorpay_order_id: String(meta.order_id || rzpOrder.razorpayOrderId),
            razorpay_payment_id: meta.payment_id ? String(meta.payment_id) : null,
            error_code: errObj.code ? String(errObj.code) : null,
            error_description: errObj.description
              ? String(errObj.description)
              : null,
            reason: "failed",
          }),
        }).catch(() => { });
      });

      rzp.open();
    } catch (err) {
      setPaymentError(
        err instanceof Error ? err.message : "Failed to initialize payment."
      );
      setPaymentLoading(false);
    }
  };

  const handleSendOrderOtp = async () => {
    if (!confirmedOrder) return;
    setOtpLoading(true);
    setOtpError(null);
    try {
      const res = await fetch("/api/orders/otp/send", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: confirmedOrder.orderId,
          channel: otpChannel,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to send OTP.");
      setOtpRequestedTo(json.maskedDestination || otpChannel);
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : "Failed to send OTP.");
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOrderOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmedOrder || !otpInput.trim()) return;
    setOtpLoading(true);
    setOtpError(null);
    try {
      const verifyRes = await fetch("/api/orders/otp/verify", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: confirmedOrder.orderId,
          otp: otpInput.trim(),
        }),
      });
      const verifyJson = await verifyRes.json();
      if (!verifyRes.ok) throw new Error(verifyJson.error || "Invalid OTP.");

      const orderRes = await fetch(`/api/orders/${confirmedOrder.orderId}`, {
        credentials: "same-origin",
      });
      const orderJson = await orderRes.json();
      if (!orderRes.ok) throw new Error(orderJson.error || "Failed to load order details.");
      setVerifiedOrderDetails(orderJson.order);
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : "OTP verification failed.");
    } finally {
      setOtpLoading(false);
    }
  };

  const generateWhatsAppCheckoutUrl = () => {
    let message = "🛍️ *NEW ORDER FROM COLOUR SEVEN CART*\n";
    message += "═══════════════════════════════════\n\n";

    checkoutItems.forEach((item, index) => {
      const itemTotal = item.price * item.quantity;
      message += `*${index + 1}. ${item.name}*\n`;
      if (item.brand) message += `   • Brand: ${item.brand}\n`;
      if (item.size) message += `   • Size: ${item.size}\n`;
      if (item.color) message += `   • Color: ${item.color}\n`;
      message += `   • Quantity: ${item.quantity}\n`;
      message += `   • Price: Rs. ${item.price.toLocaleString("en-IN")}\n`;
      message += `   • Subtotal: Rs. ${itemTotal.toLocaleString("en-IN")}\n`;
      if (item.image) {
        let fullImageUrl = item.image;
        if (!fullImageUrl.startsWith("http") && typeof window !== "undefined") {
          fullImageUrl = `${window.location.origin}${fullImageUrl.startsWith("/") ? "" : "/"
            }${fullImageUrl}`;
        }
        message += `   • Image: ${fullImageUrl}\n`;
      }
      message += "\n";
    });

    message += "═══════════════════════════════════\n";
    message += `*Total Items:* ${checkoutCount}\n`;
    message += `*Subtotal:* Rs. ${checkoutSubtotal.toLocaleString("en-IN")}\n`;

    if (effectiveCoupon && effectiveDiscountAmount > 0) {
      message += `*Coupon Discount (${effectiveCoupon.code}):* -Rs. ${effectiveDiscountAmount.toLocaleString("en-IN")}\n`;
    }

    if (checkoutDeliveryCharge > 0) {
      message += `*Delivery (${deliveryLabel}):* Rs. ${checkoutDeliveryCharge.toLocaleString("en-IN")}\n`;
    } else {
      message += `*Delivery (${deliveryLabel}):* FREE\n`;
    }

    message += `*Final Payable Amount:* Rs. ${checkoutFinalTotal.toLocaleString("en-IN")}\n`;
    message += "═══════════════════════════════════\n\n";

    // Append customer delivery details if filled out
    if (customerName || customerAddress || customerPhone) {
      message += "*CUSTOMER DELIVERY DETAILS:*\n";
      if (customerName) message += `• Name: ${customerName}\n`;
      if (customerPhone) message += `• Phone: ${customerPhone}\n`;
      if (customerAddress) message += `• Address: ${customerAddress}\n`;
      if (customerCity || customerPincode) {
        message += `• City / PIN: ${customerCity} - ${customerPincode}\n`;
      }
      if (orderNotes) message += `• Notes: ${orderNotes}\n`;
      message += "\n";
    }

    message += "Please confirm my order and share payment details. Thank you!";

    return `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`;
  };

  return (
    <div className="min-h-screen bg-black pb-24 pt-24 text-white">
      <div className="container mx-auto px-4 md:px-8">
        {/* Breadcrumb Navigation */}
        <div className="mb-8 flex items-center text-xs uppercase tracking-widest text-zinc-500">
          <Link href="/" className="hover:text-white transition-colors">
            Home
          </Link>
          <span className="mx-3">/</span>
          <Link href="/shop" className="hover:text-white transition-colors">
            Shop
          </Link>
          <span className="mx-3">/</span>
          <span className="text-[var(--accent-1)] font-bold">Shopping Bag</span>
        </div>

        <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between border-b border-white/10 pb-6 gap-4">
          <div>
            <h1 className="text-3xl md:text-5xl font-black uppercase tracking-wider text-white">
              {isBuyNowMode ? "Express Checkout" : "Shopping Bag"}
            </h1>
            <p className="mt-2 text-sm text-zinc-400">
              {checkoutCount > 0
                ? isBuyNowMode
                  ? `Instant Buy Now checkout for ${checkoutCount} ${checkoutCount === 1 ? "item" : "items"}`
                  : `You have ${checkoutCount} ${checkoutCount === 1 ? "item" : "items"
                  } in your cart`
                : "Your bag is currently empty"}
            </p>
          </div>

          {isBuyNowMode ? (
            <button
              onClick={exitBuyNowMode}
              className="text-xs uppercase tracking-wider text-[#c9a227] hover:text-white transition-colors self-start sm:self-end"
            >
              View Full Shopping Bag ({totalCount})
            </button>
          ) : (
            items.length > 0 && (
              <button
                onClick={clearCart}
                className="text-xs uppercase tracking-wider text-red-400 hover:text-red-300 transition-colors self-start sm:self-end"
              >
                Clear Entire Bag
              </button>
            )
          )}
        </div>

        {confirmedOrder ? (
          <div className="mx-auto max-w-2xl rounded-3xl border border-emerald-500/30 bg-[#070707] p-8 space-y-6 shadow-2xl">
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <div>
                <p className="text-[11px] font-black uppercase tracking-widest text-emerald-400">
                  Payment Verified & Confirmed
                </p>
                <h2 className="text-2xl font-black uppercase tracking-wider text-white">
                  Order {confirmedOrder.orderNumber}
                </h2>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl border border-white/10 bg-black p-4 text-xs">
              <div>
                <span className="text-zinc-500 block">Amount Paid</span>
                <span className="font-black text-base text-[var(--accent-1)]">
                  ₹{confirmedOrder.amount.toLocaleString("en-IN")} {confirmedOrder.currency}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block">Payment Status</span>
                <span className="font-bold uppercase text-emerald-400">
                  {confirmedOrder.paymentStatus}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block">Razorpay Payment ID</span>
                <span className="font-mono text-white break-all">
                  {confirmedOrder.razorpayPaymentId}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block">Razorpay Order ID</span>
                <span className="font-mono text-white break-all">
                  {confirmedOrder.razorpayOrderId}
                </span>
              </div>
            </div>

            {/* Automatic Order Notification Status + Instant WhatsApp Confirmation */}
            <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/5 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black uppercase tracking-wider text-emerald-400">
                  Order Notifications
                </span>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-zinc-200">
                    {confirmedOrder.browserNotified
                      ? "Browser Alert Sent"
                      : "In-App Confirmation Active"}
                  </span>
                  {confirmedOrder.whatsappSent && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                      WhatsApp Auto-Sent
                    </span>
                  )}
                  {confirmedOrder.emailSent && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                      Email Sent
                    </span>
                  )}
                </div>
              </div>

              <a
                href={confirmedOrder.whatsappReceiptUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-xs font-black uppercase tracking-widest text-black hover:brightness-110 transition-all"
              >
                <MessageCircle className="h-4 w-4" />
                <span>
                  {confirmedOrder.whatsappSent
                    ? "Open WhatsApp Order Copy"
                    : "Get Order Confirmation on WhatsApp"}
                </span>
              </a>
            </div>

            {/* OTP-Protected Full Order Details */}
            {verifiedOrderDetails ? (
              <div className="rounded-2xl border border-white/10 bg-black p-4 space-y-3 text-xs">
                <p className="font-black uppercase tracking-wider text-[#c9a227]">
                  Verified Order Details
                </p>
                <div className="space-y-1 text-zinc-300">
                  <p><span className="text-zinc-500">Customer:</span> {verifiedOrderDetails.customerName}</p>
                  <p><span className="text-zinc-500">Email:</span> {verifiedOrderDetails.customerEmail}</p>
                  <p><span className="text-zinc-500">Phone:</span> {verifiedOrderDetails.customerPhone}</p>
                  <p><span className="text-zinc-500">Shipping:</span> {verifiedOrderDetails.shippingAddress}</p>
                </div>
                <div className="border-t border-white/10 pt-3 space-y-1.5">
                  {verifiedOrderDetails.items.map((item) => (
                    <div key={item.id} className="flex justify-between text-zinc-300">
                      <span>
                        {item.product_name} {item.variant_label ? `(${item.variant_label})` : ""} × {item.quantity}
                      </span>
                      <span className="font-bold text-white">
                        ₹{Number(item.line_total).toLocaleString("en-IN")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-black p-4 space-y-3 text-xs">
                <div className="flex items-center gap-2 text-zinc-300 font-bold">
                  <Lock className="w-3.5 h-3.5 text-[#c9a227]" />
                  <span>Verify OTP to View Full Order & Shipping Details</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOtpChannel("email")}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold uppercase ${otpChannel === "email"
                        ? "border-[#c9a227] bg-[#c9a227]/15 text-[#c9a227]"
                        : "border-white/10 text-zinc-400"
                      }`}
                  >
                    Email OTP
                  </button>
                  <button
                    type="button"
                    onClick={() => setOtpChannel("phone")}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] font-bold uppercase ${otpChannel === "phone"
                        ? "border-[#c9a227] bg-[#c9a227]/15 text-[#c9a227]"
                        : "border-white/10 text-zinc-400"
                      }`}
                  >
                    Phone OTP
                  </button>
                  <button
                    type="button"
                    disabled={otpLoading}
                    onClick={handleSendOrderOtp}
                    className="ml-auto px-4 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-bold uppercase text-[11px]"
                  >
                    {otpLoading ? "Sending..." : otpRequestedTo ? "Resend OTP" : "Send OTP"}
                  </button>
                </div>

                {otpRequestedTo && (
                  <form onSubmit={handleVerifyOrderOtp} className="flex gap-2 pt-1">
                    <input
                      type="text"
                      maxLength={6}
                      value={otpInput}
                      onChange={(e) => setOtpInput(e.target.value)}
                      placeholder={`Enter 6-digit OTP (${otpRequestedTo})`}
                      className="flex-1 bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-xs text-white font-mono"
                    />
                    <button
                      type="submit"
                      disabled={otpLoading || otpInput.trim().length !== 6}
                      className="px-4 py-2 rounded-lg bg-[var(--accent-1)] text-black font-black uppercase text-[11px] disabled:opacity-50"
                    >
                      Verify
                    </button>
                  </form>
                )}

                {otpError && (
                  <p className="text-[11px] text-red-400">{otpError}</p>
                )}
              </div>
            )}

            <Link
              href="/shop"
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent-1)] px-8 py-3.5 text-xs font-black uppercase tracking-widest text-black hover:brightness-110 transition-all"
            >
              <span>Continue Shopping</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        ) : checkoutItems.length === 0 ? (
          <div className="rounded-3xl border border-white/10 bg-[#070707] py-20 text-center">
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-white/5 text-zinc-600">
              <ShoppingBag className="h-10 w-10" />
            </div>
            <h2 className="text-2xl font-black uppercase tracking-wider text-white">
              Your Bag is Empty
            </h2>
            <p className="mx-auto mt-2 max-w-sm text-sm text-zinc-400">
              Explore our luxury streetwear, designer footwear, and precision timepieces.
            </p>
            <Link
              href="/shop"
              className="mt-8 inline-flex items-center gap-2 rounded-xl bg-[var(--accent-1)] px-8 py-3.5 text-xs font-black uppercase tracking-widest text-black hover:brightness-110 transition-all"
            >
              <span>Start Shopping</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Left 7 cols: Items List */}
            <div className="lg:col-span-7 space-y-4">
              {checkoutItems.map((item) => {
                const itemTotal = item.price * item.quantity;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[#070707] p-4 sm:p-5 hover:border-white/20 transition-all"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="relative h-20 w-20 rounded-xl bg-zinc-900 overflow-hidden flex-shrink-0 border border-white/10">
                        {item.image ? (
                          <img
                            src={item.image}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-zinc-600">
                            <ShoppingBag className="h-6 w-6" />
                          </div>
                        )}
                      </div>

                      <div className="min-w-0">
                        {item.brand && (
                          <span className="text-[10px] font-black tracking-widest uppercase text-[#c9a227]">
                            {item.brand}
                          </span>
                        )}
                        <h3 className="text-sm font-bold text-white truncate mt-0.5">
                          {item.name}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400 mt-1">
                          {item.size && <span>Size: {item.size}</span>}
                          {item.size && item.color && <span>•</span>}
                          {item.color && <span>Color: {item.color}</span>}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                          {item.originalPrice && item.originalPrice > item.price && (
                            <span className="text-xs text-zinc-500 line-through">
                              {formatInrPrice(item.originalPrice)}
                            </span>
                          )}
                          <span className="text-sm font-extrabold text-white">
                            {formatInrPrice(item.price)} each
                          </span>
                          {item.originalPrice && item.originalPrice > item.price && (
                            <span className="text-[10px] font-black text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                              {Math.round(((item.originalPrice - item.price) / item.originalPrice) * 100)}% OFF
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Quantity Selector & Item Total */}
                    <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-white/5">
                      <div className="flex items-center rounded-lg border border-white/10 bg-black">
                        <button
                          onClick={() => updateCheckoutQuantity(item.id, item.quantity - 1)}
                          className="p-1.5 text-zinc-400 hover:text-white transition-colors"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-8 text-center text-xs font-bold text-white">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() => updateCheckoutQuantity(item.id, item.quantity + 1)}
                          className="p-1.5 text-zinc-400 hover:text-white transition-colors"
                          aria-label="Increase quantity"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="text-right">
                        <div className="text-sm font-black text-white">
                          ₹{itemTotal.toLocaleString("en-IN")}
                        </div>
                        <button
                          onClick={() => removeCheckoutItem(item.id)}
                          className="text-[11px] text-zinc-500 hover:text-red-400 transition-colors flex items-center gap-1 mt-1 ml-auto"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              <div className="pt-4 flex items-center justify-between">
                <Link
                  href="/shop"
                  className="inline-flex items-center gap-2 text-xs font-bold text-zinc-400 hover:text-[var(--accent-1)] uppercase tracking-wider transition-colors"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Continue Shopping
                </Link>
              </div>
            </div>

            {/* Right 5 cols: Order Summary, Coupon & Checkout Form */}
            <div className="lg:col-span-5 space-y-6">
              {/* Order Summary Card */}
              <div className="rounded-3xl border border-white/10 bg-[#070707] p-6 space-y-6 shadow-2xl">
                <h2 className="text-lg font-black uppercase tracking-wider text-white">
                  Order Summary
                </h2>

                {/* COUPON SECTION */}
                <div className="rounded-2xl border border-white/10 bg-black p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                      <TicketPercent className="w-4 h-4 text-[var(--accent-1)]" />
                      <span>Have a Discount Coupon?</span>
                    </span>
                  </div>

                  {effectiveCoupon ? (
                    <div className="flex items-center justify-between p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                          <Tag className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-black text-xs text-white uppercase tracking-wider">
                              {effectiveCoupon.code}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/20 text-emerald-300">
                              Applied
                            </span>
                          </div>
                          <p className="text-[11px] text-emerald-400 mt-0.5">
                            Saving ₹{effectiveDiscountAmount.toLocaleString("en-IN")} on your order
                          </p>
                        </div>
                      </div>

                      <button
                        onClick={handleRemoveEffectiveCoupon}
                        title="Remove coupon"
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-white/5 transition-colors shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleApplyCouponSubmit} className="space-y-2">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={couponCodeInput}
                          onChange={(e) => setCouponCodeInput(e.target.value)}
                          placeholder="Enter coupon code (e.g. SAVE1000)"
                          className="flex-1 bg-zinc-900 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white uppercase font-mono placeholder:text-zinc-600 focus:outline-none focus:border-[var(--accent-1)] transition-colors"
                        />
                        <button
                          type="submit"
                          disabled={effectiveCouponLoading || !couponCodeInput.trim()}
                          className="px-5 py-2.5 rounded-xl bg-[var(--accent-1)] text-black font-black text-xs uppercase tracking-wider hover:brightness-110 disabled:opacity-50 transition-all flex items-center gap-1.5 shrink-0"
                        >
                          {effectiveCouponLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                          <span>Apply</span>
                        </button>
                      </div>

                      {effectiveCouponError && (
                        <div className="text-[11px] text-red-400 flex items-center gap-1.5 pt-1">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{effectiveCouponError}</span>
                        </div>
                      )}
                      {effectiveCouponSuccess && (
                        <div className="text-[11px] text-emerald-400 flex items-center gap-1.5 pt-1">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>{effectiveCouponSuccess}</span>
                        </div>
                      )}
                    </form>
                  )}
                </div>

                {/* Price Breakdown */}
                <div className="space-y-3 text-xs border-b border-white/10 pb-4">
                  <div className="flex justify-between text-zinc-400">
                    <span>Original Price ({checkoutCount} items)</span>
                    <span className="font-bold text-white">
                      ₹{checkoutSubtotal.toLocaleString("en-IN")}
                    </span>
                  </div>

                  {effectiveCoupon && effectiveDiscountAmount > 0 && (
                    <div className="flex justify-between text-emerald-400 font-bold">
                      <span className="flex items-center gap-1">
                        <Tag className="w-3.5 h-3.5" />
                        <span>Coupon Discount ({effectiveCoupon.code})</span>
                      </span>
                      <span>−₹{effectiveDiscountAmount.toLocaleString("en-IN")}</span>
                    </div>
                  )}

                  <div className="flex justify-between text-zinc-400">
                    <span>{deliveryLabel}</span>
                    {checkoutIsFreeDelivery ? (
                      <span className="flex items-center gap-1.5 font-bold text-[#c9a227]">
                        {baseDeliveryCharge > 0 && freeDeliveryThreshold > 0 && checkoutSubtotal >= freeDeliveryThreshold && (
                          <span className="text-zinc-500 line-through text-[11px] font-normal">
                            ₹{baseDeliveryCharge.toLocaleString("en-IN")}
                          </span>
                        )}
                        <span>FREE</span>
                      </span>
                    ) : (
                      <span className="font-bold text-white">
                        ₹{checkoutDeliveryCharge.toLocaleString("en-IN")}
                      </span>
                    )}
                  </div>

                  {freeDeliveryThreshold > 0 && checkoutSubtotal < freeDeliveryThreshold && baseDeliveryCharge > 0 && (
                    <div className="text-[11px] text-zinc-400 bg-white/5 border border-white/5 px-2.5 py-1.5 rounded-lg flex items-center justify-between">
                      <span>Add ₹{(freeDeliveryThreshold - checkoutSubtotal).toLocaleString("en-IN")} more for FREE Delivery</span>
                      <span className="text-[#c9a227] font-bold text-[10px] uppercase tracking-wider">Offer</span>
                    </div>
                  )}
                  <div className="flex justify-between text-zinc-400">
                    <span>Estimated Tax</span>
                    <span className="font-bold text-zinc-400">Included</span>
                  </div>
                </div>

                <div className="flex justify-between text-lg font-black text-white">
                  <span>Final Payable Amount</span>
                  <div className="text-right">
                    {effectiveCoupon && effectiveDiscountAmount > 0 && (
                      <span className="block text-xs line-through text-zinc-500 font-normal">
                        ₹{checkoutSubtotal.toLocaleString("en-IN")}
                      </span>
                    )}
                    <span className="text-xl text-[var(--accent-1)]">
                      ₹{checkoutFinalTotal.toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>

                {/* Shipping Details Input */}
                <div className="space-y-3 pt-2">
                  <p className="text-[11px] font-black uppercase tracking-wider text-[#c9a227]">
                    Shipping Details (Required for Online Payment)
                  </p>
                  <div className="space-y-2">
                    <input
                      type="text"
                      placeholder="Your Full Name"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                    />
                    <input
                      type="email"
                      placeholder="Email Address (for receipt & OTP verification)"
                      value={customerEmail}
                      onChange={(e) => setCustomerEmail(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Phone Number (e.g. 9876543210)"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Delivery Address (Street / Flat)"
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        placeholder="City"
                        value={customerCity}
                        onChange={(e) => setCustomerCity(e.target.value)}
                        className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                      />
                      <input
                        type="text"
                        placeholder="Pincode"
                        value={customerPincode}
                        onChange={(e) => setCustomerPincode(e.target.value)}
                        className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none"
                      />
                    </div>
                    <textarea
                      rows={2}
                      placeholder="Special instructions or notes (optional)"
                      value={orderNotes}
                      onChange={(e) => setOrderNotes(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs text-white placeholder:text-zinc-600 focus:border-[#c9a227] focus:outline-none resize-none"
                    />
                  </div>
                </div>

                {paymentError && (
                  <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400 flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{paymentError}</span>
                  </div>
                )}

                {paymentNotice && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300 flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{paymentNotice}</span>
                  </div>
                )}

                {/* Primary: Pay Online via Razorpay */}
                <button
                  type="button"
                  disabled={paymentLoading}
                  onClick={handleRazorpayCheckout}
                  className="flex w-full items-center justify-center gap-3 rounded-xl bg-[var(--accent-1)] py-4 text-sm font-black uppercase tracking-widest text-black shadow-[0_0_25px_rgba(207,242,39,0.25)] transition-all hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
                >
                  {paymentLoading ? (
                    <RefreshCw className="h-5 w-5 animate-spin" />
                  ) : (
                    <CreditCard className="h-5 w-5" />
                  )}
                  <span>
                    {paymentLoading ? "Processing Secure Payment..." : "Pay Online (Razorpay)"}
                  </span>
                </button>

                {/* Secondary: WhatsApp Order Button */}
                <a
                  href={generateWhatsAppCheckoutUrl()}
                  onClick={handleCheckoutClick}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#25D366]/40 bg-[#25D366]/10 py-3.5 text-xs font-bold uppercase tracking-widest text-[#25D366] transition-all hover:bg-[#25D366]/20 active:scale-[0.99]"
                >
                  <MessageCircle className="h-4 w-4" />
                  <span>Place Order via WhatsApp</span>
                </a>

                <div className="space-y-2 pt-2 text-[11px] text-zinc-500">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-1)]" />
                    <span>Instant server-verified order confirmation</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Truck className="h-3.5 w-3.5 text-[var(--accent-1)]" />
                    <span>Fast tracked dispatch all across India</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-1)]" />
                    <span>Secure Razorpay Checkout (UPI, Cards, NetBanking & Wallets)</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CreditCard,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertCircle,
  Clock,
  XCircle,
  X,
  Package,
  MapPin,
  User,
  Receipt,
  Eye,
  MessageCircle,
} from "lucide-react";
import { formatInrPrice } from "@/lib/pricing";

interface AdminOrderItem {
  product_id: string;
  product_name: string | null;
  variant_label: string | null;
  quantity: number;
  unit_price: number | null;
  line_total: number | null;
}

interface AdminOrderRow {
  id: string;
  order_number: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  shipping_address: string | null;
  subtotal_amount?: number | null;
  discount_amount?: number | null;
  delivery_charge?: number | null;
  coupon_code?: string | null;
  total_amount: number;
  currency: string;
  status: string;
  payment_status: string;
  payment_method: string | null;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  refund_status: string;
  refund_id: string | null;
  refund_amount: number;
  paid_at: string | null;
  refunded_at: string | null;
  created_at: string;
  items: AdminOrderItem[];
}

interface OrderSummary {
  total: number;
  pending: number;
  authorized: number;
  captured: number;
  failed: number;
  refunded: number;
  capturedRevenue: number;
}

const STATUS_BADGE: Record<string, string> = {
  pending: "bg-zinc-500/15 text-zinc-300 border-zinc-500/30",
  authorized: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  captured: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
  failed: "bg-red-500/15 text-red-400 border-red-500/30",
  refunded: "bg-sky-500/15 text-sky-300 border-sky-500/30",
};

function normalizeWhatsappNumber(rawPhone: string | null | undefined): string | null {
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

function buildCustomerWhatsappUrl(order: AdminOrderRow): string | null {
  const digits = normalizeWhatsappNumber(order.customer_phone);
  if (!digits) return null;
  const orderRef = order.order_number || order.id;
  const itemsText = order.items
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.product_name || item.product_id}${
          item.variant_label ? ` (${item.variant_label})` : ""
        } x ${item.quantity}`
    )
    .join("\n");
  const message = [
    `Hello ${order.customer_name || "Customer"},`,
    ``,
    `Thank you for your order with *COLOUR SEVEN*!`,
    `Order ID: *${orderRef}*`,
    `Amount Paid: ${formatInrPrice(order.total_amount)}`,
    itemsText ? `\nItems:\n${itemsText}` : "",
    ``,
    `We will share your dispatch & tracking details shortly.`,
  ]
    .filter(Boolean)
    .join("\n");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export default function AdminOrdersPage() {
  const [orders, setOrders] = useState<AdminOrderRow[]>([]);
  const [summary, setSummary] = useState<OrderSummary>({
    total: 0,
    pending: 0,
    authorized: 0,
    captured: 0,
    failed: 0,
    refunded: 0,
    capturedRevenue: 0,
  });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [selectedOrder, setSelectedOrder] = useState<AdminOrderRow | null>(null);

  const fetchOrdersData = useCallback(async () => {
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (search.trim()) params.set("search", search.trim());

    const res = await fetch(`/api/admin/orders?${params.toString()}`, {
      credentials: "same-origin",
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Failed to load orders");
    return json;
  }, [statusFilter, search]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await fetchOrdersData();
      setOrders(json.orders || []);
      if (json.summary) setSummary(json.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch orders.");
    } finally {
      setLoading(false);
    }
  }, [fetchOrdersData]);

  useEffect(() => {
    let cancelled = false;
    fetchOrdersData()
      .then((json) => {
        if (cancelled) return;
        setOrders(json.orders || []);
        if (json.summary) setSummary(json.summary);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to fetch orders.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchOrdersData]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && selectedOrder) {
        setSelectedOrder(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedOrder]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-black uppercase tracking-tight font-serif">
            Orders & Payments
          </h1>
          <p className="text-xs text-zinc-500 mt-1">
            Verified Razorpay transactions, payment statuses, and order details
          </p>
        </div>

        <button
          onClick={loadOrders}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-white/10 bg-[#070707] text-xs font-bold uppercase tracking-wider text-zinc-300 hover:text-white hover:border-white/20"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Captured Revenue
          </span>
          <p className="text-xl font-black text-[var(--accent-1)] mt-1">
            {formatInrPrice(summary.capturedRevenue, false)}
          </p>
        </div>
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Captured
          </span>
          <p className="text-xl font-black text-emerald-400 mt-1">{summary.captured}</p>
        </div>
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Pending
          </span>
          <p className="text-xl font-black text-zinc-300 mt-1">{summary.pending}</p>
        </div>
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Authorized
          </span>
          <p className="text-xl font-black text-amber-300 mt-1">{summary.authorized}</p>
        </div>
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Failed
          </span>
          <p className="text-xl font-black text-red-400 mt-1">{summary.failed}</p>
        </div>
        <div className="bg-[#070707] border border-white/10 rounded-2xl p-4">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
            Refunded
          </span>
          <p className="text-xl font-black text-sky-300 mt-1">{summary.refunded}</p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-400 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order ID, customer, phone, or Razorpay payment ID..."
            className="w-full bg-[#070707] border border-white/10 rounded-xl pl-10 pr-4 py-2.5 text-xs text-white placeholder:text-zinc-600 focus:border-[var(--accent-1)] focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {["all", "pending", "authorized", "captured", "failed", "refunded"].map(
            (st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-2 rounded-xl text-[11px] font-bold uppercase tracking-wider border transition-colors ${
                  statusFilter === st
                    ? "bg-[var(--accent-1)] text-black border-[var(--accent-1)]"
                    : "bg-[#070707] text-zinc-400 border-white/10 hover:text-white"
                }`}
              >
                {st}
              </button>
            )
          )}
        </div>
      </div>

      {/* Orders Table */}
      <div className="bg-[#070707] border border-white/10 rounded-2xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex justify-center">
            <RefreshCw className="w-6 h-6 animate-spin text-[var(--accent-1)]" />
          </div>
        ) : orders.length === 0 ? (
          <div className="py-16 text-center text-zinc-500 text-xs space-y-2">
            <CreditCard className="w-8 h-8 mx-auto text-zinc-700" />
            <p>No Razorpay orders recorded yet.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 bg-black text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-3.5">Order ID</th>
                  <th className="px-4 py-3.5">Customer</th>
                  <th className="px-4 py-3.5">Amount</th>
                  <th className="px-4 py-3.5">Method</th>
                  <th className="px-4 py-3.5">Razorpay Payment ID</th>
                  <th className="px-4 py-3.5">Payment Status</th>
                  <th className="px-4 py-3.5">Refund Status</th>
                  <th className="px-4 py-3.5">Date</th>
                  <th className="px-4 py-3.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {orders.map((order) => {
                  const statusKey = (order.payment_status || "pending").toLowerCase();
                  const badgeClass =
                    STATUS_BADGE[statusKey] || STATUS_BADGE.pending;

                  return (
                    <tr
                      key={order.id}
                      onClick={() => setSelectedOrder(order)}
                      className="cursor-pointer hover:bg-white/[0.04] transition-colors"
                      title="Click to view full order details"
                    >
                      <td className="px-4 py-3.5">
                        <span className="font-mono font-bold text-white block">
                          {order.order_number || order.id.slice(0, 8)}
                        </span>
                        <span className="text-[10px] text-zinc-500">
                          {order.items.length} item{order.items.length === 1 ? "" : "s"}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="font-bold text-white block">
                          {order.customer_name || "Guest"}
                        </span>
                        <span className="text-[10px] text-zinc-400 block">
                          {order.customer_email || "—"}
                        </span>
                        <span className="text-[10px] text-zinc-500">
                          {order.customer_phone || "—"}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-black text-white">
                        {formatInrPrice(order.total_amount)}
                      </td>
                      <td className="px-4 py-3.5 uppercase text-zinc-300">
                        {order.payment_method || "—"}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[11px] text-zinc-300">
                        {order.razorpay_payment_id || "—"}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10px] font-black uppercase tracking-wider ${badgeClass}`}
                        >
                          {statusKey === "captured" && <CheckCircle2 className="w-3 h-3" />}
                          {statusKey === "failed" && <XCircle className="w-3 h-3" />}
                          {(statusKey === "pending" || statusKey === "authorized") && (
                            <Clock className="w-3 h-3" />
                          )}
                          {statusKey}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="text-[11px] uppercase text-zinc-300 block">
                          {order.refund_status || "none"}
                        </span>
                        {Number(order.refund_amount || 0) > 0 && (
                          <span className="text-[10px] text-sky-300">
                            {formatInrPrice(order.refund_amount)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-zinc-400 whitespace-nowrap">
                        {new Date(order.paid_at || order.created_at).toLocaleString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedOrder(order);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5 text-zinc-300 text-[11px] font-bold uppercase hover:text-white hover:border-white/25"
                        >
                          <Eye className="w-3 h-3" />
                          View
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Order Details Modal */}
      {selectedOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setSelectedOrder(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/15 bg-[#070707] p-6 space-y-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
              <div>
                <p className="text-[10px] uppercase tracking-widest text-[var(--accent-1)] font-black">
                  Order Details
                </p>
                <h2 className="text-xl font-black font-mono text-white mt-0.5">
                  {selectedOrder.order_number || selectedOrder.id}
                </h2>
                <p className="text-[11px] text-zinc-500 mt-1">
                  Placed{" "}
                  {new Date(selectedOrder.created_at).toLocaleString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  {selectedOrder.paid_at && (
                    <>
                      {" • Paid "}
                      {new Date(selectedOrder.paid_at).toLocaleString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10px] font-black uppercase tracking-wider ${
                    STATUS_BADGE[(selectedOrder.payment_status || "pending").toLowerCase()] ||
                    STATUS_BADGE.pending
                  }`}
                >
                  {(selectedOrder.payment_status || "pending").toLowerCase()}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="p-1.5 rounded-lg border border-white/10 text-zinc-400 hover:text-white hover:border-white/25"
                  aria-label="Close order details"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Customer & Shipping Info */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-2">
                  <User className="w-3.5 h-3.5 text-[var(--accent-1)]" />
                  <span>Customer</span>
                </div>
                <p className="text-sm font-bold text-white">
                  {selectedOrder.customer_name || "Guest"}
                </p>
                <p className="text-xs text-zinc-400">
                  {selectedOrder.customer_email || "—"}
                </p>
                <p className="text-xs text-zinc-400 font-mono">
                  {selectedOrder.customer_phone || "—"}
                </p>
                {(() => {
                  const waUrl = buildCustomerWhatsappUrl(selectedOrder);
                  if (!waUrl) return null;
                  return (
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 text-[11px] font-bold uppercase tracking-wider hover:bg-emerald-500/25 transition-colors"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp Customer
                    </a>
                  );
                })()}
              </div>

              <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-2">
                  <MapPin className="w-3.5 h-3.5 text-[var(--accent-1)]" />
                  <span>Shipping Address</span>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed whitespace-pre-line">
                  {selectedOrder.shipping_address || "No shipping address provided"}
                </p>
              </div>
            </div>

            {/* Ordered Items */}
            <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-3">
              <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
                <Package className="w-3.5 h-3.5 text-[var(--accent-1)]" />
                <span>Ordered Items ({selectedOrder.items.length})</span>
              </div>
              {selectedOrder.items.length === 0 ? (
                <p className="text-xs text-zinc-500">No line items recorded.</p>
              ) : (
                <div className="divide-y divide-white/5">
                  {selectedOrder.items.map((item, idx) => (
                    <div
                      key={`${item.product_id}-${idx}`}
                      className="py-2.5 flex items-center justify-between gap-4 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-white truncate">
                          {item.product_name || item.product_id}
                        </p>
                        <p className="text-[11px] text-zinc-400">
                          {item.variant_label ? `${item.variant_label} • ` : ""}
                          Qty: {item.quantity}
                          {item.unit_price != null
                            ? ` × ${formatInrPrice(item.unit_price)}`
                            : ""}
                        </p>
                      </div>
                      <span className="font-black text-white shrink-0">
                        {formatInrPrice(
                          item.line_total ??
                            Number(item.unit_price || 0) * item.quantity
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Payment Breakdown & Razorpay Metadata */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-2 text-xs">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-2">
                  <CreditCard className="w-3.5 h-3.5 text-[var(--accent-1)]" />
                  <span>Razorpay Transaction</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-500">Method</span>
                  <span className="uppercase text-zinc-200 font-bold">
                    {selectedOrder.payment_method || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-500">Razorpay Order ID</span>
                  <span className="font-mono text-zinc-200 text-[11px]">
                    {selectedOrder.razorpay_order_id || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-500">Payment ID</span>
                  <span className="font-mono text-zinc-200 text-[11px]">
                    {selectedOrder.razorpay_payment_id || "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-zinc-500">Refund Status</span>
                  <span className="uppercase text-zinc-200">
                    {selectedOrder.refund_status || "none"}
                    {selectedOrder.refund_id ? ` (${selectedOrder.refund_id})` : ""}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-2 text-xs">
                <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-500 font-bold mb-2">
                  <Receipt className="w-3.5 h-3.5 text-[var(--accent-1)]" />
                  <span>Amount Summary</span>
                </div>
                {selectedOrder.subtotal_amount != null && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-500">Subtotal</span>
                    <span className="text-zinc-200">
                      {formatInrPrice(selectedOrder.subtotal_amount)}
                    </span>
                  </div>
                )}
                {Number(selectedOrder.discount_amount || 0) > 0 && (
                  <div className="flex justify-between gap-2 text-emerald-400">
                    <span>
                      Discount
                      {selectedOrder.coupon_code
                        ? ` (${selectedOrder.coupon_code})`
                        : ""}
                    </span>
                    <span>-{formatInrPrice(selectedOrder.discount_amount || 0)}</span>
                  </div>
                )}
                {selectedOrder.delivery_charge != null && (
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-500">Delivery</span>
                    <span className="text-zinc-200">
                      {Number(selectedOrder.delivery_charge) > 0
                        ? formatInrPrice(selectedOrder.delivery_charge)
                        : "FREE"}
                    </span>
                  </div>
                )}
                <div className="border-t border-white/10 pt-2 flex justify-between gap-2 text-sm font-black text-white">
                  <span>Total ({selectedOrder.currency || "INR"})</span>
                  <span className="text-[var(--accent-1)]">
                    {formatInrPrice(selectedOrder.total_amount)}
                  </span>
                </div>
                {Number(selectedOrder.refund_amount || 0) > 0 && (
                  <div className="flex justify-between gap-2 text-sky-300 font-bold">
                    <span>Refunded</span>
                    <span>{formatInrPrice(selectedOrder.refund_amount)}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              {(() => {
                const waUrl = buildCustomerWhatsappUrl(selectedOrder);
                if (!waUrl) return null;
                return (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 text-xs font-black uppercase tracking-wider hover:bg-emerald-500/25 transition-colors"
                  >
                    <MessageCircle className="w-3.5 h-3.5" />
                    Message on WhatsApp
                  </a>
                );
              })()}
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="px-5 py-2 rounded-xl bg-[var(--accent-1)] text-black text-xs font-black uppercase tracking-wider"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

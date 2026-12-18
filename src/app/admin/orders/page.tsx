"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CreditCard,
  RefreshCw,
  Search,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Clock,
  XCircle,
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
  const [notice, setNotice] = useState<string | null>(null);

  const [refundTarget, setRefundTarget] = useState<AdminOrderRow | null>(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundLoading, setRefundLoading] = useState(false);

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

  const handleRefundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    setRefundLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/orders/${refundTarget.id}/refund`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: refundAmount.trim() ? Number(refundAmount.trim()) : null,
          reason: refundReason.trim() || "Admin initiated refund",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Refund failed.");

      setNotice(
        `Refund processed (${json.refundId}) — ₹${Number(json.refundAmount).toLocaleString("en-IN")}`
      );
      setRefundTarget(null);
      setRefundAmount("");
      setRefundReason("");
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refund request failed.");
    } finally {
      setRefundLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-black uppercase tracking-tight font-serif">
            Orders & Payments
          </h1>
          <p className="text-xs text-zinc-500 mt-1">
            Verified Razorpay transactions, payment statuses, and admin refunds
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

      {notice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-400 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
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
                  const canRefund =
                    statusKey === "captured" && Boolean(order.razorpay_payment_id);

                  return (
                    <tr key={order.id} className="hover:bg-white/[0.02]">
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
                        {canRefund ? (
                          <button
                            onClick={() => {
                              setRefundTarget(order);
                              const remaining =
                                Number(order.total_amount) -
                                Number(order.refund_amount || 0);
                              setRefundAmount(String(remaining > 0 ? remaining : ""));
                              setRefundReason("");
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-300 text-[11px] font-bold uppercase hover:bg-sky-500/20"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Refund
                          </button>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Refund Modal */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <form
            onSubmit={handleRefundSubmit}
            className="w-full max-w-md rounded-2xl border border-white/10 bg-[#070707] p-6 space-y-4 shadow-2xl"
          >
            <h2 className="text-lg font-black uppercase tracking-wider text-white">
              Initiate Refund
            </h2>
            <p className="text-xs text-zinc-400">
              Order{" "}
              <span className="font-mono text-white">
                {refundTarget.order_number || refundTarget.id}
              </span>{" "}
              • Payment ID{" "}
              <span className="font-mono text-white">
                {refundTarget.razorpay_payment_id}
              </span>
            </p>

            <div className="space-y-1.5">
              <label className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
                Refund Amount (INR)
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                required
                className="w-full rounded-xl border border-white/10 bg-black px-3.5 py-2.5 text-xs text-white"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
                Reason
              </label>
              <input
                type="text"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Customer requested refund"
                className="w-full rounded-xl border border-white/10 bg-black px-3.5 py-2.5 text-xs text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="px-4 py-2 rounded-xl border border-white/10 text-xs text-zinc-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={refundLoading}
                className="px-5 py-2 rounded-xl bg-sky-400 text-black text-xs font-black uppercase tracking-wider disabled:opacity-50"
              >
                {refundLoading ? "Processing..." : "Confirm Refund"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

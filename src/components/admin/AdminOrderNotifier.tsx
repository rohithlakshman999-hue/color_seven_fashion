"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell, BellRing, CheckCircle2, ArrowRight, X } from "lucide-react";
import { formatInrPrice } from "@/lib/pricing";

interface AdminOrderSummaryRow {
  id: string;
  order_number: string | null;
  customer_name: string | null;
  customer_email: string | null;
  total_amount: number;
  payment_method: string | null;
  paid_at: string | null;
  created_at: string;
}

const SEEN_ORDERS_KEY = "cs_admin_seen_captured_orders_v1";

function playAlertChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
  } catch {
    // Ignore autoplay blocks
  }
}

export default function AdminOrderNotifier() {
  const [recentOrders, setRecentOrders] = useState<AdminOrderSummaryRow[]>([]);
  const [newOrderIds, setNewOrderIds] = useState<string[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [toastOrder, setToastOrder] = useState<AdminOrderSummaryRow | null>(null);
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported"
  );
  const initializedRef = useRef(false);

  useEffect(() => {
    let active = true;

    const readSeenSet = (): Set<string> => {
      try {
        const raw = localStorage.getItem(SEEN_ORDERS_KEY);
        if (!raw) return new Set();
        const parsed = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed : []);
      } catch {
        return new Set();
      }
    };

    const writeSeenSet = (ids: string[]) => {
      try {
        localStorage.setItem(SEEN_ORDERS_KEY, JSON.stringify(ids.slice(0, 100)));
      } catch {
        // Ignore storage errors
      }
    };

    const pollCapturedOrders = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      try {
        const res = await fetch("/api/admin/orders?status=captured", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = await res.json();
        const list: AdminOrderSummaryRow[] = (json.orders || []).slice(0, 15);
        if (!active) return;

        setRecentOrders(list);

        const seen = readSeenSet();
        if (!initializedRef.current && seen.size === 0) {
          // Baseline on very first admin open
          writeSeenSet(list.map((o) => o.id));
          initializedRef.current = true;
          return;
        }
        initializedRef.current = true;

        const unseen = list.filter((o) => !seen.has(o.id));
        if (unseen.length > 0) {
          setNewOrderIds((prev) => {
            const merged = Array.from(new Set([...unseen.map((u) => u.id), ...prev]));
            return merged;
          });

          const newest = unseen[0];
          setToastOrder(newest);
          playAlertChime();

          if (
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted"
          ) {
            new Notification("New Order Received — Colour Seven", {
              body: `${newest.customer_name || "Customer"} paid ${formatInrPrice(
                newest.total_amount
              )} (${newest.order_number || newest.id})`,
              icon: "/images/colour_seven_logo.png",
              tag: `admin-order-${newest.id}`,
            });
          }

          writeSeenSet([...unseen.map((u) => u.id), ...Array.from(seen)]);
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    void pollCapturedOrders();
    const interval = setInterval(() => {
      void pollCapturedOrders();
    }, 15_000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const requestDesktopAlerts = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
    } catch {
      // Ignore
    }
  };

  const markAllRead = () => {
    setNewOrderIds([]);
    try {
      localStorage.setItem(
        SEEN_ORDERS_KEY,
        JSON.stringify(recentOrders.map((o) => o.id).slice(0, 100))
      );
    } catch {
      // Ignore
    }
  };

  return (
    <>
      <div className="relative flex items-center gap-2">
        {notifPermission === "default" && (
          <button
            type="button"
            onClick={requestDesktopAlerts}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--accent-1)]/30 bg-[var(--accent-1)]/10 text-[var(--accent-1)] text-[10px] font-black uppercase tracking-wider hover:bg-[var(--accent-1)]/20 transition-colors"
          >
            <BellRing className="w-3 h-3" />
            Enable Order Alerts
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setDropdownOpen((prev) => !prev);
            if (!dropdownOpen && newOrderIds.length > 0) {
              markAllRead();
            }
          }}
          className="relative p-2 rounded-xl border border-white/10 bg-black text-zinc-300 hover:text-white hover:border-white/25 transition-colors"
          aria-label="Admin order notifications"
          title="Customer Order Notifications"
        >
          <Bell className="w-4 h-4" />
          {newOrderIds.length > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--accent-1)] text-black text-[9px] font-black flex items-center justify-center">
              {newOrderIds.length}
            </span>
          )}
        </button>

        {dropdownOpen && (
          <div className="absolute right-0 top-full mt-2 w-80 rounded-2xl border border-white/15 bg-[#070707] shadow-2xl z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <span className="text-[11px] font-black uppercase tracking-wider text-white">
                Recent Paid Orders
              </span>
              <Link
                href="/admin/orders"
                onClick={() => setDropdownOpen(false)}
                className="text-[10px] font-bold uppercase text-[var(--accent-1)] hover:underline"
              >
                View All
              </Link>
            </div>

            {notifPermission === "default" && (
              <div className="px-4 py-2.5 bg-[var(--accent-1)]/10 border-b border-white/5 flex items-center justify-between gap-2">
                <span className="text-[10px] text-zinc-300">
                  Enable desktop popup alerts
                </span>
                <button
                  type="button"
                  onClick={requestDesktopAlerts}
                  className="text-[10px] font-black uppercase text-[var(--accent-1)] hover:underline"
                >
                  Allow
                </button>
              </div>
            )}

            <div className="max-h-72 overflow-y-auto divide-y divide-white/5">
              {recentOrders.length === 0 ? (
                <p className="p-4 text-xs text-zinc-500 text-center">
                  No captured orders yet.
                </p>
              ) : (
                recentOrders.slice(0, 6).map((order) => (
                  <Link
                    key={order.id}
                    href="/admin/orders"
                    onClick={() => setDropdownOpen(false)}
                    className="block px-4 py-3 hover:bg-white/[0.04] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white truncate">
                        {order.customer_name || "Customer"} ordered
                      </span>
                      <span className="text-xs font-black text-[var(--accent-1)] shrink-0">
                        {formatInrPrice(order.total_amount)}
                      </span>
                    </div>
                    <p className="text-[10px] text-zinc-400 mt-0.5 font-mono">
                      {order.order_number || order.id} •{" "}
                      {new Date(order.paid_at || order.created_at).toLocaleString(
                        "en-IN",
                        {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        }
                      )}
                    </p>
                  </Link>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Live Floating Toast when a new customer order arrives */}
      {toastOrder && (
        <div className="fixed bottom-5 right-5 z-50 w-80 rounded-2xl border border-[var(--accent-1)]/40 bg-[#070707]/95 backdrop-blur-xl p-4 shadow-2xl space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-[var(--accent-1)] text-xs font-black uppercase tracking-wider">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>New Customer Order!</span>
            </div>
            <button
              type="button"
              onClick={() => setToastOrder(null)}
              className="text-zinc-500 hover:text-white"
              aria-label="Dismiss order alert"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-xs text-white font-semibold">
            {toastOrder.customer_name || "Customer"} placed an order for{" "}
            <span className="text-[var(--accent-1)] font-black">
              {formatInrPrice(toastOrder.total_amount)}
            </span>
          </p>
          <div className="flex items-center justify-between text-[10px] text-zinc-400 pt-1">
            <span className="font-mono">
              {toastOrder.order_number || toastOrder.id}
            </span>
            <Link
              href="/admin/orders"
              onClick={() => setToastOrder(null)}
              className="inline-flex items-center gap-1 font-black uppercase text-[var(--accent-1)] hover:underline"
            >
              View Order <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </div>
      )}
    </>
  );
}

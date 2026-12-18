import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/adminAuth";
import { supabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

async function checkAdminAuth(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
    return await verifyAdminSessionToken(token);
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const isAuthed = await checkAdminAuth();
  if (!isAuthed) {
    return NextResponse.json(
      { error: "Unauthorized. Admin session required." },
      { status: 401 }
    );
  }

  if (!isSupabaseAdminConfigured || !supabaseAdmin) {
    return NextResponse.json(
      { error: "Supabase admin configuration missing." },
      { status: 503 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get("status") || "all";
    const search = (searchParams.get("search") || "").trim().toLowerCase();

    let query = supabaseAdmin
      .from("orders")
      .select(
        "id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal_amount, discount_amount, delivery_charge, total_amount, coupon_code, currency, status, payment_status, payment_method, razorpay_order_id, razorpay_payment_id, refund_status, refund_id, refund_amount, paid_at, refunded_at, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(200);

    if (statusFilter !== "all") {
      query = query.eq("payment_status", statusFilter);
    }

    const { data: orders, error } = await query;
    if (error) {
      throw new Error(error.message);
    }

    const orderIds = (orders || []).map((o) => o.id);
    const itemsByOrder = new Map<string, unknown[]>();
    if (orderIds.length > 0) {
      const { data: items } = await supabaseAdmin
        .from("order_items")
        .select("order_id, product_id, product_name, variant_label, quantity, unit_price, line_total")
        .in("order_id", orderIds);

      for (const item of items || []) {
        const list = itemsByOrder.get(item.order_id) || [];
        list.push(item);
        itemsByOrder.set(item.order_id, list);
      }
    }

    let filtered = (orders || []).map((o) => ({
      ...o,
      items: itemsByOrder.get(o.id) || [],
    }));

    if (search) {
      filtered = filtered.filter((o) => {
        const hay = [
          o.order_number,
          o.id,
          o.customer_name,
          o.customer_email,
          o.customer_phone,
          o.razorpay_order_id,
          o.razorpay_payment_id,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(search);
      });
    }

    const { data: allForSummary } = await supabaseAdmin
      .from("orders")
      .select("payment_status, total_amount");

    const summary = {
      total: allForSummary?.length || 0,
      pending: 0,
      authorized: 0,
      captured: 0,
      failed: 0,
      refunded: 0,
      capturedRevenue: 0,
    };

    for (const row of allForSummary || []) {
      const st = String(row.payment_status || "pending").toLowerCase();
      if (st === "captured") {
        summary.captured += 1;
        summary.capturedRevenue += Number(row.total_amount || 0);
      } else if (st === "authorized") {
        summary.authorized += 1;
      } else if (st === "failed") {
        summary.failed += 1;
      } else if (st === "refunded") {
        summary.refunded += 1;
      } else {
        summary.pending += 1;
      }
    }

    return NextResponse.json({
      success: true,
      orders: filtered,
      summary,
    });
  } catch (err) {
    console.error("[api/admin/orders] GET error:", err);
    return NextResponse.json(
      { error: "Failed to load orders." },
      { status: 500 }
    );
  }
}

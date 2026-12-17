import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/adminAuth";
import { initiateAdminOrderRefund } from "@/lib/orderPaymentService";
import { getRazorpayConfigStatus } from "@/lib/razorpay";
import {
  checkRateLimit,
  getClientIpHash,
  verifySameOriginRequest,
} from "@/lib/paymentSecurity";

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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const originCheck = verifySameOriginRequest(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: originCheck.reason || "Forbidden cross-origin request." },
      { status: 403 }
    );
  }

  const isAuthed = await checkAdminAuth();
  if (!isAuthed) {
    return NextResponse.json(
      { error: "Unauthorized. Admin session required." },
      { status: 401 }
    );
  }

  const rzpConfig = getRazorpayConfigStatus();
  if (!rzpConfig.configured) {
    return NextResponse.json(
      { error: "Razorpay credentials are not configured." },
      { status: 503 }
    );
  }

  const ipHash = getClientIpHash(request);
  const rl = checkRateLimit(`admin_refund:${ipHash}`, 10, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many refund requests." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const amountRupees =
      body.amount !== undefined && body.amount !== null && body.amount !== ""
        ? Number(body.amount)
        : null;
    const reason = body.reason ? String(body.reason) : "Admin initiated refund";

    const result = await initiateAdminOrderRefund({
      orderId: id,
      amountRupees,
      reason,
      ipHash,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Refund operation failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

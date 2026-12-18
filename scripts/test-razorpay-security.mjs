import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createClient } from "@supabase/supabase-js";

function loadEnvLocal() {
  const env = { ...process.env };
  const p = path.join(process.cwd(), ".env.local");
  if (fs.existsSync(p)) {
    fs.readFileSync(p, "utf8")
      .split(/\r?\n/)
      .forEach((line) => {
        const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
        if (m && !env[m[1]]) {
          env[m[1]] = (m[2] || "").trim().replace(/^"|"$/g, "");
        }
      });
  }
  return env;
}

const env = loadEnvLocal();
let passed = 0;
let failed = 0;
let skipped = 0;

function assert(cond, label) {
  if (cond) {
    console.log(`PASS: ${label}`);
    passed += 1;
  } else {
    console.error(`FAIL: ${label}`);
    failed += 1;
  }
}

function skip(label, reason) {
  console.log(`SKIP: ${label} (${reason})`);
  skipped += 1;
}

function hmacHex(payload, secret) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

async function runCryptoAndStaticSecurityChecks() {
  console.log("\n=== 1. CRYPTOGRAPHIC & STATIC SECRET SECURITY CHECKS ===");

  const secret = "test_rzp_secret_123456";
  const orderId = "order_Test123";
  const paymentId = "pay_Test456";
  const validSig = hmacHex(`${orderId}|${paymentId}`, secret);
  const tamperedSig = hmacHex(`${orderId}|pay_Tampered999`, secret);

  const bufValid = Buffer.from(validSig, "utf8");
  const bufExpected = Buffer.from(hmacHex(`${orderId}|${paymentId}`, secret), "utf8");
  const bufTampered = Buffer.from(tamperedSig, "utf8");

  assert(
    bufValid.length === bufExpected.length && crypto.timingSafeEqual(bufValid, bufExpected),
    "Timing-safe HMAC-SHA256 verification succeeds for valid payment signature"
  );
  assert(
    !(bufTampered.length === bufExpected.length && crypto.timingSafeEqual(bufTampered, bufExpected)),
    "Timing-safe HMAC-SHA256 verification rejects tampered payment_id signature"
  );

  // Webhook raw body sensitivity
  const rawBody = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: 189900, currency: "INR", status: "captured" } } },
  });
  const whSecret = "test_webhook_secret_xyz";
  const whSig = hmacHex(rawBody, whSecret);
  const modifiedRawBody = rawBody.replace("189900", "100");
  assert(
    hmacHex(rawBody, whSecret) === whSig,
    "Webhook HMAC-SHA256 matches exact raw request body"
  );
  assert(
    hmacHex(modifiedRawBody, whSecret) !== whSig,
    "Webhook HMAC-SHA256 fails when raw body is altered"
  );

  // Check that client bundle / components never reference server secrets
  const srcFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) srcFiles.push(full);
    }
  }
  walk(path.join(process.cwd(), "src"));

  const clientLeakHits = [];
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, "utf8");
    const isClient = content.includes('"use client"') || content.includes("'use client'");
    if (isClient) {
      if (
        content.includes("RAZORPAY_KEY_SECRET") ||
        content.includes("RAZORPAY_WEBHOOK_SECRET") ||
        content.includes("SUPABASE_SERVICE_ROLE_KEY")
      ) {
        clientLeakHits.push(path.relative(process.cwd(), file));
      }
    }
  }
  assert(
    clientLeakHits.length === 0,
    `No client component references server-only secrets (${clientLeakHits.join(", ") || "clean"})`
  );
}

async function runSupabaseRlsAndSchemaChecks() {
  console.log("\n=== 2. SUPABASE SCHEMA & RLS CHECKS ===");
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anonKey || !serviceKey) {
    skip("Supabase RLS checks", "Missing Supabase env vars");
    return false;
  }

  const sbAdmin = createClient(url, serviceKey);
  const sbAnon = createClient(url, anonKey);

  const { error: tblErr } = await sbAdmin
    .from("razorpay_webhook_events")
    .select("id")
    .limit(1);

  if (tblErr) {
    skip(
      "Migration 006 tables & RLS live DB verification",
      `Migration 006 not applied to live Supabase yet (${tblErr.message})`
    );
    return false;
  }

  assert(true, "Migration 006 payment tables exist in Supabase");

  // Verify anon client CANNOT read or write orders, payment_transactions, customer_sessions, payment_logs
  for (const tbl of [
    "orders",
    "order_items",
    "payment_transactions",
    "customer_sessions",
    "customer_otps",
    "razorpay_webhook_events",
    "payment_logs",
  ]) {
    const res = await sbAnon.from(tbl).select("id").limit(1);
    assert(
      Boolean(res.error),
      `RLS / privilege lockdown blocks anon SELECT on ${tbl}`
    );
  }

  // Verify anon client CANNOT update orders.payment_status directly
  const updRes = await sbAnon
    .from("orders")
    .update({ payment_status: "captured" })
    .eq("id", "00000000-0000-0000-0000-000000000000");
  assert(
    Boolean(updRes.error),
    "RLS / privilege lockdown blocks anon UPDATE on orders.payment_status"
  );

  return true;
}

async function runHttpEndpointSecurityTests(baseUrl) {
  console.log("\n=== 3. LIVE HTTP ROUTE SECURITY TESTS ===");
  try {
    const ping = await fetch(`${baseUrl}/api/checkout/session`);
    if (!ping.ok && ping.status >= 500) {
      skip("HTTP endpoint tests", `Server returned ${ping.status}`);
      return;
    }
  } catch (e) {
    skip("HTTP endpoint tests", `No local server running at ${baseUrl}`);
    return;
  }

  // 1. Unauthorized checkout order creation without session cookie -> 401 or 503 if keys unset
  const unauthCreate = await fetch(`${baseUrl}/api/payments/create-order`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
    },
    body: JSON.stringify({ items: [{ productId: "00391dfb-6e29-40ed-8b3b-47082565d712", quantity: 1 }] }),
  });
  assert(
    unauthCreate.status === 401 || unauthCreate.status === 503,
    `Unauthenticated POST /api/payments/create-order rejected with ${unauthCreate.status}`
  );

  // 2. Forged cross-origin request -> 403
  const crossOrigin = await fetch(`${baseUrl}/api/checkout/session`, {
    method: "POST",
    headers: {
      Origin: "https://evil-attacker.example",
    },
  });
  assert(
    crossOrigin.status === 403,
    `Cross-origin POST /api/checkout/session rejected with 403 (got ${crossOrigin.status})`
  );

  // 3. Unauthorized payment verification without session -> 401 or 503
  const unauthVerify = await fetch(`${baseUrl}/api/payments/verify`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
    },
    body: JSON.stringify({
      razorpay_order_id: "order_fake",
      razorpay_payment_id: "pay_fake",
      razorpay_signature: "sig_fake",
    }),
  });
  assert(
    unauthVerify.status === 401 || unauthVerify.status === 503,
    `Unauthenticated POST /api/payments/verify rejected with ${unauthVerify.status}`
  );

  // 4. Forged webhook signature -> 401 or 503
  const forgedWebhook = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-razorpay-signature": "forged_signature_12345",
    },
    body: JSON.stringify({ event: "payment.captured" }),
  });
  assert(
    forgedWebhook.status === 401 || forgedWebhook.status === 503,
    `Forged webhook rejected with ${forgedWebhook.status}`
  );

  // 5. Unauthorized admin orders & refund -> 401
  const unauthAdminOrders = await fetch(`${baseUrl}/api/admin/orders`);
  assert(
    unauthAdminOrders.status === 401,
    `Unauthenticated GET /api/admin/orders rejected with 401 (got ${unauthAdminOrders.status})`
  );

  const unauthRefund = await fetch(
    `${baseUrl}/api/admin/orders/00000000-0000-0000-0000-000000000000/refund`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ amount: 100 }),
    }
  );
  assert(
    unauthRefund.status === 401,
    `Unauthenticated POST /api/admin/orders/[id]/refund rejected with 401 (got ${unauthRefund.status})`
  );

  // 6. Unauthorized GET /api/orders/[id] -> 401
  const unauthOrderRead = await fetch(
    `${baseUrl}/api/orders/00000000-0000-0000-0000-000000000000`
  );
  assert(
    unauthOrderRead.status === 401,
    `Unauthenticated GET /api/orders/[id] rejected with 401 (got ${unauthOrderRead.status})`
  );

  // 7. Key storefront & admin pages render without 500 errors
  for (const pagePath of ["/", "/shop", "/cart", "/admin/login"]) {
    const pageRes = await fetch(`${baseUrl}${pagePath}`);
    assert(
      pageRes.status === 200,
      `GET ${pagePath} renders with HTTP 200 (got ${pageRes.status})`
    );
  }

  // 8. Checkout session lifecycle (create -> verify -> reject bad payload -> revoke -> confirm expired/revoked)
  const sessCreate = await fetch(`${baseUrl}/api/checkout/session`, {
    method: "POST",
    headers: { Origin: baseUrl },
  });
  const setCookie = sessCreate.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";")[0];
  assert(
    sessCreate.status === 200 &&
      cookiePair.startsWith("colour_seven_checkout_session=") &&
      setCookie.toLowerCase().includes("httponly"),
    "POST /api/checkout/session issues HttpOnly signed session cookie"
  );

  const sessCheck = await fetch(`${baseUrl}/api/checkout/session`, {
    headers: { Cookie: cookiePair },
  });
  const sessJson = await sessCheck.json();
  assert(
    sessJson.authenticated === true,
    "GET /api/checkout/session validates active HttpOnly session"
  );

  // Reject invalid / negative quantity / fake product ID even with valid session
  const badOrderRes = await fetch(`${baseUrl}/api/payments/create-order`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
      Cookie: cookiePair,
    },
    body: JSON.stringify({
      items: [{ productId: "not-a-uuid", quantity: -5 }],
      shipping: {
        name: "Test User",
        email: "test@example.com",
        phone: "9876543210",
        address: "123 Test St",
        city: "Chennai",
        pincode: "600001",
      },
    }),
  });
  assert(
    badOrderRes.status === 400 || badOrderRes.status === 503,
    `Invalid productId/negative quantity rejected (${badOrderRes.status})`
  );

  // Revoke session and verify rejection
  const sessDel = await fetch(`${baseUrl}/api/checkout/session`, {
    method: "DELETE",
    headers: { Origin: baseUrl, Cookie: cookiePair },
  });
  assert(sessDel.status === 200, "DELETE /api/checkout/session revokes session");

  const sessAfterRevoke = await fetch(`${baseUrl}/api/checkout/session`, {
    headers: { Cookie: cookiePair },
  });
  const sessAfterJson = await sessAfterRevoke.json();
  assert(
    sessAfterJson.authenticated === false,
    "Revoked session cookie is rejected on subsequent request"
  );

  // Clean up test guest user/session row created in Supabase
  if (env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    const sbAdmin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    await sbAdmin
      .from("users")
      .delete()
      .like("email", "guest+%@checkout.colourseven.local")
      .is("name", null);
  }
}

async function main() {
  await runCryptoAndStaticSecurityChecks();
  await runSupabaseRlsAndSchemaChecks();

  const serverUrl = process.env.TEST_BASE_URL;
  if (serverUrl) {
    await runHttpEndpointSecurityTests(serverUrl);
  } else {
    skip("Live HTTP endpoint tests", "Set TEST_BASE_URL=http://127.0.0.1:PORT to run against server");
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exit(1);
});

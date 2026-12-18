import { NextRequest, NextResponse } from "next/server";
import {
  getStorefrontBootstrapCached,
  getStorefrontBootstrapUncached,
} from "@/lib/storefrontCache";

export async function GET(request: NextRequest) {
  try {
    const fresh = request.nextUrl.searchParams.get("fresh") === "1";
    const payload = fresh
      ? await getStorefrontBootstrapUncached()
      : await getStorefrontBootstrapCached();

    return NextResponse.json(payload, {
      status: 200,
      headers: fresh
        ? { "Cache-Control": "no-store, max-age=0" }
        : {
            "Cache-Control":
              "public, s-maxage=60, stale-while-revalidate=300",
          },
    });
  } catch (error) {
    console.error("[api/storefront/bootstrap] Error:", error);
    return NextResponse.json(
      { error: "Failed to load storefront data" },
      { status: 500 }
    );
  }
}

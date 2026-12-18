import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { revalidatePath, revalidateTag } from "next/cache";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
    const isAuthed = await verifyAdminSessionToken(token);
    if (!isAuthed) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    revalidateTag("storefront", "max");
    revalidateTag("products", "max");
    revalidateTag("catalog", "max");
    revalidateTag("settings", "max");
    revalidateTag("contact", "max");
    revalidateTag("homepage", "max");
    revalidateTag("reviews", "max");
    revalidatePath("/api/storefront/bootstrap");
    revalidatePath("/api/reviews");

    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Revalidation failed" },
      { status: 500 }
    );
  }
}

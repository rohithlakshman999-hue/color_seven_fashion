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

    revalidateTag("storefront", { expire: 0 });
    revalidateTag("products", { expire: 0 });
    revalidateTag("catalog", { expire: 0 });
    revalidateTag("settings", { expire: 0 });
    revalidateTag("contact", { expire: 0 });
    revalidateTag("homepage", { expire: 0 });
    revalidateTag("reviews", { expire: 0 });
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

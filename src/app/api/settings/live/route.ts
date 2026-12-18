import { NextResponse } from "next/server";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!isSupabaseConfigured || !supabase) {
    return NextResponse.json(
      { settings: {} },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  try {
    const { data, error } = await supabase
      .from("site_settings")
      .select("setting_key, setting_value");

    if (error) {
      return NextResponse.json(
        { error: error.message },
        { status: 500, headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    const settings: Record<string, Record<string, unknown>> = {};
    for (const row of data || []) {
      settings[row.setting_key] = row.setting_value as Record<string, unknown>;
    }

    return NextResponse.json(
      { settings },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load settings" },
      { status: 500, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}

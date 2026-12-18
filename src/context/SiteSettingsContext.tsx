"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { supabase } from "@/lib/supabase";
import type { SiteSettings } from "@/types/database";
import {
  loadStorefrontBootstrap,
  invalidateClientStorefrontCache,
} from "@/lib/storefrontClientCache";

export interface ShippingSettings {
  delivery_charge: number;
  free_delivery_threshold: number;
  delivery_label: string;
}

const defaultShippingSettings: ShippingSettings = {
  delivery_charge: 0,
  free_delivery_threshold: 0,
  delivery_label: "Pan-India Delivery",
};

interface SiteSettingsContextType {
  settings: Record<string, Record<string, unknown>>;
  shippingSettings: ShippingSettings;
  loaded: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
  updateSetting: (key: string, value: Record<string, unknown>) => Promise<void>;
  getSetting: (key: string) => Record<string, unknown> | undefined;
}

const SiteSettingsContext = createContext<SiteSettingsContextType | undefined>(
  undefined
);

export function SiteSettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Record<string, Record<string, unknown>>>({});
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const pathname = usePathname();
  const lastLiveSyncRef = useRef(0);

  const syncLiveSettings = useCallback(async (force = false): Promise<boolean> => {
    const now = Date.now();
    if (!force && now - lastLiveSyncRef.current < 5000) {
      return false;
    }
    lastLiveSyncRef.current = now;
    try {
      const res = await fetch("/api/settings/live", { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        if (json?.settings && typeof json.settings === "object") {
          setSettings(json.settings);
          setLoaded(true);
          return true;
        }
      }
    } catch {
      // Ignore transient network errors
    }
    return false;
  }, []);

  const refresh = useCallback(async () => {
    if (!supabase) {
      setLoaded(true);
      return;
    }

    setLoading(true);
    try {
      invalidateClientStorefrontCache();
      const { data, error } = await supabase
        .from("site_settings")
        .select("setting_key, setting_value");

      if (error) throw error;

      const settingsMap: Record<string, Record<string, unknown>> = {};
      if (data) {
        data.forEach((setting) => {
          settingsMap[setting.setting_key] = setting.setting_value as Record<string, unknown>;
        });
      }

      setSettings(settingsMap);
    } catch (error: any) {
    console.error("Supabase error:", {
      message: error?.message,
      details: error?.details,
      hint: error?.hint,
      code: error?.code,
      fullError: JSON.stringify(error, null, 2)
    });
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const bootstrap = await loadStorefrontBootstrap(false);
      if (active && bootstrap) {
        setSettings(bootstrap.settings || {});
        setLoaded(true);
      }

      const liveOk = await syncLiveSettings(true);
      if (active && !liveOk && !bootstrap) {
        await refresh();
      }
    })();
    return () => {
      active = false;
    };
  }, [refresh, syncLiveSettings]);

  // Re-sync live settings on /cart navigation and tab focus
  useEffect(() => {
    if (pathname === "/cart") {
      void syncLiveSettings(true);
    }
  }, [pathname, syncLiveSettings]);

  useEffect(() => {
    const handleFocus = () => {
      void syncLiveSettings(false);
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [syncLiveSettings]);

  const updateSetting = useCallback(async (key: string, value: Record<string, unknown>) => {
    if (!supabase) {
      throw new Error("Supabase is not configured. Cannot update site setting without database connection.");
    }

    try {
      const { error } = await supabase
        .from("site_settings")
        .upsert(
          {
            setting_key: key,
            setting_value: value,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "setting_key" }
        );

      if (error)
        throw new Error(error?.message || JSON.stringify(error) || "Unknown error");

      invalidateClientStorefrontCache();
      setSettings((prev) => ({
        ...prev,
        [key]: value,
      }));
      fetch("/api/admin/revalidate", {
        method: "POST",
        credentials: "same-origin",
      }).catch(() => {
        // Ignore background cache invalidation errors
      });
    } catch (error: any) {
    console.error("Supabase error:", {
      message: error?.message,
      details: error?.details,
      hint: error?.hint,
      code: error?.code,
      fullError: JSON.stringify(error, null, 2)
    });
    
    throw new Error(error?.message || JSON.stringify(error) || "Unknown error");
    }
  }, []);

  const getSetting = useCallback(
    (key: string) => settings[key],
    [settings]
  );

  const shippingSettings: ShippingSettings = {
    delivery_charge:
      typeof settings["shipping_settings"]?.delivery_charge === "number"
        ? Math.max(0, settings["shipping_settings"].delivery_charge as number)
        : Number(settings["shipping_settings"]?.delivery_charge) || 0,
    free_delivery_threshold:
      typeof settings["shipping_settings"]?.free_delivery_threshold === "number"
        ? Math.max(0, settings["shipping_settings"].free_delivery_threshold as number)
        : Number(settings["shipping_settings"]?.free_delivery_threshold) || 0,
    delivery_label:
      typeof settings["shipping_settings"]?.delivery_label === "string" &&
      (settings["shipping_settings"].delivery_label as string).trim()
        ? (settings["shipping_settings"].delivery_label as string).trim()
        : "Pan-India Delivery",
  };

  const value = {
    settings,
    shippingSettings,
    loaded,
    loading,
    refresh,
    updateSetting,
    getSetting,
  };

  return (
    <SiteSettingsContext.Provider value={value}>
      {children}
    </SiteSettingsContext.Provider>
  );
}

export function useSiteSettings() {
  const context = useContext(SiteSettingsContext);
  if (!context) {
    throw new Error("useSiteSettings must be used within a SiteSettingsProvider");
  }
  return context;
}

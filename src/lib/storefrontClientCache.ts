import type { StorefrontBootstrapPayload } from "@/lib/storefrontCache";

const SESSION_CACHE_KEY = "cs_storefront_bootstrap_v1";
const CLIENT_TTL_MS = 60_000;

interface CachedEnvelope {
  fetchedAt: number;
  data: StorefrontBootstrapPayload;
}

let memoryEnvelope: CachedEnvelope | null = null;
let inflightRequest: Promise<StorefrontBootstrapPayload | null> | null = null;

function isFresh(envelope: CachedEnvelope | null): envelope is CachedEnvelope {
  if (!envelope) return false;
  return Date.now() - envelope.fetchedAt < CLIENT_TTL_MS;
}

function readSessionCache(): CachedEnvelope | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedEnvelope;
    if (parsed && typeof parsed.fetchedAt === "number" && parsed.data) {
      return parsed;
    }
  } catch {
    // Ignore storage access or parse errors
  }
  return null;
}

function writeSessionCache(envelope: CachedEnvelope): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore quota exceeded errors
  }
}

export function invalidateClientStorefrontCache(): void {
  memoryEnvelope = null;
  if (typeof window !== "undefined") {
    try {
      sessionStorage.removeItem(SESSION_CACHE_KEY);
    } catch {
      // Ignore
    }
  }
}

/**
 * Fetches storefront bootstrap payload once and shares it across all root contexts.
 */
export async function loadStorefrontBootstrap(
  force = false
): Promise<StorefrontBootstrapPayload | null> {
  if (typeof window === "undefined") {
    return null;
  }

  const isAdminRoute = window.location.pathname.startsWith("/admin");

  if (!force && !isAdminRoute) {
    if (isFresh(memoryEnvelope)) {
      return memoryEnvelope.data;
    }
    const sessionCached = readSessionCache();
    if (isFresh(sessionCached)) {
      memoryEnvelope = sessionCached;
      return sessionCached.data;
    }
  }

  if (!force && inflightRequest) {
    return inflightRequest;
  }

  const url = force || isAdminRoute
    ? "/api/storefront/bootstrap?fresh=1"
    : "/api/storefront/bootstrap";

  const req = (async () => {
    try {
      const res = await fetch(url, {
        cache: force || isAdminRoute ? "no-store" : "default",
      });
      if (!res.ok) return null;
      const data = (await res.json()) as StorefrontBootstrapPayload;
      const envelope: CachedEnvelope = { fetchedAt: Date.now(), data };
      memoryEnvelope = envelope;
      if (!isAdminRoute) {
        writeSessionCache(envelope);
      }
      return data;
    } catch (err) {
      console.warn("[storefrontClientCache] Bootstrap fetch failed:", err);
      return null;
    }
  })();

  if (!force) {
    inflightRequest = req;
    req.finally(() => {
      if (inflightRequest === req) {
        inflightRequest = null;
      }
    });
  }

  return req;
}

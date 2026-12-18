import type { CustomerReview } from "@/types/database";

export interface ReviewsApiResponse {
  success: boolean;
  reviews: CustomerReview[];
  total: number;
  averageRating: number;
  ratingCounts: Record<number, number>;
}

const SESSION_KEY = "cs_reviews_cache_v1";
const TTL_MS = 60_000;

let memoryCache: { fetchedAt: number; data: ReviewsApiResponse } | null = null;
let inflightDefault: Promise<ReviewsApiResponse | null> | null = null;

/**
 * Fetches published reviews with client-side deduplication so homepage
 * widgets share one single `/api/reviews` request.
 */
export async function fetchPublishedReviewsCached(params?: {
  sort?: "newest" | "oldest" | "highest" | "lowest";
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<ReviewsApiResponse | null> {
  const isDefaultCarouselRequest =
    (!params?.sort || params.sort === "newest") &&
    !params?.search &&
    !params?.offset &&
    (params?.limit === undefined || params.limit <= 20);

  if (isDefaultCarouselRequest && typeof window !== "undefined") {
    if (memoryCache && Date.now() - memoryCache.fetchedAt < TTL_MS) {
      return memoryCache.data;
    }

    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          fetchedAt: number;
          data: ReviewsApiResponse;
        };
        if (parsed?.data && Date.now() - parsed.fetchedAt < TTL_MS) {
          memoryCache = parsed;
          return parsed.data;
        }
      }
    } catch {
      // Ignore storage errors
    }

    if (inflightDefault) {
      return inflightDefault;
    }

    const req = (async () => {
      try {
        const res = await fetch("/api/reviews?sort=newest&limit=20");
        if (!res.ok) return null;
        const json = (await res.json()) as ReviewsApiResponse;
        if (json?.success) {
          const entry = { fetchedAt: Date.now(), data: json };
          memoryCache = entry;
          try {
            sessionStorage.setItem(SESSION_KEY, JSON.stringify(entry));
          } catch {
            // Ignore
          }
        }
        return json;
      } catch {
        return null;
      }
    })();

    inflightDefault = req;
    req.finally(() => {
      if (inflightDefault === req) {
        inflightDefault = null;
      }
    });
    return req;
  }

  const sp = new URLSearchParams();
  sp.set("sort", params?.sort || "newest");
  if (params?.search) sp.set("search", params.search);
  if (params?.limit !== undefined) sp.set("limit", String(params.limit));
  if (params?.offset !== undefined) sp.set("offset", String(params.offset));

  try {
    const res = await fetch(`/api/reviews?${sp.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as ReviewsApiResponse;
  } catch {
    return null;
  }
}

import { NextRequest, NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { getAllReviews } from "@/lib/reviewsStore";

const getPublishedReviewsBundleCached = unstable_cache(
  async (
    sort: "newest" | "oldest" | "highest" | "lowest",
    search: string | undefined,
    limit: number | undefined,
    offset: number | undefined
  ) => {
    const allPublished = await getAllReviews({
      status: "published",
      sort,
      search: undefined,
    });

    const ratingCounts: Record<number, number> = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    };
    let sumRating = 0;

    for (const r of allPublished) {
      const star = Math.min(5, Math.max(1, Math.round(r.rating)));
      ratingCounts[star] = (ratingCounts[star] || 0) + 1;
      sumRating += r.rating;
    }

    const averageRating =
      allPublished.length > 0
        ? Number((sumRating / allPublished.length).toFixed(1))
        : 0;

    const filtered = search?.trim()
      ? allPublished.filter((r) => {
          const q = search.trim().toLowerCase();
          return (
            r.customer_name.toLowerCase().includes(q) ||
            r.review_text.toLowerCase().includes(q) ||
            Boolean(r.designation && r.designation.toLowerCase().includes(q))
          );
        })
      : allPublished;

    const start = offset || 0;
    const end = limit !== undefined ? start + limit : filtered.length;

    return {
      reviews: filtered.slice(start, end),
      total: filtered.length,
      averageRating,
      ratingCounts,
    };
  },
  ["published-reviews-bundle-v1"],
  {
    revalidate: 60,
    tags: ["reviews"],
  }
);

/**
 * Public endpoint to fetch published customer reviews.
 * Unpublished reviews are NEVER exposed through this endpoint.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const sort = (searchParams.get("sort") || "newest") as
      | "newest"
      | "oldest"
      | "highest"
      | "lowest";
    const search = searchParams.get("search") || undefined;
    const limit = searchParams.get("limit")
      ? parseInt(searchParams.get("limit")!, 10)
      : undefined;
    const offset = searchParams.get("offset")
      ? parseInt(searchParams.get("offset")!, 10)
      : undefined;

    const data = await getPublishedReviewsBundleCached(
      sort,
      search,
      limit,
      offset
    );

    return NextResponse.json(
      {
        success: true,
        reviews: data.reviews,
        total: data.total,
        averageRating: data.averageRating,
        ratingCounts: data.ratingCounts,
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        },
      }
    );
  } catch (error) {
    console.error("[api/reviews] Error fetching reviews:", error);
    return NextResponse.json(
      { error: "Failed to fetch published customer reviews" },
      { status: 500 }
    );
  }
}

import { unstable_cache } from "next/cache";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { calculateDiscount } from "@/lib/pricing";
import { products as defaultProducts } from "@/data/products";
import { allBrands, categories as defaultCategories } from "@/data/brands";
import type { Brand, Category, ContactInfo } from "@/types/database";
import type { Product } from "@/context/ProductContext";

export interface StorefrontBootstrapPayload {
  categories: Category[];
  brands: Brand[];
  products: Array<Product & { slug?: string }>;
  settings: Record<string, Record<string, unknown>>;
  contactInfo: ContactInfo | null;
  homepageContent: Record<string, Record<string, unknown>>;
  generatedAt: string;
}

const SLUG_TO_CATEGORY: Record<string, Product["category"]> = {
  watches: "Watches",
  shoes: "Shoes",
  clothing: "Clothing",
  clothes: "Clothing",
  accessories: "Accessories",
  bags: "Accessories",
  perfumes: "Accessories",
  sunglasses: "Accessories",
  electronics: "Accessories",
};

function slugToCategory(slug: string): Product["category"] {
  return SLUG_TO_CATEGORY[slug] || "Accessories";
}

function slugifyName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
}

function buildBrandId(categoryId: string, name: string): string {
  return `${categoryId}-${slugifyName(name)}`;
}

function normalizeBrands(brands: Brand[]): Brand[] {
  const seen = new Set<string>();
  return brands.map((b) => {
    let id = buildBrandId(b.category_id, b.name);
    if (seen.has(id)) {
      let suffix = 2;
      while (seen.has(`${id}-${suffix}`)) suffix += 1;
      id = `${id}-${suffix}`;
    }
    seen.add(id);
    return { ...b, id, slug: slugifyName(b.name) };
  });
}

function buildDefaultCatalogFallback(): { categories: Category[]; brands: Brand[] } {
  const now = new Date().toISOString();
  const categories: Category[] = defaultCategories.map((c, index) => ({
    id: c.slug,
    slug: c.slug,
    name: c.name,
    description: c.description || "",
    image: "",
    icon: "",
    display_order: index,
    is_active: true,
    created_at: now,
    updated_at: now,
  }));

  const brands: Brand[] = allBrands
    .map((b, index) => {
      const categoryId = b.category.toLowerCase();
      return {
        id: buildBrandId(categoryId, b.name),
        category_id: categoryId,
        name: b.name,
        slug: slugifyName(b.name),
        logo: "",
        banner: "",
        description: b.description || `Premium products from ${b.name}`,
        display_order: index,
        is_active: true,
        featured: b.featured || false,
        created_at: now,
        updated_at: now,
      };
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
    );

  return { categories, brands };
}

function buildDefaultProductsFallback(): Array<Product & { slug?: string }> {
  return defaultProducts
    .map((p) => ({
      ...p,
      brand: p.brand || "Colour Seven",
      stock: p.stock ?? 10,
    }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
    );
}

/**
 * Queries Supabase once in parallel for all public storefront bootstrap data.
 */
export async function getStorefrontBootstrapUncached(): Promise<StorefrontBootstrapPayload> {
  const now = new Date().toISOString();
  const fallbackCatalog = buildDefaultCatalogFallback();
  const fallbackProducts = buildDefaultProductsFallback();

  if (!isSupabaseConfigured || !supabase) {
    return {
      categories: fallbackCatalog.categories,
      brands: fallbackCatalog.brands,
      products: fallbackProducts,
      settings: {},
      contactInfo: null,
      homepageContent: {},
      generatedAt: now,
    };
  }

  const [catRes, brandRes, prodRes, settingsRes, contactRes, homepageRes] =
    await Promise.all([
      supabase
        .from("categories")
        .select(
          "id, slug, name, description, image, icon, display_order, is_active, created_at, updated_at"
        )
        .order("display_order"),
      supabase
        .from("brands")
        .select(
          "id, category_id, name, slug, logo, banner, description, website, display_order, is_active, featured, created_at, updated_at"
        )
        .order("display_order"),
      supabase
        .from("products")
        .select(
          `
          id,
          slug,
          name,
          discount_price,
          original_price,
          featured,
          full_description,
          short_description,
          tags,
          brands ( name ),
          categories ( slug ),
          product_images ( image_url, display_order ),
          product_variants ( size, color, stock_quantity )
        `
        ),
      supabase.from("site_settings").select("setting_key, setting_value"),
      supabase.from("contact_info").select("*").eq("is_active", true).limit(1),
      supabase
        .from("homepage_content")
        .select("section_name, content")
        .eq("is_active", true),
    ]);

  // 1. Categories & Brands
  let categories = fallbackCatalog.categories;
  let brands = fallbackCatalog.brands;

  if (!catRes.error && !brandRes.error && (catRes.data?.length || brandRes.data?.length)) {
    const uuidToSlug = new Map<string, string>();
    categories = (catRes.data || []).map((row) => {
      const slug = String(row.slug);
      uuidToSlug.set(String(row.id), slug);
      return {
        id: slug,
        slug,
        name: String(row.name),
        description: String(row.description || ""),
        image: String(row.image || ""),
        icon: String(row.icon || ""),
        display_order: Number(row.display_order) || 0,
        is_active: row.is_active !== false,
        created_at: String(row.created_at || now),
        updated_at: String(row.updated_at || now),
      };
    });

    const mappedBrands: Brand[] = (brandRes.data || []).map((row) => {
      const r = row as Record<string, unknown>;
      const categorySlug = uuidToSlug.get(String(r.category_id)) || String(r.category_id);
      const name = String(r.name);
      return {
        id: buildBrandId(categorySlug, name),
        category_id: categorySlug,
        name,
        slug: String(r.slug || slugifyName(name)),
        logo: String(r.logo || ""),
        banner: String(r.banner || ""),
        description: String(r.description || ""),
        website: r.website ? String(r.website) : undefined,
        display_order: Number(r.display_order) || 0,
        is_active: r.is_active !== false,
        featured: Boolean(r.featured),
        db_id: String(r.id),
        created_at: String(r.created_at || now),
        updated_at: String(r.updated_at || now),
      };
    });

    brands = normalizeBrands(mappedBrands).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
    );
  }

  // 2. Products
  let products = fallbackProducts;
  if (!prodRes.error && prodRes.data && prodRes.data.length > 0) {
    products = prodRes.data
      .map((row) => {
        const r = row as Record<string, unknown>;
        const brandObj = r.brands as { name?: string } | null;
        const catObj = r.categories as { slug?: string } | null;
        const slug = catObj?.slug || "accessories";

        const rawImages = r.product_images as
          | { image_url: string; display_order?: number }[]
          | null;
        let images: string[] = [];
        if (rawImages && Array.isArray(rawImages)) {
          const sorted = [...rawImages].sort(
            (a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)
          );
          images = sorted.map((img) => img.image_url);
        }
        if (images.length === 0) {
          images = ["/images/chrono_watch.png"];
        }

        const rawVariants = r.product_variants as
          | { size?: string; color?: string; stock_quantity?: number }[]
          | null;
        const sizesSet = new Set<string>();
        const colorsSet = new Set<string>();
        let totalStock = 0;
        if (rawVariants && Array.isArray(rawVariants)) {
          rawVariants.forEach((v) => {
            if (v.size) sizesSet.add(v.size);
            if (v.color) colorsSet.add(v.color);
            if (v.stock_quantity) totalStock += Number(v.stock_quantity);
          });
        }

        const rawTags = r.tags as string[] | null;
        const isTrending = Array.isArray(rawTags) && rawTags.includes("trending");
        const pricing = calculateDiscount(
          Number(r.original_price),
          Number(r.discount_price)
        );

        return {
          id: String(r.id),
          slug: String(r.slug),
          name: String(r.name),
          brand: brandObj?.name || "Colour Seven",
          price: pricing.sellingPrice,
          originalPrice: pricing.hasDiscount ? pricing.originalPrice : undefined,
          discountPrice: pricing.hasDiscount ? pricing.sellingPrice : undefined,
          discountPercentage: pricing.hasDiscount ? pricing.discountPercentage : undefined,
          category: slugToCategory(slug),
          images,
          description: String(r.full_description || r.short_description || ""),
          sizes: sizesSet.size > 0 ? Array.from(sizesSet) : ["One Size"],
          colors: colorsSet.size > 0 ? Array.from(colorsSet) : ["Default"],
          stock: totalStock,
          isNew: Boolean(r.featured),
          isTrending,
        };
      })
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
      );
  }

  // 3. Site Settings
  const settings: Record<string, Record<string, unknown>> = {};
  if (!settingsRes.error && settingsRes.data) {
    settingsRes.data.forEach((s) => {
      settings[s.setting_key] = s.setting_value as Record<string, unknown>;
    });
  }

  // 4. Contact Info
  const contactInfo =
    !contactRes.error && contactRes.data?.[0]
      ? (contactRes.data[0] as ContactInfo)
      : null;

  // 5. Homepage Content
  const homepageContent: Record<string, Record<string, unknown>> = {};
  if (!homepageRes.error && homepageRes.data) {
    homepageRes.data.forEach((item) => {
      homepageContent[item.section_name] = item.content as Record<string, unknown>;
    });
  }

  return {
    categories,
    brands,
    products,
    settings,
    contactInfo,
    homepageContent,
    generatedAt: now,
  };
}

export const getStorefrontBootstrapCached = unstable_cache(
  getStorefrontBootstrapUncached,
  ["storefront-bootstrap-v1"],
  {
    revalidate: 60,
    tags: ["storefront", "products", "catalog", "settings", "contact", "homepage"],
  }
);

/**
 * Fetches a single active product by slug with server-side caching.
 */
export async function getProductBySlugUncached(slug: string) {
  if (!isSupabaseConfigured || !supabase) {
    return null;
  }

  const { data, error } = await supabase
    .from("products")
    .select("*, brands(*), categories(*), product_images(*), product_variants(*)")
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !data) {
    return null;
  }

  return {
    ...data,
    product_images: [...(data.product_images || [])].sort(
      (a: { display_order?: number }, b: { display_order?: number }) =>
        (a.display_order ?? 0) - (b.display_order ?? 0)
    ),
  };
}

export const getProductBySlugCached = (slug: string) =>
  unstable_cache(
    async () => getProductBySlugUncached(slug),
    ["storefront-product-slug-v1", slug],
    {
      revalidate: 60,
      tags: ["storefront", "products"],
    }
  )();

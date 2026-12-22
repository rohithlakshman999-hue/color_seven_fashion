import { products as defaultProducts } from "@/data/products";
import type { Product } from "@/context/ProductContext";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { slugToProductCategory } from "@/lib/catalogHelpers";
import {
  adminAddProduct,
  adminUpdateProduct,
  adminDeleteProduct,
  adminUpsertProductImages,
  adminUpsertProductVariants,
  adminUpdateProductStock,
  adminResolveCategoryAndBrandIds,
} from "@/app/actions/adminActions";
import { calculateDiscount } from "@/lib/pricing";

let memoryCache: Product[] | null = null;

function buildDefaultProducts(): Product[] {
  return defaultProducts.map((p) => ({
    ...p,
    brand: p.brand || "Colour Seven",
    stock: p.stock ?? 10,
  })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

async function fetchRemoteProducts(): Promise<Product[] | null> {
  if (!supabase) return null;

  try {
    const { data, error } = await supabase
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
      );

    if (error) {
      console.error("Supabase products fetch failed:", error);
      return null;
    }

    if (!data?.length) return [];

    const mapped = data.map((row) => {
      const r = row as Record<string, unknown>;
      const brandObj = r.brands as { name?: string } | null;
      const catObj = r.categories as { slug?: string } | null;
      const slug = catObj?.slug || "accessories";

      const rawImages = r.product_images as { image_url: string; display_order?: number }[] | null;
      let images: string[] = [];
      if (rawImages && Array.isArray(rawImages)) {
        const sorted = [...rawImages].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
        images = sorted.map((img) => img.image_url);
      }
      if (images.length === 0) {
        images = ["/images/chrono_watch.png"];
      }

      const rawVariants = r.product_variants as { size?: string; color?: string; stock_quantity?: number }[] | null;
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
      const sizes = Array.from(sizesSet);
      const colors = Array.from(colorsSet);

      const rawTags = r.tags as string[] | null;
      const isTrending = Array.isArray(rawTags) && rawTags.includes("trending");

      const discountPriceRaw = Number(r.discount_price);
      const originalPriceRaw = Number(r.original_price);
      const pricing = calculateDiscount(originalPriceRaw, discountPriceRaw);

      return {
        id: String(r.id),
        slug: String(r.slug),
        name: String(r.name),
        brand: brandObj?.name || "Colour Seven",
        price: pricing.sellingPrice,
        originalPrice: pricing.hasDiscount ? pricing.originalPrice : undefined,
        discountPrice: pricing.hasDiscount ? pricing.sellingPrice : undefined,
        discountPercentage: pricing.hasDiscount ? pricing.discountPercentage : undefined,
        category: slugToProductCategory(slug),
        images,
        description: String(r.full_description || r.short_description || ""),
        sizes,
        colors,
        stock: totalStock,
        isNew: Boolean(r.featured),
        isTrending,
      };
    });

    return mapped.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  } catch (error: any) {
    console.error("Supabase error:", {
      message: error?.message,
      details: error?.details,
      hint: error?.hint,
      code: error?.code,
      fullError: JSON.stringify(error, null, 2)
    });
    return null;
  }
}

async function migrateLocalProductsToSupabase() {
  // Migration disabled - no localStorage persistence
  return;
}

export async function loadProducts(force = false): Promise<Product[]> {
  if (memoryCache && !force) return memoryCache;

  if (!isSupabaseConfigured || !supabase) {
    // Return in-memory defaults only for display if Supabase unavailable
    const defaults = buildDefaultProducts();
    memoryCache = defaults;
    return defaults;
  }

  try {
    await migrateLocalProductsToSupabase();
    const remote = await fetchRemoteProducts();
    if (remote !== null && remote.length > 0) {
      memoryCache = remote;
      return remote;
    }
  } catch (error) {
    
  }

  // Return in-memory defaults if Supabase fetch fails
  const defaults = buildDefaultProducts();
  memoryCache = defaults;
  return defaults;
}

export function getProductsSync(): Product[] {
  return memoryCache || buildDefaultProducts();
}

export function invalidateProductsCache() {
  memoryCache = null;
}

export function seedProductsMemoryCache(products: Product[]) {
  memoryCache = products;
}

export async function refreshProducts(): Promise<Product[]> {
  invalidateProductsCache();
  return loadProducts(true);
}

const isUuid = (str?: string) => str ? /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str) : false;

async function resolveCategoryAndBrandIds(targetCategory: string, targetBrand: string): Promise<{ category_id: string, brand_id: string }> {
  return adminResolveCategoryAndBrandIds(targetCategory, targetBrand);
}

function distributeVariantStock(totalStock: number | undefined, count: number): number[] {
  const safeTotal = Math.max(0, Math.round(Number(totalStock ?? 10)));
  if (count <= 0) return [];
  const base = Math.floor(safeTotal / count);
  const remainder = safeTotal % count;
  return Array.from({ length: count }, (_, i) => (i < remainder ? base + 1 : base));
}

export async function ensureRemoteProduct(product: Product | undefined, currentId: string): Promise<string> {
  if (!supabase) throw new Error("Supabase is not configured");

  if (isUuid(currentId)) {
    const { data } = await supabase.from("products").select("id").eq("id", currentId).maybeSingle();
    if (data?.id) return data.id; // Exists remotely!
  }

  // Not a UUID or not found remotely -> Sync it
  if (!product) {
    throw new Error("Local product not found to sync");
  }

  // We add it to Supabase
  const remoteProduct = await addProduct(product);
  return remoteProduct.id;
}

export async function addProduct(product: Omit<Product, "id">): Promise<Product> {
  const origPrice = Number(product.originalPrice ?? product.price ?? 0);
  const validatedOriginalPrice = Number.isFinite(origPrice) && origPrice >= 0 ? origPrice : 0;
  
  const pricing = calculateDiscount(
    validatedOriginalPrice,
    product.discountPrice
  );
  
  const newProduct: Product = {
    ...product,
    price: pricing.sellingPrice,
    originalPrice: pricing.hasDiscount ? pricing.originalPrice : undefined,
    discountPrice: pricing.hasDiscount ? pricing.sellingPrice : undefined,
    discountPercentage: pricing.hasDiscount ? pricing.discountPercentage : undefined,
    id: `${Date.now()}${Math.random().toString(36).slice(2, 9)}`,
  };

  try {
    const { category_id, brand_id } = await resolveCategoryAndBrandIds(product.category, product.brand);
    
    if (!isUuid(category_id)) throw new Error("Invalid category UUID");
    if (!isUuid(brand_id)) throw new Error("Invalid brand UUID");

    const slug = product.name.toLowerCase().replace(/\s+/g, "-");
    
    const productPayload = {
      category_id,
      brand_id,
      name: product.name,
      slug: `${slug}-${Date.now()}`,
      short_description: product.description.slice(0, 200),
      full_description: product.description,
      sku: `SKU-${Date.now()}`,
      original_price: pricing.originalPrice,
      discount_price: pricing.sellingPrice,
      offer_percentage: pricing.discountPercentage,
      featured: product.isNew,
      tags: product.isTrending ? ["trending"] : [],
      is_active: true,
    };

    const res = await adminAddProduct(productPayload);
    if (!res.success || !res.id) {
      throw new Error("Failed to create product in Supabase via Server Action");
    }

    newProduct.id = res.id;
    
    if (product.images && product.images.length > 0) {
      const imageInserts = product.images.map((imgUrl, index) => ({
        product_id: res.id,
        image_url: imgUrl,
        display_order: index,
        is_main: index === 0,
      }));
      await adminUpsertProductImages(imageInserts, res.id);
    }

    const variantInserts: any[] = [];
    let variantIndex = 0;
    const sizesToInsert: Array<string | null> =
      product.sizes && product.sizes.length > 0 ? product.sizes : [null];
    const colorsToInsert: Array<string | null> =
      product.colors && product.colors.length > 0 ? product.colors : [null];
    const variantStocks = distributeVariantStock(
      product.stock,
      sizesToInsert.length * colorsToInsert.length
    );

    for (const s of sizesToInsert) {
      for (const c of colorsToInsert) {
        const qty = variantStocks[variantIndex] ?? 0;
        variantInserts.push({
          product_id: res.id,
          size: s,
          color: c,
          sku: `SKU-${res.id}-${variantIndex}-${Math.random().toString(36).slice(2, 5)}`,
          stock_quantity: qty,
          stock_status: qty > 0 ? "in_stock" : "out_of_stock",
        });
        variantIndex += 1;
      }
    }

    if (variantInserts.length > 0) {
      await adminUpsertProductVariants(variantInserts, res.id);
    }

    // Force cache refresh after add
    invalidateProductsCache();
    const remote = await fetchRemoteProducts();
    if (remote) {
      memoryCache = remote;
      const updatedProduct = remote.find((p) => p.id === newProduct.id);
      if (updatedProduct) return updatedProduct;
    }
    return newProduct;
  } catch (error: any) {
    throw new Error(error?.message || JSON.stringify(error) || "Unknown error");
  }
}

export async function updateProduct(
  id: string,
  product: Partial<Product>
): Promise<void> {
  console.log("Updating product:", product);
  console.log("Product ID:", id);

  if (!id) {
    throw new Error("Product ID is required for update");
  }

  try {
    const existingProduct = (memoryCache || []).find((p) => p.id === id);
    const validRemoteProductId = await ensureRemoteProduct(existingProduct, id);

    if (!isUuid(validRemoteProductId)) {
      throw new Error("Invalid remote product UUID");
    }

    const payload: Record<string, unknown> = {};
    
    // 1. Verify and map core fields
    if (product.name !== undefined) payload.name = product.name;
    
    if (
      product.originalPrice !== undefined ||
      product.discountPrice !== undefined ||
      product.price !== undefined
    ) {
      const current = (memoryCache || []).find((p) => p.id === id) || existingProduct;
      const targetOriginal = product.originalPrice !== undefined
        ? Number(product.originalPrice)
        : (product.price !== undefined && product.discountPrice === undefined
            ? Number(product.price)
            : Number(current?.originalPrice ?? current?.price ?? 0));

      if (!Number.isFinite(targetOriginal) || targetOriginal < 0) {
        throw new Error("Invalid original price value");
      }

      // Check if discount is explicitly provided
      const hasExplicitDiscount =
        product.discountPrice !== undefined &&
        product.discountPrice !== null &&
        String(product.discountPrice).trim() !== "" &&
        Number(product.discountPrice) > 0;

      if (hasExplicitDiscount) {
        const disc = Number(product.discountPrice);
        if (disc >= targetOriginal) {
          throw new Error("Discounted selling price must be strictly lower than original price / MRP");
        }
        payload.original_price = targetOriginal;
        payload.discount_price = disc;
        payload.offer_percentage = Math.round(((targetOriginal - disc) / targetOriginal) * 100);
      } else {
        // No discount or discount removed
        payload.original_price = targetOriginal;
        payload.discount_price = targetOriginal;
        payload.offer_percentage = 0;
      }
    }

    if (product.description !== undefined) {
      payload.full_description = product.description;
      payload.short_description = product.description.slice(0, 200);
    }

    if (product.isNew !== undefined) payload.featured = product.isNew;
    
    if (product.isTrending !== undefined) {
      payload.tags = product.isTrending ? ["trending"] : [];
    }

    // 2. Handle category and brand UUIDs
    if (product.category !== undefined || product.brand !== undefined) {
      const targetCategoryName = product.category || existingProduct?.category;
      const targetBrandName = product.brand || existingProduct?.brand;

      if (!targetCategoryName || !targetBrandName) {
         throw new Error("Missing category or brand context for update");
      }

      const { category_id, brand_id } = await resolveCategoryAndBrandIds(targetCategoryName, targetBrandName);
      
      if (!isUuid(category_id)) throw new Error("Invalid category UUID");
      if (!isUuid(brand_id)) throw new Error("Invalid brand UUID");

      payload.category_id = category_id;
      payload.brand_id = brand_id;
    }

    payload.updated_at = new Date().toISOString();

    // 3. Update Product Table via Server Action
    if (Object.keys(payload).length > 0) {
      await adminUpdateProduct(validRemoteProductId, payload);
    }

    // 4. Update Images Table via Server Action
    if (product.images !== undefined) {
      const imageInserts = product.images.map((imgUrl, index) => ({
        product_id: validRemoteProductId,
        image_url: imgUrl,
        display_order: index,
        is_main: index === 0,
      }));
      await adminUpsertProductImages(imageInserts, validRemoteProductId);
    }

    // 5. Update Variants Table & Stock via Server Action
    if (product.sizes !== undefined || product.colors !== undefined) {
      const existing = (memoryCache || []).find((p) => p.id === id) || existingProduct;
      const sizesToInsert = product.sizes !== undefined ? product.sizes : (existing?.sizes || ["One Size"]);
      const colorsToInsert = product.colors !== undefined ? product.colors : (existing?.colors || ["Default"]);

      const variantInserts: any[] = [];
      let variantIndex = 0;
      const finalSizes: Array<string | null> =
        sizesToInsert.length > 0 ? sizesToInsert : [null];
      const finalColors: Array<string | null> =
        colorsToInsert.length > 0 ? colorsToInsert : [null];
      const effectiveStock = product.stock !== undefined ? product.stock : existing?.stock;
      const variantStocks = distributeVariantStock(
        effectiveStock,
        finalSizes.length * finalColors.length
      );

      for (const s of finalSizes) {
        for (const c of finalColors) {
          const qty = variantStocks[variantIndex] ?? 0;
          variantInserts.push({
            product_id: validRemoteProductId,
            size: s,
            color: c,
            sku: `SKU-${validRemoteProductId}-${variantIndex}-${Math.random().toString(36).slice(2, 5)}`,
            stock_quantity: qty,
            stock_status: qty > 0 ? "in_stock" : "out_of_stock",
          });
          variantIndex += 1;
        }
      }
      await adminUpsertProductVariants(variantInserts, validRemoteProductId);
    } else if (product.stock !== undefined) {
      await adminUpdateProductStock(validRemoteProductId, product.stock);
    }

    // Force cache refresh after update
    invalidateProductsCache();
    const remote = await fetchRemoteProducts();
    if (remote) {
      memoryCache = remote;
    }
  } catch (error: any) {
    console.error("Supabase error:", error);
    throw new Error(error?.message || String(error));
  }
}

export async function deleteProduct(id: string): Promise<void> {
  try {
    if (isUuid(id)) {
      // NOTE: cascade delete on Supabase handles product_images and product_variants автоматически!
      await adminDeleteProduct(id);
    }
    
    // Force cache refresh after delete
    invalidateProductsCache();
    const remote = await fetchRemoteProducts();
    if (remote && remote.length > 0) {
      memoryCache = remote;
    } else {
      // Handle deletion of local legacy products to avoid immediate respawning
      const list = memoryCache || buildDefaultProducts();
      memoryCache = list.filter((p) => p.id !== id);
    }
  } catch (error: any) {
    console.error("Supabase error:", error);
    throw new Error(error?.message || String(error));
  }
}

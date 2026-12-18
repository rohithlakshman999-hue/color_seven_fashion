"use server";

import { revalidatePath, updateTag } from "next/cache";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

function invalidateStorefrontTags() {
  try {
    updateTag("storefront");
    updateTag("products");
    updateTag("catalog");
    updateTag("settings");
    updateTag("contact");
    updateTag("homepage");
    revalidatePath("/api/storefront/bootstrap");
  } catch {
    // Ignore outside request context
  }
}

function validateSupabaseConnection() {
  if (!supabaseAdmin) {
    throw new Error("Supabase Admin not configured. Please check your environment variables.");
  }
}

export async function adminAddCategory(payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  
  // Validate required fields
  if (!payload.name || typeof payload.name !== 'string' || payload.name.trim().length === 0) {
    throw new Error("Category name is required and must be a non-empty string");
  }
  if (!payload.slug || typeof payload.slug !== 'string' || payload.slug.trim().length === 0) {
    throw new Error("Category slug is required and must be a non-empty string");
  }
  
  const { error } = await client.from("categories").insert(payload);
  if (error) throw new Error(`Failed to add category: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpdateCategory(slug: string, payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("categories").update(payload).eq("slug", slug);
  if (error) throw new Error(`Failed to update category: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminDeleteCategory(slug: string) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("categories").delete().eq("slug", slug);
  if (error) throw new Error(`Failed to delete category: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminAddBrand(payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  
  // Validate required fields
  if (!payload.name || typeof payload.name !== 'string' || payload.name.trim().length === 0) {
    throw new Error("Brand name is required and must be a non-empty string");
  }
  if (!payload.category_id || typeof payload.category_id !== 'string') {
    throw new Error("Brand category_id is required and must be a string");
  }
  
  const { error } = await client.from("brands").insert(payload);
  if (error) throw new Error(`Failed to add brand: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpdateBrand(slug: string, categoryId: string, payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("brands").update(payload).eq("slug", slug).eq("category_id", categoryId);
  if (error) throw new Error(`Failed to update brand: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminDeleteBrand(slug: string, categoryId: string) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("brands").delete().eq("slug", slug).eq("category_id", categoryId);
  if (error) throw new Error(`Failed to delete brand: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminAddProduct(payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  
  // Validate required fields
  if (!payload.name || typeof payload.name !== 'string' || payload.name.trim().length === 0) {
    throw new Error("Product name is required and must be a non-empty string");
  }
  if (!payload.category_id || typeof payload.category_id !== 'string') {
    throw new Error("Product category_id is required and must be a string");
  }
  if (!payload.brand_id || typeof payload.brand_id !== 'string') {
    throw new Error("Product brand_id is required and must be a string");
  }
  // Validate price fields
  if (payload.original_price !== undefined) {
    const origPrice = Number(payload.original_price);
    if (!Number.isFinite(origPrice) || origPrice < 0) {
      throw new Error("Original price / MRP must be a valid non-negative number");
    }
  }

  if (payload.discount_price !== undefined && payload.discount_price !== null) {
    const discPrice = Number(payload.discount_price);
    const origPrice = Number(payload.original_price ?? 0);
    if (!Number.isFinite(discPrice) || discPrice < 0) {
      throw new Error("Discounted price must be a valid non-negative number");
    }

    if (origPrice > 0) {
      if (discPrice === 0 || discPrice === origPrice) {
        payload.discount_price = origPrice;
        payload.offer_percentage = 0;
      } else if (discPrice > origPrice) {
        throw new Error("Discounted selling price must be strictly lower than the original price / MRP");
      } else {
        payload.offer_percentage = Math.round(((origPrice - discPrice) / origPrice) * 100);
      }
    }
  } else if (payload.original_price !== undefined) {
    payload.discount_price = payload.original_price;
    payload.offer_percentage = 0;
  }
  
  const { data, error } = await client.from("products").insert(payload).select("id").single();
  if (error) throw new Error(`Failed to add product: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true, id: data.id };
}

export async function adminUpdateProduct(id: string, payload: any) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  
  // Validate prices if provided
  if (payload.original_price !== undefined) {
    const origPrice = Number(payload.original_price);
    if (!Number.isFinite(origPrice) || origPrice < 0) {
      throw new Error("Original price / MRP must be a valid non-negative number");
    }
  }

  if (payload.discount_price !== undefined && payload.discount_price !== null) {
    const discPrice = Number(payload.discount_price);
    if (!Number.isFinite(discPrice) || discPrice < 0) {
      throw new Error("Discount price must be a valid non-negative number");
    }

    let origPrice = payload.original_price !== undefined ? Number(payload.original_price) : undefined;
    if (origPrice === undefined) {
      // Look up current original_price from database to cross-validate
      const { data: currentProd } = await client.from("products").select("original_price").eq("id", id).maybeSingle();
      if (currentProd) {
        origPrice = Number(currentProd.original_price);
      }
    }

    if (origPrice !== undefined && Number.isFinite(origPrice) && origPrice > 0) {
      if (discPrice === 0 || discPrice === origPrice) {
        payload.discount_price = origPrice;
        payload.offer_percentage = 0;
      } else if (discPrice > origPrice) {
        throw new Error("Discounted selling price must be strictly lower than the original price / MRP");
      } else {
        payload.offer_percentage = Math.round(((origPrice - discPrice) / origPrice) * 100);
      }
    }
  }
  
  const { error } = await client.from("products").update(payload).eq("id", id);
  if (error) throw new Error(`Failed to update product: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminDeleteProduct(id: string) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("products").delete().eq("id", id);
  if (error) throw new Error(`Failed to delete product: ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpsertProductImages(images: any[], productId: string) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  // Delete existing first
  await client.from("product_images").delete().eq("product_id", productId);
  if (images.length > 0) {
    const { error } = await client.from("product_images").insert(images);
    if (error) throw new Error(`Failed to upsert product images: ${error.message}`);
  }
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpsertProductVariants(variants: any[], productId: string) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  // Delete existing first
  await client.from("product_variants").delete().eq("product_id", productId);
  if (variants.length > 0) {
    const { error } = await client.from("product_variants").insert(variants);
    if (error) throw new Error(`Failed to upsert product variants: ${error.message}`);
  }
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminMigrateData(payload: { categories: any[]; brands: any[]; products: any[] }) {
  if (!supabaseAdmin) return { success: false, error: "Supabase Admin not configured" };

  try {
    // 1. Categories
    for (const c of payload.categories) {
      const { data } = await supabaseAdmin.from("categories").select("slug").eq("slug", c.slug).maybeSingle();
      if (!data) {
        await supabaseAdmin.from("categories").insert(c);
      }
    }

    // Refresh UUIDs
    const { data: catRows } = await supabaseAdmin.from("categories").select("id, slug");
    const categorySlugToUuid = new Map<string, string>();
    catRows?.forEach(r => categorySlugToUuid.set(r.slug, r.id));

    // 2. Brands
    for (const b of payload.brands) {
      const categoryId = categorySlugToUuid.get(b.category_id);
      if (categoryId) {
        const { data } = await supabaseAdmin.from("brands").select("slug").eq("slug", b.slug).eq("category_id", categoryId).maybeSingle();
        if (!data) {
          const newBrand = { ...b, category_id: categoryId };
          await supabaseAdmin.from("brands").insert(newBrand);
        }
      }
    }

    // Refresh Brands UUIDs
    const { data: brandRows } = await supabaseAdmin.from("brands").select("id, name, category_id");

    // 3. Products
    for (const p of payload.products) {
      const catUuid = categorySlugToUuid.get(p.category_slug);
      const brandRow = brandRows?.find(r => r.name === p.brand_name && r.category_id === catUuid);
      
      if (catUuid && brandRow) {
        const { data } = await supabaseAdmin.from("products").select("slug").eq("name", p.name).maybeSingle();
        if (!data) {
          const productPayload = {
            ...p.product_data,
            category_id: catUuid,
            brand_id: brandRow.id,
          };
          const { data: insertedProduct } = await supabaseAdmin.from("products").insert(productPayload).select("id").single();
          
          if (insertedProduct) {
            if (p.images && p.images.length > 0) {
              const imageInserts = p.images.map((imgUrl: string, idx: number) => ({
                product_id: insertedProduct.id,
                image_url: imgUrl,
                display_order: idx,
                is_main: idx === 0
              }));
              await supabaseAdmin.from("product_images").insert(imageInserts);
            }
            if (p.variants && p.variants.length > 0) {
              const variantInserts = p.variants.map((v: any) => ({
                ...v,
                product_id: insertedProduct.id,
                sku: `SKU-${insertedProduct.id}-${Math.random().toString(36).slice(2, 6)}`
              }));
              await supabaseAdmin.from("product_variants").insert(variantInserts);
            }
          }
        }
      }
    }

    invalidateStorefrontTags();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}


export async function adminUpdateProductStock(productId: string, totalStock: number) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const safeTotal = Math.max(0, Math.round(Number(totalStock) || 0));

  const { data: variants, error: fetchErr } = await client
    .from("product_variants")
    .select("id")
    .eq("product_id", productId)
    .order("created_at", { ascending: true });

  if (fetchErr) {
    throw new Error(`Failed to fetch variants: ${fetchErr.message}`);
  }

  if (!variants || variants.length === 0) {
    const { error: insErr } = await client.from("product_variants").insert({
      product_id: productId,
      size: "One Size",
      color: "Default",
      sku: `SKU-${productId}-0-${Math.random().toString(36).slice(2, 6)}`,
      stock_quantity: safeTotal,
      stock_status: safeTotal > 0 ? "in_stock" : "out_of_stock",
    });
    if (insErr) throw new Error(`Failed to create product variant stock: ${insErr.message}`);
    invalidateStorefrontTags();
    return { success: true };
  }

  const count = variants.length;
  const baseQty = Math.floor(safeTotal / count);
  const remainder = safeTotal % count;

  for (let i = 0; i < count; i += 1) {
    const qty = i < remainder ? baseQty + 1 : baseQty;
    const { error: updErr } = await client
      .from("product_variants")
      .update({
        stock_quantity: qty,
        stock_status: qty > 0 ? "in_stock" : "out_of_stock",
      })
      .eq("id", variants[i].id);
    if (updErr) throw new Error(`Failed to update variant stock: ${updErr.message}`);
  }

  invalidateStorefrontTags();
  return { success: true };
}

export async function adminResolveCategoryAndBrandIds(
  targetCategory: string,
  targetBrand: string
): Promise<{ category_id: string; brand_id: string }> {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const isUuid = (s?: string | null) =>
    Boolean(s && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s));

  const catSlugBase = targetCategory.trim().toLowerCase().replace(/\s+/g, "-");
  let catId: string | null = null;

  if (isUuid(targetCategory)) {
    const { data } = await client.from("categories").select("id").eq("id", targetCategory).maybeSingle();
    if (data?.id) catId = String(data.id);
  }
  if (!catId) {
    const { data } = await client
      .from("categories")
      .select("id")
      .eq("slug", catSlugBase)
      .limit(1)
      .maybeSingle();
    if (data?.id) catId = String(data.id);
  }
  if (!catId) {
    const { data } = await client
      .from("categories")
      .select("id")
      .ilike("name", targetCategory.trim())
      .limit(1)
      .maybeSingle();
    if (data?.id) catId = String(data.id);
  }
  if (!catId) {
    const { data: created, error } = await client
      .from("categories")
      .insert({
        name: targetCategory.trim(),
        slug: `${catSlugBase}-${Math.random().toString(36).slice(2, 6)}`,
        description: `Category for ${targetCategory.trim()}`,
      })
      .select("id")
      .single();
    if (error || !created?.id) {
      throw new Error(`Failed to resolve category "${targetCategory}": ${error?.message || "Unknown"}`);
    }
    catId = String(created.id);
  }

  const brandNameClean = targetBrand.trim();
  const brandSlugBase = brandNameClean.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
  let brandId: string | null = null;

  if (isUuid(targetBrand)) {
    const { data } = await client.from("brands").select("id").eq("id", targetBrand).maybeSingle();
    if (data?.id) brandId = String(data.id);
  }
  if (!brandId) {
    const { data } = await client
      .from("brands")
      .select("id")
      .eq("category_id", catId)
      .eq("slug", brandSlugBase)
      .limit(1)
      .maybeSingle();
    if (data?.id) brandId = String(data.id);
  }
  if (!brandId) {
    const { data } = await client
      .from("brands")
      .select("id")
      .eq("category_id", catId)
      .ilike("name", brandNameClean)
      .limit(1)
      .maybeSingle();
    if (data?.id) brandId = String(data.id);
  }
  if (!brandId) {
    const { data } = await client
      .from("brands")
      .select("id")
      .eq("slug", brandSlugBase)
      .limit(1)
      .maybeSingle();
    if (data?.id) brandId = String(data.id);
  }
  if (!brandId) {
    const { data: created, error } = await client
      .from("brands")
      .insert({
        name: brandNameClean,
        slug: brandSlugBase || `brand-${Date.now()}`,
        category_id: catId,
        description: `Brand ${brandNameClean}`,
        is_active: true,
      })
      .select("id")
      .single();
    if (error || !created?.id) {
      throw new Error(`Failed to create brand "${brandNameClean}": ${error?.message || "Unknown"}`);
    }
    brandId = String(created.id);
  }

  invalidateStorefrontTags();
  return { category_id: catId, brand_id: brandId };
}

export async function adminUpsertSiteSetting(key: string, value: Record<string, unknown>) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("site_settings").upsert(
    {
      setting_key: key,
      setting_value: value,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "setting_key" }
  );
  if (error) throw new Error(`Failed to save setting "${key}": ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpsertHomepageContent(
  sectionName: string,
  sectionContent: Record<string, unknown>
) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const { error } = await client.from("homepage_content").upsert(
    {
      section_name: sectionName,
      content: sectionContent,
      is_active: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "section_name" }
  );
  if (error) throw new Error(`Failed to save homepage section "${sectionName}": ${error.message}`);
  invalidateStorefrontTags();
  return { success: true };
}

export async function adminUpsertContactInfo(info: Record<string, unknown>) {
  validateSupabaseConnection();
  const client = supabaseAdmin!;
  const payload = {
    ...info,
    is_active: true,
    updated_at: new Date().toISOString(),
  };

  let existingId = typeof info.id === "string" && info.id ? info.id : null;
  if (!existingId) {
    const { data: existing } = await client
      .from("contact_info")
      .select("id")
      .eq("is_active", true)
      .limit(1)
      .maybeSingle();
    if (existing?.id) existingId = String(existing.id);
  }

  if (existingId) {
    const updatePayload = { ...payload };
    delete (updatePayload as Record<string, unknown>).id;
    const { error } = await client
      .from("contact_info")
      .update(updatePayload)
      .eq("id", existingId);
    if (error) throw new Error(`Failed to update contact info: ${error.message}`);
  } else {
    const { error } = await client.from("contact_info").insert(payload);
    if (error) throw new Error(`Failed to save contact info: ${error.message}`);
  }

  invalidateStorefrontTags();
  return { success: true };
}

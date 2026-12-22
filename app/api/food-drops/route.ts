import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { validateFoodDropUnits, validateFoodDropEditUnits, validateFoodDropMaxPerCustomer } from "@/lib/food-drops";
import { canCreateFoodDrop, extractPlanCode, getIstMidnightDate } from "@/lib/plans";
import { callerFromRequest } from "@/lib/product-image-server";

/** Only the store's own staff, Operations or Super Admin may change that store's Food Drops. */
async function authorise(request: Request, vendorId: string): Promise<NextResponse | null> {
  const caller = await callerFromRequest(request);
  if (!caller) return NextResponse.json({ error: "Sign in to manage Food Drops." }, { status: 401 });
  const allowed = caller.role === "admin" || caller.role === "operations" || (caller.role === "vendor" && caller.vendorId === vendorId);
  if (!allowed) return NextResponse.json({ error: "You can only manage Food Drops for your own store." }, { status: 403 });
  return null;
}

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const isMissingOptionalDropCol = (err: { message?: string } | null | undefined) =>
  Boolean(err && /image_url|max_quantity_per_customer/i.test(err.message || ""));

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const vendorId = searchParams.get("vendorId");
    const admin = getAdminClient();
    if (!admin) return NextResponse.json({ drops: [] });

    const baseColumns = "id,vendor_id,product_id,title,description,drop_price,original_price,total_quantity,remaining_quantity,starts_at,ends_at,status";
    const columns = `${baseColumns},image_url,max_quantity_per_customer`;

    const runQuery = async (cols: string) => {
      let query = admin.from("food_drops").select(cols);
      if (vendorId) {
        query = query.eq("vendor_id", vendorId).order("created_at", { ascending: false });
      } else {
        query = query.eq("status", "active").gt("ends_at", new Date().toISOString()).order("ends_at", { ascending: true });
      }
      return query;
    };

    let res = await runQuery(columns);
    if (isMissingOptionalDropCol(res.error)) {
      res = await runQuery(`${baseColumns},image_url`);
      if (isMissingOptionalDropCol(res.error)) res = await runQuery(baseColumns);
    }
    if (res.error) return NextResponse.json({ error: res.error.message }, { status: 500 });
    return NextResponse.json({ drops: res.data ?? [] });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { vendorId, productId, title, description, imageUrl, dropPrice, originalPrice, totalQuantity, maxQuantityPerCustomer, startsAt, endsAt } = body;

    if (!vendorId || !productId) {
      return NextResponse.json({ error: "Vendor ID and Product ID are required." }, { status: 400 });
    }

    const startDate = startsAt ? new Date(startsAt) : new Date();
    const endDate = endsAt ? new Date(endsAt) : new Date(startDate.getTime() + 7 * 24 * 60 * 60_000);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate.getTime() <= startDate.getTime()) {
      return NextResponse.json({ error: "End date and time must be after start date and time." }, { status: 400 });
    }

    const admin = getAdminClient();
    if (!admin) {
      const mockStock = Number(body.productStock ?? 0);
      const mockName = String(body.productName ?? "Product");
      const validation = validateFoodDropUnits(totalQuantity, mockStock, mockName);
      if (!validation.valid) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }
      const limitValidation = validateFoodDropMaxPerCustomer(maxQuantityPerCustomer, validation.quantity!);
      if (!limitValidation.valid) {
        return NextResponse.json({ error: limitValidation.error }, { status: 400 });
      }
      return NextResponse.json({
        success: true,
        drop: {
          id: `drop-${Date.now()}`,
          vendorId,
          productId,
          title: title || `${mockName} — Special Discount`,
          imageUrl: imageUrl || undefined,
          dropPrice: Number(dropPrice || 0),
          originalPrice: Number(originalPrice || 0),
          totalQuantity: validation.quantity,
          remainingQuantity: validation.quantity,
          maxQuantityPerCustomer: limitValidation.maxPerCustomer,
          startsAt: startDate.toISOString(),
          endsAt: endDate.toISOString(),
          status: "active",
        },
      }, { status: 201 });
    }

    const { data: vendor, error: vErr } = await admin
      .from("vendors")
      .select("id, plan_id, vendor_plans(code)")
      .eq("id", vendorId)
      .maybeSingle();

    if (vErr || !vendor) {
      return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
    }

    const denied = await authorise(request, vendorId);
    if (denied) return denied;

    const planCode = extractPlanCode(vendor.vendor_plans) || "crave";
    const istMidnight = getIstMidnightDate();
    const { count } = await admin
      .from("food_drops")
      .select("id", { count: "exact", head: true })
      .eq("vendor_id", vendorId)
      .gte("created_at", istMidnight.toISOString());

    const planCheck = canCreateFoodDrop(planCode, count || 0);
    if (!planCheck.allowed) {
      return NextResponse.json({ error: planCheck.message }, { status: 403 });
    }

    const { data: product, error: pErr } = await admin
      .from("vendor_menu_items")
      .select("id, name, stock_quantity, active")
      .eq("id", productId)
      .eq("vendor_id", vendorId)
      .maybeSingle();

    if (pErr || !product) {
      return NextResponse.json({ error: "Product not found." }, { status: 404 });
    }

    const stock = Number(product.stock_quantity ?? 0);
    const validation = validateFoodDropUnits(totalQuantity, stock, product.name);
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const validQty = validation.quantity!;
    const limitValidation = validateFoodDropMaxPerCustomer(maxQuantityPerCustomer, validQty);
    if (!limitValidation.valid) {
      return NextResponse.json({ error: limitValidation.error }, { status: 400 });
    }
    const validMaxPerCustomer = limitValidation.maxPerCustomer!;
    const { data: updatedProd, error: stockErr } = await admin
      .from("vendor_menu_items")
      .update({ stock_quantity: stock - validQty, updated_at: new Date().toISOString() })
      .eq("id", productId)
      .gte("stock_quantity", validQty)
      .select("stock_quantity")
      .maybeSingle();

    if (stockErr || !updatedProd) {
      return NextResponse.json({ error: "Could not reserve stock for this discount." }, { status: 409 });
    }

    const basePayload = {
      vendor_id: vendorId,
      product_id: productId,
      title: String(title || `${product.name} — Special Discount`).trim(),
      description: description ? String(description).trim() : null,
      drop_price: Number(dropPrice || 0),
      original_price: Number(originalPrice || 0),
      total_quantity: validQty,
      remaining_quantity: validQty,
      starts_at: startDate.toISOString(),
      ends_at: endDate.toISOString(),
      status: "active",
    };
    let created = await admin
      .from("food_drops")
      .insert({ ...basePayload, max_quantity_per_customer: validMaxPerCustomer, ...(imageUrl ? { image_url: String(imageUrl) } : {}) })
      .select("*")
      .single();
    if (isMissingOptionalDropCol(created.error)) {
      created = await admin
        .from("food_drops")
        .insert({ ...basePayload, ...(imageUrl ? { image_url: String(imageUrl) } : {}) })
        .select("*")
        .single();
      if (isMissingOptionalDropCol(created.error)) {
        created = await admin.from("food_drops").insert(basePayload).select("*").single();
      }
    }

    if (created.error || !created.data) {
      await admin.from("vendor_menu_items").update({ stock_quantity: stock }).eq("id", productId);
      return NextResponse.json({ error: created.error?.message || "Could not create discount." }, { status: 500 });
    }

    return NextResponse.json({ success: true, drop: created.data }, { status: 201 });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    const { dropId, title, imageUrl, dropPrice, totalQuantity, maxQuantityPerCustomer, startsAt, endsAt } = body;
    if (!dropId) return NextResponse.json({ error: "Drop ID is required." }, { status: 400 });

    const admin = getAdminClient();
    if (!admin) return NextResponse.json({ success: true });

    const { data: drop, error: fetchErr } = await admin.from("food_drops").select("*").eq("id", dropId).maybeSingle();
    if (fetchErr || !drop) return NextResponse.json({ error: "Discounted offer not found." }, { status: 404 });
    const deniedEdit = await authorise(request, String(drop.vendor_id));
    if (deniedEdit) return deniedEdit;

    const { data: prod, error: pErr } = await admin.from("vendor_menu_items").select("id, name, stock_quantity").eq("id", drop.product_id).maybeSingle();
    if (pErr || !prod) return NextResponse.json({ error: "Product not found." }, { status: 404 });

    let newQty = drop.total_quantity;
    let newRemaining = drop.remaining_quantity;
    if (totalQuantity !== undefined) {
      const claimed = drop.total_quantity - drop.remaining_quantity;
      const validation = validateFoodDropEditUnits(totalQuantity, drop.total_quantity, claimed, prod.stock_quantity ?? 0, prod.name);
      if (!validation.valid) return NextResponse.json({ error: validation.error }, { status: 400 });
      newQty = validation.quantity!;
      const diff = validation.additionalUnits ?? 0;
      const stock = Number(prod.stock_quantity ?? 0);
      if (diff > 0) {
        await admin.from("vendor_menu_items").update({ stock_quantity: stock - diff, updated_at: new Date().toISOString() }).eq("id", drop.product_id);
      } else if (diff < 0) {
        await admin.from("vendor_menu_items").update({ stock_quantity: stock + (-diff), updated_at: new Date().toISOString() }).eq("id", drop.product_id);
      }
      newRemaining = drop.remaining_quantity + diff;
    }

    const effectiveLimitInput = maxQuantityPerCustomer !== undefined
      ? maxQuantityPerCustomer
      : (drop.max_quantity_per_customer ?? newQty);
    const limitCheck = validateFoodDropMaxPerCustomer(effectiveLimitInput, newQty);
    if (!limitCheck.valid) return NextResponse.json({ error: limitCheck.error }, { status: 400 });

    const updates: Record<string, unknown> = {
      total_quantity: newQty,
      remaining_quantity: newRemaining,
      max_quantity_per_customer: limitCheck.maxPerCustomer!,
      updated_at: new Date().toISOString(),
    };
    if (title) updates.title = String(title).trim();
    if (typeof dropPrice === "number") updates.drop_price = dropPrice;
    if (startsAt) updates.starts_at = new Date(startsAt).toISOString();
    if (endsAt) updates.ends_at = new Date(endsAt).toISOString();
    if (imageUrl !== undefined) updates.image_url = imageUrl || null;

    let updated = await admin.from("food_drops").update(updates).eq("id", dropId).select("*").single();
    if (isMissingOptionalDropCol(updated.error)) {
      const rest = { ...updates };
      if (/max_quantity_per_customer/i.test(updated.error?.message || "")) delete rest.max_quantity_per_customer;
      if (/image_url/i.test(updated.error?.message || "")) delete rest.image_url;
      updated = await admin.from("food_drops").update(rest).eq("id", dropId).select("*").single();
    }
    if (updated.error) return NextResponse.json({ error: updated.error.message }, { status: 500 });
    return NextResponse.json({ success: true, drop: updated.data });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const dropId = searchParams.get("id");
    if (!dropId) return NextResponse.json({ error: "Drop ID is required." }, { status: 400 });

    const admin = getAdminClient();
    if (!admin) return NextResponse.json({ success: true });

    const { data: drop, error: fetchErr } = await admin.from("food_drops").select("id, vendor_id, product_id, remaining_quantity, status").eq("id", dropId).maybeSingle();
    if (fetchErr || !drop) return NextResponse.json({ error: "Discounted offer not found." }, { status: 404 });
    const deniedCancel = await authorise(request, String(drop.vendor_id));
    if (deniedCancel) return deniedCancel;

    if (drop.status !== "cancelled" && drop.remaining_quantity > 0) {
      const { data: prod } = await admin.from("vendor_menu_items").select("stock_quantity").eq("id", drop.product_id).maybeSingle();
      if (prod) {
        await admin.from("vendor_menu_items").update({ stock_quantity: (prod.stock_quantity ?? 0) + drop.remaining_quantity, updated_at: new Date().toISOString() }).eq("id", drop.product_id);
      }
    }

    await admin.from("food_drops").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", dropId);
    return NextResponse.json({ success: true, refundedQuantity: drop.remaining_quantity });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Internal server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { maxFoodDropPurchaseLimitMessage } from "@/lib/food-drops";

export type FoodDropOrderItemQty = { dropId: string; quantity: number };

export type FoodDropServerValidationResult =
  | { ok: true }
  | { ok: false; status: number; reason: "unavailable" | "sold_out" | "insufficient_stock" | "limit_exceeded"; message: string };

const isMissingLimitOrClaimCol = (err: { message?: string; code?: string } | null | undefined) =>
  Boolean(err && /max_quantity_per_customer|food_drop_id|order_id|schema cache|does not exist/i.test(err.message || ""));

/**
 * Loads confirmed Food Drop unit counts previously purchased by `customerId`.
 * Uses `food_drop_claims` (excluding the current `excludeOrderId` if passed),
 * so abandoned / pending / failed / cancelled orders never count against the customer's limit.
 */
export async function getCustomerPurchasedFoodDropQuantities(
  admin: SupabaseClient,
  customerId: string,
  dropIds?: string[],
  excludeOrderId?: string,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (!customerId) return counts;
  if (dropIds && !dropIds.length) return counts;

  let query = admin
    .from("food_drop_claims")
    .select("drop_id,quantity,order_id")
    .eq("customer_id", customerId);
  if (dropIds?.length) query = query.in("drop_id", dropIds);

  const res = await query;
  if (isMissingLimitOrClaimCol(res.error)) {
    let fbQuery = admin.from("food_drop_claims").select("drop_id,quantity").eq("customer_id", customerId);
    if (dropIds?.length) fbQuery = fbQuery.in("drop_id", dropIds);
    const fb = await fbQuery;
    if (fb.error) return counts;
    for (const row of fb.data || []) {
      const id = String((row as { drop_id?: string }).drop_id || "");
      const qty = Math.max(0, Number((row as { quantity?: number }).quantity || 0));
      if (id) counts[id] = (counts[id] || 0) + qty;
    }
    return counts;
  }

  if (res.error) return counts;
  for (const row of (res.data || []) as Array<{ drop_id?: string; quantity?: number; order_id?: string | null }>) {
    if (excludeOrderId && row.order_id && String(row.order_id) === excludeOrderId) continue;
    const id = String(row.drop_id || "");
    const qty = Math.max(0, Number(row.quantity || 0));
    if (id) counts[id] = (counts[id] || 0) + qty;
  }
  return counts;
}

/**
 * Extracts aggregated `(dropId, quantity)` entries associated with an `orderId`
 * from `order_items.food_drop_id`, falling back cleanly to `orders.food_drop_id`
 * or `product_schedules.food_drop_id` when needed.
 */
export async function extractOrderFoodDropQuantities(
  admin: SupabaseClient,
  orderId: string,
): Promise<{ customerId: string; vendorId: string; items: FoodDropOrderItemQty[] } | null> {
  let orderQuery = await admin
    .from("orders")
    .select("id,customer_id,vendor_id,schedule_id,food_drop_id")
    .eq("id", orderId)
    .maybeSingle();

  if (isMissingLimitOrClaimCol(orderQuery.error)) {
    orderQuery = await admin
      .from("orders")
      .select("id,customer_id,vendor_id,schedule_id")
      .eq("id", orderId)
      .maybeSingle() as typeof orderQuery;
  }
  const order = orderQuery.data as { id?: string; customer_id?: string; vendor_id?: string; schedule_id?: string | null; food_drop_id?: string | null } | null;
  if (!order?.id || !order.customer_id) return null;

  let itemsQuery = await admin
    .from("order_items")
    .select("food_drop_id,quantity")
    .eq("order_id", orderId);

  if (isMissingLimitOrClaimCol(itemsQuery.error)) {
    itemsQuery = await admin
      .from("order_items")
      .select("quantity")
      .eq("order_id", orderId) as typeof itemsQuery;
  }

  let scheduleDropId: string | null = null;
  if (order.schedule_id) {
    const sched = await admin
      .from("product_schedules")
      .select("food_drop_id")
      .eq("id", String(order.schedule_id))
      .maybeSingle();
    if (!sched.error && sched.data?.food_drop_id) {
      scheduleDropId = String(sched.data.food_drop_id);
    }
  }

  const dropTotals = new Map<string, number>();
  const rows = (itemsQuery.data || []) as Array<{ food_drop_id?: string | null; quantity?: number | null }>;
  for (const row of rows) {
    const dropId = row.food_drop_id ? String(row.food_drop_id) : (order.food_drop_id ? String(order.food_drop_id) : scheduleDropId);
    if (!dropId) continue;
    const qty = Math.max(1, Math.round(Number(row.quantity || 1)));
    dropTotals.set(dropId, (dropTotals.get(dropId) || 0) + qty);
  }

  return {
    customerId: String(order.customer_id),
    vendorId: String(order.vendor_id || ""),
    items: [...dropTotals.entries()].map(([dropId, quantity]) => ({ dropId, quantity })),
  };
}

/**
 * Validates stock availability and per-customer cumulative purchase limit
 * before adding to cart, checking out, or initiating Razorpay payment.
 * Does NOT deduct stock.
 */
export async function validateFoodDropPurchaseBeforePayment(
  admin: SupabaseClient,
  input: {
    customerId: string;
    items: FoodDropOrderItemQty[];
    excludeOrderId?: string;
    requireActiveWindow?: boolean;
  },
): Promise<FoodDropServerValidationResult> {
  if (!input.items.length) return { ok: true };

  const aggregated = new Map<string, number>();
  for (const item of input.items) {
    if (!item.dropId) continue;
    const qty = Number(item.quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      return { ok: false, status: 400, reason: "insufficient_stock", message: "Quantity must be a positive whole number." };
    }
    aggregated.set(item.dropId, (aggregated.get(item.dropId) || 0) + qty);
  }

  const dropIds = [...aggregated.keys()];
  if (!dropIds.length) return { ok: true };

  let dropRes = await admin
    .from("food_drops")
    .select("id,title,total_quantity,remaining_quantity,max_quantity_per_customer,starts_at,ends_at,status")
    .in("id", dropIds);

  if (isMissingLimitOrClaimCol(dropRes.error)) {
    dropRes = await admin
      .from("food_drops")
      .select("id,title,total_quantity,remaining_quantity,starts_at,ends_at,status")
      .in("id", dropIds) as typeof dropRes;
  }
  if (dropRes.error) throw dropRes.error;

  const dropMap = new Map((dropRes.data || []).map((row) => [String((row as { id: string }).id), row as Record<string, unknown>]));
  const purchasedMap = await getCustomerPurchasedFoodDropQuantities(admin, input.customerId, dropIds, input.excludeOrderId);
  const nowMs = Date.now();

  for (const [dropId, requestedQty] of aggregated.entries()) {
    const drop = dropMap.get(dropId);
    if (!drop || drop.status !== "active") {
      return { ok: false, status: 409, reason: "unavailable", message: "This Food Drop is no longer available." };
    }
    if (input.requireActiveWindow !== false) {
      const startMs = new Date(String(drop.starts_at || 0)).getTime();
      const endMs = new Date(String(drop.ends_at || 0)).getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || nowMs < startMs || nowMs >= endMs) {
        return { ok: false, status: 409, reason: "unavailable", message: "This Food Drop window has ended or has not started yet." };
      }
    }

    const totalQty = Math.max(1, Number(drop.total_quantity || 1));
    const remainingQty = Math.max(0, Number(drop.remaining_quantity || 0));
    const maxPerCustomer = Math.max(1, Number(drop.max_quantity_per_customer ?? totalQty));
    const priorQty = Math.max(0, Number(purchasedMap[dropId] || 0));

    if (priorQty + requestedQty > maxPerCustomer) {
      return {
        ok: false,
        status: 409,
        reason: "limit_exceeded",
        message: maxFoodDropPurchaseLimitMessage(maxPerCustomer),
      };
    }

    if (remainingQty <= 0) {
      return { ok: false, status: 409, reason: "sold_out", message: "This Food Drop is Sold Out." };
    }

    if (requestedQty > remainingQty) {
      return {
        ok: false,
        status: 409,
        reason: "insufficient_stock",
        message: `Only ${remainingQty} unit(s) remaining in this Food Drop.`,
      };
    }
  }

  return { ok: true };
}

async function attemptRazorpayRefund(razorpayPaymentId: string): Promise<boolean> {
  const keyId = process.env.RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret || !razorpayPaymentId || razorpayPaymentId.startsWith("SIM-")) return false;
  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const resp = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/refund`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({ notes: { reason: "food_drop_stock_or_limit_unavailable" } }),
      signal: AbortSignal.timeout(8000),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function markFoodDropConflictAndRefund(
  admin: SupabaseClient,
  input: {
    orderId: string;
    customerId: string;
    reasonMessage: string;
    razorpayPaymentId?: string;
  },
) {
  const nowIso = new Date().toISOString();
  const refunded = input.razorpayPaymentId ? await attemptRazorpayRefund(input.razorpayPaymentId) : false;

  await admin
    .from("payments")
    .update({
      status: refunded ? "refunded" : "failed",
      ...(input.razorpayPaymentId ? { provider_reference: input.razorpayPaymentId } : {}),
      updated_at: nowIso,
    })
    .eq("order_id", input.orderId)
    .in("status", ["pending", "created"]);

  await admin
    .from("orders")
    .update({ status: "payment_failed", updated_at: nowIso })
    .eq("id", input.orderId)
    .in("status", ["awaiting_payment", "awarded"]);

  await admin.from("notifications").insert({
    recipient_id: input.customerId,
    kind: "payment",
    title: "Food Drop order could not be confirmed",
    body: `${input.reasonMessage}${refunded ? " Your payment has been refunded automatically." : " If an amount was debited, it will be refunded."}`,
    entity_type: "order",
    entity_id: input.orderId,
  }).then(() => null, () => null);
}

/**
 * Atomically finalizes Food Drop stock deduction and purchase-limit claim recording
 * ONLY upon confirmed payment. Idempotent across repeated payment callbacks / webhooks.
 */
export async function finalizeFoodDropOrderPayment(
  admin: SupabaseClient,
  orderId: string,
  options?: { razorpayPaymentId?: string },
): Promise<{ ok: true; deductedUnits: number } | { ok: false; reason: string; message: string }> {
  const info = await extractOrderFoodDropQuantities(admin, orderId);
  if (!info || !info.items.length) {
    return { ok: true, deductedUnits: 0 };
  }

  // Primary path: atomic PL/pgSQL transaction with row-level locks & unique claim guard
  const rpcRes = await admin.rpc("finalize_food_drop_order_payment", { p_order_id: orderId });
  if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object") {
    const data = rpcRes.data as { ok?: boolean; reason?: string; message?: string; deductedUnits?: number };
    if (data.ok) {
      return { ok: true, deductedUnits: Number(data.deductedUnits || 0) };
    }
    const reason = String(data.reason || "unavailable");
    const message = String(data.message || "Food Drop stock is no longer available.");
    await markFoodDropConflictAndRefund(admin, {
      orderId,
      customerId: info.customerId,
      reasonMessage: message,
      razorpayPaymentId: options?.razorpayPaymentId,
    });
    return { ok: false, reason, message };
  }

  // Fallback path if RPC migration has not yet been applied
  const validation = await validateFoodDropPurchaseBeforePayment(admin, {
    customerId: info.customerId,
    items: info.items,
    excludeOrderId: orderId,
    requireActiveWindow: false,
  });
  if (!validation.ok) {
    await markFoodDropConflictAndRefund(admin, {
      orderId,
      customerId: info.customerId,
      reasonMessage: validation.message,
      razorpayPaymentId: options?.razorpayPaymentId,
    });
    return { ok: false, reason: validation.reason, message: validation.message };
  }

  let totalDeducted = 0;
  for (const item of info.items) {
    const existingClaim = await admin
      .from("food_drop_claims")
      .select("id")
      .eq("order_id", orderId)
      .eq("drop_id", item.dropId)
      .maybeSingle();
    if (existingClaim.data?.id) continue;

    const { data: dropRow } = await admin
      .from("food_drops")
      .select("id,drop_price,remaining_quantity")
      .eq("id", item.dropId)
      .maybeSingle();

    const rem = Number(dropRow?.remaining_quantity || 0);
    if (!dropRow || rem < item.quantity) {
      const msg = rem <= 0 ? "This Food Drop is Sold Out." : `Only ${rem} unit(s) remaining in this Food Drop.`;
      await markFoodDropConflictAndRefund(admin, {
        orderId,
        customerId: info.customerId,
        reasonMessage: msg,
        razorpayPaymentId: options?.razorpayPaymentId,
      });
      return { ok: false, reason: "insufficient_stock", message: msg };
    }

    const updated = await admin
      .from("food_drops")
      .update({ remaining_quantity: rem - item.quantity, updated_at: new Date().toISOString() })
      .eq("id", item.dropId)
      .eq("remaining_quantity", rem)
      .select("id")
      .maybeSingle();

    if (updated.error || !updated.data?.id) {
      const msg = "This Food Drop sold out while your payment was being processed.";
      await markFoodDropConflictAndRefund(admin, {
        orderId,
        customerId: info.customerId,
        reasonMessage: msg,
        razorpayPaymentId: options?.razorpayPaymentId,
      });
      return { ok: false, reason: "insufficient_stock", message: msg };
    }

    const claimInsert = await admin.from("food_drop_claims").insert({
      drop_id: item.dropId,
      customer_id: info.customerId,
      order_id: orderId,
      quantity: item.quantity,
      unit_price: Number(dropRow.drop_price || 0),
      total_price: Number(dropRow.drop_price || 0) * item.quantity,
    });
    if (claimInsert.error && /order_id/i.test(claimInsert.error.message || "")) {
      await admin.from("food_drop_claims").insert({
        drop_id: item.dropId,
        customer_id: info.customerId,
        quantity: item.quantity,
        unit_price: Number(dropRow.drop_price || 0),
        total_price: Number(dropRow.drop_price || 0) * item.quantity,
      });
    }
    totalDeducted += item.quantity;
  }

  return { ok: true, deductedUnits: totalDeducted };
}

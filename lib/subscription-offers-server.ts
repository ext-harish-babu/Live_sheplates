import { getIstDateKeyFromValue } from "./plans.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { benefits, offerEnd, offerError } from "./subscription-offers.ts";

type Purchase = {
  vendor_id: string; user_id: string; billing_cycle: string; change_type: string;
  effective_from?: string | null;
};

export async function checkOffer(db: SupabaseClient, code: string, purchase: Purchase, now: Date) {
  const { data: offer, error } = await db.from("vendor_subscription_offers").select("*").eq("code", code).maybeSingle();
  if (error) throw error;
  if (!offer) return { error: "Unknown offer code." };
  const vendor = await db.from("vendors").select("owner_id,period_end,subscription_expires_at,subscription_started_at,billing_status,activated_at")
    .eq("id", purchase.vendor_id).single();
  if (vendor.error) throw vendor.error;
  const v = vendor.data;
  if (v.owner_id !== purchase.user_id) return { error: "Vendor ownership mismatch." };
  const currentEnd = v.period_end || v.subscription_expires_at;
  let firstPurchase = false;
  if (code === "WELCOME2027" && purchase.change_type === "onboarding" && !currentEnd &&
      !v.subscription_started_at && !v.activated_at && v.billing_status !== "paid") {
    const prior = await db.from("vendor_subscription_payments").select("id")
      .eq("vendor_id", purchase.vendor_id).eq("status", "paid").limit(1);
    if (prior.error) throw prior.error;
    firstPurchase = !prior.data.length;
  }
  const reason = offerError(offer, purchase.billing_cycle, firstPurchase, now);
  if (reason) return { error: reason };
  const start = purchase.change_type === "onboarding" ? purchase.effective_from : currentEnd;
  const anchor = start && Date.parse(start) > now.getTime() ? start : now.toISOString();
  const end = offerEnd(code, anchor);
  if (Date.parse(end) <= Date.parse(anchor)) return { error: "Subscription starts after this offer ends." };
  return { offer, firstPurchase, end };
}

function isMissingOfferSchemaError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "");
  return (
    code === "42703" ||
    code === "42P01" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    /offer_code|vendor_subscription_offers/i.test(msg)
  );
}

// The draft precedes the vendor row. Revalidate against the actual vendor
// when Operations issues a link, including links opened directly from email.
export async function onboardingOffer(db: SupabaseClient, purchase: Purchase, now: Date) {
  const previous = await db.from("vendor_subscription_payments").select("offer_code")
    .eq("vendor_id", purchase.vendor_id).eq("user_id", purchase.user_id).eq("change_type", "onboarding")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (previous.error) {
    if (isMissingOfferSchemaError(previous.error)) return null;
    throw previous.error;
  }
  let code = previous.data?.offer_code;
  if (!previous.data) {
    const draft = await db.from("vendor_onboarding_drafts").select("vendor_id,details_json")
      .eq("user_id", purchase.user_id).maybeSingle();
    if (draft.error) throw draft.error;
    if (!draft.data?.vendor_id || draft.data.vendor_id === purchase.vendor_id)
      code = draft.data?.details_json?.subscriptionOffer;
  }
  if (!code) return null;
  try {
    const result = await checkOffer(db, code, purchase, now);
    return result.error ? null : code;
  } catch (err) {
    if (isMissingOfferSchemaError(err as { code?: string; message?: string })) return null;
    throw err;
  }
}

export async function offerAction(db: SupabaseClient, userId: string, role: string, body: Record<string, unknown>) {
  const code = String(body.code ?? "").trim().toUpperCase();
  if (body.action === "manage_offers") {
    if (role !== "admin") return { error: "Admin access required." };
    if (code) {
      const { active, starts_on, ends_on } = body;
      const date = (s: unknown) => s === null || (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s));
      if (!benefits.has(code) || typeof active !== "boolean" || !date(starts_on) || !date(ends_on) ||
          (starts_on && ends_on && starts_on > ends_on) ||
          (code === "WELCOME2027" && (!starts_on || !ends_on || ends_on > "2027-03-14"))) {
        return { error: "Check the offer dates. Welcome requires both dates and must end by 14 March 2027." };
      }
      const update = await db.from("vendor_subscription_offers").update({ active, starts_on, ends_on }).eq("code", code);
      if (update.error) throw update.error;
    }
    const rows = await db.from("vendor_subscription_offers").select("*").order("code");
    if (rows.error) throw rows.error;
    return { offers: rows.data };
  }
  if (role !== "vendor") return { error: "Vendor access required." };
  const now = new Date();
  if (body.action === "draft_offer") {
    const draft = await db.from("vendor_onboarding_drafts").select("details_json,billing_cycle,vendor_id")
      .eq("user_id", userId).single();
    if (draft.error) throw draft.error;
    if (draft.data.vendor_id || draft.data.billing_cycle !== body.cycle)
      return { error: "Refresh your application and check the billing cycle." };
    let preview = {};
    if (code) {
      const config = await db.from("vendor_subscription_offers").select("*").eq("code", code).maybeSingle();
      if (config.error) throw config.error;
      if (!config.data) return { error: "Unknown offer code." };
      const prior = await db.from("vendor_subscription_payments").select("id")
        .eq("user_id", userId).eq("status", "paid").limit(1);
      if (prior.error) throw prior.error;
      const firstPurchase = !prior.data.length;
      const error = offerError(config.data, draft.data.billing_cycle, firstPurchase, now);
      if (error) return { error };
      preview = { offer: config.data, firstPurchase, end: offerEnd(code, now.toISOString()) };
    }
    if (body.previewOnly === true) return { ok: true, ...preview };
    const saved = await db.from("vendor_onboarding_drafts")
      .update({ details_json: { ...draft.data.details_json, subscriptionOffer: code || null } })
      .eq("user_id", userId).eq("billing_cycle", draft.data.billing_cycle).is("vendor_id", null)
      .select("user_id").single();
    if (saved.error) throw saved.error;
    return { ok: true, ...preview };
  }
  const binding = body.action === "bind_offer";
  let purchase;
  if (binding || body.reference) {
    const row = await db.from("vendor_subscription_payments").select("*")
      .eq("user_id", userId).eq("payment_reference", String(body.reference || ""))
      .in("status", ["created", "pending"]).maybeSingle();
    if (row.error) throw row.error;
    purchase = row.data;
    if (!purchase || (purchase.expires_at && Date.parse(purchase.expires_at) <= now.getTime()))
      return { error: "Payment is no longer open." };
  } else {
    purchase = { vendor_id: String(body.vendorId), user_id: userId, billing_cycle: String(body.cycle), change_type: "renewal" };
  }
  const result = code ? await checkOffer(db, code, purchase, now) : {};
  if ("error" in result) return result;
  if (binding) {
    if (!code && purchase.offer_code && body.remove !== true) return { error: "An offer is already saved. Refresh to review it." };
    if (!code && !purchase.offer_code) return { ok: true };
    if ("end" in result && typeof result.end === "string" && typeof body.expectedEnd === "string" &&
        getIstDateKeyFromValue(result.end) !== getIstDateKeyFromValue(body.expectedEnd)) {
      return { error: "Expiry has changed. Remove and reapply the offer to review the new date." };
    }
    const saved = await db.from("vendor_subscription_payments").update({ offer_code: code || null })
      .eq("id", purchase.id).eq("user_id", userId).in("status", ["created", "pending"]).select("id").maybeSingle();
    if (saved.error || !saved.data) return { error: "Could not update this payment. Refresh and try again." };
  }
  return { ok: true, ...result };
}

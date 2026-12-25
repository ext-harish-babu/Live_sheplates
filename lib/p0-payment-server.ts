import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { calculatePlanBilling } from "./vendor-onboarding-config.ts";
import { normalizeIndianMobile } from "./vendor-compliance.ts";
import { isPaymentLinkExpired } from "./payment-link-expiry.ts";
import { enqueueVerifiedP0BillingSync } from "./zoho-books-sync.ts";

export type P0PaymentStatus = "awaiting_payment" | "payment_link_sent" | "paid" | "failed";

type RazorpayPaymentLinkDetails = {
  id?: string;
  status?: string;
  short_url?: string;
  order_id?: string;
  amount?: number;
  amount_paid?: number;
  reference_id?: string;
  payments?: Array<{ payment_id?: string; status?: string; amount?: number }>;
};

export function normalizeAppOrigin(rawOrigin?: string): string {
  const configured = (rawOrigin || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").trim();
  return configured.replace(/\/$/, "");
}

export function buildP0PayLandingUrl(appOrigin: string, vendorId: string, paymentReference: string): string {
  return `${normalizeAppOrigin(appOrigin)}/p0/pay?vendorId=${encodeURIComponent(vendorId)}&paymentRef=${encodeURIComponent(paymentReference)}`;
}

export async function fetchRazorpayPaymentLink(paymentLinkId: string): Promise<RazorpayPaymentLinkDetails | null> {
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret || !paymentLinkId || paymentLinkId.startsWith("plink_sim_")) return null;
  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const resp = await fetch(`https://api.razorpay.com/v1/payment_links/${encodeURIComponent(paymentLinkId)}`, {
      method: "GET",
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    return (await resp.json().catch(() => null)) as RazorpayPaymentLinkDetails | null;
  } catch {
    return null;
  }
}

export async function createP0RazorpayPaymentLink(input: {
  appOrigin: string;
  vendorId: string;
  planCode?: string;
  paymentReference: string;
  vendorName: string;
  businessEmail: string;
  contactPhone: string;
  expiresAtUnix: number;
}): Promise<{
  id: string;
  shortUrl: string;
  testMode: boolean;
  billing: ReturnType<typeof calculatePlanBilling>;
}> {
  const billing = calculatePlanBilling(input.planCode || "taster");
  const callbackUrl = buildP0PayLandingUrl(input.appOrigin, input.vendorId, input.paymentReference);
  const phoneDigits = normalizeIndianMobile(input.contactPhone) || "";
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";

  if (!keyId || !keySecret) {
    const simId = `plink_sim_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return {
      id: simId,
      shortUrl: `${callbackUrl}&paymentLinkId=${encodeURIComponent(simId)}`,
      testMode: true,
      billing,
    };
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const resp = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: billing.totalPaise,
      currency: "INR",
      accept_partial: false,
      reference_id: input.paymentReference.slice(0, 40),
      description: `Sheplates Taster (${billing.planName}) — ${input.vendorName}`.slice(0, 200),
      expire_by: input.expiresAtUnix,
      customer: {
        name: input.vendorName || "Sheplates Taster Vendor",
        email: input.businessEmail || undefined,
        contact: phoneDigits ? `+91${phoneDigits}` : undefined,
      },
      notify: { sms: Boolean(phoneDigits), email: Boolean(input.businessEmail) },
      reminder_enable: true,
      notes: {
        vendorId: input.vendorId,
        vendorKind: "p0_connect",
        planCode: billing.planCode,
        paymentReference: input.paymentReference,
      },
      callback_url: callbackUrl,
      callback_method: "get",
    }),
  });

  const json = (await resp.json().catch(() => ({}))) as {
    id?: string;
    short_url?: string;
    error?: { description?: string };
  };
  if (!resp.ok || !json.id || !json.short_url) {
    throw new Error(json.error?.description || "Could not create Razorpay payment link for Taster vendor.");
  }

  return {
    id: json.id,
    shortUrl: json.short_url,
    testMode: keyId.startsWith("rzp_test_"),
    billing,
  };
}

/**
 * Send the P0 payment landing link email using Supabase Auth (same built-in mailer
 * used by Forgot Password) so delivery works without AWS SES.
 */
export async function sendP0PaymentLinkViaSupabaseAuth(
  admin: SupabaseClient,
  input: {
    email: string;
    contactName: string;
    vendorId: string;
    redirectUrl: string;
  },
): Promise<{ sent: boolean; message: string }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return { sent: false, message: "Supabase Auth environment keys are not configured." };
  }

  try {
    // Ensure the business email has an auth user record so resetPasswordForEmail dispatches.
    const created = await admin.auth.admin.createUser({
      email: normalizedEmail,
      email_confirm: true,
      user_metadata: {
        role: "vendor",
        full_name: input.contactName || "Taster Vendor",
        p0_payment_vendor_id: input.vendorId,
      },
    });
    if (created.error && !/already|registered|exists/i.test(created.error.message)) {
      return { sent: false, message: created.error.message };
    }

    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await authClient.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo: input.redirectUrl,
    });
    if (error) {
      return { sent: false, message: error.message };
    }
    return { sent: true, message: `Supabase Auth email sent to ${normalizedEmail}.` };
  } catch (caught) {
    const msg = caught instanceof Error ? caught.message : "Could not trigger Supabase Auth email.";
    return { sent: false, message: msg };
  }
}

/**
 * Sends a P0 Taster -> Subscription upgrade onboarding email to an existing auth user
 * via Supabase Auth (same built-in mailer used by Forgot Password and P0 Payment Links)
 * so delivery works even when AWS SES is unavailable.
 */
export async function sendP0UpgradeEmailViaSupabaseAuth(
  input: {
    email: string;
    redirectUrl: string;
  },
): Promise<{ sent: boolean; message: string }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return { sent: false, message: "Supabase Auth environment keys are not configured." };
  }

  try {
    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await authClient.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo: input.redirectUrl,
    });
    if (error) {
      return { sent: false, message: error.message };
    }
    return { sent: true, message: `Upgrade email dispatched via Supabase Auth to ${normalizedEmail}.` };
  } catch (caught) {
    const msg = caught instanceof Error ? caught.message : "Could not trigger Supabase Auth upgrade email.";
    return { sent: false, message: msg };
  }
}

export async function confirmP0VendorPayment(
  admin: SupabaseClient,
  input: {
    paymentLinkId?: string;
    paymentReference?: string;
    razorpayOrderId?: string;
    razorpayPaymentId: string;
    amountPaise?: number;
  },
): Promise<{
  ok: boolean;
  alreadyPaid?: boolean;
  reason?: string;
  vendorId?: string;
}> {
  const baseQuery = admin.from("p0_vendor_payments").select("*");
  const lookup = input.paymentLinkId
    ? await baseQuery.eq("payment_link_id", input.paymentLinkId).maybeSingle()
    : input.paymentReference
      ? await baseQuery.eq("payment_reference", input.paymentReference).maybeSingle()
      : input.razorpayOrderId
        ? await baseQuery.eq("razorpay_order_id", input.razorpayOrderId).maybeSingle()
        : { data: null, error: new Error("Missing P0 payment identifier") };

  if (lookup.error || !lookup.data) {
    return { ok: false, reason: "p0_payment_not_found" };
  }

  const row = lookup.data as Record<string, unknown>;
  const vendorId = String(row.vendor_id);

  if (row.status === "paid") {
    return { ok: true, alreadyPaid: true, vendorId };
  }
  if (row.status === "expired" || row.status === "cancelled") {
    return { ok: false, reason: `payment_${String(row.status)}`, vendorId };
  }
  if (row.expires_at && isPaymentLinkExpired(String(row.expires_at), String(row.status || ""))) {
    await markP0VendorPaymentFailed(admin, {
      paymentLinkId: row.payment_link_id ? String(row.payment_link_id) : undefined,
      paymentReference: row.payment_reference ? String(row.payment_reference) : undefined,
      status: "expired",
      reason: "Payment link expired after 48 hours",
    });
    return { ok: false, reason: "payment_expired", vendorId };
  }
  if (input.amountPaise && Number(input.amountPaise) !== Number(row.amount_paise)) {
    return { ok: false, reason: "amount_mismatch", vendorId };
  }

  const paidAt = new Date().toISOString();
  const updated = await admin
    .from("p0_vendor_payments")
    .update({
      status: "paid",
      razorpay_payment_id: input.razorpayPaymentId,
      razorpay_order_id: input.razorpayOrderId || (row.razorpay_order_id as string | null) || null,
      paid_at: paidAt,
      updated_at: paidAt,
    })
    .eq("id", String(row.id))
    .in("status", ["created", "pending", "failed"])
    .select("*")
    .maybeSingle();

  if (!updated.data) {
    const reread = await admin.from("p0_vendor_payments").select("status").eq("id", String(row.id)).maybeSingle();
    if (reread.data?.status === "paid") {
      return { ok: true, alreadyPaid: true, vendorId };
    }
    return { ok: false, reason: "update_conflict", vendorId };
  }

  // Keep operational_status / marketplace_visible / connect_enabled untouched until explicit activation.
  await admin
    .from("vendors")
    .update({
      p0_payment_status: "paid",
      p0_payment_id: input.razorpayPaymentId,
      p0_paid_at: paidAt,
      p0_payment_failure_reason: null,
      updated_at: paidAt,
    })
    .eq("id", vendorId)
    .eq("vendor_kind", "p0_connect");

  const [{ data: vendorInfo }, { data: staffRows }] = await Promise.all([
    admin.from("vendors").select("name").eq("id", vendorId).maybeSingle(),
    admin.from("profiles").select("id").in("role", ["operations", "admin"]),
  ]);

  const vendorName = vendorInfo?.name || "A Taster vendor";
  const amountInr = Number(row.total_amount_inr || 0).toFixed(2);
  if (staffRows?.length) {
    await admin
      .from("notifications")
      .insert(
        staffRows.map((staff) => ({
          recipient_id: staff.id,
          kind: "p0_payment_confirmed",
          title: "Taster vendor payment confirmed — Ready for activation",
          body: `${vendorName} paid ₹${amountInr} (Ref: ${String(row.payment_reference)}). Open Taster Vendors to activate the listing.`,
          entity_type: "vendor",
          entity_id: vendorId,
        })),
      )
      .then(() => null, () => null);
  }

  await admin
    .from("audit_logs")
    .insert({
      action: "p0_payment_confirmed",
      entity_type: "vendor",
      entity_id: vendorId,
      after_data: {
        paymentReference: row.payment_reference,
        paymentLinkId: row.payment_link_id,
        razorpayPaymentId: input.razorpayPaymentId,
        totalAmountInr: row.total_amount_inr,
      },
    })
    .then(() => null, () => null);

  await enqueueVerifiedP0BillingSync(
    admin,
    (updated.data as Record<string, unknown>) || {
      ...row,
      status: "paid",
      razorpay_payment_id: input.razorpayPaymentId,
      paid_at: paidAt,
    },
  );

  return { ok: true, alreadyPaid: false, vendorId };
}

export async function markP0VendorPaymentFailed(
  admin: SupabaseClient,
  input: {
    paymentLinkId?: string;
    paymentReference?: string;
    razorpayOrderId?: string;
    reason?: string;
    status?: "failed" | "expired" | "cancelled";
  },
): Promise<{ ok: boolean; vendorId?: string }> {
  const baseQuery = admin.from("p0_vendor_payments").select("*");
  const lookup = input.paymentLinkId
    ? await baseQuery.eq("payment_link_id", input.paymentLinkId).maybeSingle()
    : input.paymentReference
      ? await baseQuery.eq("payment_reference", input.paymentReference).maybeSingle()
      : input.razorpayOrderId
        ? await baseQuery.eq("razorpay_order_id", input.razorpayOrderId).maybeSingle()
        : { data: null, error: null };

  if (lookup.error || !lookup.data) return { ok: false };
  const row = lookup.data as Record<string, unknown>;
  if (row.status === "paid") return { ok: false, vendorId: String(row.vendor_id) };

  const vendorId = String(row.vendor_id);
  const nextTableStatus = input.status || "failed";
  const reason = input.reason || (nextTableStatus === "expired" ? "Payment link expired" : "Payment failed");
  const nowIso = new Date().toISOString();

  await admin
    .from("p0_vendor_payments")
    .update({ status: nextTableStatus, failure_reason: reason, updated_at: nowIso })
    .eq("id", String(row.id))
    .neq("status", "paid");

  await admin
    .from("vendors")
    .update({
      p0_payment_status: "failed",
      p0_payment_failure_reason: reason,
      updated_at: nowIso,
    })
    .eq("id", vendorId)
    .neq("p0_payment_status", "paid");

  const [{ data: vendorInfo }, { data: staffRows }] = await Promise.all([
    admin.from("vendors").select("name").eq("id", vendorId).maybeSingle(),
    admin.from("profiles").select("id").in("role", ["operations", "admin"]),
  ]);
  const vendorName = vendorInfo?.name || "A Taster vendor";
  if (staffRows?.length) {
    await admin
      .from("notifications")
      .insert(
        staffRows.map((staff) => ({
          recipient_id: staff.id,
          kind: "p0_payment_failed",
          title: "Taster vendor payment failed",
          body: `${vendorName} payment ${nextTableStatus}: ${reason}. Send a fresh payment link after checking with the vendor.`,
          entity_type: "vendor",
          entity_id: vendorId,
        })),
      )
      .then(() => null, () => null);
  }

  return { ok: true, vendorId };
}

export async function reconcilePendingP0Links(admin: SupabaseClient, vendorIds: string[]): Promise<boolean> {
  if (!vendorIds.length) return false;
  const { data: pendingRows } = await admin
    .from("p0_vendor_payments")
    .select("*")
    .in("vendor_id", vendorIds)
    .in("status", ["created", "pending"])
    .order("created_at", { ascending: false })
    .limit(10);

  if (!pendingRows?.length) return false;
  let changed = false;

  for (const row of pendingRows) {
    const linkId = String(row.payment_link_id || "");
    if (isPaymentLinkExpired(row.expires_at ? String(row.expires_at) : null, String(row.status || ""))) {
      const expired = await markP0VendorPaymentFailed(admin, {
        paymentLinkId: linkId || undefined,
        paymentReference: row.payment_reference ? String(row.payment_reference) : undefined,
        status: "expired",
        reason: "Payment link expired after 48 hours",
      });
      if (expired.ok) changed = true;
      continue;
    }
    if (!linkId || linkId.startsWith("plink_sim_")) continue;
    const pl = await fetchRazorpayPaymentLink(linkId);
    if (!pl) continue;

    if (pl.status === "paid") {
      const capturedPayment = Array.isArray(pl.payments)
        ? pl.payments.find((p) => p.status === "captured") || pl.payments[pl.payments.length - 1]
        : undefined;
      const rzpPaymentId = String(capturedPayment?.payment_id || pl.id || linkId);
      const paidPaise = Number(pl.amount_paid || pl.amount || row.amount_paise || 0);
      const confirmed = await confirmP0VendorPayment(admin, {
        paymentLinkId: linkId,
        razorpayOrderId: pl.order_id || undefined,
        razorpayPaymentId: rzpPaymentId,
        amountPaise: paidPaise > 0 ? paidPaise : undefined,
      });
      if (confirmed.ok) changed = true;
    } else if (pl.status === "expired" || pl.status === "cancelled") {
      const failed = await markP0VendorPaymentFailed(admin, {
        paymentLinkId: linkId,
        status: pl.status === "expired" ? "expired" : "cancelled",
        reason: `Razorpay payment link ${pl.status}`,
      });
      if (failed.ok) changed = true;
    }
  }
  return changed;
}

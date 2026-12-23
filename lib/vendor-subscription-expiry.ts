import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail, processOutbox } from "./email/outbox.ts";
import { getTransport } from "./email/transport.ts";
import {
  addBillingCycleMonth,
  computeRemainingSubscriptionDays,
  formatSubscriptionDateDisplay,
  getBillingCycleMeta,
  getIstDateKeyFromValue as getIstDateKey,
  getPlanLimits,
  isPaidVendorPlan,
  normalizeBillingCycle,
  normalizePlanCode,
} from "./plans.ts";
import { computePaymentLinkExpiry } from "./payment-link-expiry.ts";
import { normalizeIndianMobile } from "./vendor-compliance.ts";
import {
  calculateSubscriptionPrice,
  getSubscriptionGstRatePercent,
  type PlanPriceRowInput,
} from "./billing.ts";
import {
  applyDueScheduledPlanChanges,
  confirmVendorSubscriptionPayment,
} from "./vendor-subscription-server.ts";

export const SUBSCRIPTION_REMINDER_DAYS_BEFORE = 3;
export {
  addBillingCycleMonth,
  computeRemainingSubscriptionDays,
  formatSubscriptionDateDisplay,
  getIstDateKey,
  isPaidVendorPlan,
};

export function buildSubscriptionReminderCopy(input: {
  vendorName: string;
  planName: string;
  billingCycleLabel?: string;
  expiryDateLabel: string;
  remainingDays: number;
  baseInr: number;
  gstPercent: number;
  totalInr: number;
}) {
  const daysWord = input.remainingDays === 3
    ? "in 3 days"
    : input.remainingDays === 1
      ? "in 1 day"
      : input.remainingDays <= 0
        ? "today"
        : `in ${input.remainingDays} days`;
  const cycleText = input.billingCycleLabel ? ` (${input.billingCycleLabel})` : "";
  const amountDisplay = `₹${input.totalInr.toFixed(2)} (₹${input.baseInr.toFixed(2)} + ${input.gstPercent}% GST)`;
  return {
    subject: "Upcoming Subscription Renewal – Sheplates",
    title: "Upcoming Subscription Renewal – Sheplates",
    body: `Dear ${input.vendorName}, your Sheplates ${input.planName}${cycleText} subscription is due to expire on ${input.expiryDateLabel}, ${daysWord}. Renewal amount: ${amountDisplay}. You can keep the same cycle or choose another billing cycle (Monthly, Quarterly, Half-Yearly, Yearly) during renewal.`,
    amountDisplay,
  };
}

export type RazorpayPaymentLinkDetails = {
  id?: string;
  status?: string;
  currency?: string;
  order_id?: string;
  amount?: number;
  amount_paid?: number;
  payments?: Array<{ payment_id?: string; status?: string; amount?: number }>;
};

export async function fetchRazorpayOrderOnServer(orderId: string): Promise<{
  id?: string;
  status?: string;
  currency?: string;
  amount?: number;
  amount_paid?: number;
} | null> {
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret || !orderId || orderId.startsWith("order_sim_")) return null;
  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const resp = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, {
      method: "GET",
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return null;
    return (await resp.json().catch(() => null)) as {
      id?: string;
      status?: string;
      currency?: string;
      amount?: number;
      amount_paid?: number;
    } | null;
  } catch {
    return null;
  }
}

export async function fetchRazorpayPaymentLinkOnServer(paymentLinkId: string): Promise<RazorpayPaymentLinkDetails | null> {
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

export async function createRazorpayPaymentLinkOnServer(input: {
  amountPaise: number;
  paymentReference: string;
  description: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  notes: Record<string, string>;
  expiresAtUnix: number;
}): Promise<{ id: string; shortUrl: string; testMode: boolean }> {
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret) {
    const simId = `plink_sim_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return {
      id: simId,
      shortUrl: `${appUrl}/?subscriptionPaymentRef=${encodeURIComponent(input.paymentReference)}&paymentLinkId=${encodeURIComponent(simId)}`,
      testMode: true,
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
      amount: input.amountPaise,
      currency: "INR",
      accept_partial: false,
      reference_id: input.paymentReference.slice(0, 40),
      description: input.description.slice(0, 200),
      expire_by: input.expiresAtUnix,
      customer: {
        name: input.customerName || "Sheplates Vendor",
        email: input.customerEmail || undefined,
        contact: input.customerPhone ? `+91${input.customerPhone}` : undefined,
      },
      notify: { sms: Boolean(input.customerPhone), email: Boolean(input.customerEmail) },
      reminder_enable: true,
      notes: input.notes,
      callback_url: `${appUrl}/?subscriptionPaymentRef=${encodeURIComponent(input.paymentReference)}`,
      callback_method: "get",
    }),
  });
  const json = (await resp.json().catch(() => ({}))) as { id?: string; short_url?: string; error?: { description?: string } };
  if (!resp.ok || !json.id || !json.short_url) {
    throw new Error(json.error?.description || "Could not create Razorpay payment link.");
  }
  return { id: json.id, shortUrl: json.short_url, testMode: keyId.startsWith("rzp_test_") };
}

export async function hasPaidRenewalForCycle(
  admin: SupabaseClient,
  vendorId: string,
  expiryAtIso: string,
  startedAtIso?: string | null,
): Promise<boolean> {
  const { data: paidRenewals } = await admin
    .from("vendor_subscription_payments")
    .select("id,paid_at,renewal_for_expires_at")
    .eq("vendor_id", vendorId)
    .eq("change_type", "renewal")
    .eq("status", "paid")
    .order("paid_at", { ascending: false })
    .limit(5);

  if (!paidRenewals?.length) return false;
  const expiryMs = new Date(expiryAtIso).getTime();
  const startMs = startedAtIso ? new Date(startedAtIso).getTime() : expiryMs - 25 * 86_400_000;

  return paidRenewals.some((row) => {
    if (row.renewal_for_expires_at && getIstDateKey(String(row.renewal_for_expires_at)) === getIstDateKey(expiryAtIso)) {
      return true;
    }
    const paidMs = row.paid_at ? new Date(String(row.paid_at)).getTime() : 0;
    return paidMs > 0 && paidMs >= Math.max(startMs, expiryMs - 15 * 86_400_000);
  });
}

export async function ensureVendorRenewalPaymentLink(
  admin: SupabaseClient,
  input: {
    vendorId: string;
    ownerId: string;
    vendorName: string;
    planCode: string;
    billingCycle?: string | null;
    planPrices?: PlanPriceRowInput | PlanPriceRowInput[] | null;
    expiresAtIso?: string | null;
    startedAtIso?: string | null;
    customerEmail?: string;
    customerPhone?: string;
    customerName?: string;
    sentBy?: string | null;
  },
): Promise<{
  alreadyRenewed: boolean;
  reused?: boolean;
  payment?: Record<string, unknown>;
  testMode?: boolean;
}> {
  const planCode = normalizePlanCode(input.planCode);
  const billingCycle = normalizeBillingCycle(input.billingCycle);
  const billing = calculateSubscriptionPrice({
    planCode,
    billingCycle,
    gstRatePercent: getSubscriptionGstRatePercent(),
    planPrices: input.planPrices,
  });
  const now = new Date();
  const nowIso = now.toISOString();

  if (input.expiresAtIso) {
    const alreadyPaid = await hasPaidRenewalForCycle(admin, input.vendorId, input.expiresAtIso, input.startedAtIso);
    if (alreadyPaid) {
      return { alreadyRenewed: true };
    }
  }

  // Reuse an open unexpired renewal link for the exact same plan, billing cycle and amount
  const { data: openLinks } = await admin
    .from("vendor_subscription_payments")
    .select("*")
    .eq("vendor_id", input.vendorId)
    .eq("change_type", "renewal")
    .eq("plan_code", planCode)
    .in("status", ["created", "pending"])
    .order("created_at", { ascending: false })
    .limit(5);

  const reusable = (openLinks || []).find((link) => {
    const linkCycle = normalizeBillingCycle(link.billing_cycle ? String(link.billing_cycle) : null);
    if (linkCycle !== billingCycle) return false;
    if (!link.payment_link_url || Number(link.amount_paise) !== billing.totalPayablePaise) return false;
    if (link.expires_at && new Date(String(link.expires_at)).getTime() <= now.getTime()) return false;
    if (input.expiresAtIso && link.renewal_for_expires_at) {
      return getIstDateKey(String(link.renewal_for_expires_at)) === getIstDateKey(input.expiresAtIso);
    }
    return true;
  });

  if (reusable) {
    return {
      alreadyRenewed: false,
      reused: true,
      payment: reusable as Record<string, unknown>,
      testMode: String(reusable.payment_link_id || "").startsWith("plink_sim_") || String(reusable.payment_link_id || "").startsWith("plink_test"),
    };
  }

  // Expire older uncompleted renewal links before issuing a fresh one
  await admin
    .from("vendor_subscription_payments")
    .update({ status: "expired", updated_at: nowIso })
    .eq("vendor_id", input.vendorId)
    .eq("change_type", "renewal")
    .in("status", ["created", "pending"]);

  const paymentReference = `SHP-REN-${input.vendorId.slice(0, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  const linkExpiresAt = computePaymentLinkExpiry(now.getTime());

  const link = await createRazorpayPaymentLinkOnServer({
    amountPaise: billing.totalPayablePaise,
    paymentReference,
    description: `Sheplates ${billing.planName} (${billing.billingCycleLabel}) Subscription Renewal (₹${billing.baseAmountInr} + ${billing.gstRatePercent}% GST)`,
    customerName: input.customerName || input.vendorName || "Sheplates Vendor",
    customerEmail: input.customerEmail || "",
    customerPhone: normalizeIndianMobile(input.customerPhone || "") || "",
    expiresAtUnix: Math.floor(linkExpiresAt.getTime() / 1000),
    notes: {
      vendorId: input.vendorId,
      userId: input.ownerId,
      planCode,
      billingCycle,
      paymentReference,
      changeType: "renewal",
      renewalForExpiresAt: input.expiresAtIso || "",
    },
  });

  const { data: pmt, error: pmtErr } = await admin
    .from("vendor_subscription_payments")
    .insert({
      vendor_id: input.vendorId,
      user_id: input.ownerId,
      plan_code: planCode,
      previous_plan_code: planCode,
      billing_cycle: billingCycle,
      change_type: "renewal",
      razorpay_order_id: link.id,
      payment_link_id: link.id,
      payment_link_url: link.shortUrl,
      payment_reference: paymentReference,
      amount_paise: billing.totalPayablePaise,
      base_amount_inr: billing.baseAmountInr,
      gst_percent: billing.gstRatePercent,
      gst_amount_inr: billing.gstAmountInr,
      total_amount_inr: billing.totalPayableInr,
      status: "pending",
      sent_by: input.sentBy || null,
      sent_at: nowIso,
      expires_at: linkExpiresAt.toISOString(),
      effective_from: input.expiresAtIso ? getIstDateKey(input.expiresAtIso) : getIstDateKey(now),
      renewal_for_expires_at: input.expiresAtIso || null,
    })
    .select("*")
    .single();

  if (pmtErr || !pmt) {
    throw new Error(pmtErr?.message || "Could not create renewal payment link.");
  }

  return {
    alreadyRenewed: false,
    reused: false,
    payment: pmt as Record<string, unknown>,
    testMode: link.testMode,
  };
}

export type ReminderVendorRow = {
  id: string;
  owner_id: string | null;
  name: string;
  billing_cycle?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  subscription_started_at?: string | null;
  subscription_expires_at?: string | null;
  subscription_reminder_sent_for_expiry?: string | null;
  vendor_plans?:
    | PlanPriceRowInput
    | PlanPriceRowInput[]
    | null;
};

async function resolveVendorContact(admin: SupabaseClient, vendor: ReminderVendorRow) {
  const [ownerProfileRes, ownerAuthRes, compProfRes] = await Promise.all([
    vendor.owner_id
      ? admin.from("profiles").select("full_name,phone").eq("id", vendor.owner_id).maybeSingle()
      : Promise.resolve({ data: null }),
    vendor.owner_id && admin.auth?.admin?.getUserById
      ? admin.auth.admin.getUserById(vendor.owner_id).catch(() => ({ data: { user: null } }))
      : Promise.resolve({ data: { user: null } }),
    admin.from("vendor_compliance_profiles").select("business_email,contact_phone,authorised_rep_name").eq("vendor_id", vendor.id).maybeSingle(),
  ]);

  const email = String(compProfRes.data?.business_email || ownerAuthRes.data?.user?.email || "").trim().toLowerCase();
  const phone = normalizeIndianMobile(String(compProfRes.data?.contact_phone || ownerProfileRes.data?.phone || "")) || "";
  const contactName = String(compProfRes.data?.authorised_rep_name || ownerProfileRes.data?.full_name || vendor.name || "Partner").trim();
  return { email, phone, contactName };
}

export async function maybeSendSubscriptionRenewalReminderForVendor(
  admin: SupabaseClient,
  vendor: ReminderVendorRow,
  options: { now?: Date; flushOutbox?: boolean } = {},
): Promise<{ status: "sent" | "skipped_not_due" | "skipped_already_reminded" | "skipped_already_renewed" | "skipped_invalid"; reason?: string }> {
  const now = options.now || new Date();
  const effectiveExpiryIso = vendor.period_end || vendor.subscription_expires_at || null;
  const effectiveStartIso = vendor.period_start || vendor.subscription_started_at || null;
  if (!vendor.owner_id || !effectiveExpiryIso) {
    return { status: "skipped_invalid", reason: "missing_owner_or_expiry" };
  }

  const embeddedPlan = Array.isArray(vendor.vendor_plans) ? vendor.vendor_plans[0] : vendor.vendor_plans;
  const rawPlanCode = embeddedPlan?.code || "";
  if (!rawPlanCode || !isPaidVendorPlan(rawPlanCode)) {
    return { status: "skipped_invalid", reason: "not_paid_plan" };
  }

  const planCode = normalizePlanCode(rawPlanCode);
  const billingCycle = normalizeBillingCycle(vendor.billing_cycle);
  const cycleMeta = getBillingCycleMeta(billingCycle);
  const limits = getPlanLimits(planCode);
  const billing = calculateSubscriptionPrice({
    planCode,
    billingCycle,
    gstRatePercent: getSubscriptionGstRatePercent(),
    planPrices: embeddedPlan || null,
  });
  const expiryIso = String(effectiveExpiryIso);
  const expiryDateKey = getIstDateKey(expiryIso);
  const remainingDays = computeRemainingSubscriptionDays(expiryIso, now);

  if (remainingDays !== SUBSCRIPTION_REMINDER_DAYS_BEFORE) {
    return { status: "skipped_not_due", reason: `remaining_days_${String(remainingDays)}` };
  }

  if (
    vendor.subscription_reminder_sent_for_expiry &&
    getIstDateKey(String(vendor.subscription_reminder_sent_for_expiry)) === expiryDateKey
  ) {
    return { status: "skipped_already_reminded" };
  }

  const { data: existingReminder } = await admin
    .from("vendor_subscription_reminders")
    .select("id")
    .eq("vendor_id", vendor.id)
    .eq("expiry_date", expiryDateKey)
    .maybeSingle();

  if (existingReminder) {
    return { status: "skipped_already_reminded" };
  }

  const alreadyRenewed = await hasPaidRenewalForCycle(admin, vendor.id, expiryIso, effectiveStartIso);
  if (alreadyRenewed) {
    return { status: "skipped_already_renewed" };
  }

  const contact = await resolveVendorContact(admin, vendor);
  const linkResult = await ensureVendorRenewalPaymentLink(admin, {
    vendorId: vendor.id,
    ownerId: vendor.owner_id,
    vendorName: vendor.name,
    planCode,
    billingCycle,
    planPrices: embeddedPlan || null,
    expiresAtIso: expiryIso,
    startedAtIso: effectiveStartIso,
    customerEmail: contact.email,
    customerPhone: contact.phone,
    customerName: contact.contactName,
  });

  if (linkResult.alreadyRenewed || !linkResult.payment) {
    return { status: "skipped_already_renewed" };
  }

  const payment = linkResult.payment;
  const paymentLinkUrl = String(payment.payment_link_url || "");
  const paymentLinkId = String(payment.payment_link_id || "");
  const paymentReference = String(payment.payment_reference || "");

  // Claim the (vendor_id, expiry_date) slot before sending to prevent duplicate notifications across concurrent workers
  const { data: claimed, error: claimErr } = await admin
    .from("vendor_subscription_reminders")
    .insert({
      vendor_id: vendor.id,
      user_id: vendor.owner_id,
      plan_code: planCode,
      billing_cycle: billingCycle,
      expiry_at: expiryIso,
      expiry_date: expiryDateKey,
      days_remaining: remainingDays,
      renewal_amount_inr: billing.totalPayableInr,
      payment_link_id: paymentLinkId || null,
      payment_link_url: paymentLinkUrl || null,
      payment_reference: paymentReference || null,
      email_sent: false,
      notification_sent: false,
    })
    .select("id")
    .single();

  if (claimErr) {
    if (claimErr.code === "23505") return { status: "skipped_already_reminded" };
    throw new Error(claimErr.message);
  }

  await admin
    .from("vendors")
    .update({ subscription_reminder_sent_for_expiry: expiryIso, updated_at: now.toISOString() })
    .eq("id", vendor.id);

  const expiryDateLabel = formatSubscriptionDateDisplay(expiryIso);
  const copy = buildSubscriptionReminderCopy({
    vendorName: vendor.name || contact.contactName,
    planName: limits.name,
    billingCycleLabel: cycleMeta.label,
    expiryDateLabel,
    remainingDays,
    baseInr: billing.baseAmountInr,
    gstPercent: billing.gstRatePercent,
    totalInr: billing.totalPayableInr,
  });

  const notifRes = await admin.from("notifications").insert({
    recipient_id: vendor.owner_id,
    kind: "vendor_subscription_renewal",
    title: copy.title,
    body: `${copy.body} Ref: ${paymentReference}.`,
    entity_type: "vendor_subscription",
    entity_id: vendor.id,
  });
  const notificationSent = !notifRes.error;

  let emailQueued = false;
  if (contact.email) {
    emailQueued = await enqueueEmail(admin, {
      to: contact.email,
      template: "vendor_subscription_expiry_reminder",
      dedupeKey: `vendor_sub_expiry:${vendor.id}:${expiryDateKey}`,
      data: {
        vendorName: vendor.name || contact.contactName,
        planName: limits.name,
        billingCycle: `${cycleMeta.label} (${cycleMeta.durationLabel})`,
        expiryDate: expiryDateLabel,
        remainingDays,
        renewalAmount: billing.totalPayableInr,
        renewalAmountDisplay: copy.amountDisplay,
        paymentLinkUrl,
        paymentReference,
      },
    });
  }

  if (claimed?.id) {
    await admin
      .from("vendor_subscription_reminders")
      .update({ email_sent: emailQueued, notification_sent: notificationSent })
      .eq("id", claimed.id);
  }

  await admin.from("audit_logs").insert({
    actor_id: vendor.owner_id,
    actor_role: "system",
    action: "vendor_subscription_expiry_reminder_sent",
    entity_type: "vendor",
    entity_id: vendor.id,
    after_data: {
      planCode,
      billingCycle,
      expiryDate: expiryDateKey,
      daysRemaining: remainingDays,
      renewalAmountInr: billing.totalPayableInr,
      paymentReference,
      emailQueued,
      notificationSent,
    },
  }).then(() => null, () => null);

  if (options.flushOutbox && emailQueued) {
    await processOutbox(admin, getTransport(), { limit: 10 }).catch(() => null);
  }

  return { status: "sent" };
}

export async function reconcilePendingRenewalLinks(admin: SupabaseClient): Promise<number> {
  const { data: openLinks } = await admin
    .from("vendor_subscription_payments")
    .select("*")
    .eq("change_type", "renewal")
    .in("status", ["created", "pending"])
    .not("payment_link_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(50);

  let updated = 0;
  for (const row of openLinks || []) {
    const linkId = String(row.payment_link_id || "");
    if (!linkId || linkId.startsWith("plink_sim_")) continue;
    const pl = await fetchRazorpayPaymentLinkOnServer(linkId);
    if (!pl) continue;
    if (pl.status === "paid") {
      const captured = Array.isArray(pl.payments)
        ? pl.payments.find((p) => p.status === "captured") || pl.payments[pl.payments.length - 1]
        : undefined;
      const res = await confirmVendorSubscriptionPayment(admin, {
        paymentLinkId: linkId,
        razorpayOrderId: pl.order_id || undefined,
        razorpayPaymentId: String(captured?.payment_id || pl.id || linkId),
        amountPaise: Number(pl.amount_paid || pl.amount || row.amount_paise || 0) || undefined,
      });
      if (res.ok && !res.alreadyPaid) updated += 1;
    } else if (pl.status === "expired" || pl.status === "cancelled") {
      await admin
        .from("vendor_subscription_payments")
        .update({ status: pl.status, updated_at: new Date().toISOString() })
        .eq("payment_link_id", linkId)
        .in("status", ["created", "pending"]);
    }
  }
  return updated;
}

export async function runVendorSubscriptionExpiryReminders(
  admin: SupabaseClient,
  options: { now?: Date; vendorId?: string } = {},
) {
  const now = options.now || new Date();
  await applyDueScheduledPlanChanges(admin, { vendorId: options.vendorId, now }).catch(() => null);
  const reconciledPaid = await reconcilePendingRenewalLinks(admin).catch(() => 0);

  let query = admin
    .from("vendors")
    .select("id,owner_id,name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,subscription_reminder_sent_for_expiry,vendor_plans(code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,gst_percent)")
    .eq("vendor_kind", "subscription")
    .eq("operational_status", "active")
    .not("subscription_expires_at", "is", null)
    .not("plan_id", "is", null);

  if (options.vendorId) {
    query = query.eq("id", options.vendorId);
  }

  let { data: vendors, error } = await query;
  if (error && /billing_cycle|period_|quarterly_price|half_yearly_price|yearly_price/i.test(error.message || "")) {
    let fbQuery = admin
      .from("vendors")
      .select("id,owner_id,name,subscription_started_at,subscription_expires_at,subscription_reminder_sent_for_expiry,vendor_plans(code,name)")
      .eq("vendor_kind", "subscription")
      .eq("operational_status", "active")
      .not("subscription_expires_at", "is", null)
      .not("plan_id", "is", null);
    if (options.vendorId) fbQuery = fbQuery.eq("id", options.vendorId);
    const fb = await fbQuery;
    vendors = fb.data as unknown as typeof vendors;
    error = fb.error;
  }
  if (error) throw new Error(error.message);

  const summary = {
    checked: (vendors || []).length,
    eligible: 0,
    reminded: 0,
    skippedAlreadyReminded: 0,
    skippedAlreadyRenewed: 0,
    reconciledPaid,
    errors: 0,
  };

  for (const vendor of (vendors || []) as ReminderVendorRow[]) {
    try {
      const res = await maybeSendSubscriptionRenewalReminderForVendor(admin, vendor, { now, flushOutbox: false });
      if (res.status === "sent") {
        summary.eligible += 1;
        summary.reminded += 1;
      } else if (res.status === "skipped_already_reminded") {
        summary.eligible += 1;
        summary.skippedAlreadyReminded += 1;
      } else if (res.status === "skipped_already_renewed") {
        summary.eligible += 1;
        summary.skippedAlreadyRenewed += 1;
      }
    } catch (err) {
      summary.errors += 1;
      console.error("[subscription-expiry-reminder] vendor failed:", vendor.id, err);
    }
  }

  if (summary.reminded > 0) {
    await processOutbox(admin, getTransport(), { limit: Math.max(25, summary.reminded) }).catch(() => null);
  }

  return summary;
}

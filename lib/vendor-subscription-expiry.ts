import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail, processOutbox } from "./email/outbox.ts";
import { getTransport } from "./email/transport.ts";
import {
  SUBSCRIPTION_REMINDER_INTERVALS,
  addBillingCycleMonth,
  computeGracePeriodEndIso,
  computeRemainingGraceDays,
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
import { loadSubscriptionLifecycleConfig } from "./vendor-subscription-guard.ts";

export const SUBSCRIPTION_REMINDER_DAYS_BEFORE = 3;
export {
  SUBSCRIPTION_REMINDER_INTERVALS,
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
  const amountDisplay = `₹${input.totalInr.toFixed(2)} (₹${input.baseInr.toFixed(2)} + ${input.gstPercent}% GST)`;
  let body: string;
  if (input.remainingDays === 7) {
    body = `Dear ${input.vendorName}, your ${input.planName} subscription is due to expire in 7 days, on ${input.expiryDateLabel}. Kindly renew your subscription to continue enjoying uninterrupted access to Sheplates vendor services.`;
  } else if (input.remainingDays === 1) {
    body = `Dear ${input.vendorName}, your ${input.planName} subscription expires tomorrow. Kindly renew your subscription to avoid any interruption to your shop visibility and vendor services.`;
  } else if (input.remainingDays === 3) {
    body = `Dear ${input.vendorName}, your ${input.planName} subscription will expire in 3 days, on ${input.expiryDateLabel}. Please renew your subscription to ensure uninterrupted business operations.`;
  } else {
    const cycleText = input.billingCycleLabel ? ` (${input.billingCycleLabel})` : "";
    const daysWord = input.remainingDays <= 0 ? "today" : `in ${input.remainingDays} days`;
    body = `Dear ${input.vendorName}, your Sheplates ${input.planName}${cycleText} subscription is due to expire on ${input.expiryDateLabel}, ${daysWord}. Renewal amount: ${amountDisplay}. You can keep the same cycle or choose another billing cycle during renewal.`;
  }
  return {
    subject: "Upcoming Subscription Renewal – Sheplates",
    title: "Upcoming Subscription Renewal – Sheplates",
    body,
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
  payments?: Array<{ created_at?: number; payment_id?: string; status?: string; amount?: number }>;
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
  subscription_status?: string | null;
  grace_period_end?: string | null;
  subscription_hidden_at?: string | null;
  subscription_date_verification_status?: string | null;
  marketplace_visible?: boolean | null;
  operational_status?: string | null;
  admin_suspended?: boolean | null;
  subscription_reminder_sent_for_expiry?: string | null;
  last_reminder_days?: number | null;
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
  options: { now?: Date; flushOutbox?: boolean; reminderIntervals?: number[] } = {},
): Promise<{
  status: "sent" | "failed" | "skipped_not_due" | "skipped_already_reminded" | "skipped_already_renewed" | "skipped_invalid";
  reason?: string;
  intervalDays?: number;
}> {
  const now = options.now || new Date();
  const effectiveExpiryIso = vendor.period_end || vendor.subscription_expires_at || null;
  const effectiveStartIso = vendor.period_start || vendor.subscription_started_at || null;
  if (!vendor.owner_id || !effectiveExpiryIso) {
    return { status: "skipped_invalid", reason: "missing_owner_or_expiry" };
  }

  const dateVer = String(vendor.subscription_date_verification_status || "").toLowerCase();
  if (dateVer === "pending_review" || dateVer === "incomplete_payment_record") {
    return { status: "skipped_invalid", reason: "awaiting_date_verification" };
  }
  if (vendor.admin_suspended === true) {
    return { status: "skipped_invalid", reason: "admin_suspended" };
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
  const allowedIntervals = options.reminderIntervals?.length ? options.reminderIntervals : [...SUBSCRIPTION_REMINDER_INTERVALS];

  if (remainingDays === null || !allowedIntervals.includes(remainingDays)) {
    return { status: "skipped_not_due", reason: `remaining_days_${String(remainingDays)}` };
  }

  if (
    vendor.subscription_reminder_sent_for_expiry &&
    getIstDateKey(String(vendor.subscription_reminder_sent_for_expiry)) === expiryDateKey &&
    (vendor.last_reminder_days == null || vendor.last_reminder_days === remainingDays)
  ) {
    return { status: "skipped_already_reminded", intervalDays: remainingDays };
  }

  let existingReminder: Record<string, unknown> | null = null;
  try {
    const existingRes = await admin
      .from("vendor_subscription_reminders")
      .select("id,reminder_interval_days,delivery_status,attempt_count")
      .eq("vendor_id", vendor.id)
      .eq("expiry_date", expiryDateKey)
      .eq("reminder_interval_days", remainingDays)
      .maybeSingle();
    if (existingRes.error && /reminder_interval_days|delivery_status|attempt_count/i.test(existingRes.error.message || "")) {
      const fb = await admin
        .from("vendor_subscription_reminders")
        .select("id")
        .eq("vendor_id", vendor.id)
        .eq("expiry_date", expiryDateKey)
        .maybeSingle();
      existingReminder = (fb.data as Record<string, unknown> | null) || null;
    } else {
      existingReminder = (existingRes.data as Record<string, unknown> | null) || null;
    }
  } catch { /* non-blocking lookup */ }

  const existingStatus = String(existingReminder?.delivery_status || "sent");
  const existingAttempts = Number(existingReminder?.attempt_count || 1);
  if (existingReminder && existingStatus !== "failed") {
    return { status: "skipped_already_reminded", intervalDays: remainingDays };
  }
  if (existingReminder && existingStatus === "failed" && existingAttempts >= 3) {
    return { status: "skipped_already_reminded", reason: "max_retry_attempts_reached", intervalDays: remainingDays };
  }

  const alreadyRenewed = await hasPaidRenewalForCycle(admin, vendor.id, expiryIso, effectiveStartIso);
  if (alreadyRenewed) {
    return { status: "skipped_already_renewed", intervalDays: remainingDays };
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
    return { status: "skipped_already_renewed", intervalDays: remainingDays };
  }

  const payment = linkResult.payment;
  const paymentLinkUrl = String(payment.payment_link_url || "");
  const paymentLinkId = String(payment.payment_link_id || "");
  const paymentReference = String(payment.payment_reference || "");

  let claimId: string | null = existingReminder?.id ? String(existingReminder.id) : null;
  if (!claimId) {
    // Claim the (vendor_id, expiry_date, reminder_interval_days) slot before sending to prevent duplicates
    const claimPayload = {
      vendor_id: vendor.id,
      user_id: vendor.owner_id,
      plan_code: planCode,
      billing_cycle: billingCycle,
      expiry_at: expiryIso,
      expiry_date: expiryDateKey,
      days_remaining: remainingDays,
      reminder_interval_days: remainingDays,
      renewal_amount_inr: billing.totalPayableInr,
      payment_link_id: paymentLinkId || null,
      payment_link_url: paymentLinkUrl || null,
      payment_reference: paymentReference || null,
      email_sent: false,
      notification_sent: false,
      delivery_status: "pending",
      attempt_count: 1,
      last_attempt_at: now.toISOString(),
    };
    let claimRes = await admin.from("vendor_subscription_reminders").insert(claimPayload).select("id").single();
    if (claimRes.error && /reminder_interval_days|delivery_status|attempt_count|last_attempt_at/i.test(claimRes.error.message || "")) {
      const legacyPayload = {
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
      };
      claimRes = await admin.from("vendor_subscription_reminders").insert(legacyPayload).select("id").single();
    }
    if (claimRes.error) {
      if (claimRes.error.code === "23505") return { status: "skipped_already_reminded", intervalDays: remainingDays };
      throw new Error(claimRes.error.message);
    }
    claimId = claimRes.data?.id ? String(claimRes.data.id) : null;
  }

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

  const errorReasons: string[] = [];
  let notificationSent = false;
  try {
    const notifRes = await admin.from("notifications").insert({
      recipient_id: vendor.owner_id,
      kind: "vendor_subscription_renewal",
      title: copy.title,
      body: `${copy.body} Ref: ${paymentReference}.`,
      entity_type: "vendor_subscription",
      entity_id: vendor.id,
    });
    if (notifRes.error) errorReasons.push(`notification: ${notifRes.error.message}`);
    else notificationSent = true;
  } catch (nErr) {
    errorReasons.push(`notification: ${nErr instanceof Error ? nErr.message : String(nErr)}`);
  }

  let emailQueued = false;
  if (contact.email) {
    try {
      emailQueued = await enqueueEmail(admin, {
        to: contact.email,
        template: "vendor_subscription_expiry_reminder",
        dedupeKey: `vendor_sub_expiry:${vendor.id}:${expiryDateKey}:${remainingDays}d`,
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
      if (!emailQueued) errorReasons.push("email: queue returned false");
    } catch (eErr) {
      errorReasons.push(`email: ${eErr instanceof Error ? eErr.message : String(eErr)}`);
    }
  }

  const deliveredAny = notificationSent || emailQueued;
  const deliveryStatus = deliveredAny ? "sent" : "failed";

  if (claimId) {
    try {
      const remUpdRes = await admin
        .from("vendor_subscription_reminders")
        .update({
          email_sent: emailQueued,
          notification_sent: notificationSent,
          delivery_status: deliveryStatus,
          attempt_count: existingReminder ? existingAttempts + 1 : 1,
          last_error: errorReasons.length ? errorReasons.join("; ").slice(0, 500) : null,
          last_attempt_at: now.toISOString(),
        })
        .eq("id", claimId);
      if (remUpdRes?.error && /delivery_status|attempt_count|last_error|last_attempt_at/i.test(remUpdRes.error.message || "")) {
        await admin
          .from("vendor_subscription_reminders")
          .update({ email_sent: emailQueued, notification_sent: notificationSent })
          .eq("id", claimId);
      }
    } catch { /* non-blocking update */ }
  }

  if (deliveredAny) {
    try {
      const vendUpdRes = await admin
        .from("vendors")
        .update({
          subscription_reminder_sent_for_expiry: expiryIso,
          last_reminder_sent_at: now.toISOString(),
          last_reminder_days: remainingDays,
          updated_at: now.toISOString(),
        })
        .eq("id", vendor.id);
      if (vendUpdRes?.error && /last_reminder_/i.test(vendUpdRes.error.message || "")) {
        await admin
          .from("vendors")
          .update({ subscription_reminder_sent_for_expiry: expiryIso, updated_at: now.toISOString() })
          .eq("id", vendor.id);
      }
    } catch { /* non-blocking update */ }
  }

  try {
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
        deliveryStatus,
      },
    });
  } catch { /* non-blocking audit log */ }

  if (options.flushOutbox && emailQueued) {
    await processOutbox(admin, getTransport(), { limit: 10 }).catch(() => null);
  }

  return {
    status: deliveredAny ? "sent" : "failed",
    ...(errorReasons.length ? { reason: errorReasons.join("; ") } : {}),
    intervalDays: remainingDays,
  };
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
        providerPaidAtSeconds: captured?.created_at,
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

export async function runVendorSubscriptionLifecycle(
  admin: SupabaseClient,
  options: { now?: Date; vendorId?: string } = {},
) {
  const now = options.now || new Date();
  const nowIso = now.toISOString();
  const cfg = await loadSubscriptionLifecycleConfig(admin);

  await applyDueScheduledPlanChanges(admin, { vendorId: options.vendorId, now }).catch(() => null);
  const reconciledPaid = await reconcilePendingRenewalLinks(admin).catch(() => 0);

  let query = admin
    .from("vendors")
    .select(
      "id,owner_id,name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,subscription_status,grace_period_end,subscription_hidden_at,subscription_date_verification_status,marketplace_visible,operational_status,admin_suspended,subscription_reminder_sent_for_expiry,last_reminder_days,vendor_plans(code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,gst_percent)",
    )
    .eq("vendor_kind", "subscription")
    .eq("operational_status", "active")
    .not("subscription_expires_at", "is", null)
    .not("plan_id", "is", null);

  if (options.vendorId) {
    query = query.eq("id", options.vendorId);
  }

  let { data: vendors, error } = await query;
  if (error && /billing_cycle|period_|quarterly_price|half_yearly_price|yearly_price|subscription_status|grace_period_end|subscription_hidden_at|admin_suspended|last_reminder|subscription_date_verification_status|marketplace_visible|operational_status/i.test(error.message || "")) {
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
    remindedByInterval: { days7: 0, days3: 0, days1: 0 },
    failedReminders: 0,
    skippedAlreadyReminded: 0,
    skippedAlreadyRenewed: 0,
    movedToGracePeriod: 0,
    movedToExpired: 0,
    shopsHidden: 0,
    reconciledPaid,
    errors: 0,
  };

  for (const vendor of (vendors || []) as ReminderVendorRow[]) {
    try {
      const dateVer = String(vendor.subscription_date_verification_status || "").toLowerCase();
      if (dateVer === "pending_review" || dateVer === "incomplete_payment_record") {
        // Task H8 safeguard: never remind as overdue or auto-expire awaiting-verification vendors
        continue;
      }
      if (vendor.admin_suspended === true) {
        continue;
      }

      const effectiveExpiryIso = vendor.period_end || vendor.subscription_expires_at || null;
      if (!effectiveExpiryIso) continue;
      const embeddedPlan = Array.isArray(vendor.vendor_plans) ? vendor.vendor_plans[0] : vendor.vendor_plans;
      const rawPlanCode = embeddedPlan?.code || "";
      if (!rawPlanCode || !isPaidVendorPlan(rawPlanCode)) continue;

      const remainingDays = computeRemainingSubscriptionDays(effectiveExpiryIso, now);
      if (remainingDays === null) continue;

      // 1. Renewal Reminders (7 days, 3 days, 1 day before expiry)
      if (cfg.reminderIntervalsDays.includes(remainingDays)) {
        const res = await maybeSendSubscriptionRenewalReminderForVendor(admin, vendor, {
          now,
          flushOutbox: false,
          reminderIntervals: cfg.reminderIntervalsDays,
        });
        if (res.status === "sent") {
          summary.eligible += 1;
          summary.reminded += 1;
          if (res.intervalDays === 7) summary.remindedByInterval.days7 += 1;
          if (res.intervalDays === 3) summary.remindedByInterval.days3 += 1;
          if (res.intervalDays === 1) summary.remindedByInterval.days1 += 1;
        } else if (res.status === "failed") {
          summary.eligible += 1;
          summary.failedReminders += 1;
        } else if (res.status === "skipped_already_reminded") {
          summary.eligible += 1;
          summary.skippedAlreadyReminded += 1;
        } else if (res.status === "skipped_already_renewed") {
          summary.eligible += 1;
          summary.skippedAlreadyRenewed += 1;
        }
      }

      // 2. Grace Period & Expiry Transitions (Asia/Kolkata calendar days)
      if (remainingDays < 0) {
        const alreadyRenewed = await hasPaidRenewalForCycle(
          admin,
          vendor.id,
          effectiveExpiryIso,
          vendor.period_start || vendor.subscription_started_at,
        );
        if (alreadyRenewed) continue;

        const graceEndIso = vendor.grace_period_end || computeGracePeriodEndIso(effectiveExpiryIso, cfg.gracePeriodDays);
        const remGrace = computeRemainingGraceDays({
          periodEnd: effectiveExpiryIso,
          gracePeriodEnd: graceEndIso,
          gracePeriodDays: cfg.gracePeriodDays,
          now,
        });
        const planLimits = getPlanLimits(normalizePlanCode(rawPlanCode));
        const inGrace = cfg.gracePeriodDays > 0 && remGrace !== null && remGrace >= 0;

        if (inGrace) {
          const prevStatus = String(vendor.subscription_status || "active").toLowerCase();
          const shouldHide = !cfg.gracePeriodShopVisible;
          const patch: Record<string, unknown> = {
            subscription_status: "grace_period",
            grace_period_end: graceEndIso,
            updated_at: nowIso,
            ...(shouldHide
              ? {
                  marketplace_visible: false,
                  subscription_hidden_at: vendor.subscription_hidden_at || nowIso,
                }
              : {}),
          };
          try { await admin.from("vendors").update(patch).eq("id", vendor.id); } catch { /* non-blocking */ }
          if (shouldHide && vendor.marketplace_visible !== false) summary.shopsHidden += 1;

          if (prevStatus !== "grace_period") {
            summary.movedToGracePeriod += 1;
            if (vendor.owner_id) {
              try {
                await admin.from("notifications").insert({
                  recipient_id: vendor.owner_id,
                  kind: "vendor_subscription_grace_period",
                  title: `Subscription in Grace Period (${cfg.gracePeriodDays} days)`,
                  body: `Your ${planLimits.name} subscription expired on ${formatSubscriptionDateDisplay(effectiveExpiryIso)}. You are in a ${cfg.gracePeriodDays}-day grace period until ${formatSubscriptionDateDisplay(graceEndIso)}. Your shop is temporarily hidden from customers until you renew.`,
                  entity_type: "vendor_subscription",
                  entity_id: vendor.id,
                });
              } catch { /* non-blocking */ }
            }
            try {
              await admin.from("vendor_subscription_lifecycle_logs").insert({
                vendor_id: vendor.id,
                event_type: "entered_grace_period",
                previous_status: prevStatus,
                next_status: "grace_period",
                period_end: effectiveExpiryIso,
                grace_period_end: graceEndIso,
                details: { gracePeriodDays: cfg.gracePeriodDays, shopHidden: shouldHide },
              });
            } catch { /* non-blocking */ }
          }
        } else {
          // Grace period ended -> Expired! Hide shop permanently until renewed, preserve all existing data & products.
          const prevStatus = String(vendor.subscription_status || "active").toLowerCase();
          const patch: Record<string, unknown> = {
            subscription_status: "expired",
            grace_period_end: graceEndIso,
            marketplace_visible: false,
            subscription_hidden_at: vendor.subscription_hidden_at || nowIso,
            updated_at: nowIso,
          };
          try { await admin.from("vendors").update(patch).eq("id", vendor.id); } catch { /* non-blocking */ }
          if (vendor.marketplace_visible !== false) summary.shopsHidden += 1;

          if (prevStatus !== "expired") {
            summary.movedToExpired += 1;
            if (vendor.owner_id) {
              try {
                await admin.from("notifications").insert({
                  recipient_id: vendor.owner_id,
                  kind: "vendor_subscription_expired",
                  title: "Subscription Expired – Shop Unavailable",
                  body: "Your subscription has expired, and your shop is temporarily unavailable to customers. Kindly renew your subscription to restore your shop visibility.",
                  entity_type: "vendor_subscription",
                  entity_id: vendor.id,
                });
              } catch { /* non-blocking */ }
            }
            try {
              await admin.from("vendor_subscription_lifecycle_logs").insert({
                vendor_id: vendor.id,
                event_type: "expired",
                previous_status: prevStatus,
                next_status: "expired",
                period_end: effectiveExpiryIso,
                grace_period_end: graceEndIso,
                details: { planCode: rawPlanCode, shopHidden: true },
              });
            } catch { /* non-blocking */ }
          }
        }
      }
    } catch (err) {
      summary.errors += 1;
      console.error("[subscription-lifecycle] vendor failed:", vendor.id, err);
    }
  }

  if (summary.reminded > 0) {
    await processOutbox(admin, getTransport(), { limit: Math.max(25, summary.reminded) }).catch(() => null);
  }

  try {
    await admin.from("vendor_subscription_lifecycle_logs").insert({
      vendor_id: options.vendorId || null,
      event_type: "cron_run_completed",
      details: summary,
    });
  } catch { /* non-blocking */ }

  return summary;
}

export async function runVendorSubscriptionExpiryReminders(
  admin: SupabaseClient,
  options: { now?: Date; vendorId?: string } = {},
) {
  return runVendorSubscriptionLifecycle(admin, options);
}

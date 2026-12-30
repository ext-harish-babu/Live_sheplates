import { checkOffer } from "./subscription-offers-server.ts";
import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail } from "./email/outbox.ts";
import {
  addBillingCycleDuration,
  addBillingCycleMonth,
  computeSubscriptionPeriod,
  formatSubscriptionDateDisplay,
  getBillingCycleMeta,
  getPlanLimits,
  normalizeBillingCycle,
  normalizePlanCode,
} from "./plans.ts";
import { enqueueVerifiedSubscriptionBillingSync } from "./zoho-books-sync.ts";

export function verifyRazorpayCheckoutSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  secret: string,
): boolean {
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayPaymentLinkSignature(
  paymentLinkId: string,
  paymentLinkReferenceId: string,
  paymentLinkStatus: string,
  razorpayPaymentId: string,
  signature: string,
  secret: string,
): boolean {
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${paymentLinkId}|${paymentLinkReferenceId}|${paymentLinkStatus}|${razorpayPaymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function nextMonthFirstIso(): string {
  const now = new Date();
  const year = now.getUTCMonth() === 11 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  const month = now.getUTCMonth() === 11 ? 1 : now.getUTCMonth() + 2;
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

// Subscription Taster can be activated without a payment link. A paid period
// (including a promotion) or any existing subscription must always win.
export async function startExemptTasterMonth(admin: SupabaseClient, vendorId: string) {
  const { data: vendor, error } = await admin.from("vendors")
    .select("activated_at,billing_cycle,vendor_plans(code),period_start,period_end,subscription_started_at,subscription_expires_at,subscription_renewed_at")
    .eq("id", vendorId).eq("vendor_kind", "subscription").maybeSingle();
  if (error) throw error;
  const plan = Array.isArray(vendor?.vendor_plans) ? vendor.vendor_plans[0] : vendor?.vendor_plans;
  if (plan?.code !== "taster" || normalizeBillingCycle(vendor?.billing_cycle) !== "monthly" ||
      !vendor?.activated_at || vendor.period_start || vendor.period_end || vendor.subscription_started_at ||
      vendor.subscription_expires_at || vendor.subscription_renewed_at) return;
  const history = await admin.from("vendor_subscription_payments").select("id")
    .eq("vendor_id", vendorId).eq("status", "paid").limit(1);
  if (history.error) throw history.error;
  if (history.data.length) return;
  const period = computeSubscriptionPeriod({ paidAt: vendor.activated_at, billingCycle: "monthly", firstMonthly: true });
  const saved = await admin.from("vendors").update({
    period_start: period.periodStart, subscription_started_at: period.periodStart,
    period_end: period.periodEnd, subscription_expires_at: period.periodEnd,
    subscription_status: "active", subscription_reminder_sent_for_expiry: null, last_reminder_days: null,
  }).eq("id", vendorId).eq("activated_at", vendor.activated_at)
    .is("period_start", null).is("period_end", null).is("subscription_started_at", null)
    .is("subscription_expires_at", null).is("subscription_renewed_at", null);
  if (saved.error) throw saved.error;
}

export async function confirmVendorSubscriptionPayment(
  admin: SupabaseClient,
  input: {
    razorpayOrderId?: string;
    paymentLinkId?: string;
    razorpayPaymentId: string;
    providerPaidAtSeconds?: number;
    amountPaise?: number;
    currency?: string | null;
    expectedUserId?: string | null;
    expectedVendorId?: string | null;
  },
): Promise<{
  ok: boolean;
  alreadyPaid?: boolean;
  reason?: string;
  changeType?: string;
  billingCycle?: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  subscriptionExpiresAt?: string | null;
  payment?: Record<string, unknown>;
}> {
  if (input.currency !== undefined && input.currency !== null && String(input.currency).trim() !== "" && String(input.currency).trim().toUpperCase() !== "INR") {
    return { ok: false, reason: "currency_mismatch" };
  }

  const query = admin.from("vendor_subscription_payments").select("*");
  const { data: paymentRow, error: fetchErr } = input.paymentLinkId
    ? await query.eq("payment_link_id", input.paymentLinkId).maybeSingle()
    : input.razorpayOrderId
      ? await query.eq("razorpay_order_id", input.razorpayOrderId).maybeSingle()
      : { data: null, error: new Error("Missing identifier") };

  if (fetchErr || !paymentRow) {
    return { ok: false, reason: "payment_not_found" };
  }

  if (input.expectedUserId && String(paymentRow.user_id) !== String(input.expectedUserId)) {
    return { ok: false, reason: "ownership_mismatch" };
  }
  if (input.expectedVendorId && paymentRow.vendor_id && String(paymentRow.vendor_id) !== String(input.expectedVendorId)) {
    return { ok: false, reason: "ownership_mismatch" };
  }

  if (paymentRow.status === "paid") {
    return {
      ok: true,
      alreadyPaid: true,
      changeType: String(paymentRow.change_type || "onboarding"),
      billingCycle: normalizeBillingCycle(paymentRow.billing_cycle as string | null),
      periodStart: (paymentRow.period_start as string | null) || null,
      periodEnd: (paymentRow.period_end as string | null) || null,
      subscriptionExpiresAt: (paymentRow.period_end as string | null) || null,
      payment: paymentRow as Record<string, unknown>,
    };
  }
  if (paymentRow.status === "expired" || paymentRow.status === "cancelled" || paymentRow.status === "failed") {
    return { ok: false, reason: `payment_${paymentRow.status}` };
  }
  // Only signed events and server-fetched payment details supply this time.
  // A delayed callback must not move the purchase into another IST date.
  const receivedAt = Date.now();
  const providerMs = Number(input.providerPaidAtSeconds) * 1000;
  const purchasedAt = providerMs > 0 && providerMs <= receivedAt ? providerMs : receivedAt;
  if (paymentRow.expires_at && new Date(String(paymentRow.expires_at)).getTime() <= purchasedAt) {
    await admin
      .from("vendor_subscription_payments")
      .update({ status: "expired", updated_at: new Date().toISOString() })
      .eq("id", paymentRow.id)
      .in("status", ["created", "pending"]);
    return { ok: false, reason: "payment_expired" };
  }

  // Prevent duplicate paid onboarding rows across retries/multiple links for the same vendor
  if (paymentRow.vendor_id && String(paymentRow.change_type || "onboarding") === "onboarding") {
    const { data: priorPaid } = await admin
      .from("vendor_subscription_payments")
      .select("*")
      .eq("vendor_id", paymentRow.vendor_id)
      .eq("change_type", "onboarding")
      .eq("status", "paid")
      .limit(1)
      .maybeSingle();
    if (priorPaid && priorPaid.id !== paymentRow.id && priorPaid.status === "paid") {
      return {
        ok: true,
        alreadyPaid: true,
        changeType: String(priorPaid.change_type || "onboarding"),
        billingCycle: normalizeBillingCycle(priorPaid.billing_cycle as string | null),
        periodStart: (priorPaid.period_start as string | null) || null,
        periodEnd: (priorPaid.period_end as string | null) || null,
        subscriptionExpiresAt: (priorPaid.period_end as string | null) || null,
        payment: priorPaid as Record<string, unknown>,
      };
    }
  }

  if (input.amountPaise !== undefined && input.amountPaise !== null && Number(input.amountPaise) !== Number(paymentRow.amount_paise)) {
    return { ok: false, reason: "amount_mismatch" };
  }

  const paidAt = new Date(purchasedAt).toISOString();
  // Recheck the stored selection at settlement. A withdrawn promotion still
  // entitles a paying vendor to the full standard subscription.
  let offerCode = paymentRow.offer_code || null;
  let confirmedOfferEnd: string | undefined;
  if (offerCode) {
    const eligibility = await checkOffer(admin, offerCode, paymentRow, new Date(paidAt));
    if (eligibility.error) offerCode = null;
    else confirmedOfferEnd = eligibility.end;
  }
  const billingCycle = normalizeBillingCycle(paymentRow.billing_cycle);
  const changeType = String(paymentRow.change_type || "onboarding");
  let firstMonthly = false;
  if (!confirmedOfferEnd && paymentRow.vendor_id && changeType === "onboarding" && billingCycle === "monthly") {
    const history = await admin.from("vendor_subscription_payments").select("id")
      .eq("vendor_id", paymentRow.vendor_id).eq("status", "paid").limit(1);
    if (history.error) throw history.error;
    const vendor = await admin.from("vendors").select("activated_at,subscription_started_at,period_start,period_end,subscription_expires_at,subscription_renewed_at")
      .eq("id", paymentRow.vendor_id).single();
    if (vendor.error) throw vendor.error;
    firstMonthly = !history.data.length && !vendor.data.activated_at && !vendor.data.period_start &&
      !vendor.data.period_end && !vendor.data.subscription_expires_at &&
      !vendor.data.subscription_started_at && !vendor.data.subscription_renewed_at;
  }
  const effective = String(paymentRow.effective_from || "").slice(0, 10);
  const onboarding = changeType === "onboarding" ? computeSubscriptionPeriod({
    billingCycle, firstMonthly,
    paidAt: effective > paidAt.slice(0, 10) ? effective + "T00:00:00.000Z" : paidAt,
  }) : null;
  const claim = admin
    .from("vendor_subscription_payments")
    .update({
      status: "paid",
      // Older installations have the paid history but no optional bonus marker.
      ...(firstMonthly && "first_month_bonus" in paymentRow ? { first_month_bonus: true } : {}),
      ...(onboarding ? { period_start: onboarding.periodStart, period_end: onboarding.periodEnd } : {}),
      ...(confirmedOfferEnd ? { period_end: confirmedOfferEnd } : {}),
      ...(paymentRow.offer_code ? { offer_code: offerCode } : {}),
      razorpay_payment_id: input.razorpayPaymentId,
      paid_at: paidAt,
      updated_at: paidAt,
    })
    .eq("id", paymentRow.id)
    .in("status", ["created", "pending"]);
  const updated = await (paymentRow.offer_code
    ? claim.eq("offer_code", paymentRow.offer_code)
    : paymentRow.offer_code === null ? claim.is("offer_code", null) : claim)
    .select("*")
    .maybeSingle();

  if (!updated.data) {
    const reread = await admin
      .from("vendor_subscription_payments")
      .select("*")
      .eq("id", paymentRow.id)
      .maybeSingle();
    if (reread.data?.status === "paid") {
      return { ok: true, alreadyPaid: true, payment: reread.data as Record<string, unknown> };
    }
    return { ok: false, reason: "update_conflict" };
  }

  const planCode = normalizePlanCode(String(paymentRow.plan_code));
  const limits = getPlanLimits(planCode);
  const planLookup = await admin
    .from("vendor_plans")
    .select("id, code")
    .eq("code", planCode)
    .maybeSingle();

  const cycleMeta = getBillingCycleMeta(billingCycle);
  const vendorId = paymentRow.vendor_id ? String(paymentRow.vendor_id) : "";
  const userId = String(paymentRow.user_id);
  let periodStartIso: string | null = null;
  let nextExpiryIso: string | null = null;

  if (vendorId && onboarding) {
    periodStartIso = onboarding.periodStart;
    nextExpiryIso = confirmedOfferEnd ?? onboarding.periodEnd;
    // Payment confirmation MUST NOT automatically activate the vendor or open the shop.
    const onboardingUpdateRes = await admin
      .from("vendors")
      .update({
        plan_id: planLookup.data?.id || undefined,
        billing_cycle: billingCycle,
        billing_status: "paid",
        onboarding_status: "payment_confirmed_awaiting_activation",
        operational_status: "inactive",
        marketplace_visible: false,
        store_open_today: false,
        period_start: periodStartIso,
        period_end: nextExpiryIso,
        subscription_started_at: periodStartIso,
        subscription_expires_at: nextExpiryIso,
        base_amount_inr: paymentRow.base_amount_inr ?? null,
        gst_amount_inr: paymentRow.gst_amount_inr ?? null,
        subscription_amount_inr: paymentRow.total_amount_inr ?? null,
        subscription_status: "awaiting_activation",
        grace_period_end: null,
        subscription_hidden_at: null,
        subscription_reminder_sent_for_expiry: null,
        last_reminder_days: null,
        updated_at: paidAt,
      })
      .eq("id", vendorId);
    if (onboardingUpdateRes?.error && /base_amount_inr|gst_amount_inr|subscription_status|grace_period_end|subscription_hidden_at|last_reminder/i.test(onboardingUpdateRes.error.message || "")) {
      await admin
        .from("vendors")
        .update({
          plan_id: planLookup.data?.id || undefined,
          billing_cycle: billingCycle,
          billing_status: "paid",
          onboarding_status: "payment_confirmed_awaiting_activation",
          operational_status: "inactive",
          marketplace_visible: false,
          store_open_today: false,
          period_start: periodStartIso,
          period_end: nextExpiryIso,
          subscription_started_at: periodStartIso,
          subscription_expires_at: nextExpiryIso,
          subscription_amount_inr: paymentRow.total_amount_inr ?? null,
          subscription_reminder_sent_for_expiry: null,
          updated_at: paidAt,
        })
        .eq("id", vendorId);
    }
  } else if (vendorId && (changeType === "upgrade" || changeType === "downgrade" || changeType === "cycle_change")) {
    const vendorSel = await admin
      .from("vendors")
      .select("name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,vendor_plans(code)")
      .eq("id", vendorId)
      .maybeSingle();
    const currentVendor = vendorSel.error && /billing_cycle|period_/i.test(vendorSel.error.message || "")
      ? (await admin
          .from("vendors")
          .select("name,subscription_started_at,subscription_expires_at,vendor_plans(code)")
          .eq("id", vendorId)
          .maybeSingle()).data
      : vendorSel.data;

    const cv = (currentVendor || {}) as {
      period_start?: string | null;
      period_end?: string | null;
      subscription_started_at?: string | null;
      subscription_expires_at?: string | null;
    };
    const existingEndIso = cv.period_end || cv.subscription_expires_at || null;
    const existingEndMs = existingEndIso ? new Date(existingEndIso).getTime() : NaN;
    const paidMs = new Date(paidAt).getTime();
    const hasActivePeriod = Number.isFinite(existingEndMs) && existingEndMs > paidMs;

    if (hasActivePeriod && existingEndIso) {
      // Founder-approved rule: current subscription stays active until existing period ends; new change stays Scheduled.
      periodStartIso = new Date(existingEndMs).toISOString();
      nextExpiryIso = confirmedOfferEnd ?? addBillingCycleDuration(periodStartIso, billingCycle).toISOString();
      await admin
        .from("vendors")
        .update({
          scheduled_plan_code: planCode,
          scheduled_billing_cycle: billingCycle,
          scheduled_effective_date: periodStartIso,
          scheduled_period_end: nextExpiryIso,
          scheduled_change_type: changeType,
          updated_at: paidAt,
        })
        .eq("id", vendorId)
        .then(async (res) => {
          if (!res.error || !/scheduled_/i.test(res.error.message || "")) return res;
          return { data: null, error: null };
        });

      const activationLabel = formatSubscriptionDateDisplay(periodStartIso);
      const revisedEndLabel = formatSubscriptionDateDisplay(nextExpiryIso);
      try {
        await admin.from("notifications").insert({
          recipient_id: userId,
          kind: "vendor_plan_scheduled",
          title: `Subscription change scheduled — ${limits.name} (${cycleMeta.label})`,
          body: `Payment confirmed (₹${Number(paymentRow.total_amount_inr || 0).toFixed(2)}). Your current plan remains active until ${activationLabel}. Your ${limits.name} (${cycleMeta.label}) subscription activates on ${activationLabel} until ${revisedEndLabel}.`,
          entity_type: "vendor_subscription",
          entity_id: vendorId,
        });
      } catch { /* non-blocking notification */ }
    } else {
      // No active unexpired period: activate immediately
      const period = computeSubscriptionPeriod({ billingCycle, paidAt, isRenewal: false });
      periodStartIso = period.periodStart;
      nextExpiryIso = confirmedOfferEnd ?? period.periodEnd;
      await admin
        .from("vendors")
        .update({
          plan_id: planLookup.data?.id || undefined,
          billing_cycle: billingCycle,
          billing_status: "paid",
          period_start: periodStartIso,
          period_end: nextExpiryIso,
          subscription_started_at: periodStartIso,
          subscription_expires_at: nextExpiryIso,
          subscription_renewed_at: paidAt,
          subscription_amount_inr: paymentRow.total_amount_inr ?? null,
          subscription_reminder_sent_for_expiry: null,
          scheduled_plan_code: null,
          scheduled_billing_cycle: null,
          scheduled_effective_date: null,
          scheduled_period_end: null,
          scheduled_change_type: null,
          updated_at: paidAt,
        })
        .eq("id", vendorId)
        .then(async (res) => {
          if (!res.error || !/scheduled_/i.test(res.error.message || "")) return res;
          return admin
            .from("vendors")
            .update({
              plan_id: planLookup.data?.id || undefined,
              billing_cycle: billingCycle,
              billing_status: "paid",
              period_start: periodStartIso,
              period_end: nextExpiryIso,
              subscription_started_at: periodStartIso,
              subscription_expires_at: nextExpiryIso,
              subscription_renewed_at: paidAt,
              subscription_amount_inr: paymentRow.total_amount_inr ?? null,
              subscription_reminder_sent_for_expiry: null,
              updated_at: paidAt,
            })
            .eq("id", vendorId);
        });
    }
  } else if (vendorId && changeType === "renewal") {
    const vendorSel = await admin
      .from("vendors")
      .select(
        "name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,verification_status,operational_status,onboarding_status,marketplace_visible,subscription_status,subscription_hidden_at,admin_suspended",
      )
      .eq("id", vendorId)
      .maybeSingle();
    const currentVendor = vendorSel.error && /billing_cycle|period_|subscription_status|subscription_hidden_at|admin_suspended/i.test(vendorSel.error.message || "")
      ? (await admin
          .from("vendors")
          .select("name,subscription_started_at,subscription_expires_at,verification_status,operational_status,onboarding_status,marketplace_visible")
          .eq("id", vendorId)
          .maybeSingle()).data
      : vendorSel.data;

    const cv = (currentVendor || {}) as {
      period_start?: string | null;
      period_end?: string | null;
      subscription_started_at?: string | null;
      subscription_expires_at?: string | null;
      verification_status?: string | null;
      operational_status?: string | null;
      onboarding_status?: string | null;
      marketplace_visible?: boolean | null;
      subscription_status?: string | null;
      subscription_hidden_at?: string | null;
      admin_suspended?: boolean | null;
    };
    const period = computeSubscriptionPeriod({
      billingCycle,
      paidAt,
      isRenewal: true,
      existingPeriodStart: cv.period_start || cv.subscription_started_at,
      existingPeriodEnd: cv.period_end || cv.subscription_expires_at,
    });
    periodStartIso = period.periodStart;
    nextExpiryIso = confirmedOfferEnd ?? period.periodEnd;

    // Task H9 D5–D7: Restore shop visibility ONLY if previously hidden by grace/expiry
    // AND vendor still satisfies verification/activation AND is NOT suspended by Admin/Operations.
    // Never modifies vendor_menu_items.active (unpublished drafts stay unpublished; published stay published).
    const wasHiddenByLifecycle =
      Boolean(cv.subscription_hidden_at) ||
      cv.subscription_status === "grace_period" ||
      cv.subscription_status === "expired";
    const eligibleToRestore =
      wasHiddenByLifecycle &&
      cv.admin_suspended !== true &&
      cv.verification_status === "verified" &&
      cv.operational_status === "active" &&
      ["active", "live"].includes(String(cv.onboarding_status || "live"));

    const h9RenewalPatch: Record<string, unknown> = {
      plan_id: planLookup.data?.id || undefined,
      billing_cycle: billingCycle,
      billing_status: "paid",
      period_start: periodStartIso,
      period_end: nextExpiryIso,
      subscription_started_at: periodStartIso,
      subscription_expires_at: nextExpiryIso,
      subscription_renewed_at: paidAt,
      base_amount_inr: paymentRow.base_amount_inr ?? null,
      gst_amount_inr: paymentRow.gst_amount_inr ?? null,
      subscription_amount_inr: paymentRow.total_amount_inr ?? null,
      subscription_status: "active",
      grace_period_end: null,
      subscription_hidden_at: null,
      subscription_reminder_sent_for_expiry: null,
      last_reminder_days: null,
      updated_at: paidAt,
      ...(eligibleToRestore ? { marketplace_visible: true } : {}),
    };

    const renewalUpdateRes = await admin
      .from("vendors")
      .update(h9RenewalPatch)
      .eq("id", vendorId);
    if (renewalUpdateRes?.error && /base_amount_inr|gst_amount_inr|subscription_status|grace_period_end|subscription_hidden_at|last_reminder/i.test(renewalUpdateRes.error.message || "")) {
      await admin
        .from("vendors")
        .update({
          plan_id: planLookup.data?.id || undefined,
          billing_cycle: billingCycle,
          billing_status: "paid",
          period_start: periodStartIso,
          period_end: nextExpiryIso,
          subscription_started_at: periodStartIso,
          subscription_expires_at: nextExpiryIso,
          subscription_renewed_at: paidAt,
          subscription_amount_inr: paymentRow.total_amount_inr ?? null,
          subscription_reminder_sent_for_expiry: null,
          updated_at: paidAt,
          ...(eligibleToRestore ? { marketplace_visible: true } : {}),
        })
        .eq("id", vendorId);
    }

    // Stop any pending/failed reminders from the previous subscription period
    try {
      await admin
        .from("vendor_subscription_reminders")
        .update({ delivery_status: "cancelled", cancelled_at: paidAt })
        .eq("vendor_id", vendorId)
        .in("delivery_status", ["pending", "failed", "retrying"]);
    } catch { /* non-blocking if columns not migrated yet */ }

    // Expire any remaining uncompleted renewal links for this vendor so they cannot be paid twice
    await admin
      .from("vendor_subscription_payments")
      .update({ status: "expired", updated_at: paidAt })
      .eq("vendor_id", vendorId)
      .eq("change_type", "renewal")
      .neq("id", paymentRow.id)
      .in("status", ["created", "pending"]);

    if (eligibleToRestore) {
      try {
        await admin.from("vendor_subscription_lifecycle_logs").insert({
          vendor_id: vendorId,
          event_type: "restored_after_renewal",
          previous_status: cv.subscription_status || "expired",
          next_status: "active",
          period_end: nextExpiryIso,
          grace_period_end: null,
          details: { paymentId: paymentRow.id, planCode, billingCycle },
        });
      } catch { /* non-blocking */ }
    }

    try {
      await admin.from("notifications").insert({
        recipient_id: userId,
        kind: "vendor_subscription_renewed",
        title: `Subscription renewed — ${limits.name} (${cycleMeta.label})`,
        body: "Your subscription has been successfully renewed. Your eligible shop visibility and subscription benefits have been restored. Thank you for continuing your journey with Sheplates.",
        entity_type: "vendor_subscription",
        entity_id: vendorId,
      });
    } catch { /* non-blocking notification */ }
  }

  if (!onboarding && (periodStartIso || nextExpiryIso)) {
    try {
      await admin
        .from("vendor_subscription_payments")
        .update({
          period_start: periodStartIso,
          period_end: nextExpiryIso,
          updated_at: paidAt,
        })
        .eq("id", paymentRow.id);
    } catch { /* non-blocking period sync */ }
  }

  if (changeType === "onboarding") {
    await admin
      .from("vendor_onboarding_drafts")
      .update({ onboarding_status: "payment_confirmed_awaiting_activation", updated_at: paidAt })
      .eq("user_id", userId);

    if (vendorId) {
      const [{ data: vInfo }, { data: opsStaff }] = await Promise.all([
        admin.from("vendors").select("name").eq("id", vendorId).maybeSingle(),
        admin.from("profiles").select("id").in("role", ["operations", "admin"]),
      ]);
      const vName = vInfo?.name || "A vendor";
      if (opsStaff?.length) {
        try {
          await admin.from("notifications").insert(
            opsStaff.map((staff) => ({
              recipient_id: staff.id,
              kind: "vendor_payment_confirmed",
              title: "Subscription payment confirmed — Ready for activation",
              body: `${vName} completed ₹${Number(paymentRow.total_amount_inr || 0).toFixed(2)} subscription payment (${limits.name}). Review & activate in Vendor Verification.`,
              entity_type: "vendor",
              entity_id: vendorId,
            })),
          );
        } catch { /* non-blocking ops notification */ }
      }
    }
  }

  let agreementVersion = "1.0";
  if (paymentRow.agreement_record_id) {
    const ag = await admin
      .from("vendor_agreement_records")
      .select("agreement_version")
      .eq("id", paymentRow.agreement_record_id)
      .maybeSingle();
    if (ag.data?.agreement_version) agreementVersion = String(ag.data.agreement_version);
  }

  if (vendorId) {
    const orderOrLinkRef = input.razorpayOrderId || String(paymentRow.razorpay_order_id || paymentRow.payment_link_id || input.paymentLinkId || "");
    const paymentRefStr = String(paymentRow.payment_reference || orderOrLinkRef || input.razorpayPaymentId || "");
    const isScheduledChange =
      (changeType === "upgrade" || changeType === "downgrade" || changeType === "cycle_change") &&
      Boolean(periodStartIso && new Date(periodStartIso).getTime() > new Date(paidAt).getTime());

    const planChangePayload: Record<string, unknown> = {
      vendor_id: vendorId,
      user_id: userId,
      old_plan_code: paymentRow.previous_plan_code || null,
      new_plan_code: planCode,
      billing_cycle: billingCycle,
      previous_billing_cycle: paymentRow.previous_billing_cycle || null,
      new_billing_cycle: billingCycle,
      adjustment_amount: Number(paymentRow.adjustment_amount || 0),
      payment_reference: paymentRefStr || null,
      change_type: changeType,
      agreement_version: agreementVersion,
      agreement_record_id: paymentRow.agreement_record_id || null,
      payment_id: paymentRow.id,
      effective_from: periodStartIso ? periodStartIso.slice(0, 10) : (paymentRow.effective_from || paidAt.slice(0, 10)),
      scheduled_period_start: periodStartIso,
      scheduled_period_end: nextExpiryIso,
      status: isScheduledChange ? "scheduled" : "applied",
      applied_at: isScheduledChange ? null : paidAt,
    };

    const insertChangeRes = await admin.from("vendor_plan_changes").insert(planChangePayload);
    if (insertChangeRes.error && /previous_billing_cycle|new_billing_cycle|adjustment_amount|payment_reference|scheduled_period|applied_at/i.test(insertChangeRes.error.message || "")) {
      await admin.from("vendor_plan_changes").insert({
        vendor_id: vendorId,
        user_id: userId,
        old_plan_code: paymentRow.previous_plan_code || null,
        new_plan_code: planCode,
        billing_cycle: billingCycle,
        change_type: changeType === "cycle_change" ? "upgrade" : changeType,
        agreement_version: agreementVersion,
        agreement_record_id: paymentRow.agreement_record_id || null,
        payment_id: paymentRow.id,
        effective_from: periodStartIso ? periodStartIso.slice(0, 10) : (paymentRow.effective_from || paidAt.slice(0, 10)),
        status: isScheduledChange ? "scheduled" : "applied",
      });
    }

    try {
      await admin.from("audit_logs").insert({
        actor_id: userId,
        action: changeType === "onboarding" ? "vendor_onboarding_paid" : isScheduledChange ? `vendor_plan_${changeType}_scheduled` : `vendor_plan_${changeType}_paid`,
        entity_type: "vendor",
        entity_id: vendorId,
        after_data: {
          old_plan_code: paymentRow.previous_plan_code || null,
          new_plan_code: planCode,
          previous_billing_cycle: paymentRow.previous_billing_cycle || null,
          billing_cycle: billingCycle,
          adjustment_amount: Number(paymentRow.adjustment_amount || 0),
          payment_reference: paymentRefStr || null,
          period_start: periodStartIso,
          period_end: nextExpiryIso,
          status: isScheduledChange ? "scheduled" : "applied",
          agreement_version: agreementVersion,
          razorpay_order_id: orderOrLinkRef || null,
          razorpay_payment_id: input.razorpayPaymentId,
          total_amount_inr: paymentRow.total_amount_inr,
        },
      });
    } catch { /* non-blocking audit log */ }
  }

  const orderOrLinkRef = input.razorpayOrderId || String(paymentRow.razorpay_order_id || paymentRow.payment_link_id || input.paymentLinkId || "");
  const userRes = admin.auth?.admin?.getUserById ? await admin.auth.admin.getUserById(userId) : null;
  const recipientEmail = userRes?.data?.user?.email;
  if (recipientEmail) {
    await enqueueEmail(admin, {
      to: recipientEmail,
      template: "vendor_subscription_receipt",
      dedupeKey: `vendor_sub_receipt:${orderOrLinkRef || input.razorpayPaymentId}`,
      data: {
        isRenewal: changeType === "renewal",
        planName: limits.name,
        billingCycle: `${cycleMeta.label} (${cycleMeta.durationLabel})`,
        orderId: orderOrLinkRef || input.razorpayPaymentId,
        paymentId: input.razorpayPaymentId,
        baseAmount: `₹${Number(paymentRow.base_amount_inr).toFixed(2)}`,
        gstAmount: `₹${Number(paymentRow.gst_amount_inr).toFixed(2)} (${paymentRow.gst_percent}%)`,
        totalAmount: `₹${Number(paymentRow.total_amount_inr).toFixed(2)}`,
        paidAt: paidAt.slice(0, 10),
        periodStart: periodStartIso ? formatSubscriptionDateDisplay(periodStartIso) : undefined,
        validUntil: nextExpiryIso ? formatSubscriptionDateDisplay(nextExpiryIso) : undefined,
      },
    }).catch(() => null);
  }

  await enqueueVerifiedSubscriptionBillingSync(
    admin,
    (updated.data as Record<string, unknown>) || {
      ...paymentRow,
      status: "paid",
      period_start: periodStartIso,
      period_end: nextExpiryIso,
      razorpay_payment_id: input.razorpayPaymentId,
      paid_at: paidAt,
    },
  );

  return {
    ok: true,
    alreadyPaid: false,
    changeType,
    billingCycle,
    periodStart: periodStartIso,
    periodEnd: nextExpiryIso,
    subscriptionExpiresAt: nextExpiryIso,
    payment: updated.data as Record<string, unknown>,
  };
}

/**
 * Automatically activates any Scheduled plan or billing-cycle changes whose activation timestamp
 * (`scheduled_period_start` / `effective_from`) has been reached or passed.
 * Safe & idempotent across API requests and cron runs.
 */
export async function applyDueScheduledPlanChanges(
  admin: SupabaseClient,
  options: { vendorId?: string; now?: Date } = {},
): Promise<{ appliedCount: number; appliedVendorIds: string[] }> {
  const now = options.now || new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  let q = admin
    .from("vendor_plan_changes")
    .select("*")
    .eq("status", "scheduled")
    .order("created_at", { ascending: true });
  if (options.vendorId) q = q.eq("vendor_id", options.vendorId);

  const { data: scheduledRows, error } = await q;
  if (error || !scheduledRows?.length) {
    return { appliedCount: 0, appliedVendorIds: [] };
  }

  const appliedVendorIds: string[] = [];

  for (const row of scheduledRows as Array<Record<string, unknown>>) {
    const startRaw = (row.scheduled_period_start || (row.effective_from ? `${String(row.effective_from).slice(0, 10)}T00:00:00.000Z` : null)) as string | null;
    if (!startRaw) continue;
    const startMs = new Date(startRaw).getTime();
    if (!Number.isFinite(startMs) || startMs > nowMs) continue;

    const vendorId = String(row.vendor_id || "");
    const userId = String(row.user_id || "");
    const newPlanCode = normalizePlanCode(String(row.new_plan_code || "crave"));
    const newCycle = normalizeBillingCycle(String(row.new_billing_cycle || row.billing_cycle || "monthly"));
    const endRaw = (row.scheduled_period_end as string | null) || addBillingCycleDuration(startRaw, newCycle).toISOString();
    const newLimits = getPlanLimits(newPlanCode);

    const [{ data: planRow }, { data: pmtRow }] = await Promise.all([
      admin.from("vendor_plans").select("id").eq("code", newPlanCode).maybeSingle(),
      row.payment_id
        ? admin.from("vendor_subscription_payments").select("total_amount_inr").eq("id", String(row.payment_id)).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    await admin
      .from("vendors")
      .update({
        plan_id: planRow?.id || undefined,
        billing_cycle: newCycle,
        billing_status: "paid",
        period_start: startRaw,
        period_end: endRaw,
        subscription_started_at: startRaw,
        subscription_expires_at: endRaw,
        subscription_renewed_at: nowIso,
        subscription_amount_inr: pmtRow?.total_amount_inr ?? null,
        subscription_reminder_sent_for_expiry: null,
        scheduled_plan_code: null,
        scheduled_billing_cycle: null,
        scheduled_effective_date: null,
        scheduled_period_end: null,
        scheduled_change_type: null,
        updated_at: nowIso,
      })
      .eq("id", vendorId)
      .then(async (res) => {
        if (!res.error || !/scheduled_/i.test(res.error.message || "")) return res;
        return admin
          .from("vendors")
          .update({
            plan_id: planRow?.id || undefined,
            billing_cycle: newCycle,
            billing_status: "paid",
            period_start: startRaw,
            period_end: endRaw,
            subscription_started_at: startRaw,
            subscription_expires_at: endRaw,
            subscription_renewed_at: nowIso,
            subscription_amount_inr: pmtRow?.total_amount_inr ?? null,
            subscription_reminder_sent_for_expiry: null,
            updated_at: nowIso,
          })
          .eq("id", vendorId);
      });

    // Enforce plan entitlements when transitioning to a lower plan tier (deactivate newest excess items)
    if (newLimits.maxProducts !== Infinity) {
      const { data: activeProds } = await admin
        .from("vendor_menu_items")
        .select("id,created_at")
        .eq("vendor_id", vendorId)
        .eq("active", true)
        .order("created_at", { ascending: false });
      const prodsList = (activeProds || []) as Array<{ id: string }>;
      if (prodsList.length > newLimits.maxProducts) {
        const excessIds = prodsList.slice(0, prodsList.length - newLimits.maxProducts).map((p) => p.id);
        if (excessIds.length) {
          await admin.from("vendor_menu_items").update({ active: false }).in("id", excessIds);
        }
      }
    }

    await admin
      .from("vendor_plan_changes")
      .update({ status: "applied", applied_at: nowIso })
      .eq("id", String(row.id))
      .eq("status", "scheduled");

    if (userId) {
      try {
        await admin.from("notifications").insert({
          recipient_id: userId,
          kind: "vendor_plan_activated",
          title: `Scheduled subscription now active — ${newLimits.name}`,
          body: `Your scheduled ${newLimits.name} (${getBillingCycleMeta(newCycle).label}) subscription is now active until ${formatSubscriptionDateDisplay(endRaw)}.`,
          entity_type: "vendor_subscription",
          entity_id: vendorId,
        });
      } catch { /* non-blocking */ }
    }

    try {
      await admin.from("audit_logs").insert({
        actor_id: userId || null,
        actor_role: "system",
        action: "vendor_scheduled_plan_activated",
        entity_type: "vendor",
        entity_id: vendorId,
        after_data: {
          plan_change_id: row.id,
          new_plan_code: newPlanCode,
          new_billing_cycle: newCycle,
          period_start: startRaw,
          period_end: endRaw,
        },
      });
    } catch { /* non-blocking */ }

    appliedVendorIds.push(vendorId);
  }

  return { appliedCount: appliedVendorIds.length, appliedVendorIds };
}

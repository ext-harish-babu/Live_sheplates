import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail } from "./email/outbox.ts";
import {
  addBillingCycleMonth,
  computeSubscriptionPeriod,
  formatSubscriptionDateDisplay,
  getBillingCycleMeta,
  getPlanLimits,
  normalizeBillingCycle,
  normalizePlanCode,
} from "./plans.ts";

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

export async function confirmVendorSubscriptionPayment(
  admin: SupabaseClient,
  input: {
    razorpayOrderId?: string;
    paymentLinkId?: string;
    razorpayPaymentId: string;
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
  if (paymentRow.expires_at && new Date(String(paymentRow.expires_at)).getTime() <= Date.now()) {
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

  const paidAt = new Date().toISOString();
  const updated = await admin
    .from("vendor_subscription_payments")
    .update({
      status: "paid",
      razorpay_payment_id: input.razorpayPaymentId,
      paid_at: paidAt,
      updated_at: paidAt,
    })
    .eq("id", paymentRow.id)
    .in("status", ["created", "pending"])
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

  const billingCycle = normalizeBillingCycle(paymentRow.billing_cycle ? String(paymentRow.billing_cycle) : null);
  const cycleMeta = getBillingCycleMeta(billingCycle);
  const changeType = String(paymentRow.change_type || "onboarding");
  const vendorId = paymentRow.vendor_id ? String(paymentRow.vendor_id) : "";
  const userId = String(paymentRow.user_id);
  let periodStartIso: string | null = null;
  let nextExpiryIso: string | null = null;

  if (vendorId && changeType === "onboarding") {
    const agreedEffectiveDate = typeof paymentRow.effective_from === "string" ? paymentRow.effective_from.slice(0, 10) : "";
    const onboardingAnchor =
      agreedEffectiveDate && agreedEffectiveDate > paidAt.slice(0, 10)
        ? `${agreedEffectiveDate}T00:00:00.000Z`
        : paidAt;
    const period = computeSubscriptionPeriod({ billingCycle, paidAt: onboardingAnchor, isRenewal: false });
    periodStartIso = period.periodStart;
    nextExpiryIso = period.periodEnd;
    // Payment confirmation MUST NOT automatically activate the vendor or open the shop.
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
  } else if (vendorId && changeType === "upgrade") {
    const period = computeSubscriptionPeriod({ billingCycle, paidAt, isRenewal: false });
    periodStartIso = period.periodStart;
    nextExpiryIso = period.periodEnd;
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
      })
      .eq("id", vendorId);
  } else if (vendorId && changeType === "renewal") {
    const vendorSel = await admin
      .from("vendors")
      .select("name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at")
      .eq("id", vendorId)
      .maybeSingle();
    const currentVendor = vendorSel.error && /billing_cycle|period_/i.test(vendorSel.error.message || "")
      ? (await admin
          .from("vendors")
          .select("name,subscription_started_at,subscription_expires_at")
          .eq("id", vendorId)
          .maybeSingle()).data
      : vendorSel.data;

    const cv = (currentVendor || {}) as {
      period_start?: string | null;
      period_end?: string | null;
      subscription_started_at?: string | null;
      subscription_expires_at?: string | null;
    };
    const period = computeSubscriptionPeriod({
      billingCycle,
      paidAt,
      isRenewal: true,
      existingPeriodStart: cv.period_start || cv.subscription_started_at,
      existingPeriodEnd: cv.period_end || cv.subscription_expires_at,
    });
    periodStartIso = period.periodStart;
    nextExpiryIso = period.periodEnd;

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
      })
      .eq("id", vendorId);

    // Expire any remaining uncompleted renewal links for this vendor so they cannot be paid twice
    await admin
      .from("vendor_subscription_payments")
      .update({ status: "expired", updated_at: paidAt })
      .eq("vendor_id", vendorId)
      .eq("change_type", "renewal")
      .neq("id", paymentRow.id)
      .in("status", ["created", "pending"]);

    const expiryLabel = formatSubscriptionDateDisplay(nextExpiryIso);
    try {
      await admin.from("notifications").insert({
        recipient_id: userId,
        kind: "vendor_subscription_renewed",
        title: `Subscription renewed — ${limits.name} (${cycleMeta.label})`,
        body: `Your ${limits.name} (${cycleMeta.label}) subscription has been renewed (₹${Number(paymentRow.total_amount_inr || 0).toFixed(2)}) and is now valid until ${expiryLabel}.`,
        entity_type: "vendor_subscription",
        entity_id: vendorId,
      });
    } catch { /* non-blocking notification */ }
  }

  if (periodStartIso || nextExpiryIso) {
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
    await admin.from("vendor_plan_changes").insert({
      vendor_id: vendorId,
      user_id: userId,
      old_plan_code: paymentRow.previous_plan_code || null,
      new_plan_code: planCode,
      billing_cycle: billingCycle,
      change_type: changeType,
      agreement_version: agreementVersion,
      agreement_record_id: paymentRow.agreement_record_id || null,
      payment_id: paymentRow.id,
      effective_from: paymentRow.effective_from || paidAt.slice(0, 10),
      status: changeType === "downgrade" ? "scheduled" : "applied",
    });

    const orderOrLinkRef = input.razorpayOrderId || String(paymentRow.razorpay_order_id || paymentRow.payment_link_id || input.paymentLinkId || "");
    try {
      await admin.from("audit_logs").insert({
        actor_id: userId,
        action: changeType === "onboarding" ? "vendor_onboarding_paid" : `vendor_plan_${changeType}_paid`,
        entity_type: "vendor",
        entity_id: vendorId,
        after_data: {
          old_plan_code: paymentRow.previous_plan_code || null,
          new_plan_code: planCode,
          billing_cycle: billingCycle,
          period_start: periodStartIso,
          period_end: nextExpiryIso,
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

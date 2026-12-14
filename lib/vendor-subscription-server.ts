import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail } from "./email/outbox.ts";
import { addBillingCycleMonth, formatSubscriptionDateDisplay, getPlanLimits, normalizePlanCode } from "./plans.ts";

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
  },
): Promise<{
  ok: boolean;
  alreadyPaid?: boolean;
  reason?: string;
  changeType?: string;
  subscriptionExpiresAt?: string | null;
  payment?: Record<string, unknown>;
}> {
  const query = admin.from("vendor_subscription_payments").select("*");
  const { data: paymentRow, error: fetchErr } = input.paymentLinkId
    ? await query.eq("payment_link_id", input.paymentLinkId).maybeSingle()
    : input.razorpayOrderId
      ? await query.eq("razorpay_order_id", input.razorpayOrderId).maybeSingle()
      : { data: null, error: new Error("Missing identifier") };

  if (fetchErr || !paymentRow) {
    return { ok: false, reason: "payment_not_found" };
  }

  if (paymentRow.status === "paid") {
    return { ok: true, alreadyPaid: true, payment: paymentRow as Record<string, unknown> };
  }
  if (paymentRow.status === "expired" || paymentRow.status === "cancelled") {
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
      return { ok: true, alreadyPaid: true, payment: priorPaid as Record<string, unknown> };
    }
  }

  if (input.amountPaise && Number(input.amountPaise) !== Number(paymentRow.amount_paise)) {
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

  const changeType = String(paymentRow.change_type || "onboarding");
  const vendorId = paymentRow.vendor_id ? String(paymentRow.vendor_id) : "";
  const userId = String(paymentRow.user_id);
  let nextExpiryIso: string | null = null;

  if (vendorId && changeType === "onboarding") {
    nextExpiryIso = addBillingCycleMonth(paidAt).toISOString();
    // Payment confirmation MUST NOT automatically activate the vendor or open the shop.
    await admin
      .from("vendors")
      .update({
        plan_id: planLookup.data?.id || undefined,
        billing_status: "paid",
        onboarding_status: "payment_confirmed_awaiting_activation",
        operational_status: "inactive",
        marketplace_visible: false,
        store_open_today: false,
        subscription_started_at: paidAt,
        subscription_expires_at: nextExpiryIso,
        subscription_reminder_sent_for_expiry: null,
        updated_at: paidAt,
      })
      .eq("id", vendorId);
  } else if (vendorId && changeType === "upgrade") {
    nextExpiryIso = addBillingCycleMonth(paidAt).toISOString();
    await admin
      .from("vendors")
      .update({
        plan_id: planLookup.data?.id || undefined,
        billing_status: "paid",
        subscription_started_at: paidAt,
        subscription_expires_at: nextExpiryIso,
        subscription_renewed_at: paidAt,
        subscription_reminder_sent_for_expiry: null,
        updated_at: paidAt,
      })
      .eq("id", vendorId);
  } else if (vendorId && changeType === "renewal") {
    const { data: currentVendor } = await admin
      .from("vendors")
      .select("name,subscription_started_at,subscription_expires_at")
      .eq("id", vendorId)
      .maybeSingle();

    const existingExpiryMs = currentVendor?.subscription_expires_at
      ? new Date(String(currentVendor.subscription_expires_at)).getTime()
      : 0;
    const paidMs = new Date(paidAt).getTime();
    const baseForNextCycle = existingExpiryMs > paidMs
      ? String(currentVendor?.subscription_expires_at)
      : paidAt;
    nextExpiryIso = addBillingCycleMonth(baseForNextCycle).toISOString();
    const startedAt = existingExpiryMs > paidMs && currentVendor?.subscription_started_at
      ? String(currentVendor.subscription_started_at)
      : paidAt;

    await admin
      .from("vendors")
      .update({
        plan_id: planLookup.data?.id || undefined,
        billing_status: "paid",
        subscription_started_at: startedAt,
        subscription_expires_at: nextExpiryIso,
        subscription_renewed_at: paidAt,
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
    await admin.from("notifications").insert({
      recipient_id: userId,
      kind: "vendor_subscription_renewed",
      title: `Subscription renewed — ${limits.name}`,
      body: `Your ${limits.name} subscription has been renewed (₹${Number(paymentRow.total_amount_inr || 0).toFixed(2)}) and is now valid until ${expiryLabel}.`,
      entity_type: "vendor_subscription",
      entity_id: vendorId,
    }).then(() => null, () => null);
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
        await admin.from("notifications").insert(
          opsStaff.map((staff) => ({
            recipient_id: staff.id,
            kind: "vendor_payment_confirmed",
            title: "Subscription payment confirmed — Ready for activation",
            body: `${vName} completed ₹${Number(paymentRow.total_amount_inr || 0).toFixed(2)} subscription payment (${limits.name}). Review & activate in Vendor Verification.`,
            entity_type: "vendor",
            entity_id: vendorId,
          })),
        ).then(() => null, () => null);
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
      change_type: changeType,
      agreement_version: agreementVersion,
      agreement_record_id: paymentRow.agreement_record_id || null,
      payment_id: paymentRow.id,
      effective_from: paymentRow.effective_from || paidAt.slice(0, 10),
      status: changeType === "downgrade" ? "scheduled" : "applied",
    });

    const orderOrLinkRef = input.razorpayOrderId || String(paymentRow.razorpay_order_id || paymentRow.payment_link_id || input.paymentLinkId || "");
    await admin.from("audit_logs").insert({
      actor_id: userId,
      action: changeType === "onboarding" ? "vendor_onboarding_paid" : `vendor_plan_${changeType}_paid`,
      entity_type: "vendor",
      entity_id: vendorId,
      after_data: {
        old_plan_code: paymentRow.previous_plan_code || null,
        new_plan_code: planCode,
        agreement_version: agreementVersion,
        razorpay_order_id: orderOrLinkRef || null,
        razorpay_payment_id: input.razorpayPaymentId,
        total_amount_inr: paymentRow.total_amount_inr,
      },
    }).then(() => null, () => null);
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
        orderId: orderOrLinkRef || input.razorpayPaymentId,
        paymentId: input.razorpayPaymentId,
        baseAmount: `₹${Number(paymentRow.base_amount_inr).toFixed(2)}`,
        gstAmount: `₹${Number(paymentRow.gst_amount_inr).toFixed(2)} (${paymentRow.gst_percent}%)`,
        totalAmount: `₹${Number(paymentRow.total_amount_inr).toFixed(2)}`,
        paidAt: paidAt.slice(0, 10),
        validUntil: nextExpiryIso ? formatSubscriptionDateDisplay(nextExpiryIso) : undefined,
      },
    }).catch(() => null);
  }

  return { ok: true, alreadyPaid: false, changeType, subscriptionExpiresAt: nextExpiryIso, payment: updated.data as Record<string, unknown> };
}

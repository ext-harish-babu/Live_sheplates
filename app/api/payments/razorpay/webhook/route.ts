import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { confirmPaidOrder } from "@/lib/payment-confirm";
import { confirmP0VendorPayment, markP0VendorPaymentFailed } from "@/lib/p0-payment-server";
import { confirmVendorSubscriptionPayment } from "@/lib/vendor-subscription-server";

/**
 * Razorpay webhook. Set it in the Razorpay dashboard to POST here for: payment.captured, order.paid, payment.failed, refund.processed,
 * with the secret in RAZORPAY_WEBHOOK_SECRET. It makes payments reliable: an order is confirmed even when the customer closes the
 * page after paying, and the same event delivered twice changes nothing (Razorpay retries until it gets a 200).
 * The signature is checked on the exact bytes received; anything unsigned or wrongly signed is refused.
 */
function validSignature(raw: string, signature: string, secret: string) {
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected, "utf8"), b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

type RzpEvent = {
  created_at?: number;
  event?: string;
  payload?: {
    payment?: { entity?: { id?: string; order_id?: string; amount?: number; currency?: string; status?: string; error_description?: string; notes?: Record<string, string> } };
    order?: { entity?: { id?: string; amount_paid?: number } };
    payment_link?: { entity?: { id?: string; reference_id?: string; order_id?: string; amount?: number; amount_paid?: number; status?: string } };
    refund?: { entity?: { id?: string; payment_id?: string; amount?: number } };
  };
};

export async function POST(request: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  const raw = await request.text();
  const signature = request.headers.get("x-razorpay-signature") || "";
  if (!signature || !validSignature(raw, signature, secret)) return NextResponse.json({ error: "Invalid signature." }, { status: 401 });

  let event: RzpEvent;
  try { event = JSON.parse(raw) as RzpEvent; } catch { return NextResponse.json({ error: "Invalid payload." }, { status: 400 }); }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) return NextResponse.json({ error: "Not configured." }, { status: 503 });
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const payment = event.payload?.payment?.entity;

  try {
    if (event.event === "payment_link.paid" && event.payload?.payment_link?.entity?.id) {
      const pl = event.payload.payment_link.entity;
      const subResult = await confirmVendorSubscriptionPayment(admin, {
        providerPaidAtSeconds: event.created_at,
        paymentLinkId: String(pl.id),
        razorpayOrderId: pl.order_id || payment?.order_id,
        razorpayPaymentId: payment?.id || String(pl.id),
        amountPaise: Number(payment?.amount || pl.amount_paid || pl.amount || 0),
        currency: payment?.currency || (pl as { currency?: string }).currency || "INR",
      });
      if (subResult.ok) {
        return NextResponse.json({ ok: true, alreadyPaid: subResult.alreadyPaid, subscriptionPayment: true });
      }
      if (subResult.reason === "amount_mismatch" || subResult.reason === "currency_mismatch") {
        return NextResponse.json({ ok: false, reason: subResult.reason }, { status: 422 });
      }
      const p0Result = await confirmP0VendorPayment(admin, {
        paymentLinkId: String(pl.id),
        paymentReference: pl.reference_id || undefined,
        razorpayOrderId: pl.order_id || payment?.order_id,
        razorpayPaymentId: payment?.id || String(pl.id),
        amountPaise: Number(payment?.amount || pl.amount_paid || pl.amount || 0),
      });
      if (p0Result.ok) {
        return NextResponse.json({ ok: true, alreadyPaid: p0Result.alreadyPaid, p0Payment: true });
      }
      if (p0Result.reason === "amount_mismatch") {
        return NextResponse.json({ ok: false, reason: p0Result.reason }, { status: 422 });
      }
      return NextResponse.json({ ok: false, reason: p0Result.reason || subResult.reason }, { status: 200 });
    }
    if ((event.event === "payment_link.expired" || event.event === "payment_link.cancelled") && event.payload?.payment_link?.entity?.id) {
      const plId = event.payload.payment_link.entity.id;
      const nextStatus = event.event === "payment_link.expired" ? "expired" : "cancelled";
      const updated = await admin
        .from("vendor_subscription_payments")
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq("payment_link_id", plId)
        .in("status", ["created", "pending"])
        .select("vendor_id,user_id")
        .maybeSingle();
      if (updated.data?.vendor_id) {
        await admin
          .from("vendors")
          .update({ onboarding_status: "verified_awaiting_payment", updated_at: new Date().toISOString() })
          .eq("id", updated.data.vendor_id)
          .eq("onboarding_status", "payment_link_sent");
      }
      if (updated.data?.user_id) {
        await admin.from("notifications").insert({
          recipient_id: updated.data.user_id,
          kind: "vendor_payment",
          title: `Payment link ${nextStatus}`,
          body: `Your subscription payment link has ${nextStatus}. Please request Operations to send a fresh payment link.`,
          entity_type: "vendor",
          entity_id: updated.data.vendor_id || null,
        }).then(() => null, () => null);
      } else {
        await markP0VendorPaymentFailed(admin, {
          paymentLinkId: plId,
          status: nextStatus === "expired" ? "expired" : "cancelled",
          reason: `Razorpay payment link ${nextStatus}`,
        });
      }
      return NextResponse.json({ ok: true, status: nextStatus });
    }
    if ((event.event === "payment.captured" || event.event === "order.paid") && payment?.id && payment.order_id) {
      const subResult = await confirmVendorSubscriptionPayment(admin, {
        providerPaidAtSeconds: event.created_at,
        razorpayOrderId: payment.order_id,
        razorpayPaymentId: payment.id,
        amountPaise: Number(payment.amount || 0),
        currency: payment.currency || "INR",
      });
      if (subResult.ok) {
        return NextResponse.json({ ok: true, alreadyPaid: subResult.alreadyPaid, subscriptionPayment: true });
      }
      if (subResult.reason === "amount_mismatch" || subResult.reason === "currency_mismatch") {
        return NextResponse.json({ ok: false, reason: subResult.reason }, { status: 422 });
      }
      const p0OrderResult = await confirmP0VendorPayment(admin, {
        razorpayOrderId: payment.order_id,
        razorpayPaymentId: payment.id,
        amountPaise: Number(payment.amount || 0),
      });
      if (p0OrderResult.ok) {
        return NextResponse.json({ ok: true, alreadyPaid: p0OrderResult.alreadyPaid, p0Payment: true });
      }
      if (p0OrderResult.reason === "amount_mismatch") {
        return NextResponse.json({ ok: false, reason: p0OrderResult.reason }, { status: 422 });
      }
      const result = await confirmPaidOrder(admin, { razorpayOrderId: payment.order_id, razorpayPaymentId: payment.id, amountPaise: Number(payment.amount || 0), currency: payment.currency });
      if (!result.ok) {
        // An amount that does not match is never confirmed. Answer 200 for a payment we do not know (it is not ours to retry) and 422 for a mismatch so it is noticed.
        console.error("[razorpay webhook] not confirmed:", result.reason, result.detail || "");
        return NextResponse.json({ ok: false, reason: result.reason }, { status: result.reason === "amount_mismatch" ? 422 : 200 });
      }
      return NextResponse.json({ ok: true, alreadyPaid: result.alreadyPaid });
    }
    if (event.event === "payment.failed" && payment?.order_id) {
      const subFail = await admin
        .from("vendor_subscription_payments")
        .update({
          status: "failed",
          failure_reason: payment.error_description || "Payment failed",
          updated_at: new Date().toISOString(),
        })
        .eq("razorpay_order_id", payment.order_id)
        .in("status", ["created", "pending"])
        .select("vendor_id,user_id")
        .maybeSingle();
      if (subFail.data?.user_id) {
        await admin.from("notifications").insert({
          recipient_id: subFail.data.user_id,
          kind: "vendor_payment",
          title: "Subscription payment failed",
          body: payment.error_description || "Your subscription payment could not be completed. Retry using your payment link.",
          entity_type: "vendor",
          entity_id: subFail.data.vendor_id || null,
        }).then(() => null, () => null);
        return NextResponse.json({ ok: true, subscriptionPaymentFailed: true });
      }
      const p0Fail = await markP0VendorPaymentFailed(admin, {
        razorpayOrderId: payment.order_id,
        paymentReference: payment.notes?.paymentReference,
        reason: payment.error_description || "Payment failed",
        status: "failed",
      });
      if (p0Fail.ok) {
        return NextResponse.json({ ok: true, p0PaymentFailed: true });
      }
      const failedPmts = await admin.from("payments").update({ status: "failed", updated_at: new Date().toISOString() }).eq("provider_reference", payment.order_id).eq("status", "pending").select("order_id, customer_id");
      const failedRows = (failedPmts.data || []) as Array<{ order_id?: string; customer_id?: string }>;
      const failedOrderIds = [...new Set(failedRows.map((r) => String(r.order_id || "")).filter(Boolean))];
      if (failedOrderIds.length) {
        await admin.from("orders").update({ status: "payment_failed", updated_at: new Date().toISOString() }).in("id", failedOrderIds).in("status", ["awaiting_payment", "awarded"]);
        const firstCustomerId = failedRows.find((r) => r.customer_id)?.customer_id;
        if (firstCustomerId) {
          await admin.from("notifications").insert({
            recipient_id: firstCustomerId,
            kind: "payment",
            title: "Payment failed",
            body: failedOrderIds.length > 1
              ? `Your combined payment for ${failedOrderIds.length} orders could not be processed. Please try again with another payment method.`
              : "Your payment could not be processed. Please try again with another payment method.",
            entity_type: "order",
            entity_id: failedOrderIds[0],
          });
        }
      }
      return NextResponse.json({ ok: true });
    }
    if (event.event === "refund.processed" && event.payload?.refund?.entity?.payment_id) {
      await admin.from("audit_logs").insert({ action: "razorpay_refund_processed", entity_type: "payment", entity_id: String(event.payload.refund.entity.payment_id), after_data: { refundId: event.payload.refund.entity.id, amountPaise: event.payload.refund.entity.amount } });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: true, ignored: event.event || "unknown" });
  } catch (error) {
    console.error("[razorpay webhook] failed:", error);
    return NextResponse.json({ error: "Could not process the event." }, { status: 500 }); // Razorpay will retry
  }
}

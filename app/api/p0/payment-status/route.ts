import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import {
  confirmP0VendorPayment,
  markP0VendorPaymentFailed,
  reconcilePendingP0Links,
} from "@/lib/p0-payment-server";
import { verifyRazorpayPaymentLinkSignature } from "@/lib/vendor-subscription-server";
import { isPaymentLinkExpired } from "@/lib/payment-link-expiry";

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !service) return null;
  return createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
}

function maskEmail(email: string | null | undefined): string {
  const value = String(email || "").trim();
  const at = value.indexOf("@");
  if (at <= 1) return value;
  return `${value.slice(0, 2)}***${value.slice(at)}`;
}

async function loadPaymentSummary(admin: NonNullable<ReturnType<typeof getAdminClient>>, vendorId: string, paymentRef: string) {
  const { data: vendor } = await admin
    .from("vendors")
    .select("id,name,locality,vendor_kind,verification_status,operational_status,p0_business_email,p0_payment_status,p0_payment_plan_code,p0_payment_link_id,p0_payment_link_url,p0_payment_reference,p0_payment_id,p0_payment_amount_inr,p0_paid_at,p0_payment_failure_reason,p0_cancelled_at")
    .eq("id", vendorId)
    .eq("vendor_kind", "p0_connect")
    .maybeSingle();

  if (!vendor) return { error: "Taster vendor payment record not found.", status: 404 as const };

  const { data: paymentRow } = await admin
    .from("p0_vendor_payments")
    .select("*")
    .eq("vendor_id", vendorId)
    .eq("payment_reference", paymentRef)
    .maybeSingle();

  if (!paymentRow) {
    return { error: "Invalid or expired Taster vendor payment reference.", status: 403 as const };
  }

  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  const isSim = !keyId || !keySecret || String(paymentRow.payment_link_id || "").startsWith("plink_sim_");

  return {
    status: 200 as const,
    summary: {
      vendorId: vendor.id,
      vendorName: vendor.name,
      locality: vendor.locality,
      maskedEmail: maskEmail(vendor.p0_business_email || String(paymentRow.sent_to_email || "")),
      verificationStatus: vendor.verification_status,
      operationalStatus: vendor.operational_status,
      cancelled: Boolean(vendor.p0_cancelled_at),
      paymentStatus: vendor.p0_payment_status,
      planCode: String(paymentRow.plan_code || vendor.p0_payment_plan_code || "taster"),
      baseAmountInr: Number(paymentRow.base_amount_inr || 0),
      gstPercent: Number(paymentRow.gst_percent || 18),
      gstAmountInr: Number(paymentRow.gst_amount_inr || 0),
      totalAmountInr: Number(paymentRow.total_amount_inr || vendor.p0_payment_amount_inr || 0),
      paymentReference: String(paymentRow.payment_reference),
      paymentLinkId: paymentRow.payment_link_id ? String(paymentRow.payment_link_id) : null,
      paymentLinkUrl: paymentRow.payment_link_url ? String(paymentRow.payment_link_url) : null,
      razorpayPaymentId: paymentRow.razorpay_payment_id ? String(paymentRow.razorpay_payment_id) : vendor.p0_payment_id,
      paidAt: paymentRow.paid_at || vendor.p0_paid_at,
      failureReason: paymentRow.failure_reason || vendor.p0_payment_failure_reason,
      expiresAt: paymentRow.expires_at,
      paymentLinkStatus: String(paymentRow.status || ""),
      isExpired: isPaymentLinkExpired(
        paymentRow.expires_at ? String(paymentRow.expires_at) : null,
        String(paymentRow.status || ""),
      ),
      testMode: isSim,
    },
  };
}

export async function GET(request: Request) {
  const admin = getAdminClient();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503 });

  const { searchParams } = new URL(request.url);
  const vendorId = String(searchParams.get("vendorId") || "").trim();
  const paymentRef = String(searchParams.get("paymentRef") || searchParams.get("razorpay_payment_link_reference_id") || "").trim();
  if (!vendorId || !paymentRef) {
    return NextResponse.json({ error: "Vendor ID and payment reference are required." }, { status: 400 });
  }

  // Handle verified Razorpay payment-link callback redirect
  const rzpPaymentId = searchParams.get("razorpay_payment_id");
  const rzpLinkId = searchParams.get("razorpay_payment_link_id");
  const rzpLinkRef = searchParams.get("razorpay_payment_link_reference_id");
  const rzpLinkStatus = searchParams.get("razorpay_payment_link_status");
  const rzpSignature = searchParams.get("razorpay_signature");
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";

  if (rzpPaymentId && rzpLinkId && rzpLinkRef && rzpLinkStatus && rzpSignature && keySecret) {
    const valid = verifyRazorpayPaymentLinkSignature(
      rzpLinkId,
      rzpLinkRef,
      rzpLinkStatus,
      rzpPaymentId,
      rzpSignature,
      keySecret,
    );
    if (valid && rzpLinkStatus === "paid") {
      await confirmP0VendorPayment(admin, {
        paymentLinkId: rzpLinkId,
        paymentReference: rzpLinkRef,
        razorpayPaymentId: rzpPaymentId,
      });
    } else if (valid && (rzpLinkStatus === "expired" || rzpLinkStatus === "cancelled")) {
      await markP0VendorPaymentFailed(admin, {
        paymentLinkId: rzpLinkId,
        paymentReference: rzpLinkRef,
        status: rzpLinkStatus,
        reason: `Payment link ${rzpLinkStatus}`,
      });
    }
  } else {
    await reconcilePendingP0Links(admin, [vendorId]);
  }

  const loaded = await loadPaymentSummary(admin, vendorId, paymentRef);
  if ("error" in loaded) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }
  return NextResponse.json({ ok: true, summary: loaded.summary });
}

export async function POST(request: Request) {
  const admin = getAdminClient();
  if (!admin) return NextResponse.json({ error: "Service unavailable." }, { status: 503 });

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    vendorId?: string;
    paymentRef?: string;
  };
  const vendorId = String(body.vendorId || "").trim();
  const paymentRef = String(body.paymentRef || "").trim();
  if (!vendorId || !paymentRef) {
    return NextResponse.json({ error: "Vendor ID and payment reference are required." }, { status: 400 });
  }

  if (body.action === "sync") {
    await reconcilePendingP0Links(admin, [vendorId]);
    const loaded = await loadPaymentSummary(admin, vendorId, paymentRef);
    if ("error" in loaded) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
    return NextResponse.json({ ok: true, summary: loaded.summary });
  }

  if (body.action === "confirm_simulated") {
    const loadedBefore = await loadPaymentSummary(admin, vendorId, paymentRef);
    if ("error" in loadedBefore) return NextResponse.json({ error: loadedBefore.error }, { status: loadedBefore.status });

    if (loadedBefore.summary.isExpired) {
      await markP0VendorPaymentFailed(admin, {
        paymentLinkId: loadedBefore.summary.paymentLinkId || undefined,
        paymentReference: paymentRef,
        status: "expired",
        reason: "Payment link expired after 48 hours",
      });
      return NextResponse.json({ error: "This payment link has expired. Please contact Operations to send a new link." }, { status: 400 });
    }

    const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
    const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
    if ((keyId && keySecret) && !String(loadedBefore.summary.paymentLinkId || "").startsWith("plink_sim_")) {
      return NextResponse.json({ error: "Use the live Razorpay payment link to complete payment." }, { status: 400 });
    }

    const res = await confirmP0VendorPayment(admin, {
      paymentLinkId: loadedBefore.summary.paymentLinkId || undefined,
      paymentReference: paymentRef,
      razorpayPaymentId: `pay_sim_p0_${Date.now()}`,
      amountPaise: Math.round(loadedBefore.summary.totalAmountInr * 100),
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.reason || "Could not confirm test payment." }, { status: 400 });
    }
    const loadedAfter = await loadPaymentSummary(admin, vendorId, paymentRef);
    if ("error" in loadedAfter) return NextResponse.json({ error: loadedAfter.error }, { status: loadedAfter.status });
    return NextResponse.json({ ok: true, summary: loadedAfter.summary });
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}

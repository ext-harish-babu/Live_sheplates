import { offerAction, onboardingOffer } from "@/lib/subscription-offers-server";
import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { certificationExpiryProblem, maskAadhaarForStorage, fssaiFieldProblem, maskNumber, normalizeIndianMobile, phoneFieldProblem } from "@/lib/vendor-compliance";
import { isCityWideBrandsVendor, validateFixedDeliveryCharge } from "@/lib/city-wide-brands";
import {
  computeGracePeriodEndIso,
  computeRemainingGraceDays,
  deriveVendorSubscriptionStatus,
  getBillingCycleMeta,
  normalizeBillingCycle,
  normalizePlanCode,
  getPlanLimits,
  type PlanCode,
} from "@/lib/plans";
import { loadSubscriptionLifecycleConfig } from "@/lib/vendor-subscription-guard";
import {
  buildFilledAgreement,
  calculatePlanBilling,
  canReachOnboardingStatus,
  computeAgreementFingerprint,
  formatLifecycleStage,
  getAgreementVersion,
  getConfigurablePlans,
  getGstRatePercent,
  validateAgreementDetails,
  type PlanPriceRowInput,
  type VendorOnboardingDetails,
  type VendorOnboardingStatus,
} from "@/lib/vendor-onboarding-config";
import {
  calculateSubscriptionChangePreview,
  calculateSubscriptionPrice,
  getSubscriptionGstRatePercent,
} from "@/lib/billing";
import {
  applyDueScheduledPlanChanges,
  confirmVendorSubscriptionPayment,
  startExemptTasterMonth,
  nextMonthFirstIso,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayPaymentLinkSignature,
} from "@/lib/vendor-subscription-server";
import {
  computePaymentLinkExpiry,
  formatPaymentLinkExpiryIst,
  isPaymentLinkExpired,
} from "@/lib/payment-link-expiry";
import { staffGuard } from "@/lib/staff-guard";
import { mustChangePassword } from "@/lib/password-rules";
import { canRoleInspectAgreement, sanitizeDocumentRowForRole } from "@/lib/document-privacy";
import { loadActiveP0UpgradeContextForUser } from "@/lib/p0-upgrade-onboarding";
import { getTransport } from "@/lib/email/transport";
import { enqueueEmail } from "@/lib/email/outbox";
import { validateStorageDocumentWithAi } from "@/lib/document-validation-server";
import { computeRemainingSubscriptionDays, formatSubscriptionDateDisplay } from "@/lib/plans";
import {
  createRazorpayPaymentLinkOnServer,
  ensureVendorRenewalPaymentLink,
  fetchRazorpayOrderOnServer,
  fetchRazorpayPaymentLinkOnServer,
  maybeSendSubscriptionRenewalReminderForVendor,
  type ReminderVendorRow,
} from "@/lib/vendor-subscription-expiry";

export const dynamic = "force-dynamic";

async function loadLivePlanPriceRows(
  admin: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>["admin"],
): Promise<PlanPriceRowInput[]> {
  const full = await admin
    .from("vendor_plans")
    .select("id,code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,annual_price,gst_percent,active")
    .eq("active", true);
  if (!full.error && full.data) return full.data as PlanPriceRowInput[];
  const fb = await admin
    .from("vendor_plans")
    .select("id,code,name,monthly_price,annual_price,gst_percent,active")
    .eq("active", true);
  return (fb.data || []) as PlanPriceRowInput[];
}

function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 100);
  return (request.headers.get("x-real-ip") || "").trim().slice(0, 100);
}

async function getAuthContext(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !service || !token) return null;

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: authData } = await caller.auth.getUser(token);
  if (!authData.user || mustChangePassword(authData.user)) return null;

  const { data: profile } = await admin
    .from("profiles")
    .select("id, full_name, role, vendor_id")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile) return null;
  return {
    caller,
    admin,
    user: authData.user,
    profile: profile as { id: string; full_name: string; role: string; vendor_id: string | null },
  };
}

function hashPhoneOtp(code: string, userId: string, phone: string): string {
  return crypto.createHash("sha256").update(`${userId}:${phone}:${code}`).digest("hex");
}

async function reconcilePendingRazorpayLinks(
  admin: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>["admin"],
  rows: Array<Record<string, unknown>>,
): Promise<boolean> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let changed = false;

  // Automatically mark any unpaid payment links as expired once their 48-hour validity window elapses.
  const locallyExpired = rows.filter(
    (r) =>
      (r.status === "pending" || r.status === "created") &&
      isPaymentLinkExpired(r.expires_at ? String(r.expires_at) : null, String(r.status || ""), nowMs),
  );
  for (const row of locallyExpired) {
    await admin
      .from("vendor_subscription_payments")
      .update({ status: "expired", updated_at: nowIso })
      .eq("id", String(row.id))
      .in("status", ["created", "pending"]);
    if (row.vendor_id) {
      await admin
        .from("vendors")
        .update({ onboarding_status: "verified_awaiting_payment", updated_at: nowIso })
        .eq("id", String(row.vendor_id))
        .eq("onboarding_status", "payment_link_sent");
    }
    changed = true;
  }

  const pendingRealLinks = rows
    .filter(
      (r) =>
        (r.status === "pending" || r.status === "created") &&
        !isPaymentLinkExpired(r.expires_at ? String(r.expires_at) : null, String(r.status || ""), nowMs) &&
        typeof r.payment_link_id === "string" &&
        r.payment_link_id.startsWith("plink_") &&
        !r.payment_link_id.startsWith("plink_sim_"),
    )
    .slice(0, 10);

  if (!pendingRealLinks.length) return changed;

  for (const row of pendingRealLinks) {
    const linkId = String(row.payment_link_id);
    const pl = await fetchRazorpayPaymentLinkOnServer(linkId);
    if (!pl) continue;

    if (pl.status === "paid") {
      const capturedPayment = Array.isArray(pl.payments)
        ? pl.payments.find((p) => p.status === "captured") || pl.payments[pl.payments.length - 1]
        : undefined;
      const rzpPaymentId = String(capturedPayment?.payment_id || pl.id || linkId);
      const paidPaise = Number(pl.amount_paid || pl.amount || row.amount_paise || 0);
      const res = await confirmVendorSubscriptionPayment(admin, {
        paymentLinkId: linkId,
        razorpayOrderId: pl.order_id || undefined,
        providerPaidAtSeconds: capturedPayment?.created_at,
        razorpayPaymentId: rzpPaymentId,
        amountPaise: paidPaise > 0 ? paidPaise : undefined,
        currency: pl.currency || "INR",
      });
      if (res.ok) changed = true;
    } else if (pl.status === "expired" || pl.status === "cancelled") {
      const nowIso = new Date().toISOString();
      await admin
        .from("vendor_subscription_payments")
        .update({ status: pl.status, updated_at: nowIso })
        .eq("payment_link_id", linkId)
        .in("status", ["created", "pending"]);
      if (row.vendor_id) {
        await admin
          .from("vendors")
          .update({ onboarding_status: "verified_awaiting_payment", updated_at: nowIso })
          .eq("id", String(row.vendor_id))
          .eq("onboarding_status", "payment_link_sent");
      }
      changed = true;
    }
  }
  return changed;
}

async function createRazorpayOrderOnServer(input: {
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string; keyId: string | null; testMode: boolean }> {
  const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret) {
    return {
      id: `order_sim_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      keyId: null,
      testMode: true,
    };
  }
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const resp = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: input.amountPaise,
      currency: "INR",
      receipt: input.receipt.slice(0, 40),
      notes: input.notes,
    }),
  });
  const json = (await resp.json().catch(() => ({}))) as { id?: string; error?: { description?: string } };
  if (!resp.ok || !json.id) {
    throw new Error(json.error?.description || "Could not create Razorpay payment order.");
  }
  return { id: json.id, keyId, testMode: keyId.startsWith("rzp_test_") };
}

export async function GET(request: Request) {
  const ctx = await getAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Sign in again." }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const action = searchParams.get("action");

  if (action === "download_agreement") {
    const recordId = searchParams.get("recordId") || "";
    if (!recordId) return NextResponse.json({ error: "Agreement record ID is required." }, { status: 400 });

    const { data: record } = await ctx.admin
      .from("vendor_agreement_records")
      .select("*")
      .eq("id", recordId)
      .maybeSingle();

    if (!record) return NextResponse.json({ error: "Signed agreement not found." }, { status: 404 });

    const isOwner = record.user_id === ctx.user.id || (ctx.profile.vendor_id && record.vendor_id === ctx.profile.vendor_id);
    const isStaff = ctx.profile.role === "operations" || ctx.profile.role === "admin";
    if (!isOwner && !isStaff) {
      return NextResponse.json({ error: "Not authorized to view this agreement." }, { status: 403 });
    }
    if (ctx.profile.role === "operations" && record.vendor_id) {
      const [{ data: sigRow }, { data: accUpload }, { data: vRow }] = await Promise.all([
        ctx.admin.from("vendor_signatures").select("id").eq("vendor_id", record.vendor_id).limit(1).maybeSingle(),
        ctx.admin.from("vendor_signature_uploads").select("id").eq("vendor_id", record.vendor_id).eq("status", "accepted").limit(1).maybeSingle(),
        ctx.admin.from("vendors").select("verification_status").eq("id", record.vendor_id).maybeSingle(),
      ]);
      const decision = canRoleInspectAgreement({
        role: "operations",
        kind: "record",
        agreementSignedOrAccepted: Boolean(sigRow || accUpload) || vRow?.verification_status === "verified",
      });
      if (!decision.allowed) {
        return NextResponse.json({ error: decision.reason, code: decision.code }, { status: 403 });
      }
    }
    if (isStaff && record.vendor_id) {
      await ctx.admin.from("audit_logs").insert({
        actor_id: ctx.user.id,
        actor_role: ctx.profile.role,
        action: "vendor_document_accessed",
        entity_type: "vendor",
        entity_id: String(record.vendor_id),
        after_data: {
          user_id: ctx.user.id,
          user_name: ctx.profile.full_name || ctx.user.email || "Staff User",
          role: ctx.profile.role,
          document_id: String(record.id),
          document_type: "vendor_agreement_record",
          accessed_at: new Date().toISOString(),
        },
      }).then(() => null, () => null);
    }

    const body = `${record.filled_text}\n\n--- ELECTRONIC ACCEPTANCE RECORD ---\nAgreement Record ID: ${record.id}\nAgreement Version: v${record.agreement_version}\nAgreed At (UTC): ${record.agreed_at}\nIP Address: ${record.ip_address || "Recorded on server"}\nFingerprint (SHA-256): ${record.fingerprint}\n`;
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="sheplates-vendor-agreement-v${record.agreement_version}.txt"`,
        "Cache-Control": "no-store, private",
      },
    });
  }

  if (action === "sync_pending_payments") {
    if (ctx.profile.role !== "operations" && ctx.profile.role !== "admin") {
      return NextResponse.json({ error: "Staff access is required." }, { status: 403 });
    }
    const { data: openLinks } = await ctx.admin
      .from("vendor_subscription_payments")
      .select("*")
      .in("status", ["created", "pending"])
      .not("payment_link_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(10);
    const updated = await reconcilePendingRazorpayLinks(
      ctx.admin,
      (openLinks || []) as Array<Record<string, unknown>>,
    );
    return NextResponse.json({ ok: true, updated });
  }

  if (ctx.profile.role !== "vendor" && ctx.profile.role !== "operations" && ctx.profile.role !== "admin") {
    return NextResponse.json({ error: "Vendor access is required." }, { status: 403 });
  }

  const requestedVendorId = searchParams.get("vendorId") || ctx.profile.vendor_id || "";
  const isStaff = ctx.profile.role === "operations" || ctx.profile.role === "admin";
  if (ctx.profile.role === "vendor" && !ctx.user.email_confirmed_at && !searchParams.get("vendorId")) {
    return NextResponse.json({ error: "Verify your email before accessing onboarding.", requiresEmailVerification: true }, { status: 403 });
  }

  const targetVendorId = isStaff && requestedVendorId
    ? requestedVendorId
    : ctx.profile.vendor_id || "";

  if (targetVendorId) {
    await applyDueScheduledPlanChanges(ctx.admin, { vendorId: targetVendorId }).catch(() => null);
  }

  const explicitP0InviteId = searchParams.get("p0InvitationId") || undefined;
  const p0UpgradeContext = !targetVendorId && ctx.profile.role === "vendor"
    ? await loadActiveP0UpgradeContextForUser(ctx.admin, ctx.user.id, ctx.user.email || null, explicitP0InviteId).catch(() => null)
    : null;

  const gstPercent = getGstRatePercent();
  const [livePlanRows, draftRes, agreementsRes, paymentsRes, planChangesRes, vendorRes, complianceProfileRes, docsRes, sigsRes, manualUploadsRes] = await Promise.all([
    loadLivePlanPriceRows(ctx.admin),
    ctx.admin.from("vendor_onboarding_drafts").select("*").eq("user_id", ctx.user.id).maybeSingle(),
    targetVendorId
      ? ctx.admin
        .from("vendor_agreement_records")
        .select("id, agreement_version, plan_code, fingerprint, agreed_at, invalidated_at, ip_address")
        .eq("vendor_id", targetVendorId)
        .order("agreed_at", { ascending: false })
        .limit(5)
      : ctx.admin
        .from("vendor_agreement_records")
        .select("id, agreement_version, plan_code, fingerprint, agreed_at, invalidated_at, ip_address")
        .eq("user_id", ctx.user.id)
        .order("agreed_at", { ascending: false })
        .limit(5),
    targetVendorId
      ? ctx.admin
        .from("vendor_subscription_payments")
        .select("*")
        .eq("vendor_id", targetVendorId)
        .order("created_at", { ascending: false })
        .limit(20)
      : ctx.admin
        .from("vendor_subscription_payments")
        .select("*")
        .eq("user_id", ctx.user.id)
        .order("created_at", { ascending: false })
        .limit(20),
    targetVendorId
      ? ctx.admin
        .from("vendor_plan_changes")
        .select("*")
        .eq("vendor_id", targetVendorId)
        .order("created_at", { ascending: false })
        .limit(20)
      : Promise.resolve({ data: [], error: null }),
    targetVendorId
      ? (async () => {
          const full = await ctx.admin
            .from("vendors")
            .select("id,owner_id,name,legal_business_name,trade_name,vendor_type,business_entity,category,verification_status,operational_status,onboarding_status,billing_status,marketplace_visible,store_open_today,terms_accepted,gst_registered,admin_review_required,admin_review_status,activated_at,activated_by,upgraded_from_p0_vendor_id,p0_upgrade_invitation_id,plan_id,billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,subscription_reminder_sent_for_expiry,scheduled_plan_code,scheduled_billing_cycle,scheduled_effective_date,scheduled_period_end,scheduled_change_type,vendor_plans(code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,gst_percent)")
            .eq("id", targetVendorId)
            .maybeSingle();
          if (!full.error || !/subscription_|billing_cycle|period_|scheduled_|quarterly_price|half_yearly_price|yearly_price|upgraded_from_p0_vendor_id|p0_upgrade_invitation_id/i.test(full.error.message || "")) return full;
          return ctx.admin
            .from("vendors")
            .select("id,owner_id,name,legal_business_name,trade_name,vendor_type,business_entity,category,verification_status,operational_status,onboarding_status,marketplace_visible,store_open_today,terms_accepted,gst_registered,admin_review_required,admin_review_status,activated_at,activated_by,plan_id,vendor_plans(code,name)")
            .eq("id", targetVendorId)
            .maybeSingle();
        })()
      : Promise.resolve({ data: null, error: null }),
    targetVendorId
      ? ctx.admin.from("vendor_compliance_profiles").select("*").eq("vendor_id", targetVendorId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    targetVendorId
      ? ctx.admin
        .from("vendor_documents")
        .select("id,document_type,document_number,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,access_revoked_at,metadata,created_at")
        .eq("vendor_id", targetVendorId)
        .order("created_at", { ascending: false })
        .then(async (res) => {
          if (!res.error || !/access_revoked_at/i.test(res.error.message || "")) return res;
          const fb = await ctx.admin
            .from("vendor_documents")
            .select("id,document_type,document_number,file_name,expiry_date,verification_status,document_status,review_remark,reviewed_at,metadata,created_at")
            .eq("vendor_id", targetVendorId)
            .order("created_at", { ascending: false });
          return { data: (fb.data || []).map((r) => ({ ...r, access_revoked_at: null })), error: fb.error };
        })
      : Promise.resolve({ data: [], error: null }),
    targetVendorId
      ? ctx.admin.from("vendor_signatures").select("id,document_id,signed_at").eq("vendor_id", targetVendorId)
      : Promise.resolve({ data: [], error: null }),
    targetVendorId
      ? ctx.admin.from("vendor_signature_uploads").select("id,status").eq("vendor_id", targetVendorId)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const activeAgreement = ((agreementsRes.data || []) as Array<Record<string, unknown>>).find((r) => !r.invalidated_at) || null;
  let vendorData = vendorRes.data as Record<string, unknown> | null;
  let paymentsList = (paymentsRes.data || []) as Array<Record<string, unknown>>;
  if (await reconcilePendingRazorpayLinks(ctx.admin, paymentsList)) {
    const [freshPaymentsRes, freshVendorRes] = await Promise.all([
      targetVendorId
        ? ctx.admin.from("vendor_subscription_payments").select("*").eq("vendor_id", targetVendorId).order("created_at", { ascending: false }).limit(20)
        : ctx.admin.from("vendor_subscription_payments").select("*").eq("user_id", ctx.user.id).order("created_at", { ascending: false }).limit(20),
      targetVendorId
        ? (async () => {
            const full = await ctx.admin
            .from("vendors")
            .select("id,owner_id,name,legal_business_name,trade_name,vendor_type,business_entity,category,verification_status,operational_status,onboarding_status,billing_status,marketplace_visible,store_open_today,terms_accepted,gst_registered,admin_review_required,admin_review_status,activated_at,activated_by,plan_id,billing_cycle,period_start,period_end,subscription_amount_inr,subscription_started_at,subscription_expires_at,subscription_renewed_at,subscription_reminder_sent_for_expiry,vendor_plans(code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,gst_percent)")
            .eq("id", targetVendorId)
            .maybeSingle();
          if (!full.error || !/subscription_|billing_cycle|period_|quarterly_price|half_yearly_price|yearly_price/i.test(full.error.message || "")) return full;
            return ctx.admin
              .from("vendors")
              .select("id,owner_id,name,legal_business_name,trade_name,vendor_type,business_entity,category,verification_status,operational_status,onboarding_status,marketplace_visible,store_open_today,terms_accepted,gst_registered,admin_review_required,admin_review_status,activated_at,activated_by,plan_id,vendor_plans(code,name)")
              .eq("id", targetVendorId)
              .maybeSingle();
          })()
        : Promise.resolve({ data: null, error: null }),
    ]);
    paymentsList = (freshPaymentsRes.data || []) as Array<Record<string, unknown>>;
    if (freshVendorRes.data) vendorData = freshVendorRes.data as Record<string, unknown>;
  }
  const isVerified = vendorData?.verification_status === "verified";
  // Enforce: Never expose payment link before Operations verification
  const sanitizedPayments = paymentsList.map((p) =>
    isVerified ? p : { ...p, payment_link_url: null }
  );
  const nowMs = Date.now();
  const activePaymentLink = isVerified
    ? sanitizedPayments.find(
      (p) =>
        (p.status === "pending" || p.status === "created") &&
        Boolean(p.payment_link_url) &&
        (!p.expires_at || new Date(String(p.expires_at)).getTime() > nowMs),
    ) || null
    : null;
  const expiredPaymentLink = isVerified && !activePaymentLink
    ? sanitizedPayments.find(
      (p) =>
        p.status === "expired" ||
        ((p.status === "pending" || p.status === "created") && Boolean(p.expires_at) && new Date(String(p.expires_at)).getTime() <= nowMs),
    ) || null
    : null;
  const paidPayment = sanitizedPayments.find((p) => p.status === "paid") || null;

  const docs = (docsRes.data || []) as Array<Record<string, unknown>>;
  const seenDocTypes = new Set<string>();
  const docsWithMask = docs.map((d) => {
    const dt = String(d.document_type || "");
    const isHistory = seenDocTypes.has(dt);
    seenDocTypes.add(dt);
    const enriched = {
      ...d,
      isHistory,
      masked_number: d.document_number ? maskNumber(String(d.document_number)) : undefined,
    };
    return sanitizeDocumentRowForRole(enriched, ctx.profile.role, { isHistory });
  });

  const sigDone = (sigsRes.data || []).length > 0 || (manualUploadsRes.data || []).some((u) => (u as { status?: string }).status === "accepted");
  const hasRejectedDoc = docs.some((d) => (d.document_status || d.verification_status) === "rejected");
  const adminReviewDone = !vendorData?.admin_review_required || vendorData?.admin_review_status === "approved";
  const planEmbed = Array.isArray(vendorData?.vendor_plans) ? vendorData?.vendor_plans[0] : vendorData?.vendor_plans;
  const planCodeFromVendor = (planEmbed as { code?: string } | undefined)?.code || String(draftRes.data?.selected_plan_code || "");
  const isTaster = normalizePlanCode(planCodeFromVendor) === "taster" && Boolean(planCodeFromVendor);
  const paymentConfirmed = Boolean(paidPayment) || isTaster;
  const canActivate = Boolean(vendorData) && isVerified && !hasRejectedDoc && sigDone && adminReviewDone && paymentConfirmed;

  // Automatically trigger 3-day expiry reminder (idempotent, DB-deduped) if active paid vendor is due today
  if (
    vendorData &&
    vendorData.operational_status === "active" &&
    (vendorData.period_end || vendorData.subscription_expires_at) &&
    planCodeFromVendor
  ) {
    try {
      const remRes = await maybeSendSubscriptionRenewalReminderForVendor(
        ctx.admin,
        vendorData as unknown as ReminderVendorRow,
        { flushOutbox: true },
      );
      if (remRes.status === "sent") {
        const refreshedPayments = await ctx.admin
          .from("vendor_subscription_payments")
          .select("*")
          .eq("vendor_id", String(vendorData.id))
          .order("created_at", { ascending: false })
          .limit(20);
        if (refreshedPayments.data) {
          paymentsList = refreshedPayments.data as Array<Record<string, unknown>>;
        }
      }
    } catch { /* non-blocking if migration pending */ }
  }

  const effectivePlanCode = planCodeFromVendor ? normalizePlanCode(planCodeFromVendor) : "crave";
  const effectiveBillingCycle = normalizeBillingCycle(
    (vendorData?.billing_cycle as string | null | undefined) ||
      (paidPayment?.billing_cycle as string | null | undefined) ||
      (draftRes.data?.billing_cycle as string | null | undefined) ||
      "monthly",
  );
  const subscriptionBilling = calculatePlanBilling(effectivePlanCode, gstPercent, effectiveBillingCycle, livePlanRows);
  const periodStartIso = vendorData?.period_start
    ? String(vendorData.period_start)
    : vendorData?.subscription_started_at
      ? String(vendorData.subscription_started_at)
      : null;
  const expiresAtIso = vendorData?.period_end
    ? String(vendorData.period_end)
    : vendorData?.subscription_expires_at
      ? String(vendorData.subscription_expires_at)
      : null;
  const remainingDays = computeRemainingSubscriptionDays(expiresAtIso);
  const lifecycleCfg = await loadSubscriptionLifecycleConfig(ctx.admin);
  const gracePeriodEndIso = vendorData?.grace_period_end
    ? String(vendorData.grace_period_end)
    : computeGracePeriodEndIso(expiresAtIso, lifecycleCfg.gracePeriodDays);
  const remainingGraceDays = computeRemainingGraceDays({
    periodEnd: expiresAtIso,
    gracePeriodEnd: gracePeriodEndIso,
    gracePeriodDays: lifecycleCfg.gracePeriodDays,
  });
  const subscriptionStatus = vendorData
    ? deriveVendorSubscriptionStatus({
        periodEnd: expiresAtIso,
        gracePeriodEnd: gracePeriodEndIso,
        gracePeriodDays: lifecycleCfg.gracePeriodDays,
        subscriptionStatus: (vendorData.subscription_status as string | null) || null,
        operationalStatus: vendorData.operational_status as string | null,
        verificationStatus: vendorData.verification_status as string | null,
        onboardingStatus: vendorData.onboarding_status as string | null,
        billingStatus: (vendorData.billing_status as string | null) || (paidPayment ? "paid" : null),
        subscriptionDateVerificationStatus: (vendorData.subscription_date_verification_status as string | null) || null,
      })
    : "Pending Payment";
  const activeRenewalLink = isVerified
    ? paymentsList.find(
        (p) =>
          p.change_type === "renewal" &&
          (p.status === "pending" || p.status === "created") &&
          Boolean(p.payment_link_url) &&
          (!p.expires_at || new Date(String(p.expires_at)).getTime() > nowMs),
      ) || null
    : null;
  const latestRenewalPaid = paymentsList.find((p) => p.change_type === "renewal" && p.status === "paid") || null;

  const planChangeHistory = ((planChangesRes.data || []) as Array<Record<string, unknown>>);
  const scheduledChangeRow = planChangeHistory.find((c) => c.status === "scheduled") || null;

  return NextResponse.json({
    draft: draftRes.data || {
      user_id: ctx.user.id,
      onboarding_status: "email_verified",
      current_step: 1,
      details_json: { ownerName: ctx.profile.full_name, email: ctx.user.email || "" },
      selected_plan_code: p0UpgradeContext?.targetPlanCode || null,
      billing_cycle: "monthly",
    },
    p0UpgradeContext,
    vendor: vendorData,
    complianceProfile: complianceProfileRes.data || null,
    documents: docsWithMask,
    activeAgreement,
    payments: sanitizedPayments,
    planChangeHistory,
    scheduledSubscription: scheduledChangeRow
      ? {
          id: scheduledChangeRow.id,
          planCode: scheduledChangeRow.new_plan_code,
          planName: getPlanLimits(String(scheduledChangeRow.new_plan_code || "crave")).name,
          billingCycle: normalizeBillingCycle(String(scheduledChangeRow.new_billing_cycle || scheduledChangeRow.billing_cycle || "monthly")),
          billingCycleLabel: getBillingCycleMeta(String(scheduledChangeRow.new_billing_cycle || scheduledChangeRow.billing_cycle || "monthly")).label,
          changeType: scheduledChangeRow.change_type,
          effectiveDate: scheduledChangeRow.scheduled_period_start || scheduledChangeRow.effective_from,
          revisedPeriodEnd: scheduledChangeRow.scheduled_period_end || null,
          paymentReference: scheduledChangeRow.payment_reference || null,
          adjustmentAmountInr: Number(scheduledChangeRow.adjustment_amount || 0),
          status: scheduledChangeRow.status,
        }
      : vendorData?.scheduled_plan_code
        ? {
            planCode: vendorData.scheduled_plan_code,
            planName: getPlanLimits(String(vendorData.scheduled_plan_code)).name,
            billingCycle: normalizeBillingCycle(String(vendorData.scheduled_billing_cycle || "monthly")),
            billingCycleLabel: getBillingCycleMeta(String(vendorData.scheduled_billing_cycle || "monthly")).label,
            changeType: vendorData.scheduled_change_type || "upgrade",
            effectiveDate: vendorData.scheduled_effective_date || null,
            revisedPeriodEnd: vendorData.scheduled_period_end || null,
            adjustmentAmountInr: 0,
            status: "scheduled",
          }
        : null,
    activePaymentLink,
    expiredPaymentLink,
    paidPayment,
    lifecycleStage: vendorData
      ? formatLifecycleStage({
          onboardingStatus: vendorData.onboarding_status as string | null,
          verificationStatus: vendorData.verification_status as string | null,
          operationalStatus: vendorData.operational_status as string | null,
          paymentStatus: paidPayment ? "paid" : undefined,
        })
      : formatLifecycleStage({ onboardingStatus: draftRes.data?.onboarding_status as string | null }),
    activationReadiness: {
      docsVerified: isVerified && !hasRejectedDoc,
      agreementSigned: sigDone,
      adminReviewDone,
      paymentConfirmed,
      canActivate,
    },
    plans: getConfigurablePlans(gstPercent, livePlanRows),
    gstPercent,
    agreementVersion: getAgreementVersion(),
    subscriptionSummary: vendorData
      ? {
          planCode: effectivePlanCode,
          planName: subscriptionBilling.planName,
          billingCycle: effectiveBillingCycle,
          billingCycleLabel: subscriptionBilling.billingCycleLabel,
          durationLabel: subscriptionBilling.durationLabel,
          startedAt: periodStartIso,
          periodStart: periodStartIso,
          periodStartLabel: periodStartIso ? formatSubscriptionDateDisplay(periodStartIso) : null,
          expiresAt: expiresAtIso,
          periodEnd: expiresAtIso,
          nextRenewalDate: expiresAtIso,
          nextRenewalDateLabel: expiresAtIso ? formatSubscriptionDateDisplay(expiresAtIso) : null,
          expiryDateLabel: expiresAtIso ? formatSubscriptionDateDisplay(expiresAtIso) : null,
          remainingDays,
          gracePeriodDays: lifecycleCfg.gracePeriodDays,
          gracePeriodEnd: gracePeriodEndIso,
          gracePeriodEndLabel: gracePeriodEndIso ? formatSubscriptionDateDisplay(gracePeriodEndIso) : null,
          remainingGraceDays,
          shopVisibilityStatus: vendorData.marketplace_visible === false ? "Hidden" : "Visible",
          lastReminderSentAt: vendorData.last_reminder_sent_at ? String(vendorData.last_reminder_sent_at) : null,
          lastReminderDays: vendorData.last_reminder_days != null ? Number(vendorData.last_reminder_days) : null,
          renewedAt: vendorData.subscription_renewed_at ? String(vendorData.subscription_renewed_at) : null,
          subscriptionAmountInr: vendorData.subscription_amount_inr != null
            ? Number(vendorData.subscription_amount_inr)
            : paidPayment?.total_amount_inr != null
              ? Number(paidPayment.total_amount_inr)
              : subscriptionBilling.totalInr,
          subscriptionStatus,
          paymentStatus: paidPayment ? "Paid" : activePaymentLink ? "Pending" : expiredPaymentLink ? "Expired" : "Pending",
          baseInr: subscriptionBilling.baseInr,
          gstPercent: subscriptionBilling.gstPercent,
          gstInr: subscriptionBilling.gstInr,
          totalInr: subscriptionBilling.totalInr,
          savingsInr: subscriptionBilling.savingsInr,
          savingsPercent: subscriptionBilling.savingsPercent,
          activeRenewalLink,
          latestRenewalPaid,
          reminderActive: remainingDays !== null && remainingDays <= 7,
        }
      : null,
  });
}

export async function POST(request: Request) {
  const ctx = await getAuthContext(request);
  if (!ctx) return NextResponse.json({ error: "Sign in again." }, { status: 401 });

  if (ctx.profile.role === "vendor" && !ctx.user.email_confirmed_at) {
    return NextResponse.json(
      { error: "Email verification is required before continuing onboarding." },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const action = String(body.action || "");
  if (action === "vendor_readiness") {
    const operation = String(body.operation || "read");
    const staff = ["admin", "operations"].includes(ctx.profile.role);
    if (staff) {
      const denied = await staffGuard(ctx.caller, { module: "vendor_onboarding", need: operation === "read" ? "read" : "write" });
      if (denied) return denied;
    } else if (ctx.profile.role !== "vendor" || operation !== "read" || ctx.profile.vendor_id !== body.vendorId) {
      return NextResponse.json({ error: "Access denied." }, { status: 403 });
    }
    const { data, error } = await ctx.admin.rpc("vendor_readiness", {
      vid: String(body.vendorId || ""), actor: ctx.user.id, operation,
      selected: Array.isArray(body.checks) ? body.checks : [],
      expected: typeof body.version === "string" ? body.version : null,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ readiness: data });
  }
  if (["draft_offer", "manage_offers", "preview_offer", "bind_offer"].includes(action)) {
    try {
      const result = await offerAction(ctx.admin, ctx.user.id, ctx.profile.role, body);
      return NextResponse.json(result, { status: "error" in result ? 400 : 200 });
    } catch {
      return NextResponse.json({ error: "Subscription offers are temporarily unavailable." }, { status: 503 });
    }
  }
  const nowIso = new Date().toISOString();

  const { data: existingDraft } = await ctx.admin
    .from("vendor_onboarding_drafts")
    .select("*")
    .eq("user_id", ctx.user.id)
    .maybeSingle();

  const currentStatus = (existingDraft?.onboarding_status || "email_verified") as VendorOnboardingStatus;

  // Step 1: Contact Phone OTP verification
  if (action === "send_phone_otp") {
    const rawPhone = String(body.phone || "");
    const phoneErr = phoneFieldProblem(rawPhone, "contact phone number", true);
    if (phoneErr) return NextResponse.json({ error: phoneErr, field: "phone" }, { status: 400 });
    const phone = normalizeIndianMobile(rawPhone)!;
    const otp = String(crypto.randomInt(100000, 999999));
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    const { error: otpErr } = await ctx.admin.from("vendor_phone_verifications").insert({
      user_id: ctx.user.id,
      phone,
      code_hash: hashPhoneOtp(otp, ctx.user.id, phone),
      expires_at: expiresAt,
    });
    if (otpErr) return NextResponse.json({ error: "Could not generate OTP. Please try again." }, { status: 500 });

    if (ctx.user.email) {
      await getTransport().send({
        to: ctx.user.email,
        subject: `Sheplates Phone Verification Code: ${otp}`,
        text: `Your 6-digit phone verification code for +91 ${phone} is ${otp}. Valid for 10 minutes.`,
        html: `<p>Your 6-digit phone verification code for <b>+91 ${phone}</b> is <b>${otp}</b>. Valid for 10 minutes.</p>`,
      }).catch(() => null);
    }

    const exposeDevOtp = process.env.SHEPLATES_TEST_AUTO_CONFIRM === "true" || process.env.NEXT_PUBLIC_TEST_AUTO_CONFIRM === "true" || process.env.NODE_ENV !== "production";
    return NextResponse.json({
      ok: true,
      phone,
      maskedPhone: `+91 ••••••${phone.slice(-4)}`,
      expiresInMinutes: 10,
      ...(exposeDevOtp ? { devOtp: otp } : {}),
    });
  }

  if (action === "verify_phone_otp") {
    const rawPhone = String(body.phone || "");
    const phone = normalizeIndianMobile(rawPhone);
    const code = String(body.code || "").trim();
    if (!phone) return NextResponse.json({ error: "Enter a valid 10-digit contact phone number." }, { status: 400 });
    if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "Enter the 6-digit OTP code." }, { status: 400 });

    const { data: latestOtp } = await ctx.admin
      .from("vendor_phone_verifications")
      .select("*")
      .eq("user_id", ctx.user.id)
      .eq("phone", phone)
      .is("verified_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!latestOtp) return NextResponse.json({ error: "Request a new OTP code first." }, { status: 400 });
    if (new Date(String(latestOtp.expires_at)).getTime() < Date.now()) {
      return NextResponse.json({ error: "That OTP has expired. Please request a new code." }, { status: 400 });
    }
    if (Number(latestOtp.attempts || 0) >= 5) {
      return NextResponse.json({ error: "Too many incorrect attempts. Request a new OTP code." }, { status: 429 });
    }
    if (latestOtp.code_hash !== hashPhoneOtp(code, ctx.user.id, phone)) {
      await ctx.admin.from("vendor_phone_verifications").update({ attempts: Number(latestOtp.attempts || 0) + 1 }).eq("id", latestOtp.id);
      return NextResponse.json({ error: "Invalid OTP code. Please check and try again." }, { status: 400 });
    }

    await ctx.admin.from("vendor_phone_verifications").update({ verified_at: nowIso }).eq("id", latestOtp.id);
    const updatedDetails = {
      ...(existingDraft?.details_json as Record<string, unknown> | undefined),
      phone,
      phoneVerified: true,
    };
    await ctx.admin.from("vendor_onboarding_drafts").upsert({
      user_id: ctx.user.id,
      onboarding_status: existingDraft?.onboarding_status || "email_verified",
      details_json: updatedDetails,
      updated_at: nowIso,
    }, { onConflict: "user_id" });

    return NextResponse.json({ ok: true, phoneVerified: true, phone });
  }

  // Operations/Admin: Generate & Send Separate Razorpay Payment Link AFTER Verification
  if (action === "create_payment_link") {
    const denied = await staffGuard(ctx.caller, { module: "vendor_onboarding", need: "write" });
    if (denied) return denied;
    const vendorId = String(body.vendorId || "");
    if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

    const { data: vRec } = await ctx.admin
      .from("vendors")
      .select("id,owner_id,name,verification_status,onboarding_status,terms_accepted,admin_review_required,admin_review_status,plan_id,billing_cycle,vendor_plans(code,name)")
      .eq("id", vendorId)
      .maybeSingle()
      .then(async (res) => {
        if (!res.error || !/billing_cycle/i.test(res.error.message || "")) return res;
        return ctx.admin
          .from("vendors")
          .select("id,owner_id,name,verification_status,onboarding_status,terms_accepted,admin_review_required,admin_review_status,plan_id,vendor_plans(code,name)")
          .eq("id", vendorId)
          .maybeSingle();
      });

    if (!vRec) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
    if (vRec.verification_status !== "verified") {
      return NextResponse.json({ error: "Payment link can only be generated after Operations verifies the vendor." }, { status: 400 });
    }
    if (!vRec.terms_accepted) {
      return NextResponse.json({ error: "Vendor agreement must be signed before sending the payment link." }, { status: 400 });
    }
    if (vRec.admin_review_required && vRec.admin_review_status !== "approved") {
      return NextResponse.json({ error: "Super Admin special-case review must be approved before sending the payment link." }, { status: 400 });
    }

    const { data: docs } = await ctx.admin.from("vendor_documents").select("id,document_status,verification_status").eq("vendor_id", vendorId);
    if ((docs || []).some((d) => (d.document_status || d.verification_status) === "rejected")) {
      return NextResponse.json({ error: "Resolve all rejected documents before sending the payment link." }, { status: 400 });
    }

    const { data: existingPaid } = await ctx.admin
      .from("vendor_subscription_payments")
      .select("id")
      .eq("vendor_id", vendorId)
      .eq("status", "paid")
      .limit(1)
      .maybeSingle();
    if (existingPaid) {
      return NextResponse.json({ error: "Subscription payment has already been completed for this vendor." }, { status: 409 });
    }

    // Expire any older uncompleted payment links before generating a fresh one
    await ctx.admin
      .from("vendor_subscription_payments")
      .update({ status: "expired", updated_at: nowIso })
      .eq("vendor_id", vendorId)
      .in("status", ["created", "pending"]);

    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const planEmbed = Array.isArray(vRec.vendor_plans) ? vRec.vendor_plans[0] : vRec.vendor_plans;
    const planCode = normalizePlanCode(String(body.planCode || (planEmbed as { code?: string } | undefined)?.code || "crave"));
    const draftForVendor = vRec.owner_id
      ? (await ctx.admin.from("vendor_onboarding_drafts").select("billing_cycle").eq("user_id", vRec.owner_id).maybeSingle()).data
      : null;
    const billingCycle = normalizeBillingCycle(
      String(body.billingCycle || (vRec as { billing_cycle?: string | null }).billing_cycle || draftForVendor?.billing_cycle || "monthly"),
    );
    const priceBreakdown = calculateSubscriptionPrice({
      planCode,
      billingCycle,
      gstRatePercent: getSubscriptionGstRatePercent(),
      planPrices: livePlanRows,
    });
    const paymentReference = `SHP-SUB-${vendorId.slice(0, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
    const expiresAt = computePaymentLinkExpiry(new Date(nowIso).getTime());

    const [{ data: ownerProfile }, ownerAuth, { data: compProf }] = await Promise.all([
      vRec.owner_id ? ctx.admin.from("profiles").select("full_name,phone").eq("id", vRec.owner_id).maybeSingle() : Promise.resolve({ data: null }),
      vRec.owner_id ? ctx.admin.auth.admin.getUserById(vRec.owner_id) : Promise.resolve({ data: { user: null } }),
      ctx.admin.from("vendor_compliance_profiles").select("business_email,contact_phone,authorised_rep_name").eq("vendor_id", vendorId).maybeSingle(),
    ]);

    const customerEmail = String(compProf?.business_email || ownerAuth.data?.user?.email || "");
    const customerPhone = normalizeIndianMobile(String(compProf?.contact_phone || ownerProfile?.phone || "")) || "";
    const customerName = String(compProf?.authorised_rep_name || ownerProfile?.full_name || vRec.name || "Sheplates Vendor");

    const agreedEffectiveFrom =
      typeof body.effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveFrom.trim())
        ? body.effectiveFrom.trim()
        : nowIso.slice(0, 10);

    const offerCode = await onboardingOffer(ctx.admin, {
      vendor_id: vendorId, user_id: String(vRec.owner_id || ctx.user.id),
      billing_cycle: billingCycle, change_type: "onboarding", effective_from: agreedEffectiveFrom,
    }, new Date(nowIso)).catch(() => null);

    const link = await createRazorpayPaymentLinkOnServer({
      amountPaise: priceBreakdown.totalPayablePaise,
      paymentReference,
      description: `Sheplates ${priceBreakdown.planName} (${priceBreakdown.billingCycleLabel}) Subscription (₹${priceBreakdown.baseAmountInr} + ${priceBreakdown.gstRatePercent}% GST)`,
      customerName,
      customerEmail,
      customerPhone,
      expiresAtUnix: Math.floor(expiresAt.getTime() / 1000),
      notes: {
        vendorId,
        userId: String(vRec.owner_id || ctx.user.id),
        planCode,
        billingCycle,
        paymentReference,
        changeType: "onboarding",
      },
    });

    const { data: activeAg } = await ctx.admin
      .from("vendor_agreement_records")
      .select("id")
      .eq("vendor_id", vendorId)
      .is("invalidated_at", null)
      .order("agreed_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const linkInsertPayload: Record<string, unknown> = {
      vendor_id: vendorId,
      user_id: String(vRec.owner_id || ctx.user.id),
      plan_code: planCode,
      billing_cycle: billingCycle,
      change_type: "onboarding",
      ...(offerCode ? { offer_code: offerCode } : {}),
      agreement_record_id: activeAg?.id || null,
      razorpay_order_id: link.id,
      payment_link_id: link.id,
      payment_link_url: link.shortUrl,
      payment_reference: paymentReference,
      amount_paise: priceBreakdown.totalPayablePaise,
      base_amount_inr: priceBreakdown.baseAmountInr,
      gst_percent: priceBreakdown.gstRatePercent,
      gst_amount_inr: priceBreakdown.gstAmountInr,
      total_amount_inr: priceBreakdown.totalPayableInr,
      status: "pending",
      sent_by: ctx.user.id,
      sent_at: nowIso,
      expires_at: expiresAt.toISOString(),
      effective_from: agreedEffectiveFrom,
    };
    let linkIns = await ctx.admin
      .from("vendor_subscription_payments")
      .insert(linkInsertPayload)
      .select("*")
      .single();
    if (linkIns.error && /offer_code/i.test(linkIns.error.message || "")) {
      const { offer_code: _oc, ...withoutOffer } = linkInsertPayload;
      linkIns = await ctx.admin
        .from("vendor_subscription_payments")
        .insert(withoutOffer)
        .select("*")
        .single();
    }
    const { data: pmt, error: pmtErr } = linkIns;

    if (pmtErr || !pmt) return NextResponse.json({ error: "Could not save subscription payment link." }, { status: 500 });

    await ctx.admin.from("vendors").update({ onboarding_status: "payment_link_sent", updated_at: nowIso }).eq("id", vendorId);
    if (vRec.owner_id) {
      await ctx.admin.from("vendor_onboarding_drafts").update({ onboarding_status: "payment_link_sent", updated_at: nowIso }).eq("user_id", vRec.owner_id);
      const expiresAtFormatted = formatPaymentLinkExpiryIst(expiresAt.toISOString());
      await ctx.admin.from("notifications").insert({
        recipient_id: vRec.owner_id,
        kind: "vendor_payment_link",
        title: "Subscription payment link ready",
        body: `Your documents are verified! Pay ₹${priceBreakdown.totalPayableInr.toFixed(2)} for the ${priceBreakdown.planName} (${priceBreakdown.billingCycleLabel}) plan using your subscription payment link (Ref: ${paymentReference}). Valid until ${expiresAtFormatted}.`,
        entity_type: "vendor",
        entity_id: vendorId,
      });
      if (customerEmail) {
        await enqueueEmail(ctx.admin, {
          to: customerEmail,
          template: "vendor_payment_link",
          dedupeKey: `vendor_payment_link:${paymentReference}`,
          data: {
            vendorName: String(vRec.name || customerName),
            planName: priceBreakdown.planName,
            orderId: paymentReference,
            paymentId: link.id,
            baseAmount: `₹${priceBreakdown.baseAmountInr.toFixed(2)}`,
            gstAmount: `₹${priceBreakdown.gstAmountInr.toFixed(2)} (${priceBreakdown.gstRatePercent}%)`,
            totalAmount: `₹${priceBreakdown.totalPayableInr.toFixed(2)}`,
            expiresAt: expiresAtFormatted,
            paymentLinkUrl: link.shortUrl,
          },
        }).catch(() => null);
      }
    }

    await ctx.admin.from("audit_logs").insert({
      actor_id: ctx.user.id,
      actor_role: ctx.profile.role,
      action: "vendor_payment_link_sent",
      entity_type: "vendor",
      entity_id: vendorId,
      after_data: { paymentReference, paymentLinkId: link.id, planCode, billingCycle, totalInr: priceBreakdown.totalPayableInr },
    }).then(() => null, () => null);

    return NextResponse.json({ ok: true, payment: pmt, paymentLinkUrl: link.shortUrl, paymentReference, testMode: link.testMode });
  }

  // Operations/Admin: Review individual document status
  if (action === "review_document") {
    const denied = await staffGuard(ctx.caller, { module: "vendor_onboarding", need: "write" });
    if (denied) return denied;
    const documentId = String(body.documentId || "");
    const status = String(body.status || "");
    const remark = body.remark ? String(body.remark).trim().slice(0, 500) : null;
    if (!documentId) return NextResponse.json({ error: "Document ID is required." }, { status: 400 });
    if (!["uploaded", "under_review", "verified", "rejected"].includes(status)) {
      return NextResponse.json({ error: "Invalid document status." }, { status: 400 });
    }
    if (status === "rejected" && (!remark || remark.length < 3)) {
      return NextResponse.json({ error: "Please enter a clear remark when rejecting a document." }, { status: 400 });
    }

    const rpc = await ctx.caller.rpc("review_vendor_document", {
      target_document: documentId,
      new_status: status,
      remark,
    });
    if (rpc.error) return NextResponse.json({ error: rpc.error.message }, { status: 400 });
    return NextResponse.json({ ok: true, status, remark });
  }

  // Vendor: Correct and resubmit a rejected document
  if (action === "resubmit_document") {
    const documentId = String(body.documentId || "");
    const vendorId = String(body.vendorId || ctx.profile.vendor_id || "");
    if (!documentId || !vendorId) return NextResponse.json({ error: "Document and vendor ID are required." }, { status: 400 });
    const { data: vRec } = await ctx.admin.from("vendors").select("id,owner_id,name,address,onboarding_status,verification_status").eq("id", vendorId).maybeSingle();
    if (!vRec || ctx.profile.role !== "vendor" || vRec.owner_id !== ctx.user.id || ctx.profile.vendor_id !== vendorId) {
      return NextResponse.json({ error: "Not authorized to update this document." }, { status: 403 });
    }
    const { data: doc } = await ctx.admin.from("vendor_documents")
      .select("document_type,document_status,metadata,document_number,expiry_date,reviewed_at")
      .eq("id", documentId).eq("vendor_id", vendorId)
      .neq("document_type", "category_change_request").maybeSingle();
    const vendorRequestsChanges = vRec.onboarding_status === "correction_required" || vRec.verification_status === "changes_required";
    const docCanBeReplaced = Boolean(doc && (doc.document_status === "rejected" || (vendorRequestsChanges && doc.document_status !== "verified")));
    if (!doc || !docCanBeReplaced) return NextResponse.json({ error: "Only documents requiring changes can be replaced." }, { status: 409 });

    const storagePath = String(body.storagePath || "");
    const fileName = String(body.fileName || "");
    if (!storagePath.startsWith(ctx.user.id + "/") || !/^[\da-f-]{36}\/[\w.-]+\.pdf$/i.test(storagePath) || !/\.pdf$/i.test(fileName)) {
      return NextResponse.json({ error: "Upload a new PDF for this document." }, { status: 400 });
    }
    const metadata = { ...doc.metadata };
    const expectedSubType = String(metadata.idType || metadata.proofType || metadata.regType || "") || null;
    const certificate = ["food_certificate", "fssai"].includes(doc.document_type);
    let number = String(body.documentNumber ?? doc.document_number ?? "").trim();
    if (doc.document_type === "address_proof" && !doc.document_number) number = "";
    const expiry = certificate ? String(body.expiryDate || "") : doc.expiry_date;
    const invalid = (error: string) => NextResponse.json({ error }, { status: 400 });
    if (certificate) {
      const problem = fssaiFieldProblem(number, true) || certificationExpiryProblem(expiry, nowIso.slice(0, 10));
      if (problem) return invalid(problem);
    } else if (doc.document_type === "pan") {
      number = number.toUpperCase();
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(number)) return invalid("Enter a valid PAN.");
    } else if (doc.document_type === "bank_details") {
      const ifsc = String(body.ifsc || "").trim().toUpperCase();
      if (!/^\d{9,18}$/.test(number) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) return invalid("Check the account number and IFSC.");
      metadata.ifsc = ifsc;
      metadata.bankName = String(body.bankName || "").trim() || null;
      number = 'A/C ' + number + ' ? ' + ifsc;
    } else if (metadata.maskedAadhaar || /aadhaar/i.test(expectedSubType || "")) {
      if (number !== doc.document_number && number) {
        if (!/^\d{12}$/.test(number)) return invalid("Enter a valid Aadhaar number.");
        number = maskAadhaarForStorage(number);
      }
    }
    const { data: compProfile } = await ctx.admin
      .from("vendor_compliance_profiles")
      .select("legal_business_name,trade_name,authorised_rep_name,gstin,fssai_business_name,fssai_premises_address,principal_address,premises_owner_name")
      .eq("vendor_id", vendorId)
      .maybeSingle();
    const expectedType = certificate ? "food_certificate" : doc.document_type;
    const validation = await validateStorageDocumentWithAi({
      admin: ctx.admin, bucket: "vendor-certificates", storagePath, fileName,
      expectedType, expectedSubType,
      expectedDetails: {
        businessName: vRec.name ? String(vRec.name) : null,
        legalBusinessName: compProfile?.legal_business_name ? String(compProfile.legal_business_name) : null,
        tradeName: compProfile?.trade_name ? String(compProfile.trade_name) : null,
        ownerName: compProfile?.authorised_rep_name ? String(compProfile.authorised_rep_name) : null,
        representativeName: compProfile?.authorised_rep_name ? String(compProfile.authorised_rep_name) : null,
        fssaiBusinessName: compProfile?.fssai_business_name ? String(compProfile.fssai_business_name) : null,
        fssaiPremisesAddress: compProfile?.fssai_premises_address ? String(compProfile.fssai_premises_address) : null,
        gstin: compProfile?.gstin ? String(compProfile.gstin) : null,
        address: (compProfile?.principal_address || vRec.address) ? String(compProfile?.principal_address || vRec.address) : null,
        premisesOwnerName: compProfile?.premises_owner_name ? String(compProfile.premises_owner_name) : null,
        documentNumber: number || null,
        panNumber: expectedType === "pan" ? (number || null) : null,
        fssaiNumber: expectedType === "food_certificate" ? (number || null) : null,
        bankAccountNumber: expectedType === "bank_details" ? (number || null) : null,
        expiryDate: expiry || null,
      },
    });
    if (validation.status === "invalid_document") {
      await ctx.admin.storage.from("vendor-certificates").remove([storagePath]).catch(() => null);
      return NextResponse.json({ error: validation.reason, validation }, { status: 422 });
    }
    metadata.ai_validation = {
      status: validation.status, statusLabel: validation.statusLabel,
      detectedLabel: validation.detectedLabel, evaluatedAt: nowIso,
    };
    metadata.resubmittedAt = nowIso;
    if (vendorRequestsChanges) {
      await ctx.admin
        .from("vendor_documents")
        .update({ document_status: "rejected" })
        .eq("vendor_id", vendorId)
        .neq("id", documentId)
        .neq("document_type", "category_change_request")
        .not("document_status", "in", '("verified","rejected","superseded")');
    }
    if (doc.document_status !== "rejected") {
      await ctx.admin.from("vendor_documents").update({ document_status: "rejected" }).eq("id", documentId).eq("vendor_id", vendorId);
    }
    const { data, error } = await ctx.admin.rpc("resubmit_vendor_document", {
      p_vendor: vendorId, p_owner: ctx.user.id, p_document: documentId, p_path: storagePath,
      p_filename: fileName, p_number: number || null, p_expiry: expiry || null,
      p_metadata: metadata, p_reviewed_at: doc.reviewed_at,
    });
    if (error) return NextResponse.json({ error: "Unable to save this correction. Refresh and try again." }, { status: 409 });
    return NextResponse.json({ ok: true, documentId: data, validation });
  }

  // Super Admin ONLY: Complete special-case review (Vendor Type = Other or Shared/Third-party premises)
  if (action === "admin_special_review") {
    if (ctx.profile.role !== "admin") {
      return NextResponse.json({ error: "Only Super Admin can complete special-case review." }, { status: 403 });
    }
    const vendorId = String(body.vendorId || "");
    const decision = body.decision === "approved" ? "approved" : body.decision === "rejected" ? "rejected" : null;
    const note = body.note ? String(body.note).trim().slice(0, 500) : null;
    const activityPermitted = typeof body.activityPermitted === "boolean" ? body.activityPermitted : null;
    if (!vendorId || !decision) return NextResponse.json({ error: "Vendor ID and valid decision required." }, { status: 400 });

    const { data: cpRow } = await ctx.admin
      .from("vendor_compliance_profiles")
      .select("premises_ownership")
      .eq("vendor_id", vendorId)
      .maybeSingle();
    if (decision === "approved" && cpRow?.premises_ownership === "Other / Third-party or Shared Premises" && activityPermitted !== true) {
      return NextResponse.json(
        { error: "Confirm that business/food activities are permitted at the shared or third-party premises before approving." },
        { status: 400 },
      );
    }

    let rpc = await ctx.caller.rpc("admin_review_vendor_special_case", {
      target_vendor: vendorId,
      decision,
      note,
      activity_permitted: activityPermitted,
    });
    if (rpc.error && /activity_permitted|function public\.admin_review_vendor_special_case/i.test(rpc.error.message || "")) {
      rpc = await ctx.caller.rpc("admin_review_vendor_special_case", {
        target_vendor: vendorId,
        decision,
        note,
      });
    }
    if (rpc.error) return NextResponse.json({ error: rpc.error.message }, { status: 400 });
    return NextResponse.json({ ok: true, decision, activityPermitted: Boolean(activityPermitted) });
  }

  // Operations/Admin: Final Vendor Activation after verification + agreements + payment
  if (action === "activate_vendor") {
    const denied = await staffGuard(ctx.caller, { module: "vendor_onboarding", need: "write" });
    if (denied) return denied;
    const vendorId = String(body.vendorId || "");
    if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
    const rpc = await ctx.caller.rpc("activate_verified_paid_vendor", { target_vendor: vendorId });
    if (rpc.error) return NextResponse.json({ error: rpc.error.message }, { status: 400 });
    await startExemptTasterMonth(ctx.admin, vendorId).catch(() => null);
    return NextResponse.json({ ok: true, onboardingStatus: "active" });
  }

  if (action === "save_details") {
    const rawDetails = (body.details || {}) as Partial<VendorOnboardingDetails>;
    const currentStep = Math.max(1, Math.min(5, Number(body.currentStep || existingDraft?.current_step || 1)));
    const finalizeDetails = body.finalize === true;

    const mergedDetails: Partial<VendorOnboardingDetails> = {
      ...(existingDraft?.details_json as Partial<VendorOnboardingDetails> | undefined),
      ...rawDetails,
      email: ctx.user.email || rawDetails.email || "",
    };

    if (finalizeDetails && mergedDetails.phone) {
      const phoneErr = phoneFieldProblem(mergedDetails.phone, "contact phone number", true);
      if (phoneErr) return NextResponse.json({ error: phoneErr, field: "phone" }, { status: 400 });
    }
    if (finalizeDetails && mergedDetails.fssaiNumber) {
      const fssaiErr = fssaiFieldProblem(mergedDetails.fssaiNumber, true);
      if (fssaiErr) return NextResponse.json({ error: fssaiErr, field: "fssaiNumber" }, { status: 400 });
    }
    const isFoodBrand = isCityWideBrandsVendor(mergedDetails.vendorType) || isCityWideBrandsVendor(mergedDetails.category);
    if (isFoodBrand) {
      mergedDetails.pickup = false;
      const chargeRaw = (mergedDetails as { fixedDeliveryCharge?: unknown }).fixedDeliveryCharge;
      if (finalizeDetails && chargeRaw !== undefined) {
        const chargeCheck = validateFixedDeliveryCharge(chargeRaw);
        if (!chargeCheck.ok) {
          return NextResponse.json({ error: chargeCheck.error, field: "fixedDeliveryCharge" }, { status: 400 });
        }
      }
    }

    let nextStatus: VendorOnboardingStatus = currentStatus;
    if (finalizeDetails) {
      const check = validateAgreementDetails(mergedDetails);
      if (!check.ok) {
        return NextResponse.json(
          { error: `Please complete your business details first: ${check.missingFields.join(", ")}.`, missingFields: check.missingFields },
          { status: 400 },
        );
      }
      if (!Number.isFinite(mergedDetails.latitude) || !Number.isFinite(mergedDetails.longitude)) {
        return NextResponse.json({ error: "Confirm your store location pin on the map." }, { status: 400 });
      }
      if (isFoodBrand && !mergedDetails.delivery) {
        return NextResponse.json({ error: "Vendor delivery must be enabled for Food Brand vendors." }, { status: 400 });
      }
      if (!mergedDetails.delivery && !mergedDetails.pickup) {
        return NextResponse.json({ error: "Enable delivery or pickup." }, { status: 400 });
      }
      nextStatus = canReachOnboardingStatus(currentStatus, "details_complete") ? currentStatus : "details_complete";
    }

    // Invalidate existing agreement if details changed after signing
    if (existingDraft?.selected_plan_code && existingDraft?.agreement_fingerprint) {
      const newFp = computeAgreementFingerprint(mergedDetails, String(existingDraft.selected_plan_code));
      if (newFp !== existingDraft.agreement_fingerprint) {
        await ctx.admin
          .from("vendor_agreement_records")
          .update({ invalidated_at: nowIso, invalidated_reason: "vendor_details_changed" })
          .eq("user_id", ctx.user.id)
          .is("invalidated_at", null);
        nextStatus = "details_complete";
      }
    }

    const { data: savedDraft, error: saveErr } = await ctx.admin
      .from("vendor_onboarding_drafts")
      .upsert(
        {
          user_id: ctx.user.id,
          onboarding_status: nextStatus,
          current_step: currentStep,
          details_json: { ...mergedDetails, subscriptionOffer: existingDraft?.details_json?.subscriptionOffer ?? null },
          ...(isFoodBrand ? { selected_plan_code: "crown" } : {}),
          updated_at: nowIso,
        },
        { onConflict: "user_id" },
      )
      .select("*")
      .single();

    if (saveErr) return NextResponse.json({ error: saveErr.message }, { status: 500 });
    return NextResponse.json({ ok: true, draft: savedDraft });
  }

  if (action === "select_plan") {
    if (!canReachOnboardingStatus(currentStatus, "details_complete")) {
      return NextResponse.json(
        { error: "Please complete your business details first before choosing a plan.", redirectStep: "details" },
        { status: 400 },
      );
    }
    const planCode = normalizePlanCode(String(body.planCode || ""));
    const billingCycle = normalizeBillingCycle(String(body.billingCycle || existingDraft?.billing_cycle || "monthly"));
    const details = (existingDraft?.details_json || {}) as Partial<VendorOnboardingDetails>;
    if ((isCityWideBrandsVendor(details.vendorType) || isCityWideBrandsVendor(details.category)) && planCode !== "crown") {
      return NextResponse.json(
        { error: "Food Brand vendors must subscribe to the Crown plan." },
        { status: 400 },
      );
    }
    const newFp = computeAgreementFingerprint(details, planCode, getAgreementVersion(), billingCycle);

    let nextStatus: VendorOnboardingStatus = "plan_selected";
    if (existingDraft?.agreement_fingerprint && existingDraft.agreement_fingerprint !== newFp) {
      await ctx.admin
        .from("vendor_agreement_records")
        .update({ invalidated_at: nowIso, invalidated_reason: "plan_changed" })
        .eq("user_id", ctx.user.id)
        .is("invalidated_at", null);
    } else if (
      canReachOnboardingStatus(currentStatus, "agreement_signed") &&
      existingDraft?.selected_plan_code === planCode &&
      normalizeBillingCycle(existingDraft?.billing_cycle as string | null) === billingCycle
    ) {
      nextStatus = currentStatus;
    }

    const { data: savedDraft, error: err } = await ctx.admin
      .from("vendor_onboarding_drafts")
      .update({
        selected_plan_code: planCode,
        ...(existingDraft?.billing_cycle !== billingCycle ? { details_json: { ...existingDraft?.details_json, subscriptionOffer: null } } : {}),
        billing_cycle: billingCycle,
        onboarding_status: nextStatus,
        current_step: 5,
        updated_at: nowIso,
      })
      .eq("user_id", ctx.user.id)
      .select("*")
      .single()
      .then(async (res) => {
        if (!res.error || !/billing_cycle/i.test(res.error.message || "")) return res;
        return ctx.admin
          .from("vendor_onboarding_drafts")
          .update({
            selected_plan_code: planCode,
            onboarding_status: nextStatus,
            current_step: 5,
            updated_at: nowIso,
          })
          .eq("user_id", ctx.user.id)
          .select("*")
          .single();
      });

    if (err) return NextResponse.json({ error: err.message }, { status: 500 });
    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    return NextResponse.json({ ok: true, draft: savedDraft, billing: calculatePlanBilling(planCode, getGstRatePercent(), billingCycle, livePlanRows) });
  }

  if (action === "preview_agreement") {
    const details = (body.details || existingDraft?.details_json || {}) as Partial<VendorOnboardingDetails>;
    const isFoodBrand = isCityWideBrandsVendor(details.vendorType) || isCityWideBrandsVendor(details.category);
    const planCode = isFoodBrand ? "crown" : normalizePlanCode(String(body.planCode || existingDraft?.selected_plan_code || ""));
    const billingCycle = normalizeBillingCycle(String(body.billingCycle || existingDraft?.billing_cycle || "monthly"));
    if (!body.isPlanChange && !canReachOnboardingStatus(currentStatus, "plan_selected")) {
      return NextResponse.json(
        { error: "Please complete your details and select a plan first.", redirectStep: "details" },
        { status: 400 },
      );
    }
    const check = validateAgreementDetails(details);
    if (!check.ok) {
      return NextResponse.json(
        {
          error: `Please complete your business details first (${check.missingFields.join(", ")}).`,
          missingFields: check.missingFields,
          redirectStep: "details",
        },
        { status: 400 },
      );
    }
    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const filled = buildFilledAgreement(details as VendorOnboardingDetails, planCode, {
      startDate: typeof body.startDate === "string" ? body.startDate : undefined,
      billingCycle,
      planPrices: livePlanRows,
    });
    return NextResponse.json({ ok: true, agreement: filled, billing: calculatePlanBilling(planCode, getGstRatePercent(), billingCycle, livePlanRows) });
  }

  if (action === "agree") {
    const isPlanChange = body.isPlanChange === true;
    const details = (body.details || existingDraft?.details_json || {}) as Partial<VendorOnboardingDetails>;
    const isFoodBrand = isCityWideBrandsVendor(details.vendorType) || isCityWideBrandsVendor(details.category);
    const planCode = normalizePlanCode(String(body.planCode || existingDraft?.selected_plan_code || (isFoodBrand ? "crown" : "")));
    const billingCycle = normalizeBillingCycle(String(body.billingCycle || existingDraft?.billing_cycle || "monthly"));
    if (isFoodBrand && planCode !== "crown") {
      return NextResponse.json({ error: "Food Brand vendors must remain on the Crown plan." }, { status: 400 });
    }
    if (!isPlanChange && !canReachOnboardingStatus(currentStatus, "plan_selected")) {
      return NextResponse.json({ error: "Select a plan before agreeing to the terms." }, { status: 400 });
    }
    if (body.scrolledToEnd !== true) {
      return NextResponse.json({ error: "Please read the full agreement to the end before agreeing." }, { status: 400 });
    }
    if (body.consent !== true) {
      return NextResponse.json({ error: "Tick the I agree checkbox to continue." }, { status: 400 });
    }

    const check = validateAgreementDetails(details);
    if (!check.ok) {
      return NextResponse.json(
        { error: `Please complete your business details first (${check.missingFields.join(", ")}).`, missingFields: check.missingFields },
        { status: 400 },
      );
    }

    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const filled = buildFilledAgreement(details as VendorOnboardingDetails, planCode, {
      startDate: typeof body.startDate === "string" ? body.startDate : undefined,
      billingCycle,
      planPrices: livePlanRows,
    });
    const ip = clientIp(request);
    const ua = (request.headers.get("user-agent") || "").slice(0, 300);

    await ctx.admin
      .from("vendor_agreement_records")
      .update({ invalidated_at: nowIso, invalidated_reason: "superseded_by_new_agreement" })
      .eq("user_id", ctx.user.id)
      .is("invalidated_at", null);

    const { data: record, error: recErr } = await ctx.admin
      .from("vendor_agreement_records")
      .insert({
        vendor_id: ctx.profile.vendor_id || existingDraft?.vendor_id || null,
        user_id: ctx.user.id,
        agreement_version: filled.version,
        plan_code: planCode,
        filled_text: filled.text,
        details_snapshot: details,
        fingerprint: filled.fingerprint,
        ip_address: ip || null,
        user_agent: ua || null,
        agreed_at: nowIso,
      })
      .select("*")
      .single();

    if (recErr || !record) return NextResponse.json({ error: "Could not save agreement record." }, { status: 500 });

    if (!isPlanChange) {
      await ctx.admin
        .from("vendor_onboarding_drafts")
        .update({
          onboarding_status: "agreement_signed",
          agreement_fingerprint: filled.fingerprint,
          current_step: 6,
          updated_at: nowIso,
        })
        .eq("user_id", ctx.user.id);
    }

    await ctx.admin.from("audit_logs").insert({
      actor_id: ctx.user.id,
      action: isPlanChange ? "vendor_plan_change_agreed" : "vendor_onboarding_agreed",
      entity_type: "vendor_agreement_record",
      entity_id: record.id,
      after_data: { version: filled.version, planCode, ip, fingerprint: filled.fingerprint },
    }).then(() => null, () => null);

    return NextResponse.json({ ok: true, agreementRecord: record });
  }

  if (action === "create_renewal_link") {
    const targetVendorId = String(body.vendorId || ctx.profile.vendor_id || "");
    if (!targetVendorId) {
      return NextResponse.json({ error: "Vendor profile not found." }, { status: 400 });
    }
    const { data: vRec } = await ctx.admin
      .from("vendors")
      .select("id,owner_id,name,vendor_kind,operational_status,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,vendor_plans(code,name)")
      .eq("id", targetVendorId)
      .maybeSingle()
      .then(async (res) => {
        if (!res.error || !/billing_cycle|period_/i.test(res.error.message || "")) return res;
        return ctx.admin
          .from("vendors")
          .select("id,owner_id,name,vendor_kind,operational_status,subscription_started_at,subscription_expires_at,vendor_plans(code,name)")
          .eq("id", targetVendorId)
          .maybeSingle();
      });

    if (!vRec) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
    const isOwner = vRec.owner_id === ctx.user.id;
    const isStaff = ctx.profile.role === "operations" || ctx.profile.role === "admin";
    if (!isOwner && !isStaff) {
      return NextResponse.json({ error: "Not authorized to renew this vendor subscription." }, { status: 403 });
    }
    if (vRec.vendor_kind && vRec.vendor_kind !== "subscription") {
      return NextResponse.json({ error: "Renewal is only applicable to subscription vendor plans." }, { status: 400 });
    }

    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const vPlanEmbed = Array.isArray(vRec.vendor_plans) ? vRec.vendor_plans[0] : vRec.vendor_plans;
    const planCode = normalizePlanCode(String(body.planCode || (vPlanEmbed as { code?: string } | undefined)?.code || "crave"));
    const billingCycle = normalizeBillingCycle(
      String(body.billingCycle || (vRec as { billing_cycle?: string | null }).billing_cycle || "monthly"),
    );
    const billing = calculatePlanBilling(planCode, getGstRatePercent(), billingCycle, livePlanRows);
    const effectiveExpiresIso = (vRec as { period_end?: string | null; subscription_expires_at?: string | null }).period_end
      || vRec.subscription_expires_at
      || null;
    const effectiveStartsIso = (vRec as { period_start?: string | null; subscription_started_at?: string | null }).period_start
      || vRec.subscription_started_at
      || null;
    const [{ data: ownerProf }, ownerAuthRes, { data: compProf }] = await Promise.all([
      vRec.owner_id ? ctx.admin.from("profiles").select("full_name,phone").eq("id", vRec.owner_id).maybeSingle() : Promise.resolve({ data: null }),
      vRec.owner_id ? ctx.admin.auth.admin.getUserById(vRec.owner_id).catch(() => ({ data: { user: null } })) : Promise.resolve({ data: { user: null } }),
      ctx.admin.from("vendor_compliance_profiles").select("business_email,contact_phone,authorised_rep_name").eq("vendor_id", targetVendorId).maybeSingle(),
    ]);

    const res = await ensureVendorRenewalPaymentLink(ctx.admin, {
      vendorId: targetVendorId,
      ownerId: String(vRec.owner_id || ctx.user.id),
      vendorName: String(vRec.name || "Sheplates Vendor"),
      planCode,
      billingCycle,
      planPrices: livePlanRows,
      expiresAtIso: effectiveExpiresIso ? String(effectiveExpiresIso) : null,
      startedAtIso: effectiveStartsIso ? String(effectiveStartsIso) : null,
      customerEmail: String(compProf?.business_email || ownerAuthRes.data?.user?.email || ctx.user.email || ""),
      customerPhone: String(compProf?.contact_phone || ownerProf?.phone || ""),
      customerName: String(compProf?.authorised_rep_name || ownerProf?.full_name || vRec.name || "Sheplates Vendor"),
      sentBy: isStaff ? ctx.user.id : null,
    });

    if (res.alreadyRenewed) {
      return NextResponse.json({
        ok: true,
        alreadyRenewed: true,
        billing,
        message: "Your subscription is already renewed for this billing cycle.",
      });
    }

    return NextResponse.json({
      ok: true,
      alreadyRenewed: false,
      reused: Boolean(res.reused),
      payment: res.payment,
      paymentLinkUrl: res.payment?.payment_link_url,
      paymentReference: res.payment?.payment_reference,
      testMode: res.testMode,
      billing,
    });
  }

  if (action === "preview_plan_change") {
    const targetVendorId = String(body.vendorId || ctx.profile.vendor_id || "");
    if (!targetVendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
    const { data: vMeta } = await ctx.admin
      .from("vendors")
      .select("id,owner_id,category,vendor_type,billing_cycle,period_end,subscription_expires_at,vendor_plans(code)")
      .eq("id", targetVendorId)
      .maybeSingle()
      .then(async (res) => {
        if (!res.error || !/billing_cycle|period_/i.test(res.error.message || "")) return res;
        return ctx.admin
          .from("vendors")
          .select("id,owner_id,category,vendor_type,subscription_expires_at,vendor_plans(code)")
          .eq("id", targetVendorId)
          .maybeSingle();
      });
    if (!vMeta) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
    if (ctx.profile.role === "vendor" && vMeta.owner_id !== ctx.user.id) {
      return NextResponse.json({ error: "Not authorized." }, { status: 403 });
    }
    const currentEmbed = Array.isArray(vMeta.vendor_plans) ? vMeta.vendor_plans[0] : vMeta.vendor_plans;
    const currentPlanCode = normalizePlanCode(String((currentEmbed as { code?: string } | undefined)?.code || "crave"));
    const currentBillingCycle = normalizeBillingCycle((vMeta as { billing_cycle?: string | null }).billing_cycle);
    const newPlanCode = normalizePlanCode(String(body.planCode || currentPlanCode));
    const newBillingCycle = normalizeBillingCycle(String(body.billingCycle || currentBillingCycle));
    if ((isCityWideBrandsVendor(vMeta.category) || isCityWideBrandsVendor(vMeta.vendor_type)) && newPlanCode !== "crown") {
      return NextResponse.json({ error: "Food Brand vendors must remain on the Crown plan." }, { status: 400 });
    }
    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const preview = calculateSubscriptionChangePreview({
      currentPlanCode,
      currentBillingCycle,
      currentPeriodEnd: (vMeta as { period_end?: string | null; subscription_expires_at?: string | null }).period_end || vMeta.subscription_expires_at || null,
      newPlanCode,
      newBillingCycle,
      gstRatePercent: getSubscriptionGstRatePercent(),
      planPrices: livePlanRows,
    });
    return NextResponse.json({ ok: true, preview });
  }

  if (action === "create_payment_order") {
    const requestedType = String(body.changeType || "onboarding");
    const changeType: "onboarding" | "upgrade" | "downgrade" | "cycle_change" =
      requestedType === "upgrade" || requestedType === "downgrade" || requestedType === "cycle_change"
        ? requestedType
        : "onboarding";
    const planCode = normalizePlanCode(String(body.planCode || existingDraft?.selected_plan_code || ""));
    const billingCycle = normalizeBillingCycle(String(body.billingCycle || existingDraft?.billing_cycle || "monthly"));
    const targetVendorId = String(body.vendorId || ctx.profile.vendor_id || existingDraft?.vendor_id || "");

    let previousBillingCycle: string | null = null;
    let effectiveFromDate = nowIso.slice(0, 10);

    if (changeType === "onboarding") {
      if (!targetVendorId) {
        return NextResponse.json({ error: "Submit your onboarding application for Operations verification before paying." }, { status: 403 });
      }
      const { data: vRec } = await ctx.admin.from("vendors").select("id,verification_status,onboarding_status").eq("id", targetVendorId).maybeSingle();
      if (!vRec || vRec.verification_status !== "verified") {
        return NextResponse.json({ error: "Payment is blocked until Operations completes document verification." }, { status: 403 });
      }
      const { data: alreadyPaid } = await ctx.admin
        .from("vendor_subscription_payments")
        .select("id")
        .eq("vendor_id", targetVendorId)
        .eq("status", "paid")
        .limit(1)
        .maybeSingle();
      if (alreadyPaid) {
        return NextResponse.json({ error: "Subscription payment is already confirmed." }, { status: 409 });
      }
    } else if (targetVendorId) {
      // Prevent duplicate scheduled subscriptions & enforce Food Brand / existing active period dates
      const [{ data: existingScheduled }, { data: vMeta }] = await Promise.all([
        ctx.admin
          .from("vendor_plan_changes")
          .select("id,new_plan_code,new_billing_cycle,effective_from,scheduled_period_start")
          .eq("vendor_id", targetVendorId)
          .eq("status", "scheduled")
          .limit(1)
          .maybeSingle(),
        ctx.admin
          .from("vendors")
          .select("id,category,vendor_type,billing_cycle,period_end,subscription_expires_at,vendor_plans(code)")
          .eq("id", targetVendorId)
          .maybeSingle()
          .then(async (res) => {
            if (!res.error || !/billing_cycle|period_/i.test(res.error.message || "")) return res;
            return ctx.admin
              .from("vendors")
              .select("id,category,vendor_type,subscription_expires_at,vendor_plans(code)")
              .eq("id", targetVendorId)
              .maybeSingle();
          }),
      ]);

      if (existingScheduled) {
        return NextResponse.json(
          { error: `A scheduled subscription change (${String(existingScheduled.new_plan_code || "").toUpperCase()}) is already paid and awaiting activation on ${existingScheduled.effective_from}. Duplicate scheduled changes are blocked.` },
          { status: 409 },
        );
      }
      if (vMeta) {
        if ((isCityWideBrandsVendor(vMeta.category) || isCityWideBrandsVendor(vMeta.vendor_type)) && planCode !== "crown") {
          return NextResponse.json({ error: "Food Brand vendors must remain on the Crown plan." }, { status: 400 });
        }
        const curPlanEmbed = Array.isArray(vMeta.vendor_plans) ? vMeta.vendor_plans[0] : vMeta.vendor_plans;
        const curPlanCode = normalizePlanCode(String((curPlanEmbed as { code?: string } | undefined)?.code || body.previousPlanCode || "crave"));
        const curCycle = normalizeBillingCycle((vMeta as { billing_cycle?: string | null }).billing_cycle);
        previousBillingCycle = curCycle;
        if (curPlanCode === planCode && curCycle === billingCycle) {
          return NextResponse.json({ error: "Select a different plan or billing cycle to schedule a subscription change." }, { status: 400 });
        }
        const curEnd = (vMeta as { period_end?: string | null; subscription_expires_at?: string | null }).period_end || vMeta.subscription_expires_at;
        if (curEnd && new Date(String(curEnd)).getTime() > Date.now()) {
          effectiveFromDate = new Date(String(curEnd)).toISOString().slice(0, 10);
        }
      }
    }

    const { data: activeAg } = await ctx.admin
      .from("vendor_agreement_records")
      .select("*")
      .eq("user_id", ctx.user.id)
      .is("invalidated_at", null)
      .order("agreed_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!activeAg) {
      return NextResponse.json({ error: "Your agreement is missing or invalidated. Please review and agree again." }, { status: 400 });
    }

    if (normalizePlanCode(String(activeAg.plan_code)) !== planCode) {
      return NextResponse.json({ error: "Selected plan changed after agreeing. Please review and agree again." }, { status: 400 });
    }

    const livePlanRows = await loadLivePlanPriceRows(ctx.admin);
    const priceBreakdown = calculateSubscriptionPrice({
      planCode,
      billingCycle,
      gstRatePercent: getSubscriptionGstRatePercent(),
      planPrices: livePlanRows,
    });

    // Expire older open unpaid orders before generating a new payment order for plan/cycle change
    if (changeType !== "onboarding" && targetVendorId) {
      await ctx.admin
        .from("vendor_subscription_payments")
        .update({ status: "expired", updated_at: nowIso })
        .eq("vendor_id", targetVendorId)
        .in("change_type", ["upgrade", "downgrade", "cycle_change"])
        .in("status", ["created", "pending"])
        .neq("agreement_record_id", activeAg.id);
    }

    // Idempotent check: reuse open 'created' order for the same agreement, plan & billing cycle
    const { data: openOrder } = await ctx.admin
      .from("vendor_subscription_payments")
      .select("*")
      .eq("user_id", ctx.user.id)
      .eq("agreement_record_id", activeAg.id)
      .eq("plan_code", planCode)
      .eq("billing_cycle", billingCycle)
      .eq("status", "created")
      .eq("amount_paise", priceBreakdown.totalPayablePaise)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (openOrder) {
      const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || null;
      return NextResponse.json({
        ok: true,
        payment: openOrder,
        razorpayOrderId: openOrder.razorpay_order_id,
        amountPaise: openOrder.amount_paise,
        keyId,
        testMode: !keyId || keyId.startsWith("rzp_test_"),
      });
    }

    const paymentReference = `SHP-CHG-${(targetVendorId || ctx.user.id).slice(0, 6).toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
    const rzp = await createRazorpayOrderOnServer({
      amountPaise: priceBreakdown.totalPayablePaise,
      receipt: `sub_${ctx.user.id.slice(0, 8)}_${Date.now()}`,
      notes: { userId: ctx.user.id, planCode, billingCycle, changeType, agreementRecordId: String(activeAg.id), paymentReference },
    });

    const orderOfferCode = changeType === "onboarding"
      ? await onboardingOffer(ctx.admin, {
          vendor_id: targetVendorId, user_id: ctx.user.id, billing_cycle: billingCycle,
          change_type: changeType, effective_from: effectiveFromDate,
        }, new Date(nowIso)).catch(() => null)
      : null;

    const paymentInsertPayload: Record<string, unknown> = {
      vendor_id: targetVendorId || null,
      user_id: ctx.user.id,
      ...(orderOfferCode ? { offer_code: orderOfferCode } : {}),
      plan_code: planCode,
      billing_cycle: billingCycle,
      previous_plan_code: typeof body.previousPlanCode === "string" ? normalizePlanCode(body.previousPlanCode) : null,
      previous_billing_cycle: previousBillingCycle,
      adjustment_amount: 0,
      payment_reference: paymentReference,
      change_type: changeType,
      agreement_record_id: activeAg.id,
      razorpay_order_id: rzp.id,
      amount_paise: priceBreakdown.totalPayablePaise,
      base_amount_inr: priceBreakdown.baseAmountInr,
      gst_percent: priceBreakdown.gstRatePercent,
      gst_amount_inr: priceBreakdown.gstAmountInr,
      total_amount_inr: priceBreakdown.totalPayableInr,
      status: "created",
      effective_from: effectiveFromDate,
    };
    let pmtIns = await ctx.admin.from("vendor_subscription_payments").insert(paymentInsertPayload).select("*").single();
    if (pmtIns.error && /previous_billing_cycle|adjustment_amount|change_type|offer_code/i.test(pmtIns.error.message || "")) {
      const { previous_billing_cycle: _pbc, adjustment_amount: _adj, offer_code: _oc, ...compatPayload } = paymentInsertPayload;
      if (compatPayload.change_type === "cycle_change") compatPayload.change_type = "upgrade";
      pmtIns = await ctx.admin.from("vendor_subscription_payments").insert(compatPayload).select("*").single();
    }
    const { data: pmt, error: pmtErr } = pmtIns;

    if (pmtErr || !pmt) return NextResponse.json({ error: "Could not record payment order." }, { status: 500 });

    if (changeType === "onboarding") {
      await ctx.admin
        .from("vendor_onboarding_drafts")
        .update({ onboarding_status: "awaiting_payment", current_step: 7, updated_at: nowIso })
        .eq("user_id", ctx.user.id);
    }

    return NextResponse.json({
      ok: true,
      payment: pmt,
      razorpayOrderId: rzp.id,
      amountPaise: priceBreakdown.totalPayablePaise,
      keyId: rzp.keyId,
      testMode: rzp.testMode,
    });
  }

  if (action === "verify_payment") {
    const razorpayOrderId = String(body.razorpay_order_id || "");
    const paymentLinkId = String(body.payment_link_id || "");
    let razorpayPaymentId = String(body.razorpay_payment_id || "");
    const razorpaySignature = String(body.razorpay_signature || "");
    if (!razorpayOrderId && !paymentLinkId) {
      return NextResponse.json({ error: "Missing Razorpay payment confirmation details." }, { status: 400 });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET || "";
    const keyId = process.env.RAZORPAY_KEY_ID || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";
    const isSimulatedPayment = razorpayOrderId.startsWith("order_sim_") || paymentLinkId.startsWith("plink_sim_");
    if (secret && keyId && isSimulatedPayment) {
      return NextResponse.json({ error: "Simulated payments are disabled when Razorpay credentials are active." }, { status: 400 });
    }
    let providerPaidAtSeconds: number | undefined;
    let verifiedAmountPaise: number | undefined;
    let verifiedCurrency: string | undefined = typeof body.currency === "string" && body.currency.trim() ? body.currency.trim() : undefined;

    if (secret && !isSimulatedPayment) {
      const linkRef = String(body.razorpay_payment_link_reference_id || body.payment_reference || "");
      const linkStatus = String(body.razorpay_payment_link_status || "paid");
      const validOrderSig = Boolean(!paymentLinkId && razorpayOrderId && razorpayPaymentId && razorpaySignature && verifyRazorpayCheckoutSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature, secret));
      const validLinkSig = Boolean(linkStatus === "paid" && paymentLinkId && linkRef && razorpayPaymentId && razorpaySignature && verifyRazorpayPaymentLinkSignature(paymentLinkId, linkRef, linkStatus, razorpayPaymentId, razorpaySignature, secret));

      if (!validOrderSig && !validLinkSig) {
        if (paymentLinkId) {
          // Allow direct Razorpay REST API status verification when webhook/callback redirect did not fire (e.g. localhost/new tab)
          const pl = await fetchRazorpayPaymentLinkOnServer(paymentLinkId);
          if (!pl || pl.status !== "paid") {
            return NextResponse.json({
              error: pl?.status === "expired"
                ? "This payment link has expired. Ask Operations to send a new link."
                : "Payment is still awaiting confirmation from Razorpay. Complete payment and retry.",
            }, { status: 400 });
          }
          const capturedPayment = Array.isArray(pl.payments)
            ? pl.payments.find((p) => p.status === "captured") || pl.payments[pl.payments.length - 1]
            : undefined;
          providerPaidAtSeconds = capturedPayment?.created_at;
          razorpayPaymentId = String(capturedPayment?.payment_id || pl.id || paymentLinkId);
          verifiedAmountPaise = Number(pl.amount_paid || pl.amount || 0) || undefined;
          verifiedCurrency = pl.currency || verifiedCurrency || "INR";
        } else {
          return NextResponse.json({ error: "Payment signature verification failed." }, { status: 400 });
        }
      } else if (validOrderSig) {
        const orderInfo = await fetchRazorpayOrderOnServer(razorpayOrderId);
        if (orderInfo) {
          verifiedAmountPaise = Number(orderInfo.amount_paid || orderInfo.amount || 0) || verifiedAmountPaise;
          verifiedCurrency = orderInfo.currency || verifiedCurrency;
        }
      }
    }

    if (!razorpayPaymentId) {
      return NextResponse.json({ error: "Missing Razorpay payment ID." }, { status: 400 });
    }

    const confirmed = await confirmVendorSubscriptionPayment(ctx.admin, {
      razorpayOrderId: razorpayOrderId || undefined,
      paymentLinkId: paymentLinkId || undefined,
      razorpayPaymentId,
      providerPaidAtSeconds,
      amountPaise: verifiedAmountPaise,
      currency: verifiedCurrency,
      expectedUserId: ctx.profile.role === "vendor" ? ctx.user.id : undefined,
      expectedVendorId: ctx.profile.role === "vendor" && ctx.profile.vendor_id ? ctx.profile.vendor_id : undefined,
    });
    if (!confirmed.ok) {
      const msg =
        confirmed.reason === "payment_expired"
          ? "This payment link has expired. Ask Operations to send a new link."
          : confirmed.reason === "amount_mismatch"
            ? "Paid amount does not match subscription payable amount."
            : confirmed.reason === "currency_mismatch"
              ? "Payment currency must be INR."
              : confirmed.reason === "ownership_mismatch"
                ? "Not authorized to verify this subscription payment."
                : "Payment could not be verified.";
      return NextResponse.json({ error: msg }, { status: confirmed.reason === "ownership_mismatch" ? 403 : 400 });
    }

    return NextResponse.json({
      ok: true,
      alreadyPaid: confirmed.alreadyPaid,
      changeType: confirmed.changeType || "onboarding",
      billingCycle: confirmed.billingCycle || "monthly",
      periodStart: confirmed.periodStart || null,
      periodEnd: confirmed.periodEnd || null,
      subscriptionExpiresAt: confirmed.subscriptionExpiresAt || null,
      payment: confirmed.payment,
      onboardingStatus: "payment_confirmed_awaiting_activation",
    });
  }

  if (action === "schedule_downgrade") {
    const newPlanCode = normalizePlanCode(String(body.newPlanCode || ""));
    const oldPlanCode = normalizePlanCode(String(body.oldPlanCode || ""));
    const vendorId = String(body.vendorId || ctx.profile.vendor_id || "");
    if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

    const { data: vMeta } = await ctx.admin.from("vendors").select("category,vendor_type").eq("id", vendorId).maybeSingle();
    if (vMeta && (isCityWideBrandsVendor(vMeta.category) || isCityWideBrandsVendor(vMeta.vendor_type)) && newPlanCode !== "crown") {
      return NextResponse.json({ error: "Food Brand vendors must remain on the Crown plan." }, { status: 400 });
    }

    const { data: activeAg } = await ctx.admin
      .from("vendor_agreement_records")
      .select("*")
      .eq("user_id", ctx.user.id)
      .is("invalidated_at", null)
      .order("agreed_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!activeAg || normalizePlanCode(String(activeAg.plan_code)) !== newPlanCode) {
      return NextResponse.json({ error: "Review and agree to the new plan agreement first." }, { status: 400 });
    }

    const effectiveFrom = nextMonthFirstIso();
    const limits = getPlanLimits(newPlanCode);

    await ctx.admin.from("vendor_plan_changes").insert({
      vendor_id: vendorId,
      user_id: ctx.user.id,
      old_plan_code: oldPlanCode,
      new_plan_code: newPlanCode,
      change_type: "downgrade",
      agreement_version: activeAg.agreement_version,
      agreement_record_id: activeAg.id,
      effective_from: effectiveFrom,
      status: "scheduled",
    });

    await ctx.admin.from("audit_logs").insert({
      actor_id: ctx.user.id,
      action: "vendor_plan_downgrade_scheduled",
      entity_type: "vendor",
      entity_id: vendorId,
      after_data: {
        old_plan_code: oldPlanCode,
        new_plan_code: newPlanCode,
        agreement_version: activeAg.agreement_version,
        effective_from: effectiveFrom,
      },
    }).then(() => null, () => null);

    return NextResponse.json({
      ok: true,
      effectiveFrom,
      newPlanName: limits.name,
    });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}

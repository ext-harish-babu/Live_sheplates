import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEmail } from "./email/outbox.ts";
import { getTransport } from "./email/transport.ts";
import {
  addBillingCycleDuration,
  extractPlanCode,
  formatSubscriptionDateDisplay,
  getPlanLimits,
  normalizeBillingCycle,
  normalizePlanCode,
} from "./plans.ts";

export type MigrationVerificationStatus =
  | "verified"
  | "pending_review"
  | "incomplete_payment_record"
  | "confirmed";

export type MigrationVendorInput = {
  id: string;
  owner_id?: string | null;
  name?: string | null;
  owner_name?: string | null;
  legal_business_name?: string | null;
  trade_name?: string | null;
  vendor_kind?: string | null;
  billing_cycle?: string | null;
  billing_status?: string | null;
  operational_status?: string | null;
  plan_id?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  subscription_started_at?: string | null;
  subscription_expires_at?: string | null;
  subscription_date_verification_status?: string | null;
  vendor_plans?: { code?: string | null; name?: string | null } | Array<{ code?: string | null; name?: string | null }> | null;
};

export type MigrationPaymentInput = {
  id?: string | null;
  vendor_id?: string | null;
  plan_code?: string | null;
  billing_cycle?: string | null;
  status?: string | null;
  paid_at?: string | null;
  created_at?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  total_amount_inr?: number | string | null;
};

export type MigrationReviewInput = {
  vendor_id: string;
  operations_status?: string | null;
  confirmed_period_start?: string | null;
  confirmed_period_end?: string | null;
  incomplete_reason?: string | null;
  review_note?: string | null;
  reviewed_at?: string | null;
  vendor_notified_at?: string | null;
};

export type MonthlyMigrationReportRow = {
  vendorId: string;
  vendorName: string;
  businessName: string;
  currentPlanCode: string;
  currentPlanName: string;
  billingCycle: string;
  lastSuccessfulPaymentId: string | null;
  lastSuccessfulPaymentAt: string | null;
  existingPeriodStart: string | null;
  existingPeriodEnd: string | null;
  proposedPeriodStart: string | null;
  proposedPeriodEnd: string | null;
  operationsVerificationStatus: MigrationVerificationStatus;
  incompleteReason: string | null;
  awaitingDateVerification: boolean;
  reviewNote: string | null;
  reviewedAt: string | null;
  vendorNotifiedAt: string | null;
};

export type MonthlyMigrationReportSummary = {
  dryRunOnly: true;
  totalMonthlyPayingVendors: number;
  alreadyVerifiedCount: number;
  confirmedCount: number;
  pendingReviewCount: number;
  incompleteRecordCount: number;
};

function validIsoOrNull(raw: unknown): string | null {
  if (!raw || typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Pure dry-run generator for Task H8:
 * - Identifies existing paying vendors on monthly billing cycles.
 * - Preserves existing valid period_start / period_end and payment history.
 * - Proposes period dates ONLY from a verified paid payment record (`paid_at + 1 month`).
 * - Flags vendors with missing/incomplete payment records as `incomplete_payment_record` without assigning arbitrary dates.
 */
export function buildMonthlyMigrationReport(input: {
  vendors: MigrationVendorInput[];
  payments: MigrationPaymentInput[];
  profiles?: Array<{ id: string; full_name?: string | null; email?: string | null }>;
  existingReviews?: MigrationReviewInput[];
}): {
  summary: MonthlyMigrationReportSummary;
  rows: MonthlyMigrationReportRow[];
} {
  const profilesById = new Map((input.profiles || []).map((p) => [p.id, p]));
  const reviewsByVendor = new Map((input.existingReviews || []).map((r) => [r.vendor_id, r]));
  const paidByVendor = new Map<string, MigrationPaymentInput[]>();

  for (const p of input.payments || []) {
    if (!p.vendor_id || String(p.status || "").toLowerCase() !== "paid") continue;
    const list = paidByVendor.get(p.vendor_id) || [];
    list.push(p);
    paidByVendor.set(p.vendor_id, list);
  }

  for (const [, list] of paidByVendor) {
    list.sort((a, b) => {
      const aTime = Date.parse(String(a.paid_at || a.created_at || "")) || 0;
      const bTime = Date.parse(String(b.paid_at || b.created_at || "")) || 0;
      return bTime - aTime;
    });
  }

  const rows: MonthlyMigrationReportRow[] = [];

  for (const v of input.vendors || []) {
    if (v.vendor_kind && v.vendor_kind !== "subscription") continue;
    const cycle = normalizeBillingCycle(v.billing_cycle);
    if (cycle !== "monthly") continue;

    const paidList = paidByVendor.get(v.id) || [];
    const isPaying =
      paidList.length > 0 ||
      String(v.billing_status || "").toLowerCase() === "paid" ||
      String(v.operational_status || "").toLowerCase() === "active";
    if (!isPaying) continue;

    const latestPaid = paidList[0] || null;
    const embeddedPlan = extractPlanCode(v.vendor_plans);
    const planCode = normalizePlanCode(String(embeddedPlan || latestPaid?.plan_code || "crave"));
    const limits = getPlanLimits(planCode);
    const ownerProfile = v.owner_id ? profilesById.get(v.owner_id) : undefined;
    const vendorName = String(ownerProfile?.full_name || v.owner_name || v.name || "Vendor").trim();
    const businessName = String(v.name || v.trade_name || v.legal_business_name || vendorName).trim();

    const existingStart = validIsoOrNull(v.period_start) || validIsoOrNull(v.subscription_started_at);
    const existingEnd = validIsoOrNull(v.period_end) || validIsoOrNull(v.subscription_expires_at);
    const paidAtIso = latestPaid ? validIsoOrNull(latestPaid.paid_at) || validIsoOrNull(latestPaid.created_at) : null;
    const existingReview = reviewsByVendor.get(v.id);

    let proposedStart: string | null = null;
    let proposedEnd: string | null = null;
    let status: MigrationVerificationStatus = "pending_review";
    let incompleteReason: string | null = null;

    if (existingReview?.operations_status === "confirmed" && existingStart && existingEnd) {
      proposedStart = existingStart;
      proposedEnd = existingEnd;
      status = "confirmed";
    } else if (existingStart && existingEnd) {
      // Existing valid subscription dates present
      proposedStart = existingStart;
      proposedEnd = existingEnd;
      status = existingReview?.operations_status === "confirmed" ? "confirmed" : "verified";
    } else if (latestPaid && paidAtIso) {
      // Paid payment exists: derive exact 1-month calendar proposal for Operations confirmation
      proposedStart = validIsoOrNull(latestPaid.period_start) || paidAtIso;
      proposedEnd = validIsoOrNull(latestPaid.period_end) || addBillingCycleDuration(proposedStart, "monthly").toISOString();
      status = "pending_review";
    } else {
      // Missing or incomplete payment record: NEVER invent arbitrary subscription dates
      proposedStart = null;
      proposedEnd = null;
      status = "incomplete_payment_record";
      incompleteReason = latestPaid
        ? "Paid payment record is missing a valid payment timestamp. Manual Operations verification required."
        : "No successful payment record found for this paying vendor. Manual Operations verification required.";
    }

    rows.push({
      vendorId: v.id,
      vendorName,
      businessName,
      currentPlanCode: planCode,
      currentPlanName: limits.name,
      billingCycle: "Monthly",
      lastSuccessfulPaymentId: latestPaid?.id ? String(latestPaid.id) : null,
      lastSuccessfulPaymentAt: paidAtIso,
      existingPeriodStart: existingStart,
      existingPeriodEnd: existingEnd,
      proposedPeriodStart: proposedStart,
      proposedPeriodEnd: proposedEnd,
      operationsVerificationStatus: status,
      incompleteReason: existingReview?.incomplete_reason || incompleteReason,
      awaitingDateVerification: status === "pending_review" || status === "incomplete_payment_record",
      reviewNote: existingReview?.review_note || null,
      reviewedAt: validIsoOrNull(existingReview?.reviewed_at),
      vendorNotifiedAt: validIsoOrNull(existingReview?.vendor_notified_at),
    });
  }

  // Put pending / incomplete records first so Operations sees items needing action immediately
  const rank: Record<MigrationVerificationStatus, number> = {
    incomplete_payment_record: 0,
    pending_review: 1,
    verified: 2,
    confirmed: 3,
  };
  rows.sort((a, b) => rank[a.operationsVerificationStatus] - rank[b.operationsVerificationStatus]);

  return {
    summary: {
      dryRunOnly: true,
      totalMonthlyPayingVendors: rows.length,
      alreadyVerifiedCount: rows.filter((r) => r.operationsVerificationStatus === "verified").length,
      confirmedCount: rows.filter((r) => r.operationsVerificationStatus === "confirmed").length,
      pendingReviewCount: rows.filter((r) => r.operationsVerificationStatus === "pending_review").length,
      incompleteRecordCount: rows.filter((r) => r.operationsVerificationStatus === "incomplete_payment_record").length,
    },
    rows,
  };
}

/**
 * Operations confirms subscription period_start and period_end for an existing monthly vendor.
 * Preserves existing valid dates unless Operations is filling/confirming verified dates, keeps payment
 * history completely immutable, logs audit trail, and notifies the vendor of their confirmed dates.
 */
export async function confirmVendorSubscriptionMigrationDates(
  admin: SupabaseClient,
  input: {
    vendorId: string;
    periodStart: string;
    periodEnd: string;
    actorId: string;
    actorRole: string;
    note?: string | null;
  },
): Promise<{
  ok: true;
  vendorId: string;
  periodStart: string;
  periodEnd: string;
  vendorNotified: boolean;
}> {
  const startIso = validIsoOrNull(input.periodStart);
  const endIso = validIsoOrNull(input.periodEnd);
  if (!startIso || !endIso) {
    throw new Error("Both Period Start and Period End must be valid dates.");
  }
  if (Date.parse(endIso) <= Date.parse(startIso)) {
    throw new Error("Period End must be after Period Start.");
  }

  const nowIso = new Date().toISOString();
  const { data: vendorRow, error: vErr } = await admin
    .from("vendors")
    .select("id,owner_id,name,billing_cycle,period_start,period_end,subscription_started_at,subscription_expires_at,vendor_plans(code,name)")
    .eq("id", input.vendorId)
    .maybeSingle();

  if (vErr || !vendorRow) {
    throw new Error("Vendor not found.");
  }

  const planCode = normalizePlanCode(extractPlanCode(vendorRow.vendor_plans) || "crave");
  const limits = getPlanLimits(planCode);

  const finalStart = validIsoOrNull(vendorRow.period_start as string | null) || validIsoOrNull(vendorRow.subscription_started_at as string | null) || startIso;
  const finalEnd = validIsoOrNull(vendorRow.period_end as string | null) || validIsoOrNull(vendorRow.subscription_expires_at as string | null) || endIso;

  // Allow Operations explicit confirmed dates when provided, while keeping missing fields safely filled
  const updateStart = startIso || finalStart;
  const updateEnd = endIso || finalEnd;

  const { error: updErr } = await admin
    .from("vendors")
    .update({
      billing_cycle: "monthly",
      period_start: updateStart,
      period_end: updateEnd,
      subscription_started_at: updateStart,
      subscription_expires_at: updateEnd,
      subscription_date_verification_status: "verified",
      updated_at: nowIso,
    })
    .eq("id", input.vendorId)
    .then(async (res) => {
      if (!res.error || !/subscription_date_verification_status/i.test(res.error.message || "")) return res;
      return admin
        .from("vendors")
        .update({
          billing_cycle: "monthly",
          period_start: updateStart,
          period_end: updateEnd,
          subscription_started_at: updateStart,
          subscription_expires_at: updateEnd,
          updated_at: nowIso,
        })
        .eq("id", input.vendorId);
    });

  if (updErr) {
    throw new Error(updErr.message || "Could not update verified subscription dates.");
  }

  // Record Operations confirmation in migration review table (gracefully ignored if table not created in partial env)
  try {
    await admin
      .from("vendor_subscription_migration_reviews")
      .upsert(
        {
          vendor_id: input.vendorId,
          billing_cycle: "monthly",
          plan_code: planCode,
          existing_period_start: finalStart,
          existing_period_end: finalEnd,
          proposed_period_start: startIso,
          proposed_period_end: endIso,
          confirmed_period_start: updateStart,
          confirmed_period_end: updateEnd,
          operations_status: "confirmed",
          incomplete_reason: null,
          reviewed_by: input.actorId,
          reviewed_at: nowIso,
          review_note: input.note ? String(input.note).trim().slice(0, 500) : null,
          vendor_notified_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: "vendor_id" },
      );
  } catch { /* non-blocking if table not migrated yet */ }

  const startLabel = formatSubscriptionDateDisplay(updateStart);
  const endLabel = formatSubscriptionDateDisplay(updateEnd);
  let vendorNotified = false;

  if (vendorRow.owner_id) {
    const ownerId = String(vendorRow.owner_id);
    try {
      const notif = await admin.from("notifications").insert({
        recipient_id: ownerId,
        kind: "vendor_subscription_dates_confirmed",
        title: `Subscription period confirmed — ${limits.name} (Monthly)`,
        body: `Operations confirmed your Sheplates ${limits.name} monthly subscription period: ${startLabel} to ${endLabel}.`,
        entity_type: "vendor_subscription",
        entity_id: input.vendorId,
      });
      if (!notif.error) vendorNotified = true;
    } catch { /* non-blocking */ }

    try {
      const [authRes, compRes] = await Promise.all([
        admin.auth?.admin?.getUserById ? admin.auth.admin.getUserById(ownerId).catch(() => ({ data: { user: null } })) : Promise.resolve({ data: { user: null } }),
        admin.from("vendor_compliance_profiles").select("business_email,authorised_rep_name").eq("vendor_id", input.vendorId).maybeSingle(),
      ]);
      const recipientEmail = String(compRes.data?.business_email || authRes.data?.user?.email || "").trim().toLowerCase();
      if (recipientEmail) {
        const queued = await enqueueEmail(admin, {
          to: recipientEmail,
          template: "vendor_subscription_dates_confirmed",
          dedupeKey: `vendor_sub_dates_confirmed:${input.vendorId}:${updateStart.slice(0, 10)}:${updateEnd.slice(0, 10)}`,
          data: {
            vendorName: String(compRes.data?.authorised_rep_name || vendorRow.name || "Partner"),
            planName: limits.name,
            billingCycle: "Monthly",
            periodStart: startLabel,
            periodEnd: endLabel,
          },
        }).catch(() => false);
        if (queued) {
          vendorNotified = true;
          await getTransport();
        }
      }
    } catch { /* non-blocking email */ }
  }

  try {
    await admin.from("audit_logs").insert({
      actor_id: input.actorId,
      actor_role: input.actorRole,
      action: "vendor_subscription_migration_dates_confirmed",
      entity_type: "vendor",
      entity_id: input.vendorId,
      before_data: {
        existing_period_start: finalStart,
        existing_period_end: finalEnd,
      },
      after_data: {
        confirmed_period_start: updateStart,
        confirmed_period_end: updateEnd,
        plan_code: planCode,
        note: input.note || null,
        vendor_notified: vendorNotified,
      },
    });
  } catch { /* non-blocking audit log */ }

  return {
    ok: true,
    vendorId: input.vendorId,
    periodStart: updateStart,
    periodEnd: updateEnd,
    vendorNotified,
  };
}

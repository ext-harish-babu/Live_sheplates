import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { staffGuard } from "@/lib/staff-guard";
import {
  buildMonthlyMigrationReport,
  confirmVendorSubscriptionMigrationDates,
  type MigrationPaymentInput,
  type MigrationReviewInput,
  type MigrationVendorInput,
} from "@/lib/vendor-subscription-migration";

export const dynamic = "force-dynamic";

async function loadMigrationReportFromDb(admin: SupabaseClient) {
  const [vendorsRes, paymentsRes, profilesRes, complianceRes, reviewsRes] = await Promise.all([
    admin
      .from("vendors")
      .select("id,owner_id,name,legal_business_name,trade_name,vendor_kind,billing_cycle,billing_status,operational_status,plan_id,period_start,period_end,subscription_started_at,subscription_expires_at,subscription_date_verification_status,vendor_plans(code,name)")
      .then(async (res) => {
        if (!res.error || !/does not exist|schema cache|42703|billing_cycle|period_|subscription_date_verification_status/i.test(`${res.error.code || ""} ${res.error.message || ""}`)) return res;
        return admin
          .from("vendors")
          .select("id,owner_id,name,vendor_kind,billing_status,operational_status,plan_id,subscription_started_at,subscription_expires_at,vendor_plans(code,name)");
      }),
    admin
      .from("vendor_subscription_payments")
      .select("id,vendor_id,plan_code,billing_cycle,status,paid_at,created_at,period_start,period_end,total_amount_inr")
      .eq("status", "paid")
      .then(async (res) => {
        if (!res.error || !/does not exist|schema cache|42703|billing_cycle|period_/i.test(`${res.error.code || ""} ${res.error.message || ""}`)) return res;
        return admin
          .from("vendor_subscription_payments")
          .select("id,vendor_id,plan_code,status,paid_at,created_at,total_amount_inr")
          .eq("status", "paid");
      }),
    admin.from("profiles").select("id,full_name"),
    admin
      .from("vendor_compliance_profiles")
      .select("vendor_id,authorised_rep_name")
      .then((res) => (res.error ? { data: [], error: null } : res)),
    admin
      .from("vendor_subscription_migration_reviews")
      .select("vendor_id,operations_status,confirmed_period_start,confirmed_period_end,incomplete_reason,review_note,reviewed_at,vendor_notified_at")
      .then((res) => (res.error ? { data: [], error: null } : res)),
  ]);

  if (vendorsRes.error) {
    throw new Error(vendorsRes.error.message);
  }

  const repByVendor = new Map(
    ((complianceRes.data || []) as Array<{ vendor_id?: string | null; authorised_rep_name?: string | null }>)
      .filter((r) => r.vendor_id && r.authorised_rep_name)
      .map((r) => [String(r.vendor_id), String(r.authorised_rep_name)]),
  );

  const vendorsWithOwnerFallback = ((vendorsRes.data || []) as MigrationVendorInput[]).map((v) => ({
    ...v,
    owner_name: v.owner_name || repByVendor.get(v.id) || null,
  }));

  return buildMonthlyMigrationReport({
    vendors: vendorsWithOwnerFallback,
    payments: (paymentsRes.data || []) as MigrationPaymentInput[],
    profiles: (profilesRes.data || []) as Array<{ id: string; full_name?: string | null }>,
    existingReviews: (reviewsRes.data || []) as MigrationReviewInput[],
  });
}

function toCsvCell(val: unknown): string {
  const str = String(val ?? "");
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export async function GET(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!url || !anon || !service || !token) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const denied = await staffGuard(caller, { module: "vendor_onboarding", need: "read" });
  if (denied) return denied;

  try {
    const report = await loadMigrationReportFromDb(admin);
    const format = new URL(request.url).searchParams.get("format");
    if (format === "csv") {
      const header = [
        "Vendor ID",
        "Vendor Name",
        "Business Name",
        "Current Plan",
        "Billing Cycle",
        "Last Successful Payment Date",
        "Existing Period Start",
        "Existing Period End",
        "Proposed Period Start",
        "Proposed Period End",
        "Operations Verification Status",
        "Reason / Notes",
      ];
      const lines = [
        header.map(toCsvCell).join(","),
        ...report.rows.map((r) =>
          [
            r.vendorId,
            r.vendorName,
            r.businessName,
            r.currentPlanName,
            r.billingCycle,
            r.lastSuccessfulPaymentAt || "",
            r.existingPeriodStart || "",
            r.existingPeriodEnd || "",
            r.proposedPeriodStart || "",
            r.proposedPeriodEnd || "",
            r.operationsVerificationStatus,
            r.incompleteReason || r.reviewNote || "",
          ]
            .map(toCsvCell)
            .join(","),
        ),
      ];
      return new NextResponse(lines.join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="sheplates-monthly-subscription-migration-dry-run.csv"',
        },
      });
    }
    return NextResponse.json({ ok: true, ...report });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not generate migration report." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!url || !anon || !service || !token) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const denied = await staffGuard(caller, { module: "vendor_onboarding", need: "write" });
  if (denied) return denied;

  const { data: authData } = await caller.auth.getUser(token);
  if (!authData.user) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const { data: staffProfile } = await admin.from("profiles").select("id,role").eq("id", authData.user.id).maybeSingle();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const action = String(body.action || "");

  if (action === "confirm_dates") {
    const vendorId = String(body.vendorId || "").trim();
    const periodStart = String(body.periodStart || "").trim();
    const periodEnd = String(body.periodEnd || "").trim();
    const note = body.note ? String(body.note).trim() : null;
    if (!vendorId || !periodStart || !periodEnd) {
      return NextResponse.json(
        { error: "Vendor ID, Period Start, and Period End are required." },
        { status: 400 },
      );
    }

    try {
      const result = await confirmVendorSubscriptionMigrationDates(admin, {
        vendorId,
        periodStart,
        periodEnd,
        actorId: authData.user.id,
        actorRole: String(staffProfile?.role || "operations"),
        note,
      });
      return NextResponse.json(result);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Could not confirm dates." },
        { status: 400 },
      );
    }
  }

  if (action === "flag_manual_review") {
    const vendorId = String(body.vendorId || "").trim();
    const reason = String(body.reason || "Incomplete payment record flagged for manual review by Operations.").trim();
    if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

    const nowIso = new Date().toISOString();
    await admin
      .from("vendors")
      .update({ subscription_date_verification_status: "incomplete_payment_record", updated_at: nowIso })
      .eq("id", vendorId)
      .then(() => null, () => null);

    await admin
      .from("vendor_subscription_migration_reviews")
      .upsert(
        {
          vendor_id: vendorId,
          billing_cycle: "monthly",
          operations_status: "incomplete_payment_record",
          incomplete_reason: reason.slice(0, 500),
          reviewed_by: authData.user.id,
          reviewed_at: nowIso,
          updated_at: nowIso,
        },
        { onConflict: "vendor_id" },
      )
      .then(() => null, () => null);

    return NextResponse.json({ ok: true, vendorId, status: "incomplete_payment_record" });
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}

import { NextResponse } from "next/server";
import { staffGuard } from "@/lib/staff-guard";
import { createClient } from "@supabase/supabase-js";
import { getPlanLimits, normalizeBillingCycle, normalizePlanCode, type BillingCycle, type PlanCode } from "@/lib/plans";
import { getConfigurablePlans, getGstRatePercent, type PlanPriceRowInput } from "@/lib/vendor-onboarding-config";
import { isFoodBrandVendor } from "@/lib/city-wide-brands";

type VendorPlanBody = {
  action?: "assign_vendor_plan" | "update_plan_pricing" | "create_plan";
  vendorId?: string;
  planCode?: "taster" | "crave" | "thrive" | "crown";
  billingCycle?: BillingCycle;
  reason?: string;
  code?: string;
  name?: string;
  monthlyPrice?: number | string;
  quarterlyPrice?: number | string;
  halfYearlyPrice?: number | string;
  yearlyPrice?: number | string;
  gstPercent?: number | string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchVendorPlanRows(admin: any): Promise<PlanPriceRowInput[]> {
  const res = await admin
    .from("vendor_plans")
    .select("id,code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,annual_price,gst_percent,active")
    .order("monthly_price", { ascending: true });
  if (!res.error && res.data) return res.data as PlanPriceRowInput[];
  const fb = await admin
    .from("vendor_plans")
    .select("id,code,name,monthly_price,annual_price,gst_percent,active")
    .order("monthly_price", { ascending: true });
  return (fb.data || []) as PlanPriceRowInput[];
}

export async function GET() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const gstPercent = getGstRatePercent();
  if (!url || !serviceRoleKey) {
    return NextResponse.json({ ok: true, plans: getConfigurablePlans(gstPercent), gstPercent });
  }
  const admin = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rows = await fetchVendorPlanRows(admin);
  return NextResponse.json({ ok: true, plans: getConfigurablePlans(gstPercent, rows), gstPercent });
}

const PLAN_DISPLAY_NAMES: Record<string, string> = {
  taster: "Taster",
  crave: "Crave",
  thrive: "Thrive",
  crown: "Crown",
  basic: "Basic",
  growth: "Growth",
  premium: "Premium",
};

const PLAN_PRICES: Record<string, number> = {
  taster: 499,
  crave: 699,
  thrive: 799,
  crown: 999,
  basic: 499,
  growth: 699,
  premium: 999,
};

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const body = (await request.json().catch(() => ({}))) as VendorPlanBody;

  if (body.action === "update_plan_pricing" || body.action === "create_plan") {
    const code = normalizePlanCode(String(body.code || body.planCode || "")) as PlanCode;
    const monthlyPrice = Number(body.monthlyPrice);
    const quarterlyPrice = Number(body.quarterlyPrice);
    const halfYearlyPrice = Number(body.halfYearlyPrice);
    const yearlyPrice = Number(body.yearlyPrice);
    const gstPercent = body.gstPercent !== undefined && body.gstPercent !== "" ? Number(body.gstPercent) : getGstRatePercent();
    const displayName = body.name?.trim();

    for (const [label, val] of [
      ["Monthly Price", monthlyPrice],
      ["Quarterly Price", quarterlyPrice],
      ["Half-Yearly Price", halfYearlyPrice],
      ["Yearly Price", yearlyPrice],
    ] as const) {
      if (!Number.isFinite(val) || val <= 0) {
        return NextResponse.json({ error: `${label} must be a valid positive amount.` }, { status: 400 });
      }
    }
    if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 50) {
      return NextResponse.json({ error: "GST percent must be between 0 and 50." }, { status: 400 });
    }

    if (!url || !anonKey || !serviceRoleKey) {
      const plans = getConfigurablePlans(gstPercent, [{
        code,
        name: displayName || PLAN_DISPLAY_NAMES[code],
        monthly_price: monthlyPrice,
        quarterly_price: quarterlyPrice,
        half_yearly_price: halfYearlyPrice,
        yearly_price: yearlyPrice,
        gst_percent: gstPercent,
      }]);
      return NextResponse.json({ ok: true, updated: true, plans });
    }

    const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) {
      return NextResponse.json({ error: "Sign in as Super Admin to configure plan pricing." }, { status: 401 });
    }
    const caller = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false },
    });
    const { data: authData, error: authError } = await caller.auth.getUser(token);
    if (authError || !authData.user) {
      return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
    }
    const { data: callerProfile } = await caller
      .from("profiles")
      .select("full_name, role")
      .eq("id", authData.user.id)
      .single();
    if (!callerProfile || callerProfile.role !== "admin") {
      return NextResponse.json({ error: "Only Super Admin can configure subscription plan pricing." }, { status: 403 });
    }

    const admin = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: existingPlan } = await admin
      .from("vendor_plans")
      .select("id,code,name,monthly_price,quarterly_price,half_yearly_price,yearly_price,annual_price,gst_percent,entitlements,active")
      .eq("code", code)
      .maybeSingle();

    const updatePayload = {
      ...(displayName ? { name: displayName } : {}),
      monthly_price: Math.round(monthlyPrice * 100) / 100,
      quarterly_price: Math.round(quarterlyPrice * 100) / 100,
      half_yearly_price: Math.round(halfYearlyPrice * 100) / 100,
      yearly_price: Math.round(yearlyPrice * 100) / 100,
      annual_price: Math.round(yearlyPrice * 100) / 100,
      gst_percent: gstPercent,
    };

    if (existingPlan) {
      const { error: upErr } = await admin
        .from("vendor_plans")
        .update(updatePayload)
        .eq("id", existingPlan.id);
      if (upErr) {
        return NextResponse.json({ error: upErr.message || "Could not update plan pricing." }, { status: 500 });
      }
    } else {
      const limits = getPlanLimits(code);
      const { error: insErr } = await admin
        .from("vendor_plans")
        .insert({
          code,
          name: displayName || limits.name,
          ...updatePayload,
          entitlements: {
            maxProducts: limits.maxProducts === Infinity ? null : limits.maxProducts,
            maxFoodDrops: limits.maxFoodDrops,
            maxFoodShortsPerDay: limits.maxFoodShortsPerDay,
            maxDeliveryStaff: limits.maxDeliveryStaff,
            rfqAccess: limits.rfqAccess,
            whatsappLeads: limits.whatsappLeads,
          },
          active: true,
        });
      if (insErr) {
        return NextResponse.json({ error: insErr.message || "Could not save subscription plan." }, { status: 500 });
      }
    }

    await admin.from("audit_logs").insert({
      actor_id: authData.user.id,
      actor_role: callerProfile.role,
      action: "Vendor Subscription Plan Pricing Updated",
      entity_type: "vendor_plan",
      entity_id: existingPlan?.id || null,
      before_data: existingPlan || null,
      after_data: { code, ...updatePayload, actorName: callerProfile.full_name || "Super Admin" },
    }).then(() => null, () => null);

    const rows = await fetchVendorPlanRows(admin);
    return NextResponse.json({
      ok: true,
      updated: true,
      plans: getConfigurablePlans(gstPercent, rows),
    });
  }

  const vendorId = body.vendorId?.trim();
  const planCode = body.planCode?.trim().toLowerCase() as "taster" | "crave" | "thrive" | "crown";
  const reason = body.reason?.trim() || "Vendor plan updated by admin";

  if (!vendorId) {
    return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });
  }
  if (!planCode || !["taster", "crave", "thrive", "crown"].includes(planCode)) {
    return NextResponse.json({ error: "Valid plan code is required (taster, crave, thrive, crown)." }, { status: 400 });
  }

  // Fallback for mock/demo environment without Supabase keys
  if (!url || !anonKey || !serviceRoleKey) {
    const prevPlan = "Crave";
    const newPlan = PLAN_DISPLAY_NAMES[planCode] || planCode;
    const prevPrice = PLAN_PRICES.crave;
    const newPrice = PLAN_PRICES[planCode] || 699;

    return NextResponse.json({
      ok: true,
      updated: true,
      audit: {
        action: "Vendor Plan Updated",
        actor: "Admin · Super Admin",
        actorName: "Admin",
        actorRole: "Super Admin",
        vendorId,
        vendorName: "Demo Vendor",
        previousPlan: prevPlan,
        newPlan,
        previousPrice: `₹${prevPrice}/month`,
        newPrice: `₹${newPrice}/month`,
        at: new Date().toISOString(),
      },
    });
  }

  // 1. Authenticate caller
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) {
    return NextResponse.json({ error: "Sign in as Operations or Super Admin to update vendor plans." }, { status: 401 });
  }

  const caller = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: authData, error: authError } = await caller.auth.getUser(token);
  if (authError || !authData.user) {
    return NextResponse.json({ error: "Unauthorised." }, { status: 401 });
  }

  const { data: callerProfile, error: profileError } = await caller
    .from("profiles")
    .select("full_name, role")
    .eq("id", authData.user.id)
    .single();

  if (profileError || !callerProfile || !["operations", "admin"].includes(callerProfile.role)) {
    return NextResponse.json({ error: "Only Operations or Super Admin can update vendor plans." }, { status: 403 });
  }

  const denied = await staffGuard(caller, { module: "vendor_onboarding", need: "write" });
  if (denied) return denied;

  const actorRoleDisplay = callerProfile.role === "admin" ? "Super Admin" : "Operations";
  const actorName = callerProfile.full_name || authData.user.user_metadata?.full_name || "Staff Member";
  const actorEmail = authData.user.email || "";

  const admin = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 2. Fetch target vendor
  const { data: vendor, error: vendorErr } = await admin
    .from("vendors")
    .select("id, name, category, vendor_type, plan_id, operational_status, verification_status, billing_status, created_at")
    .eq("id", vendorId)
    .maybeSingle();

  if (vendorErr || !vendor) {
    return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
  }
  if ((isFoodBrandVendor(vendor.category) || isFoodBrandVendor((vendor as { vendor_type?: string | null }).vendor_type)) && planCode !== "crown") {
    return NextResponse.json({ error: "Food Brand vendors must remain on the Crown plan." }, { status: 400 });
  }

  const vendorName = vendor.name || "Vendor";

  // 3. Fetch current plan details
  let oldPlanRecord: { id: string; code: string; name: string; monthly_price: number } | null = null;
  if (vendor.plan_id) {
    const { data: pData } = await admin
      .from("vendor_plans")
      .select("id, code, name, monthly_price")
      .eq("id", vendor.plan_id)
      .maybeSingle();
    oldPlanRecord = pData;
  }

  // 4. Fetch target plan details
  const { data: newPlanRecord, error: newPlanErr } = await admin
    .from("vendor_plans")
    .select("id, code, name, monthly_price, active")
    .eq("code", planCode)
    .maybeSingle();

  if (newPlanErr || !newPlanRecord || !newPlanRecord.active) {
    return NextResponse.json({ error: `Target plan ${planCode} is not available.` }, { status: 400 });
  }

  // 5. Prevent duplicate audit entries if plan is already the same (Requirement 7)
  if (oldPlanRecord && oldPlanRecord.id === newPlanRecord.id) {
    return NextResponse.json({
      ok: true,
      updated: false,
      message: "Vendor is already assigned to this plan.",
      plan: newPlanRecord.name,
    });
  }

  const oldPlanCode = oldPlanRecord?.code || "taster";
  const oldPlanName = oldPlanRecord?.name || PLAN_DISPLAY_NAMES[oldPlanCode] || "Taster";
  const oldPrice = Number(oldPlanRecord?.monthly_price ?? PLAN_PRICES[oldPlanCode] ?? 499);
  const oldStatus = vendor.operational_status || "Active";

  const newPlanName = newPlanRecord.name || PLAN_DISPLAY_NAMES[planCode] || "Crown";
  const newPrice = Number(newPlanRecord.monthly_price ?? PLAN_PRICES[planCode] ?? 999);
  const newStatus = vendor.operational_status || "Active";

  // 6. Update vendor plan in database
  const vendorPlanUpdate: Record<string, unknown> = {
    plan_id: newPlanRecord.id,
    updated_at: new Date().toISOString(),
  };
  if (body.billingCycle) {
    vendorPlanUpdate.billing_cycle = normalizeBillingCycle(body.billingCycle);
  }
  const { error: updateErr } = await admin
    .from("vendors")
    .update(vendorPlanUpdate)
    .eq("id", vendorId);

  if (updateErr) {
    return NextResponse.json({ error: updateErr.message || "Failed to update vendor plan." }, { status: 500 });
  }

  // 7. Enforce downgrade limits (products, staff, delivery slots)
  const limits = getPlanLimits(planCode);

  try {
    const { data: activeProducts } = await admin
      .from("vendor_menu_items")
      .select("id, created_at")
      .eq("vendor_id", vendorId)
      .eq("active", true)
      .order("created_at", { ascending: false });

    if (activeProducts && activeProducts.length > limits.maxProducts) {
      const excess = activeProducts.slice(0, activeProducts.length - limits.maxProducts);
      const excessIds = excess.map((p) => p.id);
      await admin.from("vendor_menu_items").update({ active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
    }

    const { data: activeStaff } = await admin
      .from("vendor_delivery_staff")
      .select("id, created_at")
      .eq("vendor_id", vendorId)
      .eq("active", true)
      .order("created_at", { ascending: false });

    if (activeStaff && activeStaff.length > limits.maxDeliveryStaff) {
      const excess = activeStaff.slice(0, activeStaff.length - limits.maxDeliveryStaff);
      const excessIds = excess.map((s) => s.id);
      await admin.from("vendor_delivery_staff").update({ active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
    }

    const { data: activeSlots } = await admin
      .from("vendor_delivery_slots")
      .select("id, created_at")
      .eq("vendor_id", vendorId)
      .eq("is_active", true)
      .order("created_at", { ascending: false });

    if (activeSlots && activeSlots.length > limits.maxDeliverySlots) {
      const excess = activeSlots.slice(0, activeSlots.length - limits.maxDeliverySlots);
      const excessIds = excess.map((s) => s.id);
      await admin.from("vendor_delivery_slots").update({ is_active: false, updated_at: new Date().toISOString() }).in("id", excessIds);
    }
  } catch (limErr) {
    console.warn("Limit enforcement non-critical failure:", limErr);
  }

  // 9. Record Audit Log entry ONLY after successful update (Requirement 5)
  const beforeData = {
    plan: oldPlanCode,
    planName: oldPlanName,
    monthlyPrice: oldPrice,
    formattedPrice: `₹${oldPrice}/month`,
    status: oldStatus,
    vendorName,
    vendorId,
  };

  const afterData = {
    plan: planCode,
    planName: newPlanName,
    monthlyPrice: newPrice,
    formattedPrice: `₹${newPrice}/month`,
    status: newStatus,
    vendorName,
    vendorId,
    actorName,
    actorEmail,
    actorRole: actorRoleDisplay,
    changedAt: new Date().toISOString(),
    reason,
  };

  const { data: auditRecord, error: auditErr } = await admin
    .from("audit_logs")
    .insert({
      actor_id: authData.user.id,
      actor_role: callerProfile.role,
      action: "Vendor Plan Updated",
      entity_type: "vendor",
      entity_id: vendorId,
      before_data: beforeData,
      after_data: afterData,
    })
    .select("id, created_at")
    .single();

  if (auditErr) {
    console.error("Failed to insert audit log:", auditErr);
  }

  return NextResponse.json({
    ok: true,
    updated: true,
    auditId: auditRecord?.id,
    vendorId,
    vendorName,
    previousPlan: oldPlanName,
    newPlan: newPlanName,
    previousPrice: `₹${oldPrice}/month`,
    newPrice: `₹${newPrice}/month`,
    actorName,
    actorRole: actorRoleDisplay,
    changedAt: auditRecord?.created_at || new Date().toISOString(),
  });
}

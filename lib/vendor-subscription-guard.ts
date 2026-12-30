import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG,
  isVendorSubscriptionCustomerBlocked,
  type SubscriptionLifecycleConfig,
} from "./plans.ts";
import { STORE_HOLD_CUSTOMER_ERROR } from "./store-hold.ts";

/**
 * Loads Founder-approved subscription lifecycle settings from `platform_settings` (`subscription_lifecycle`).
 * Falls back safely to the seeded Founder-approved H9 settings when running before migration or in tests.
 */
export async function loadSubscriptionLifecycleConfig(
  admin: SupabaseClient,
): Promise<SubscriptionLifecycleConfig> {
  try {
    const res = await admin
      .from("platform_settings")
      .select("config")
      .eq("setting_key", "subscription_lifecycle")
      .maybeSingle();

    const cfg = (res.data as { config?: Record<string, unknown> } | null)?.config;
    if (!cfg || typeof cfg !== "object") {
      return { ...DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG };
    }

    const graceDaysRaw = Number(cfg.grace_period_days);
    const gracePeriodDays = Number.isFinite(graceDaysRaw) && graceDaysRaw >= 0
      ? Math.trunc(graceDaysRaw)
      : DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG.gracePeriodDays;

    const reminderIntervalsDays = Array.isArray(cfg.reminder_intervals_days)
      ? cfg.reminder_intervals_days
          .map((d) => Math.trunc(Number(d)))
          .filter((d) => Number.isFinite(d) && d > 0)
      : DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG.reminderIntervalsDays;

    return {
      gracePeriodDays,
      gracePeriodShopVisible: cfg.grace_period_shop_visible === true,
      gracePeriodOrderingEnabled: cfg.grace_period_ordering_enabled === true,
      reminderIntervalsDays: reminderIntervalsDays.length
        ? reminderIntervalsDays
        : DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG.reminderIntervalsDays,
    };
  } catch {
    return { ...DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG };
  }
}

/**
 * Server-side customer order & visibility guard for Task H9.
 * Prevents new orders for vendors whose subscription is in Grace Period or Expired.
 */
export async function assertVendorSubscriptionAllowsCustomerOrders(
  admin: SupabaseClient,
  vendorId: string,
  now: Date = new Date(),
): Promise<{
  allowed: boolean;
  reason?: "grace_period" | "expired" | "inactive" | "on_hold" | null;
  status?: number;
  error?: string;
}> {
  if (!vendorId) {
    return { allowed: false, reason: "inactive", status: 400, error: "Vendor ID is required." };
  }

  let vendorRes = await admin
    .from("vendors")
    .select(
      "id,vendor_kind,verification_status,operational_status,onboarding_status,marketplace_visible,billing_status,period_end,subscription_expires_at,subscription_status,grace_period_end,subscription_date_verification_status,admin_suspended,store_on_hold,store_hold_reason",
    )
    .eq("id", vendorId)
    .maybeSingle();

  if (vendorRes.error && /store_on_hold|store_hold_reason|subscription_|grace_period_end|admin_suspended|period_end|billing_status/i.test(vendorRes.error.message || "")) {
    vendorRes = await admin
      .from("vendors")
      .select("id,vendor_kind,verification_status,operational_status,onboarding_status,marketplace_visible,subscription_expires_at")
      .eq("id", vendorId)
      .maybeSingle() as typeof vendorRes;
  }

  const vendor = vendorRes.data as Record<string, unknown> | null;
  if (!vendor) {
    return { allowed: false, reason: "inactive", status: 404, error: "Store not found." };
  }

  if (vendor.store_on_hold === true) {
    return {
      allowed: false,
      reason: "on_hold",
      status: 409,
      error: STORE_HOLD_CUSTOMER_ERROR,
    };
  }

  if (vendor.marketplace_visible === false && !["expired", "grace_period"].includes(String(vendor.subscription_status))) {
    return { allowed: false, reason: "inactive", status: 409, error: "This store is on hold and cannot accept orders." };
  }

  if (vendor.admin_suspended === true || vendor.operational_status !== "active" || vendor.verification_status !== "verified") {
    return {
      allowed: false,
      reason: "inactive",
      status: 409,
      error: "This store is currently unavailable and cannot accept new orders.",
    };
  }

  const cfg = await loadSubscriptionLifecycleConfig(admin);
  const block = isVendorSubscriptionCustomerBlocked({
    vendorKind: vendor.vendor_kind as string | null,
    periodEnd: (vendor.period_end as string | null) || (vendor.subscription_expires_at as string | null),
    gracePeriodEnd: vendor.grace_period_end as string | null,
    gracePeriodDays: cfg.gracePeriodDays,
    gracePeriodShopVisible: cfg.gracePeriodOrderingEnabled && cfg.gracePeriodShopVisible,
    subscriptionStatus: vendor.subscription_status as string | null,
    operationalStatus: vendor.operational_status as string | null,
    verificationStatus: vendor.verification_status as string | null,
    onboardingStatus: vendor.onboarding_status as string | null,
    billingStatus: vendor.billing_status as string | null,
    subscriptionDateVerificationStatus: vendor.subscription_date_verification_status as string | null,
    now,
  });

  if (block.blocked || vendor.marketplace_visible === false) {
    return {
      allowed: false,
      reason: block.reason || "expired",
      status: 409,
      error: "This store's subscription has expired and is temporarily unavailable for new orders.",
    };
  }

  return { allowed: true };
}

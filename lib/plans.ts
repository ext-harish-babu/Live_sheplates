// Subscription plans configuration and enforcement rules for SHE Plates
// Defines entitlements, limits, and helper validations for Taster, Crave, Thrive, Crown.

export type PlanCode = "taster" | "crave" | "thrive" | "crown";
export type PlanName = "Taster" | "Crave" | "Thrive" | "Crown";
export type BillingCycle = "monthly" | "quarterly" | "half_yearly" | "yearly";

export type BillingCycleMeta = {
  code: BillingCycle;
  label: string;
  shortLabel: string;
  durationLabel: string;
  months: 1 | 3 | 6 | 12;
};

export const BILLING_CYCLES: readonly BillingCycleMeta[] = [
  { code: "monthly", label: "Monthly", shortLabel: "Monthly", durationLabel: "1 month", months: 1 },
  { code: "quarterly", label: "Quarterly", shortLabel: "Quarterly", durationLabel: "3 months", months: 3 },
  { code: "half_yearly", label: "Half-Yearly", shortLabel: "Half-Yearly", durationLabel: "6 months", months: 6 },
  { code: "yearly", label: "Yearly", shortLabel: "Yearly", durationLabel: "12 months", months: 12 },
] as const;

export function normalizeBillingCycle(value?: string | null): BillingCycle {
  const raw = String(value || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (raw === "quarterly" || raw === "quarter" || raw === "3_months" || raw === "3m") return "quarterly";
  if (raw === "half_yearly" || raw === "halfyearly" || raw === "semi_annual" || raw === "6_months" || raw === "6m") return "half_yearly";
  if (raw === "yearly" || raw === "annual" || raw === "annually" || raw === "12_months" || raw === "12m" || raw === "1_year") return "yearly";
  return "monthly";
}

export function getBillingCycleMeta(cycle?: string | null): BillingCycleMeta {
  const norm = normalizeBillingCycle(cycle);
  return BILLING_CYCLES.find((c) => c.code === norm) || BILLING_CYCLES[0];
}

export interface PlanLimits {
  code: PlanCode;
  name: PlanName;
  monthlyPrice: number; // in INR exclusive of GST
  maxProducts: number;
  maxFoodDrops: number; // 2 for Crave, 5 for Thrive, 15 for Crown
  maxFoodShortsPerDay: number; // resets midnight IST
  maxDeliveryStaff: number; // 5 for Crave, 10 for Thrive, 20 for Crown
  maxDeliverySlots: number; // Infinity on Crave, Thrive, Crown (unlimited)
  maxAiPicturesPerDay?: number; // unlimited across all plans
  maxRadiusKm: number; // 30 km for all
  rfqAccess: boolean; // Crown only
  whatsappLeads: boolean; // Taster only
  ordering: boolean; // true for Crave, Thrive, Crown
  scheduledOrders: boolean; // true for Crave, Thrive, Crown
  foodStories: boolean; // true for Crave, Thrive, Crown
  priorityAlerts: boolean; // Crown only
  defaultCommissionPercent: number; // 10%
}

export const PLAN_LIMITS: Record<PlanCode, PlanLimits> = {
  taster: {
    code: "taster",
    name: "Taster",
    monthlyPrice: 499,
    maxProducts: 25,
    maxFoodDrops: 0,
    maxFoodShortsPerDay: 1,
    maxDeliveryStaff: 0,
    maxDeliverySlots: 0,
    maxRadiusKm: 30,
    rfqAccess: false,
    whatsappLeads: true,
    ordering: false,
    scheduledOrders: false,
    foodStories: false,
    priorityAlerts: false,
    defaultCommissionPercent: 0,
  },
  crave: {
    code: "crave",
    name: "Crave",
    monthlyPrice: 699,
    maxProducts: 100,
    maxFoodDrops: 2,
    maxFoodShortsPerDay: 3,
    maxDeliveryStaff: 5,
    maxDeliverySlots: Infinity,
    maxRadiusKm: 30,
    rfqAccess: false,
    whatsappLeads: false,
    ordering: true,
    scheduledOrders: true,
    foodStories: true,
    priorityAlerts: false,
    defaultCommissionPercent: 10,
  },
  thrive: {
    code: "thrive",
    name: "Thrive",
    monthlyPrice: 799,
    maxProducts: 300,
    maxFoodDrops: 5,
    maxFoodShortsPerDay: 5,
    maxDeliveryStaff: 10,
    maxDeliverySlots: Infinity,
    maxRadiusKm: 30,
    rfqAccess: false,
    whatsappLeads: false,
    ordering: true,
    scheduledOrders: true,
    foodStories: true,
    priorityAlerts: false,
    defaultCommissionPercent: 10,
  },
  crown: {
    code: "crown",
    name: "Crown",
    monthlyPrice: 999,
    maxProducts: Infinity,
    maxFoodDrops: 15,
    maxFoodShortsPerDay: 10,
    maxDeliveryStaff: 20,
    maxDeliverySlots: Infinity,
    maxRadiusKm: 30,
    rfqAccess: true,
    whatsappLeads: false,
    ordering: true,
    scheduledOrders: true,
    foodStories: true,
    priorityAlerts: true,
    defaultCommissionPercent: 10,
  },
};

/** Normalizes any plan representation (name or code) into a standard PlanCode */
export function normalizePlanCode(plan?: string | null): PlanCode {
  if (!plan) return "crave";
  const lower = plan.toLowerCase().trim();
  if (lower === "crown" || lower === "premium") return "crown";
  if (lower === "thrive" || lower === "growth") return "thrive";
  if (lower === "taster") return "taster";
  return "crave";
}

/** Helper to extract plan code from Supabase relations which may be object or array */
export function extractPlanCode(raw: unknown): string | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    const first = raw[0];
    if (typeof first === "object" && first !== null && "code" in first) {
      return String((first as { code?: unknown }).code || "");
    }
    return undefined;
  }
  if (typeof raw === "object" && raw !== null && "code" in raw) {
    return String((raw as { code?: unknown }).code || "");
  }
  return undefined;
}

/** Get limits and entitlements for a given plan */
export function getPlanLimits(plan?: string | null): PlanLimits {
  const code = normalizePlanCode(plan);
  return PLAN_LIMITS[code];
}

/**
 * Returns a Date representing 00:00:00 (midnight) in India Standard Time (Asia/Kolkata)
 * for the current date or provided date.
 */
export function getIstMidnightDate(date: Date = new Date()): Date {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dateStr = formatter.format(date); // YYYY-MM-DD
  return new Date(`${dateStr}T00:00:00+05:30`);
}

/**
 * Returns the current date in YYYY-MM-DD format in India Standard Time (Asia/Kolkata)
 */
export function getIstDateKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Checks whether a timestamp occurred on the same IST day */
export function isSameIstDay(timestamp: string | number | Date, refDate: Date = new Date()): boolean {
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return false;
  return getIstDateKey(d) === getIstDateKey(refDate);
}

/** Helper to get display name of a plan */
export function getPlanDisplayName(plan?: string | null): PlanName {
  return getPlanLimits(plan).name;
}

/** Check if product count is within the plan limit */
export function canAddProduct(plan: string, currentCount: number): { allowed: boolean; limit: number; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (limits.maxProducts !== Infinity && currentCount >= limits.maxProducts) {
    const nextPlan = limits.code === "crave" ? "Thrive" : "Crown";
    const msg = `${limits.name} allows ${limits.maxProducts} products. You have ${currentCount}. Upgrade to ${nextPlan} to add more.`;
    return {
      allowed: false,
      limit: limits.maxProducts,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true, limit: limits.maxProducts };
}

/** Check if delivery staff count is within the plan limit */
export function canAddDeliveryStaff(plan: string, currentCount: number): { allowed: boolean; limit: number; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (limits.maxDeliveryStaff !== Infinity && currentCount >= limits.maxDeliveryStaff) {
    const nextPlan = limits.code === "crave" ? "Thrive" : limits.code === "thrive" ? "Crown" : undefined;
    const msg = nextPlan
      ? `${limits.name} allows ${limits.maxDeliveryStaff} delivery staff members. You have ${currentCount}. Upgrade to ${nextPlan} to add more.`
      : `${limits.name} allows ${limits.maxDeliveryStaff} delivery staff members. You have ${currentCount}.`;
    return {
      allowed: false,
      limit: limits.maxDeliveryStaff,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true, limit: limits.maxDeliveryStaff };
}

/** Check if delivery slot count is within the plan limit */
export function canAddDeliverySlot(plan: string, currentCount: number): { allowed: boolean; limit: number; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (limits.maxDeliverySlots !== Infinity && currentCount >= limits.maxDeliverySlots) {
    const nextPlan = limits.code === "crave" ? "Thrive" : "Crown";
    const msg = `${limits.name} allows ${limits.maxDeliverySlots} delivery slots. You have ${currentCount}. Upgrade to ${nextPlan} to add more.`;
    return {
      allowed: false,
      limit: limits.maxDeliverySlots,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true, limit: Infinity };
}

/**
 * Returns the 1st of next month in IST formatted as YYYY-MM-01
 */
export function getNextMonthFirstIst(refDate: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(refDate);

  const yearPart = parts.find((p) => p.type === "year")?.value || "2026";
  const monthPart = parts.find((p) => p.type === "month")?.value || "11";

  let year = parseInt(yearPart, 10);
  let month = parseInt(monthPart, 10);

  if (month === 12) {
    year += 1;
    month = 1;
  } else {
    month += 1;
  }

  const mm = String(month).padStart(2, "0");
  return `${year}-${mm}-01`;
}

/**
 * Formats an IST effective date (e.g. "2026-12-01") into human readable "1 December"
 */
export function formatIstEffectiveDate(dateStr: string): string {
  try {
    const [year, month, day] = dateStr.split("-").map(Number);
    if (!year || !month || !day) return dateStr;
    const d = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const monthName = d.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    return `${day} ${monthName}`;
  } catch {
    return dateStr;
  }
}

/**
 * Checks if the effective date for a scheduled downgrade has arrived or passed in IST
 */
export function isScheduledDowngradeDue(effectiveDateStr: string, refDate: Date = new Date()): boolean {
  const todayIst = getIstDateKey(refDate);
  return todayIst >= effectiveDateStr;
}

/** Check if Food Drops are available for this plan and within daily creation limits (resets midnight IST) */
export function canCreateFoodDrop(plan: string, countTodayIst: number = 0): { allowed: boolean; limit: number; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (limits.maxFoodDrops <= 0) {
    const msg = `Food Drops are not included in the ${limits.name} plan. Upgrade to Crave to publish daily Food Drops.`;
    return {
      allowed: false,
      limit: 0,
      message: msg,
      reason: msg,
    };
  }
  if (countTodayIst >= limits.maxFoodDrops) {
    const nextPlan = limits.code === "crave" ? "Thrive" : limits.code === "thrive" ? "Crown" : undefined;
    const msg = nextPlan
      ? `Daily limit reached: ${limits.name} allows ${limits.maxFoodDrops} Food Drops per day (resets midnight IST). Upgrade to ${nextPlan} for more.`
      : `Daily limit reached: Crown allows ${limits.maxFoodDrops} Food Drops per day (resets midnight IST).`;
    return {
      allowed: false,
      limit: limits.maxFoodDrops,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true, limit: limits.maxFoodDrops };
}

/**
 * Automatically applies a scheduled plan downgrade when effective date is reached.
 * Deactivates products, staff, and slots exceeding the new plan limit (newest first, setting active: false, never deleting).
 */
export function applyScheduledPlanDowngrade<
  TProduct extends { id: string; vendorId: string; active: boolean; createdAt?: string } = { id: string; vendorId: string; active: boolean; createdAt?: string },
  TStaff extends { id: string; vendorId?: string; active?: boolean; createdAt?: string } = { id: string; vendorId?: string; active?: boolean; createdAt?: string },
  TSlot extends { id: string; vendorId?: string; active?: boolean; isActive?: boolean; createdAt?: string } = { id: string; vendorId?: string; active?: boolean; isActive?: boolean; createdAt?: string },
>(
  vendor: { id: string; businessName: string; plan: string; scheduledPlanChange?: { nextPlan: string; effectiveDate: string; requestedAt: string } },
  products: TProduct[],
  staffOrRefDate?: TStaff[] | Date,
  slots?: TSlot[],
  refDateParam?: Date
): {
  applied: boolean;
  newPlan?: string;
  deactivatedProductIds: string[];
  deactivatedStaffIds: string[];
  deactivatedSlotIds: string[];
  auditDetail?: string;
} {
  const refDate = staffOrRefDate instanceof Date ? staffOrRefDate : (refDateParam || new Date());
  const staff = Array.isArray(staffOrRefDate) ? staffOrRefDate : [];
  const safeSlots = Array.isArray(slots) ? slots : [];

  if (!vendor.scheduledPlanChange) {
    return { applied: false, deactivatedProductIds: [], deactivatedStaffIds: [], deactivatedSlotIds: [] };
  }
  if (!isScheduledDowngradeDue(vendor.scheduledPlanChange.effectiveDate, refDate)) {
    return { applied: false, deactivatedProductIds: [], deactivatedStaffIds: [], deactivatedSlotIds: [] };
  }

  const nextPlan = vendor.scheduledPlanChange.nextPlan;
  const newLimits = getPlanLimits(nextPlan);
  const vendorProducts = products.filter((p) => p.vendorId === vendor.id && p.active);

  // If excess products exist, sort by createdAt descending (newest first) and deactivate
  const deactivatedProductIds: string[] = [];
  if (newLimits.maxProducts !== Infinity && vendorProducts.length > newLimits.maxProducts) {
    const sorted = [...vendorProducts].sort((a, b) => {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bTime - aTime;
    });
    const excess = sorted.slice(0, vendorProducts.length - newLimits.maxProducts);
    for (const item of excess) {
      deactivatedProductIds.push(item.id);
    }
  }

  // Deactivate excess staff (newest first)
  const deactivatedStaffIds: string[] = [];
  const vendorStaff = staff.filter((s) => s.vendorId === vendor.id && s.active !== false);
  if (newLimits.maxDeliveryStaff !== Infinity && vendorStaff.length > newLimits.maxDeliveryStaff) {
    const sortedStaff = [...vendorStaff].sort((a, b) => {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bTime - aTime;
    });
    const excessStaff = sortedStaff.slice(0, vendorStaff.length - newLimits.maxDeliveryStaff);
    for (const item of excessStaff) {
      deactivatedStaffIds.push(item.id);
    }
  }

  // Deactivate excess slots (newest first)
  const deactivatedSlotIds: string[] = [];
  const vendorSlots = safeSlots.filter((s) => s.vendorId === vendor.id && (s.isActive ?? s.active ?? true));
  if (newLimits.maxDeliverySlots !== Infinity && vendorSlots.length > newLimits.maxDeliverySlots) {
    const sortedSlots = [...vendorSlots].sort((a, b) => {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bTime - aTime;
    });
    const excessSlots = sortedSlots.slice(0, vendorSlots.length - newLimits.maxDeliverySlots);
    for (const item of excessSlots) {
      deactivatedSlotIds.push(item.id);
    }
  }

  const parts = [`${deactivatedProductIds.length} excess product(s)`];
  if (deactivatedStaffIds.length) parts.push(`${deactivatedStaffIds.length} excess staff`);
  if (deactivatedSlotIds.length) parts.push(`${deactivatedSlotIds.length} excess slot(s)`);

  const auditDetail = `Scheduled downgrade applied: ${vendor.businessName} moved from ${vendor.plan} to ${nextPlan}. ${parts.join(", ")} deactivated (newest first).`;

  return {
    applied: true,
    newPlan: nextPlan,
    deactivatedProductIds,
    deactivatedStaffIds,
    deactivatedSlotIds,
    auditDetail,
  };
}

/** Check if RFQ (Quotations) access is allowed */
export function canAccessRfq(plan: string): { allowed: boolean; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (!limits.rfqAccess) {
    const msg = `Quotation requests (RFQ) and AI quotation assistance are exclusive to the Crown plan. Upgrade to Crown to receive customer quotation requests.`;
    return {
      allowed: false,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true };
}

/** Check if WhatsApp lead tracking / contact button is accessible for this plan (Taster only) */
export function canAccessWhatsAppLeads(plan?: string | null): { allowed: boolean; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (!limits.whatsappLeads) {
    const msg = `WhatsApp contact buttons and lead tracking are exclusive to the Taster plan. Selling plans (Crave, Thrive, Crown) use the integrated cart and checkout.`;
    return {
      allowed: false,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true };
}

/** Check if Food Short upload count today is within daily limit (resets midnight IST) */
export function canUploadFoodShort(plan: string, countTodayIst: number): { allowed: boolean; limit: number; message?: string; reason?: string } {
  const limits = getPlanLimits(plan);
  if (countTodayIst >= limits.maxFoodShortsPerDay) {
    const nextPlan = limits.code === "crave" ? "Thrive" : "Crown";
    const msg = limits.code === "crown"
      ? `Daily limit reached: Crown allows ${limits.maxFoodShortsPerDay} Food Shorts per day (resets midnight IST).`
      : `Daily limit reached: ${limits.name} allows ${limits.maxFoodShortsPerDay} Food Shorts per day (resets midnight IST). Upgrade to ${nextPlan} for more.`;
    return {
      allowed: false,
      limit: limits.maxFoodShortsPerDay,
      message: msg,
      reason: msg,
    };
  }
  return { allowed: true, limit: limits.maxFoodShortsPerDay };
}

/**
 * AI product picture generation is unlimited across all subscription plans.
 * A separate package will cover AI pictures later; no plan-based cap is enforced.
 */
export function canGenerateAiPicture(plan?: string, countTodayIst: number = 0): { allowed: boolean; limit: number; message?: string; reason?: string } {
  return { allowed: true, limit: Infinity };
}

export const PAID_VENDOR_PLANS: readonly PlanCode[] = ["taster", "crave", "thrive", "crown"] as const;

export function isPaidVendorPlan(plan?: string | null): boolean {
  if (!plan) return false;
  return (PAID_VENDOR_PLANS as readonly string[]).includes(normalizePlanCode(plan));
}

export function getIstDateKeyFromValue(value: Date | string = new Date()): string {
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  return getIstDateKey(dt);
}

/** Adds `months` calendar months (default 1) to a Date, clamping day-of-month safely (e.g. Jan 31 -> Feb 28/29). */
export function addBillingCycleMonth(from: Date | string = new Date(), months = 1): Date {
  const start = from instanceof Date ? new Date(from.getTime()) : new Date(from);
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();
  const day = start.getUTCDate();
  const hours = start.getUTCHours();
  const minutes = start.getUTCMinutes();
  const seconds = start.getUTCSeconds();
  const totalMonths = month + Math.max(1, Math.trunc(months));
  const targetYear = year + Math.floor(totalMonths / 12);
  const targetMonthIndex = totalMonths % 12;
  const maxDayInTarget = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonthIndex, Math.min(day, maxDayInTarget), hours, minutes, seconds));
}

/** Monthly access uses fixed days. Longer cycles use calendar months. */
export function addBillingCycleDuration(from: Date | string = new Date(), billingCycle?: string | null, firstMonthly = false): Date {
  const meta = getBillingCycleMeta(billingCycle);
  if (meta.code === "monthly") return new Date(new Date(from).getTime() + (firstMonthly ? 35 : 30) * 86_400_000);
  return addBillingCycleMonth(from, meta.months);
}

/**
 * Calculates Period Start and Period End for new purchases, early renewals, and expired renewals:
 * - New / upgrade: periodStart = paidAt, periodEnd = paidAt + billing cycle months.
 * - Early renewal (existingPeriodEnd > paidAt): preserves periodStart and extends from existingPeriodEnd.
 * - Expired renewal (existingPeriodEnd <= paidAt or absent): restarts from paidAt + billing cycle months.
 */
export function computeSubscriptionPeriod(input: {
  billingCycle?: string | null;
  paidAt: Date | string;
  firstMonthly?: boolean;
  isRenewal?: boolean;
  existingPeriodStart?: string | null;
  existingPeriodEnd?: string | null;
}): {
  billingCycle: BillingCycle;
  periodStart: string;
  periodEnd: string;
} {
  const billingCycle = normalizeBillingCycle(input.billingCycle);
  const paidDate = input.paidAt instanceof Date ? new Date(input.paidAt.getTime()) : new Date(input.paidAt);
  const paidIso = Number.isNaN(paidDate.getTime()) ? new Date().toISOString() : paidDate.toISOString();

  if (input.isRenewal && input.existingPeriodEnd) {
    const existingEnd = new Date(input.existingPeriodEnd);
    if (!Number.isNaN(existingEnd.getTime()) && existingEnd.getTime() > paidDate.getTime()) {
      const nextEnd = addBillingCycleDuration(existingEnd, billingCycle).toISOString();
      const startIso = input.existingPeriodStart && !Number.isNaN(new Date(input.existingPeriodStart).getTime())
        ? new Date(input.existingPeriodStart).toISOString()
        : paidIso;
      return { billingCycle, periodStart: startIso, periodEnd: nextEnd };
    }
  }

  return {
    billingCycle,
    periodStart: paidIso,
    periodEnd: addBillingCycleDuration(paidDate, billingCycle, !input.isRenewal && input.firstMonthly).toISOString(),
  };
}

export const SUBSCRIPTION_REMINDER_INTERVALS = [7, 3, 1] as const;

/** Founder-approved H9 grace period rules: 3 calendar days after period_end; shop hidden & ordering blocked immediately. */
export const SUBSCRIPTION_GRACE_PERIOD_DAYS = 3;

export type SubscriptionLifecycleConfig = {
  gracePeriodDays: number;
  gracePeriodShopVisible: boolean;
  gracePeriodOrderingEnabled: boolean;
  reminderIntervalsDays: number[];
};

export const DEFAULT_SUBSCRIPTION_LIFECYCLE_CONFIG: SubscriptionLifecycleConfig = {
  gracePeriodDays: SUBSCRIPTION_GRACE_PERIOD_DAYS,
  gracePeriodShopVisible: false,
  gracePeriodOrderingEnabled: false,
  reminderIntervalsDays: [...SUBSCRIPTION_REMINDER_INTERVALS],
};

export type VendorSubscriptionStatusLabel =
  | "Active"
  | "Expiring Soon"
  | "Grace Period"
  | "Expired"
  | "Pending Payment"
  | "Awaiting Activation";

/** Computes grace_period_end by adding whole calendar days to period_end. */
export function computeGracePeriodEndIso(
  periodEndIso?: string | null,
  gracePeriodDays: number = SUBSCRIPTION_GRACE_PERIOD_DAYS,
): string | null {
  if (!periodEndIso) return null;
  const base = new Date(periodEndIso);
  if (Number.isNaN(base.getTime())) return null;
  const days = Math.max(0, Math.trunc(Number(gracePeriodDays) || 0));
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString();
}

/** Remaining whole IST calendar days in the grace period (0 on final grace day, negative once expired). */
export function computeRemainingGraceDays(input: {
  periodEnd?: string | null;
  gracePeriodEnd?: string | null;
  gracePeriodDays?: number;
  now?: Date;
}): number | null {
  const effectiveGraceEnd =
    input.gracePeriodEnd ||
    computeGracePeriodEndIso(input.periodEnd, input.gracePeriodDays ?? SUBSCRIPTION_GRACE_PERIOD_DAYS);
  if (!effectiveGraceEnd) return null;
  return computeRemainingSubscriptionDays(effectiveGraceEnd, input.now);
}

export function deriveVendorSubscriptionStatus(input: {
  periodEnd?: string | null;
  gracePeriodEnd?: string | null;
  gracePeriodDays?: number;
  subscriptionStatus?: string | null;
  operationalStatus?: string | null;
  verificationStatus?: string | null;
  onboardingStatus?: string | null;
  billingStatus?: string | null;
  subscriptionDateVerificationStatus?: string | null;
  now?: Date;
}): VendorSubscriptionStatusLabel {
  const dateVer = String(input.subscriptionDateVerificationStatus || "").toLowerCase();
  const rem = computeRemainingSubscriptionDays(input.periodEnd, input.now);
  const op = String(input.operationalStatus || "").toLowerCase();
  const ver = String(input.verificationStatus || "").toLowerCase();
  const ob = String(input.onboardingStatus || "").toLowerCase();
  const bill = String(input.billingStatus || "").toLowerCase();
  const storedSub = String(input.subscriptionStatus || "").toLowerCase();
  const graceDays = Math.max(0, Math.trunc(input.gracePeriodDays ?? SUBSCRIPTION_GRACE_PERIOD_DAYS));

  if (ob === "payment_confirmed_awaiting_activation") return "Awaiting Activation";
  if (op === "active" || ob === "live" || ob === "active") {
    // Vendors awaiting Operations date confirmation must NEVER be marked Expired or hidden automatically.
    if (dateVer === "pending_review" || dateVer === "incomplete_payment_record") return "Active";
    if (rem !== null && rem < 0) {
      const graceRem = computeRemainingGraceDays({
        periodEnd: input.periodEnd,
        gracePeriodEnd: input.gracePeriodEnd,
        gracePeriodDays: graceDays,
        now: input.now,
      });
      if (graceDays > 0 && graceRem !== null && graceRem >= 0) return "Grace Period";
      return "Expired";
    }
    if (rem === null && storedSub === "grace_period") return "Grace Period";
    if (rem === null && storedSub === "expired") return "Expired";
    if (rem !== null && rem <= 3) return "Expiring Soon";
    return "Active";
  }
  if (bill === "paid" || ob === "paid") return "Awaiting Activation";
  if (ver === "verified" || ob === "payment_link_sent" || ob === "verified_awaiting_payment") return "Pending Payment";
  return "Pending Payment";
}

/**
 * Single source of truth for whether a vendor's store/products are blocked from customers
 * under Founder-approved Grace Period & Expiry rules (hidden & ordering blocked during Grace Period and Expired).
 */
export function isVendorSubscriptionCustomerBlocked(input: {
  vendorKind?: string | null;
  periodEnd?: string | null;
  gracePeriodEnd?: string | null;
  gracePeriodDays?: number;
  gracePeriodShopVisible?: boolean;
  subscriptionStatus?: string | null;
  operationalStatus?: string | null;
  verificationStatus?: string | null;
  onboardingStatus?: string | null;
  billingStatus?: string | null;
  subscriptionDateVerificationStatus?: string | null;
  now?: Date;
}): { blocked: boolean; reason: "grace_period" | "expired" | null } {
  if (input.vendorKind === "p0_connect") return { blocked: false, reason: null };
  const dateVer = String(input.subscriptionDateVerificationStatus || "").toLowerCase();
  if (dateVer === "pending_review" || dateVer === "incomplete_payment_record") {
    return { blocked: false, reason: null };
  }
  const status = deriveVendorSubscriptionStatus(input);
  if (status === "Expired") return { blocked: true, reason: "expired" };
  if (status === "Grace Period" && input.gracePeriodShopVisible !== true) {
    return { blocked: true, reason: "grace_period" };
  }
  return { blocked: false, reason: null };
}

/** Signed difference in whole IST calendar days (`expiryIstDay - nowIstDay`). */
export function computeRemainingSubscriptionDays(expiresAtIso?: string | null, now: Date = new Date()): number | null {
  if (!expiresAtIso) return null;
  const expiryKey = getIstDateKeyFromValue(expiresAtIso);
  const todayKey = getIstDateKey(now);
  if (!expiryKey || !todayKey) return null;
  const expiryUtc = Date.parse(`${expiryKey}T00:00:00Z`);
  const todayUtc = Date.parse(`${todayKey}T00:00:00Z`);
  return Math.round((expiryUtc - todayUtc) / 86_400_000);
}

export function formatSubscriptionDateDisplay(iso?: string | null): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(dt);
}


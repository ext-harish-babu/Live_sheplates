/**
 * Sheplates billing rules in one place: delivery fee, GST, commission and the weekly settlement date.
 * Pure functions (no network, no React) so the cart, the checkout server, the payment server and the tests all agree.
 *
 * Source of the rules: the client's feedback on Proposal v0.1 and the Vendor Partnership Agreement.
 *  - Delivery fee: never below Rs 20; grows with distance; paid in full to the vendor (no commission on it).
 *  - Commission: depends on the vendor's category, can be set per vendor by Operations; Taster (listing only) pays none.
 *  - GST: charged per item. Whether Sheplates or the vendor is liable, and which document the customer gets, depends on the vendor.
 *  - There is no platform fee on the customer's bill.
 *  - Settlement: every Wednesday, for orders of the preceding Monday to Sunday.
 * The default GST rates and commission slabs below are the starting values from the feedback document. Operations can override them
 * per vendor, and the accountant must confirm the GST defaults before launch.
 */

import {
  isCityWideBrandsVendor,
  validateChennaiDeliveryAddress,
} from "./city-wide-brands.ts";
import {
  PLAN_LIMITS,
  addBillingCycleDuration,
  computeRemainingSubscriptionDays,
  getBillingCycleMeta,
  normalizeBillingCycle,
  normalizePlanCode,
  type BillingCycle,
  type PlanCode,
  type PlanName,
} from "./plans.ts";

// ---------------------------------------------------------------------------------------------------------------- delivery
export type DeliverySlab = { upToKm: number; fee: number };

/** Guidance slabs: fee for a distance up to and including `upToKm`. */
export const DELIVERY_SLABS: DeliverySlab[] = [
  { upToKm: 2, fee: 20 },
  { upToKm: 3.5, fee: 25 },
  { upToKm: 5, fee: 30 },
  { upToKm: 6.5, fee: 40 },
  { upToKm: 8, fee: 50 },
];
export const MIN_DELIVERY_FEE = 20;
/** Beyond the last slab: this much more for every further started step of this length. */
export const EXTRA_STEP_KM = 1.5;
export const EXTRA_STEP_FEE = 10;
const EPS = 1e-9;

/** Fee for a distance in km (straight line between the vendor's pin and the delivery pin). */
export function deliveryFeeForDistance(km: number): number {
  const d = Math.max(0, Number(km) || 0);
  for (const slab of DELIVERY_SLABS) if (d <= slab.upToKm + EPS) return slab.fee;
  const last = DELIVERY_SLABS[DELIVERY_SLABS.length - 1];
  return last.fee + Math.ceil((d - last.upToKm - EPS) / EXTRA_STEP_KM) * EXTRA_STEP_FEE;
}

/** Great-circle distance in km (the same formula the marketplace uses), not rounded, so slab edges are exact. */
export function haversineDistanceKm(lat1?: number | null, lon1?: number | null, lat2?: number | null, lon2?: number | null): number | null {
  const values = [lat1, lon1, lat2, lon2];
  if (values.some((v) => v === null || v === undefined || (v as unknown) === "" || !Number.isFinite(Number(v)))) return null;
  const [a1, o1, a2, o2] = values.map(Number);
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(a2 - a1); const dLon = rad(o2 - o1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export type FulfilmentKind = "vendor_delivery" | "self_pickup" | "third_party_vendor" | "third_party_customer";

/** Maps the labels used in the app and in the database to the four fulfilment options. */
export function fulfilmentKind(mode: string): FulfilmentKind {
  const m = String(mode || "vendor_delivery").toLowerCase().replace(/[\s-]+/g, "_");
  if (m.includes("third") && m.includes("vendor")) return "third_party_vendor";
  if (m.includes("third")) return "third_party_customer";
  if (m.includes("pickup")) return "self_pickup";
  return "vendor_delivery";
}

export type DeliveryFeeResult = {
  fee: number;
  distanceKm: number | null;
  distanceKnown: boolean;
  isWithinRadius: boolean;
  isPickup: boolean;
  isThirdParty: boolean;
  serviceRadiusKm: number | null;
  message?: string;
};

export function calculateDeliveryFee(input: {
  mode: string;
  customerCoords?: { latitude?: number | null; longitude?: number | null };
  customerAddress?: string | null;
  vendorCoords?: { latitude?: number | null; longitude?: number | null };
  serviceRadiusKm?: number | null;
  /** A flat fee set by Operations for this vendor. It replaces the distance slabs but never goes below the minimum. */
  vendorCustomFee?: number | null;
  vendorCategory?: string | null;
  fixedDeliveryCharge?: number | null;
}): DeliveryFeeResult {
  const kind = fulfilmentKind(input.mode);
  const radius = input.serviceRadiusKm && input.serviceRadiusKm > 0 ? Number(input.serviceRadiusKm) : null;
  if (kind !== "vendor_delivery") {
    return { fee: 0, distanceKm: null, distanceKnown: false, isWithinRadius: true, isPickup: kind === "self_pickup", isThirdParty: kind !== "self_pickup", serviceRadiusKm: radius };
  }
  const distance = haversineDistanceKm(input.customerCoords?.latitude, input.customerCoords?.longitude, input.vendorCoords?.latitude, input.vendorCoords?.longitude);
  const shown = distance !== null ? Math.round(distance * 100) / 100 : null;
  if (isCityWideBrandsVendor(input.vendorCategory)) {
    const hasCustomerCoords = input.customerCoords?.latitude != null && input.customerCoords?.longitude != null;
    const hasCustomerAddress = input.customerAddress !== undefined;
    const addrCheck = hasCustomerCoords || hasCustomerAddress
      ? validateChennaiDeliveryAddress({
          latitude: input.customerCoords?.latitude,
          longitude: input.customerCoords?.longitude,
          deliveryAddress: input.customerAddress,
        })
      : { ok: true as const };
    if (!addrCheck.ok) {
      return {
        fee: 0,
        distanceKm: shown,
        distanceKnown: distance !== null,
        isWithinRadius: false,
        isPickup: false,
        isThirdParty: false,
        serviceRadiusKm: null,
        message: addrCheck.error,
      };
    }
    const fixedFee = input.fixedDeliveryCharge != null && Number.isFinite(Number(input.fixedDeliveryCharge)) && Number(input.fixedDeliveryCharge) > 0
      ? Math.round(Number(input.fixedDeliveryCharge) * 100) / 100
      : input.vendorCustomFee != null && Number(input.vendorCustomFee) > 0
        ? Math.round(Number(input.vendorCustomFee) * 100) / 100
        : MIN_DELIVERY_FEE;
    return {
      fee: fixedFee,
      distanceKm: shown,
      distanceKnown: distance !== null,
      isWithinRadius: true,
      isPickup: false,
      isThirdParty: false,
      serviceRadiusKm: null,
    };
  }
  const override = input.vendorCustomFee != null && Number(input.vendorCustomFee) >= 0 ? Math.max(MIN_DELIVERY_FEE, Math.round(Number(input.vendorCustomFee) * 100) / 100) : null;
  if (distance === null) {
    // Distance cannot be measured (no pin yet): charge the minimum and say so, rather than guess a higher fee.
    return { fee: override ?? MIN_DELIVERY_FEE, distanceKm: null, distanceKnown: false, isWithinRadius: true, isPickup: false, isThirdParty: false, serviceRadiusKm: radius, message: "Delivery distance could not be measured, so the minimum delivery fee applies." };
  }
  if (radius !== null && distance > radius + EPS) {
    return { fee: 0, distanceKm: shown, distanceKnown: true, isWithinRadius: false, isPickup: false, isThirdParty: false, serviceRadiusKm: radius, message: `This address is ${shown} km away, beyond the vendor's ${radius} km delivery radius.` };
  }
  return { fee: override ?? deliveryFeeForDistance(distance), distanceKm: shown, distanceKnown: true, isWithinRadius: true, isPickup: false, isThirdParty: false, serviceRadiusKm: radius };
}

// ---------------------------------------------------------------------------------------------------------------- commission
/** Commission (%) on the food total, by vendor category. Starting values from the client; Operations can set a different rate per vendor. */
export const COMMISSION_BY_CATEGORY: Record<string, number> = {
  "Home food": 10, "Caterer": 10, "Bakery": 10, "Snacks": 10, "Ready to cook": 10, "Beverages": 10,
  "Vegetables": 5, "Fruits": 5, "Meat & fish": 5, "Milk & dairy": 5, "Eggs": 5,
  "Groceries": 3, "Rice & staples": 3,
  "Food Brands": 10, "Food Brand": 10, "City-wide Brands": 10,
  "Other": 10,
};
/** Categories the feedback document did not give a rate for. These use the value above until the client confirms. */
export const COMMISSION_ASSUMED = ["Caterer", "Ready to cook", "Beverages", "Eggs", "Other"];
export const DEFAULT_COMMISSION_PERCENT = 10;

export function commissionPercentFor(category: string | undefined, override?: number | null, plan?: string | null): number {
  if (String(plan || "").toLowerCase() === "taster") return 0; // listing only: no platform commission
  if (override != null && Number.isFinite(Number(override)) && Number(override) >= 0 && Number(override) <= 100) return Number(override);
  return COMMISSION_BY_CATEGORY[String(category || "")] ?? DEFAULT_COMMISSION_PERCENT;
}

// ---------------------------------------------------------------------------------------------------------------- GST
/** Default GST rate (%) for a product category when the product has no rate of its own. Mixed categories need a per-product rate. */
export const CATEGORY_GST_RATES: Record<string, number> = {
  "Home food": 5, "Caterer": 5, "Bakery": 5, "Snacks": 5, "Ready to cook": 5, "Beverages": 5,
  "Vegetables": 0, "Fruits": 0, "Eggs": 0, "Meat & fish": 0, "Milk & dairy": 0, "Rice & staples": 0,
  "Groceries": 5, "Food Brands": 5, "Food Brand": 5, "City-wide Brands": 5, "Other": 5,
};
export const DEFAULT_GST_RATE = 5;
/** Categories whose products differ in GST rate (dairy, meat, groceries, bakery, snacks): the default is only a starting point. */
export const GST_MIXED_CATEGORIES = ["Milk & dairy", "Meat & fish", "Groceries", "Bakery", "Snacks", "Ready to cook", "Beverages", "Rice & staples", "Food Brands", "Food Brand", "City-wide Brands", "Other"];

/**
 * none     = the vendor does not charge GST (not registered, or exempt goods): the customer gets a Bill of Supply.
 * vendor   = the vendor is liable and issues a Tax Invoice.
 * platform = Sheplates is liable under Section 9(5) (restaurant-type services such as home chefs).
 */
export type GstMode = "none" | "vendor" | "platform";
export type InvoiceType = "bill_of_supply" | "tax_invoice" | "section_9_5";

/** Used when Operations has not set a GST mode for the vendor. */
export function defaultGstMode(category: string | undefined): GstMode {
  const c = String(category || "");
  if (c === "Home food" || c === "Caterer") return "platform";
  if (["Vegetables", "Fruits", "Eggs", "Rice & staples"].includes(c)) return "none";
  return "vendor";
}

export function normalizeGstMode(value: unknown, category?: string): GstMode {
  return value === "none" || value === "vendor" || value === "platform" ? value : defaultGstMode(category);
}

export function invoiceTypeFor(mode: GstMode, gstAmount: number): InvoiceType {
  if (mode === "platform") return "section_9_5";
  if (mode === "none" || !(gstAmount > 0)) return "bill_of_supply";
  return "tax_invoice";
}

export const INVOICE_LABELS: Record<InvoiceType, string> = {
  bill_of_supply: "Bill of Supply",
  tax_invoice: "Tax Invoice",
  section_9_5: "Invoice (GST paid by Sheplates under Section 9(5))",
};

// ---------------------------------------------------------------------------------------------------------------- bill
export type OrderItemBillingInput = { name: string; price: number; quantity: number; category?: string; gstRate?: number | null };

export type BillingSummary = {
  subtotal: number;
  gstRate: number;
  gstAmount: number;
  gstMode: GstMode;
  invoiceType: InvoiceType;
  deliveryFee: number;
  deliveryDistanceKm: number | null;
  distanceKnown: boolean;
  isWithinRadius: boolean;
  isPickup: boolean;
  isThirdParty: boolean;
  serviceRadiusKm: number | null;
  discountAmount: number;
  totalAmount: number;
  currency: string;
  commissionPercent: number;
  commissionAmount: number;
  /** What the vendor receives for this order: food + delivery fee (+ GST when the vendor is the one liable) minus commission. */
  vendorPayout: number;
  warningMessage?: string;
};

const money2 = (n: number) => Math.round(n * 100) / 100;

export function calculateBillingSummary(input: {
  items: OrderItemBillingInput[];
  mode?: string;
  customerCoords?: { latitude?: number | null; longitude?: number | null };
  customerAddress?: string | null;
  vendorCoords?: { latitude?: number | null; longitude?: number | null };
  serviceRadiusKm?: number | null;
  vendorCustomFee?: number | null;
  fixedDeliveryCharge?: number | null;
  /** A delivery fee already fixed at checkout (with the distance it was measured at). Payment uses it so the fee cannot change between checkout and payment. */
  fixedDelivery?: { fee: number; distanceKm?: number | null } | null;
  /** Vendor-wide GST rate set by Operations. A product's own rate still wins. */
  vendorGstRate?: number | null;
  gstMode?: GstMode | null;
  vendorCategory?: string;
  vendorPlan?: string | null;
  commissionPercentOverride?: number | null;
  discountAmount?: number;
  currency?: string;
}): BillingSummary {
  const category = input.vendorCategory;
  const gstMode = normalizeGstMode(input.gstMode, category);
  let subtotal = 0; let gst = 0; let weighted = 0;
  for (const item of input.items) {
    const qty = Math.max(0.001, Number(item.quantity || 1));
    const line = money2(Math.max(0, Number(item.price || 0)) * qty);
    subtotal += line;
    let rate = 0;
    if (gstMode !== "none") {
      if (item.gstRate != null && Number.isFinite(Number(item.gstRate))) rate = Math.max(0, Number(item.gstRate));
      else if (input.vendorGstRate != null && Number.isFinite(Number(input.vendorGstRate))) rate = Math.max(0, Number(input.vendorGstRate));
      else rate = CATEGORY_GST_RATES[item.category || category || ""] ?? DEFAULT_GST_RATE;
    }
    gst += money2(line * rate / 100); weighted += line * rate;
  }
  subtotal = money2(subtotal); gst = money2(gst);
  const effectiveRate = subtotal > 0 ? Math.round((weighted / subtotal) * 10) / 10 : 0;
  const kind = fulfilmentKind(input.mode || "vendor_delivery");
  const delivery: DeliveryFeeResult = input.fixedDelivery && kind === "vendor_delivery"
    ? { fee: Math.max(0, Number(input.fixedDelivery.fee) || 0), distanceKm: input.fixedDelivery.distanceKm ?? null, distanceKnown: input.fixedDelivery.distanceKm != null, isWithinRadius: true, isPickup: false, isThirdParty: false, serviceRadiusKm: input.serviceRadiusKm ?? null }
    : calculateDeliveryFee({
        mode: input.mode || "vendor_delivery",
        customerCoords: input.customerCoords,
        customerAddress: input.customerAddress,
        vendorCoords: input.vendorCoords,
        serviceRadiusKm: input.serviceRadiusKm,
        vendorCustomFee: input.vendorCustomFee,
        vendorCategory: category,
        fixedDeliveryCharge: input.fixedDeliveryCharge,
      });
  const discount = Math.max(0, Math.min(subtotal + gst + delivery.fee, Number(input.discountAmount || 0)));
  const total = money2(Math.max(0, subtotal + gst + delivery.fee - discount));
  const commissionPercent = commissionPercentFor(category, input.commissionPercentOverride, input.vendorPlan);
  const commissionAmount = money2(subtotal * commissionPercent / 100);
  const vendorPayout = money2(subtotal + delivery.fee + (gstMode === "vendor" ? gst : 0) - commissionAmount);
  return {
    subtotal, gstRate: effectiveRate, gstAmount: gst, gstMode, invoiceType: invoiceTypeFor(gstMode, gst),
    deliveryFee: delivery.fee, deliveryDistanceKm: delivery.distanceKm, distanceKnown: delivery.distanceKnown,
    isWithinRadius: delivery.isWithinRadius, isPickup: delivery.isPickup, isThirdParty: delivery.isThirdParty, serviceRadiusKm: delivery.serviceRadiusKm,
    discountAmount: discount, totalAmount: total, currency: input.currency || "INR",
    commissionPercent, commissionAmount, vendorPayout, warningMessage: delivery.message,
  };
}

// ---------------------------------------------------------------------------------------------------------------- settlement
const dayMs = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Vendors are paid every Wednesday for the Monday to Sunday week before. For an order completed (or paid) on `dateISO`,
 * this returns that week and the Wednesday it is paid out on (the Wednesday after the week's Sunday).
 */
export function settlementFor(dateISO: string): { weekStart: string; weekEnd: string; payoutDate: string } {
  const d = new Date(`${dateISO.slice(0, 10)}T12:00:00Z`);
  const sinceMonday = (d.getUTCDay() + 6) % 7; // Monday = 0 ... Sunday = 6
  const monday = new Date(d.getTime() - sinceMonday * dayMs);
  const sunday = new Date(monday.getTime() + 6 * dayMs);
  const wednesday = new Date(sunday.getTime() + 3 * dayMs);
  return { weekStart: isoDay(monday), weekEnd: isoDay(sunday), payoutDate: isoDay(wednesday) };
}

// ---------------------------------------------------------------------------------------------------------------- vendor subscriptions (Task H5)
export const SUBSCRIPTION_GST_RATE = 18;

/** Rounds a currency figure accurately to 2 decimal places (INR). */
export function roundCurrency(amount: number): number {
  const safe = Number.isFinite(amount) ? amount : 0;
  return Math.round(Number(safe.toFixed(6)) * 100) / 100;
}

/** Converts an INR rupee amount into integer paise for Razorpay. */
export function inrToPaise(amountInr: number): number {
  return Math.round(Number((roundCurrency(amountInr) * 100).toFixed(4)));
}

/** Resolves the vendor subscription GST percentage (defaults to 18%). */
export function getSubscriptionGstRatePercent(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): number {
  const raw = Number(env.SHEPLATES_GST_PERCENT ?? env.NEXT_PUBLIC_SHEPLATES_GST_PERCENT ?? SUBSCRIPTION_GST_RATE);
  return Number.isFinite(raw) && raw >= 0 && raw <= 50 ? raw : SUBSCRIPTION_GST_RATE;
}

export type PlanPriceRowInput = {
  code?: string | null;
  name?: string | null;
  monthly_price?: number | string | null;
  quarterly_price?: number | string | null;
  half_yearly_price?: number | string | null;
  yearly_price?: number | string | null;
  annual_price?: number | string | null;
  gst_percent?: number | string | null;
  monthlyPrice?: number | null;
  quarterlyPrice?: number | null;
  halfYearlyPrice?: number | null;
  yearlyPrice?: number | null;
  gstPercent?: number | null;
};

export type SubscriptionPriceBreakdown = {
  planCode: PlanCode;
  planName: PlanName;
  billingCycle: BillingCycle;
  billingCycleLabel: string;
  durationLabel: string;
  months: 1 | 3 | 6 | 12;
  baseAmountInr: number;
  gstRatePercent: number;
  gstAmountInr: number;
  totalPayableInr: number;
  totalPayablePaise: number;
  monthlyBaseInr: number;
  monthlyEquivalentInr: number;
  savingsInr: number;
  savingsPercent: number;
};

function validNonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? roundCurrency(n) : null;
}

// Independent pre-GST defaults for missing or partial vendor_plans rows.
const cycleDefaults = {
  taster: { quarterly: 1349, half_yearly: 2399, yearly: 3999 },
  crave: { quarterly: 1799, half_yearly: 3299, yearly: 5799 },
  thrive: { quarterly: 2099, half_yearly: 3799, yearly: 6699 },
  crown: { quarterly: 2599, half_yearly: 4699, yearly: 8299 },
};

export function resolveSubscriptionCyclePrices(
  planCode: string,
  row?: PlanPriceRowInput | PlanPriceRowInput[] | null,
): { monthly: number; quarterly: number; half_yearly: number; yearly: number; gstPercent?: number } {
  const code = normalizePlanCode(planCode);
  const plan = PLAN_LIMITS[code];
  const matched = Array.isArray(row)
    ? row.find((r) => normalizePlanCode(r.code) === code)
    : row && (!row.code || normalizePlanCode(row.code) === code)
      ? row
      : undefined;

  const monthly =
    validNonNegativeNumber(matched?.monthly_price ?? matched?.monthlyPrice) ??
    plan.monthlyPrice;
  const quarterly =
    validNonNegativeNumber(matched?.quarterly_price ?? matched?.quarterlyPrice) ??
    cycleDefaults[code].quarterly;
  const half_yearly =
    validNonNegativeNumber(matched?.half_yearly_price ?? matched?.halfYearlyPrice) ??
    cycleDefaults[code].half_yearly;
  const yearly =
    validNonNegativeNumber(matched?.yearly_price ?? matched?.annual_price ?? matched?.yearlyPrice) ??
    cycleDefaults[code].yearly;
  const gstPercent = validNonNegativeNumber(matched?.gst_percent ?? matched?.gstPercent) ?? undefined;

  return { monthly, quarterly, half_yearly, yearly, gstPercent };
}

/**
 * Authoritative centralized subscription price and GST (18%) calculation shared by frontend & backend.
 * GST Amount = Base Amount × GST Rate; Total Payable Amount = Base Amount + GST Amount.
 */
export function calculateSubscriptionPrice(input: {
  planCode: string;
  billingCycle?: string | null;
  gstRatePercent?: number;
  planPrices?: PlanPriceRowInput | PlanPriceRowInput[] | null;
}): SubscriptionPriceBreakdown {
  const code = normalizePlanCode(input.planCode);
  const plan = PLAN_LIMITS[code];
  const meta = getBillingCycleMeta(input.billingCycle);
  const resolved = resolveSubscriptionCyclePrices(code, input.planPrices);
  const gstRatePercent =
    resolved.gstPercent ??
    (input.gstRatePercent != null && Number.isFinite(input.gstRatePercent) && input.gstRatePercent >= 0
      ? input.gstRatePercent
      : getSubscriptionGstRatePercent());

  const rawBase =
    meta.code === "quarterly"
      ? resolved.quarterly
      : meta.code === "half_yearly"
        ? resolved.half_yearly
        : meta.code === "yearly"
          ? resolved.yearly
          : resolved.monthly;

  const baseAmountInr = roundCurrency(rawBase);
  const gstAmountInr = roundCurrency((baseAmountInr * gstRatePercent) / 100);
  const totalPayableInr = roundCurrency(baseAmountInr + gstAmountInr);
  const totalPayablePaise = inrToPaise(totalPayableInr);
  const monthlyEquivalentInr = roundCurrency(resolved.monthly * meta.months);
  const savingsInr = Math.max(0, roundCurrency(monthlyEquivalentInr - baseAmountInr));
  const savingsPercent = monthlyEquivalentInr > 0 && savingsInr > 0
    ? Math.round((savingsInr / monthlyEquivalentInr) * 100)
    : 0;

  return {
    planCode: code,
    planName: plan.name,
    billingCycle: meta.code,
    billingCycleLabel: meta.label,
    durationLabel: meta.durationLabel,
    months: meta.months,
    baseAmountInr,
    gstRatePercent,
    gstAmountInr,
    totalPayableInr,
    totalPayablePaise,
    monthlyBaseInr: roundCurrency(resolved.monthly),
    monthlyEquivalentInr,
    savingsInr,
    savingsPercent,
  };
}

export type SubscriptionChangeKind = "upgrade" | "downgrade" | "cycle_change" | "no_change";

export type SubscriptionChangePreview = {
  changeType: SubscriptionChangeKind;
  isImmediate: boolean;
  currentPlanCode: PlanCode;
  currentPlanName: PlanName;
  newPlanCode: PlanCode;
  newPlanName: PlanName;
  currentBillingCycle: BillingCycle;
  currentBillingCycleLabel: string;
  newBillingCycle: BillingCycle;
  newBillingCycleLabel: string;
  newDurationLabel: string;
  remainingDays: number | null;
  remainingPeriodLabel: string;
  currentPeriodEnd: string | null;
  adjustmentAmountInr: number;
  baseAmountInr: number;
  gstRatePercent: number;
  gstAmountInr: number;
  additionalPayableInr: number;
  additionalPayablePaise: number;
  effectiveDate: string;
  revisedPeriodEnd: string;
  policyNote: string;
};

const PLAN_TIER_ORDER: Record<PlanCode, number> = {
  taster: 0,
  crave: 1,
  thrive: 2,
  crown: 3,
};

/**
 * Founder-approved H7 subscription plan / billing-cycle change calculation:
 * - No mid-term proration, unused-period credits, refunds, or balance adjustments (adjustmentAmountInr = 0).
 * - Full new subscription amount (including 18% GST) is collected upfront before scheduling.
 * - If current paid period is active (`currentPeriodEnd > now`), the new subscription stays Scheduled
 *   and activates when the current period expires (`effectiveDate = currentPeriodEnd`), keeping current benefits active until then.
 * - If current period has expired or is absent, it applies immediately from `now`.
 */
export function calculateSubscriptionChangePreview(input: {
  currentPlanCode: string;
  currentBillingCycle?: string | null;
  currentPeriodEnd?: string | null;
  newPlanCode: string;
  newBillingCycle?: string | null;
  gstRatePercent?: number;
  planPrices?: PlanPriceRowInput | PlanPriceRowInput[] | null;
  now?: Date;
}): SubscriptionChangePreview {
  const now = input.now || new Date();
  const currentPlanCode = normalizePlanCode(input.currentPlanCode);
  const newPlanCode = normalizePlanCode(input.newPlanCode);
  const currentCycleMeta = getBillingCycleMeta(input.currentBillingCycle);
  const newCycleMeta = getBillingCycleMeta(input.newBillingCycle);

  const rankDiff = PLAN_TIER_ORDER[newPlanCode] - PLAN_TIER_ORDER[currentPlanCode];
  const changeType: SubscriptionChangeKind =
    rankDiff > 0
      ? "upgrade"
      : rankDiff < 0
        ? "downgrade"
        : currentCycleMeta.code !== newCycleMeta.code
          ? "cycle_change"
          : "no_change";

  const currentEndMs = input.currentPeriodEnd ? new Date(input.currentPeriodEnd).getTime() : NaN;
  const hasActivePeriod = Number.isFinite(currentEndMs) && currentEndMs > now.getTime();
  const currentPeriodEndIso = Number.isFinite(currentEndMs) ? new Date(currentEndMs).toISOString() : null;
  const remainingDays = computeRemainingSubscriptionDays(currentPeriodEndIso, now);

  let remainingPeriodLabel = "No active paid period";
  if (remainingDays !== null) {
    if (remainingDays < 0) remainingPeriodLabel = "Expired";
    else if (remainingDays === 0) remainingPeriodLabel = "Ends today";
    else if (remainingDays === 1) remainingPeriodLabel = "1 day remaining";
    else remainingPeriodLabel = `${remainingDays} days remaining`;
  }

  const effectiveDate = hasActivePeriod && currentPeriodEndIso ? currentPeriodEndIso : now.toISOString();
  const revisedPeriodEnd = addBillingCycleDuration(effectiveDate, newCycleMeta.code).toISOString();
  const pricing = calculateSubscriptionPrice({
    planCode: newPlanCode,
    billingCycle: newCycleMeta.code,
    gstRatePercent: input.gstRatePercent,
    planPrices: input.planPrices,
  });

  return {
    changeType,
    isImmediate: !hasActivePeriod,
    currentPlanCode,
    currentPlanName: PLAN_LIMITS[currentPlanCode].name,
    newPlanCode,
    newPlanName: pricing.planName,
    currentBillingCycle: currentCycleMeta.code,
    currentBillingCycleLabel: currentCycleMeta.label,
    newBillingCycle: newCycleMeta.code,
    newBillingCycleLabel: pricing.billingCycleLabel,
    newDurationLabel: pricing.durationLabel,
    remainingDays,
    remainingPeriodLabel,
    currentPeriodEnd: currentPeriodEndIso,
    adjustmentAmountInr: 0,
    baseAmountInr: pricing.baseAmountInr,
    gstRatePercent: pricing.gstRatePercent,
    gstAmountInr: pricing.gstAmountInr,
    additionalPayableInr: pricing.totalPayableInr,
    additionalPayablePaise: pricing.totalPayablePaise,
    effectiveDate,
    revisedPeriodEnd,
    policyNote: hasActivePeriod
      ? `Current ${PLAN_LIMITS[currentPlanCode].name} (${currentCycleMeta.label}) benefits stay active until your paid period ends. Your new ${pricing.planName} (${pricing.billingCycleLabel}) subscription will activate automatically on that date.`
      : `Current subscription is inactive/expired. Paying now activates ${pricing.planName} (${pricing.billingCycleLabel}) immediately.`,
  };
}

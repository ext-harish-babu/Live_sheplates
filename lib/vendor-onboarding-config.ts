import {
  BILLING_CYCLES,
  getBillingCycleMeta,
  normalizeBillingCycle,
  PLAN_LIMITS,
  normalizePlanCode,
  type BillingCycle,
  type PlanCode,
} from "./plans.ts";
import { isCityWideBrandsVendor, validateFixedDeliveryCharge } from "./city-wide-brands.ts";

export type VendorOnboardingStatus =
  | "draft"
  | "registered"
  | "email_verified"
  | "details_complete"
  | "plan_selected"
  | "agreement_signed"
  | "submitted_for_verification"
  | "under_review"
  | "correction_required"
  | "verified_awaiting_payment"
  | "payment_link_sent"
  | "awaiting_payment"
  | "payment_pending"
  | "payment_confirmed_awaiting_activation"
  | "payment_confirmed"
  | "paid"
  | "active"
  | "live";

export const ONBOARDING_STATUS_ORDER: VendorOnboardingStatus[] = [
  "draft",
  "registered",
  "email_verified",
  "details_complete",
  "plan_selected",
  "agreement_signed",
  "submitted_for_verification",
  "under_review",
  "correction_required",
  "verified_awaiting_payment",
  "payment_link_sent",
  "awaiting_payment",
  "payment_pending",
  "payment_confirmed_awaiting_activation",
  "payment_confirmed",
  "paid",
  "active",
  "live",
];

export type VendorLifecycleStage =
  | "Draft"
  | "Submitted for Verification"
  | "Under Verification"
  | "Correction Required"
  | "Verified – Awaiting Payment"
  | "Payment Link Sent"
  | "Payment Confirmed – Awaiting Activation"
  | "Active";

export const VENDOR_LIFECYCLE_STAGES: readonly VendorLifecycleStage[] = [
  "Draft",
  "Submitted for Verification",
  "Under Verification",
  "Correction Required",
  "Verified – Awaiting Payment",
  "Payment Link Sent",
  "Payment Confirmed – Awaiting Activation",
  "Active",
] as const;

export const VENDOR_TYPES = [
  "Home Chef",
  "Home Baker",
  "Vegetable Shop",
  "Fruit Shop",
  "Meat Shop",
  "Rice Shop",
  "Egg Shop",
  "Snacks & Sweets",
  "Premium & Artisanal",
  "Spices & Papads",
  "Food Brands",
  "Other",
] as const;
export type VendorTypeOption = typeof VENDOR_TYPES[number];

export const BUSINESS_ENTITIES = [
  "Individual",
  "Sole Proprietorship",
  "Partnership Firm",
  "LLP",
  "Private Limited Company",
  "One Person Company (OPC)",
] as const;
export type BusinessEntityOption = typeof BUSINESS_ENTITIES[number];

export const PREMISES_OWNERSHIP_OPTIONS = [
  "Owned",
  "Rented / Leased",
  "Other / Third-party or Shared Premises",
] as const;
export type PremisesOwnershipOption = typeof PREMISES_OWNERSHIP_OPTIONS[number];

export const FSSAI_LICENCE_TYPES = [
  "Basic Registration",
  "State Licence",
  "Central Licence",
  "E-commerce FBO Licence",
] as const;
export type FssaiLicenceType = typeof FSSAI_LICENCE_TYPES[number];

export const GST_SUPPLY_TYPES = [
  { value: "goods", label: "Supply of Goods (e.g. packaged snacks, groceries, fruits, spices)" },
  { value: "restaurant_services", label: "Restaurant / Prepared Food Services (Section 9(5))" },
  { value: "mixed", label: "Mixed Supply (Both Packaged Goods & Prepared Food Services)" },
] as const;
export type GstSupplyType = (typeof GST_SUPPLY_TYPES)[number]["value"];

/** Defaults GST supply classification intelligently from Vendor Type while letting the vendor classify actual supply. */
export function defaultSupplyTypeForVendorType(vendorType?: string | null): GstSupplyType {
  switch (vendorType) {
    case "Home Chef":
    case "Home Baker":
      return "restaurant_services";
    case "Snacks & Sweets":
    case "Premium & Artisanal":
      return "mixed";
    default:
      return "goods";
  }
}

/** Brief Section 2: Filter Business Entity options based on Vendor Type. */
export function allowedBusinessEntitiesForVendorType(vendorType?: string | null): BusinessEntityOption[] {
  if (vendorType === "Home Chef" || vendorType === "Home Baker") {
    return ["Individual", "Sole Proprietorship"];
  }
  return [...BUSINESS_ENTITIES];
}

/** Retains existing marketplace categories so discovery, SKUs, and billing stay intact. */
export function vendorTypeToMarketplaceCategory(vendorType?: string | null): string {
  switch (vendorType) {
    case "Home Chef": return "Home food";
    case "Home Baker": return "Bakery";
    case "Vegetable Shop": return "Vegetables";
    case "Fruit Shop": return "Vegetables";
    case "Meat Shop": return "Meat & fish";
    case "Rice Shop": return "Rice & staples";
    case "Egg Shop": return "Eggs";
    case "Snacks & Sweets": return "Snacks";
    case "Premium & Artisanal": return "Groceries";
    case "Spices & Papads": return "Groceries";
    case "Food Brands": return "Food Brands";
    case "Food Brand": return "Food Brands";
    case "City-wide Brands": return "Food Brands";
    case "Other": return "Other";
    default: return vendorType || "Home food";
  }
}

export function requiresAdminSpecialReview(vendorType?: string | null, premisesOwnership?: string | null): boolean {
  return vendorType === "Other" || premisesOwnership === "Other / Third-party or Shared Premises";
}

export function formatLifecycleStage(input: {
  onboardingStatus?: string | null;
  verificationStatus?: string | null;
  operationalStatus?: string | null;
  paymentStatus?: string | null;
}): VendorLifecycleStage {
  const obs = (input.onboardingStatus || "").toLowerCase();
  const ver = (input.verificationStatus || "").toLowerCase();
  const op = (input.operationalStatus || "").toLowerCase();
  const pay = (input.paymentStatus || "").toLowerCase();

  if (obs === "live" || obs === "active" || (ver === "verified" && op === "active")) {
    return "Active";
  }
  if (obs === "payment_confirmed_awaiting_activation" || obs === "payment_confirmed" || obs === "paid" || pay === "paid") {
    if (ver === "verified") return "Payment Confirmed – Awaiting Activation";
  }
  if (obs === "payment_link_sent" || obs === "awaiting_payment" || obs === "payment_pending") {
    return "Payment Link Sent";
  }
  if (obs === "verified_awaiting_payment" || ver === "verified") {
    return "Verified – Awaiting Payment";
  }
  if (obs === "correction_required" || ver === "changes_required" || ver === "rejected") {
    return "Correction Required";
  }
  if (obs === "under_review" || ver === "under_review") {
    return "Under Verification";
  }
  if (obs === "submitted_for_verification" || ver === "submitted") {
    return "Submitted for Verification";
  }
  return "Draft";
}

export function isVendorActivatedForOperations(input: {
  vendorKind?: string | null;
  onboardingStatus?: string | null;
  verificationStatus?: string | null;
  operationalStatus?: string | null;
}): boolean {
  if (input.vendorKind === "p0_connect") {
    return (input.verificationStatus || "").toLowerCase() === "verified" && (input.operationalStatus || "").toLowerCase() === "active";
  }
  const stage = formatLifecycleStage(input);
  return stage === "Active";
}

export const EMAIL_VERIFY_LINK_HOURS = 24;
export const EMAIL_VERIFY_CODE_MINUTES = 10;
export const EMAIL_VERIFY_MAX_RESENDS_PER_HOUR = 5;

export function getGstRatePercent(env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env.SHEPLATES_GST_PERCENT ?? env.NEXT_PUBLIC_SHEPLATES_GST_PERCENT ?? 18);
  return Number.isFinite(raw) && raw >= 0 && raw <= 50 ? raw : 18;
}

export function getAgreementVersion(env: Record<string, string | undefined> = process.env): string {
  return (env.SHEPLATES_AGREEMENT_VERSION || "1.0").trim() || "1.0";
}

export type PlanCyclePricing = {
  billingCycle: BillingCycle;
  label: string;
  durationLabel: string;
  months: number;
  baseInr: number;
  gstPercent: number;
  gstInr: number;
  totalInr: number;
  totalPaise: number;
  monthlyEquivalentInr: number;
  savingsInr: number;
  savingsPercent: number;
};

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

export type PlanOffering = {
  code: PlanCode;
  name: string;
  monthlyFeeInr: number;
  monthlyPrice: number;
  quarterlyPrice: number;
  halfYearlyPrice: number;
  yearlyPrice: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  commissionPercent: number;
  moduleName: string;
  highlights: string[];
  cycles: Record<BillingCycle, PlanCyclePricing>;
};

function positiveNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

export function resolvePlanCyclePrices(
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
    positiveNumberOrNull(matched?.monthly_price ?? matched?.monthlyPrice) ??
    plan.monthlyPrice;
  const quarterly =
    positiveNumberOrNull(matched?.quarterly_price ?? matched?.quarterlyPrice) ??
    Math.round(monthly * 3 * 100) / 100;
  const half_yearly =
    positiveNumberOrNull(matched?.half_yearly_price ?? matched?.halfYearlyPrice) ??
    Math.round(monthly * 6 * 100) / 100;
  const yearly =
    positiveNumberOrNull(matched?.yearly_price ?? matched?.annual_price ?? matched?.yearlyPrice) ??
    Math.round(monthly * 12 * 100) / 100;
  const gstPercent = positiveNumberOrNull(matched?.gst_percent ?? matched?.gstPercent) ?? undefined;

  return { monthly, quarterly, half_yearly, yearly, gstPercent };
}

export function computeCyclePricing(
  planCode: string,
  billingCycle?: string | null,
  gstPercent = getGstRatePercent(),
  priceRow?: PlanPriceRowInput | PlanPriceRowInput[] | null,
): PlanCyclePricing {
  const code = normalizePlanCode(planCode);
  const meta = getBillingCycleMeta(billingCycle);
  const resolved = resolvePlanCyclePrices(code, priceRow);
  const effectiveGst = resolved.gstPercent ?? gstPercent;
  const baseInr =
    meta.code === "quarterly"
      ? resolved.quarterly
      : meta.code === "half_yearly"
        ? resolved.half_yearly
        : meta.code === "yearly"
          ? resolved.yearly
          : resolved.monthly;
  const gstInr = Math.round(baseInr * (effectiveGst / 100) * 100) / 100;
  const totalInr = Math.round((baseInr + gstInr) * 100) / 100;
  const monthlyEquivalentInr = Math.round(resolved.monthly * meta.months * 100) / 100;
  const savingsInr = Math.max(0, Math.round((monthlyEquivalentInr - baseInr) * 100) / 100);
  const savingsPercent = monthlyEquivalentInr > 0 && savingsInr > 0
    ? Math.round((savingsInr / monthlyEquivalentInr) * 100)
    : 0;

  return {
    billingCycle: meta.code,
    label: meta.label,
    durationLabel: meta.durationLabel,
    months: meta.months,
    baseInr,
    gstPercent: effectiveGst,
    gstInr,
    totalInr,
    totalPaise: Math.round(totalInr * 100),
    monthlyEquivalentInr,
    savingsInr,
    savingsPercent,
  };
}

export function getConfigurablePlans(
  gstPercent = getGstRatePercent(),
  priceRows?: PlanPriceRowInput[] | null,
): PlanOffering[] {
  const codes: PlanCode[] = ["taster", "crave", "thrive", "crown"];
  return codes.map((code) => {
    const p = PLAN_LIMITS[code];
    const matched = (priceRows || []).find((r) => normalizePlanCode(r.code) === code);
    const resolved = resolvePlanCyclePrices(code, matched);
    const effectiveGst = resolved.gstPercent ?? gstPercent;
    const monthlyCycle = computeCyclePricing(code, "monthly", effectiveGst, matched);
    const quarterlyCycle = computeCyclePricing(code, "quarterly", effectiveGst, matched);
    const halfYearlyCycle = computeCyclePricing(code, "half_yearly", effectiveGst, matched);
    const yearlyCycle = computeCyclePricing(code, "yearly", effectiveGst, matched);

    const highlights: string[] = [
      p.maxProducts === Infinity ? "Unlimited catalogue products" : `Up to ${p.maxProducts} catalogue products`,
      "She Agent assistant included (fair use)",
      p.whatsappLeads ? "Direct WhatsApp customer leads (0% commission)" : `${p.defaultCommissionPercent}% platform commission on orders`,
      p.ordering ? "Online ordering & scheduled deliveries" : "Store listing & enquiry leads",
      p.maxFoodDrops > 0 ? `Up to ${p.maxFoodDrops} Food Drops` : "No Food Drops",
      p.maxFoodShortsPerDay > 0 ? `${p.maxFoodShortsPerDay} Food Shorts / day` : "No Food Shorts",
      p.rfqAccess ? "Monthly RFQ quotations with AI assistance" : "Standard discovery",
    ];
    return {
      code,
      name: String(matched?.name || p.name),
      monthlyFeeInr: resolved.monthly,
      monthlyPrice: resolved.monthly,
      quarterlyPrice: resolved.quarterly,
      halfYearlyPrice: resolved.half_yearly,
      yearlyPrice: resolved.yearly,
      gstPercent: effectiveGst,
      gstAmountInr: monthlyCycle.gstInr,
      totalAmountInr: monthlyCycle.totalInr,
      commissionPercent: p.defaultCommissionPercent,
      moduleName: code === "taster" ? "Listing Module — Taster Plan" : `Ordering Module — ${p.name} Plan`,
      highlights,
      cycles: {
        monthly: monthlyCycle,
        quarterly: quarterlyCycle,
        half_yearly: halfYearlyCycle,
        yearly: yearlyCycle,
      },
    };
  });
}

export function calculatePlanBilling(
  planCode: string,
  gstPercent = getGstRatePercent(),
  billingCycle?: string | null,
  priceRows?: PlanPriceRowInput | PlanPriceRowInput[] | null,
) {
  const code = normalizePlanCode(planCode);
  const plan = PLAN_LIMITS[code];
  const cyclePricing = computeCyclePricing(code, billingCycle, gstPercent, priceRows);
  const monthlyResolved = resolvePlanCyclePrices(code, priceRows);
  return {
    planCode: code,
    planName: plan.name,
    billingCycle: cyclePricing.billingCycle,
    billingCycleLabel: cyclePricing.label,
    durationLabel: cyclePricing.durationLabel,
    months: cyclePricing.months,
    baseInr: cyclePricing.baseInr,
    gstPercent: cyclePricing.gstPercent,
    gstInr: cyclePricing.gstInr,
    totalInr: cyclePricing.totalInr,
    totalPaise: cyclePricing.totalPaise,
    commissionPercent: plan.defaultCommissionPercent,
    monthlyBaseInr: monthlyResolved.monthly,
    monthlyEquivalentInr: cyclePricing.monthlyEquivalentInr,
    savingsInr: cyclePricing.savingsInr,
    savingsPercent: cyclePricing.savingsPercent,
  };
}

export type VendorOnboardingDetails = {
  businessName: string;
  legalBusinessName?: string;
  tradeName?: string;
  vendorType?: string;
  businessEntity?: string;
  category: string;
  fixedDeliveryCharge?: number;
  serviceArea?: string;
  ownerName: string;
  ownerRole?: string;
  phone: string;
  email: string;
  repMobile?: string;
  repEmail?: string;
  repContactSameAsBusiness?: boolean;
  address: string;
  registeredAddress?: string;
  principalAddress?: string;
  sameAsRegisteredAddress?: boolean;
  premisesOwnership?: string;
  cityPincode?: string;
  latitude?: number;
  longitude?: number;
  radiusKm: number;
  delivery: boolean;
  pickup: boolean;
  gstRegistered?: boolean;
  gstin?: string;
  gstSupplyType?: GstSupplyType;
  fssaiNumber: string;
  fssaiExpiry: string;
  fssaiLicenceType?: string;
  fssaiBusinessName?: string;
  fssaiPremisesAddress?: string;
  fssaiFoodActivity?: string;
  certificateName?: string;
  bio?: string;
};

export type AgreementFieldSource = {
  key: string;
  label: string;
  value: string;
  source: string;
};

/** Extracts city and 6-digit Indian pincode from address if not explicitly supplied. */
export function deriveCityAndPincode(details: Partial<VendorOnboardingDetails>): string {
  if (details.cityPincode && details.cityPincode.trim()) return details.cityPincode.trim();
  const addr = (details.address || "").trim();
  if (!addr) return "";
  const pinMatch = addr.match(/\b(\d{6})\b/);
  const parts = addr.split(",").map((s) => s.trim()).filter(Boolean);
  const lastIsPin = parts.length > 0 && /^\d{6}$/.test(parts[parts.length - 1]);
  const cityCandidate = lastIsPin && parts.length >= 3
    ? parts[parts.length - 3]
    : parts.length >= 2
      ? parts[parts.length - 2]
      : parts[0] || "";
  if (pinMatch && cityCandidate && !cityCandidate.includes(pinMatch[1])) {
    return `${cityCandidate} - ${pinMatch[1]}`;
  }
  if (pinMatch) return pinMatch[1];
  return cityCandidate;
}

export function validateAgreementDetails(details: Partial<VendorOnboardingDetails>): {
  ok: boolean;
  missingFields: string[];
} {
  const missing: string[] = [];
  if (!details.ownerName?.trim()) missing.push("Vendor full name");
  if (!details.businessName?.trim()) missing.push("Business name");
  if (!details.category?.trim()) missing.push("Business category");
  if (!details.address?.trim()) missing.push("Store address");
  if (!deriveCityAndPincode(details)) missing.push("City / pincode");
  if (!details.phone?.trim()) missing.push("Phone number");
  if (!details.email?.trim()) missing.push("Email address");
  if (!details.fssaiNumber?.trim()) missing.push("FSSAI licence number");
  if (!details.fssaiExpiry?.trim()) missing.push("FSSAI expiry date");
  if (isCityWideBrandsVendor(details.vendorType) || isCityWideBrandsVendor(details.category)) {
    const fixedCheck = validateFixedDeliveryCharge((details as { fixedDeliveryCharge?: unknown }).fixedDeliveryCharge);
    if (!fixedCheck.ok) missing.push("Fixed Delivery Charge (₹)");
  }
  return { ok: missing.length === 0, missingFields: missing };
}

function deterministicHex64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c << 1), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (c + (i << 2)), 0x27d4eb2f) >>> 0;
  }
  const part = (n: number) => n.toString(16).padStart(8, "0");
  return `${part(h1)}${part(h2)}${part(h3)}${part(h4)}${part(h1 ^ h3)}${part(h2 ^ h4)}${part(h1 + h2)}${part(h3 + h4)}`;
}

export function computeAgreementFingerprint(
  details: Partial<VendorOnboardingDetails>,
  planCode: string,
  agreementVersion = getAgreementVersion(),
  billingCycle?: string | null,
): string {
  const cycle = normalizeBillingCycle(billingCycle);
  const payload = {
    agreementVersion,
    planCode: normalizePlanCode(planCode),
    ...(cycle !== "monthly" ? { billingCycle: cycle } : {}),
    ownerName: (details.ownerName || "").trim(),
    businessName: (details.businessName || "").trim(),
    legalBusinessName: (details.legalBusinessName || "").trim(),
    tradeName: (details.tradeName || "").trim(),
    vendorType: (details.vendorType || "").trim(),
    businessEntity: (details.businessEntity || "").trim(),
    category: (details.category || "").trim(),
    address: (details.address || "").trim(),
    cityPincode: deriveCityAndPincode(details),
    phone: (details.phone || "").trim(),
    email: (details.email || "").trim().toLowerCase(),
    fssaiNumber: (details.fssaiNumber || "").trim(),
    fssaiExpiry: (details.fssaiExpiry || "").trim(),
  };
  return deterministicHex64(JSON.stringify(payload));
}

export function buildFilledAgreement(
  details: VendorOnboardingDetails,
  planCode: string,
  options?: {
    todayDate?: string;
    startDate?: string;
    agreementVersion?: string;
    gstPercent?: number;
    billingCycle?: string | null;
    planPrices?: PlanPriceRowInput[] | PlanPriceRowInput | null;
  },
): {
  title: string;
  version: string;
  text: string;
  fields: AgreementFieldSource[];
  fingerprint: string;
} {
  const todayDate = options?.todayDate || new Date().toISOString().slice(0, 10);
  const startDate = options?.startDate || todayDate;
  const version = options?.agreementVersion || getAgreementVersion();
  const gstPercent = options?.gstPercent ?? getGstRatePercent();
  const billingCycle = normalizeBillingCycle(options?.billingCycle);
  const billing = calculatePlanBilling(planCode, gstPercent, billingCycle, options?.planPrices);
  const cityPincode = deriveCityAndPincode(details);
  const cyclePhrase = `${billing.billingCycleLabel} (${billing.durationLabel})`;

  const fields: AgreementFieldSource[] = [
    { key: "ownerName", label: "Vendor's Full Name", value: (details.ownerName || "").trim(), source: "Details Step 1 (Representative / Owner Name)" },
    { key: "businessName", label: "Business Name", value: (details.businessName || "").trim(), source: "Details Step 1 (Business Name)" },
    { key: "category", label: "Vendor Category", value: (details.category || "").trim(), source: "Details Step 1 (Category)" },
    { key: "address", label: "Business Address", value: (details.address || "").trim(), source: "Details Step 2 (Store Address)" },
    { key: "cityPincode", label: "City & Pincode", value: cityPincode, source: "Details Step 2 (Derived from Store Address / City & PIN)" },
    { key: "phone", label: "Phone Number", value: (details.phone || "").trim(), source: "Details Step 1 (Contact Phone / WhatsApp)" },
    { key: "email", label: "Email Address", value: (details.email || "").trim(), source: "Step 1 Account Sign-Up Email" },
    { key: "fssaiNumber", label: "FSSAI Licence Number", value: (details.fssaiNumber || "").trim(), source: "Details Step 4 (FSSAI Licence Number)" },
    { key: "fssaiExpiry", label: "FSSAI Expiry Date", value: (details.fssaiExpiry || "").trim(), source: "Details Step 4 (FSSAI Expiry Date)" },
    { key: "planName", label: "Selected Plan", value: billing.planName, source: "Step 5 Plan Selection" },
    { key: "billingCycle", label: "Billing Cycle", value: cyclePhrase, source: "Step 5 Billing Cycle Selection" },
    { key: "monthlyFee", label: `${billing.billingCycleLabel} Fee (excl. GST)`, value: `₹${billing.baseInr.toFixed(2)}`, source: "Plan Configuration" },
    { key: "gst", label: `GST (${billing.gstPercent}%)`, value: `₹${billing.gstInr.toFixed(2)} (Total ₹${billing.totalInr.toFixed(2)} / ${billing.durationLabel})`, source: "GST Configuration" },
    { key: "startDate", label: "Plan Start Date", value: startDate, source: "Selected Effective Start Date" },
    { key: "todayDate", label: "Agreement Date", value: todayDate, source: "Server Current Date" },
    { key: "agreementVersion", label: "Agreement Version", value: `v${version}`, source: "Agreement Configuration" },
  ];

  const text = `SHEPLATES VENDOR PARTNERSHIP AGREEMENT & TERMS AND CONDITIONS (Version ${version})

This Vendor Partnership Agreement ("Agreement") and Terms & Conditions are entered into on ${todayDate} ("Effective Date"), with subscription start date ${startDate}, between Sheplates Private Limited, a company having its registered office at No.1/4, Vijayalakshmi Nagar, 7th Street, Kattuppakkam, Chennai, Tamil Nadu - 600056, India ("Platform" / "Sheplates"), and the Vendor identified below:

Vendor Full Name: ${(details.ownerName || "").trim()}
Business Name: ${(details.businessName || "").trim()}${details.legalBusinessName ? `\nLegal Business Name: ${details.legalBusinessName.trim()}` : ""}${details.businessEntity ? `\nBusiness Entity: ${details.businessEntity.trim()}` : ""}${details.vendorType ? `\nVendor Type: ${details.vendorType.trim()}` : ""}
Vendor Category: ${(details.category || "").trim()}
Business Address: ${(details.address || "").trim()}${details.registeredAddress && details.registeredAddress !== details.address ? `\nRegistered / Communication Address: ${details.registeredAddress.trim()}` : ""}
City & Pincode: ${cityPincode}
Phone: ${(details.phone || "").trim()}
Email: ${(details.email || "").trim()}
FSSAI Licence Number: ${(details.fssaiNumber || "").trim()}${details.fssaiLicenceType ? ` (${details.fssaiLicenceType})` : ""} (Valid until: ${(details.fssaiExpiry || "").trim()})${details.gstRegistered && details.gstin ? `\nGSTIN: ${details.gstin.trim().toUpperCase()}` : ""}

1. Definitions & Purpose
"Platform" means the Sheplates digital platform operated by Sheplates Private Limited. "Vendor" means the business identified above offering food products through the Platform. This Agreement governs listing, ordering, commercial terms, compliance, and mutual obligations.

2. Selected Plan & Commercial Terms
Selected Subscription Plan: ${billing.planName} (${billing.planCode === "taster" ? "Listing Module" : "Ordering Module"})
Billing Cycle: ${cyclePhrase}
${billing.billingCycleLabel} Subscription Fee: ₹${billing.baseInr.toFixed(2)} per ${billing.durationLabel} (exclusive of GST)${billing.savingsInr > 0 ? ` (Saves ₹${billing.savingsInr.toFixed(2)} / ${billing.savingsPercent}% vs Monthly)` : ""}
Applicable GST (${billing.gstPercent}%): ₹${billing.gstInr.toFixed(2)}
Total ${billing.billingCycleLabel} Payable: ₹${billing.totalInr.toFixed(2)}
Platform Commission: ${billing.commissionPercent}%${billing.planCode === "taster" ? " (Listing only via WhatsApp leads)" : " on completed online orders"}
She Agent assistant: included under fair use
Subscription Start Date: ${startDate}

3. Vendor Eligibility & FSSAI Compliance
The Vendor confirms that FSSAI Licence ${details.fssaiNumber.trim()} (expiring ${details.fssaiExpiry.trim()}) is valid and active, and agrees to maintain timely renewal. Sheplates may suspend listings if compliance lapses.

4. Order Fulfilment, Cancellations & Settlements
Orders placed via Sheplates must be fulfilled within committed time slots using verified handover codes. Settlements are processed weekly (every Wednesday for completed Monday-Sunday orders), subject to agreed commissions, refunds, and applicable deductions.

5. Data Privacy, AI Insights & Intellectual Property
Customer information is used solely for order fulfilment in compliance with applicable Indian laws. Platform software and branding remain the property of Sheplates.

6. Term, Plan Changes & Termination
This Agreement takes effect on ${todayDate} and applies to the ${billing.planName} (${cyclePhrase}) plan from ${startDate}. Upgrades take effect immediately upon payment confirmation; downgrades take effect from the 1st of the following calendar month. Either party may terminate subject to applicable notice and settlement of outstanding dues.

7. Governing Law & Jurisdiction
Governed by the laws of India, with exclusive jurisdiction of the courts in Chennai, Tamil Nadu.

Vendor Declaration:
I, ${details.ownerName.trim()} (${details.ownerRole || "Authorised Representative"}) of ${details.businessName.trim()}, confirm that I have read, understood, and agree to the Sheplates Vendor Partnership Agreement and Terms & Conditions (v${version}) on ${todayDate}.`;

  return {
    title: "Sheplates Vendor Partnership Agreement & Terms",
    version,
    text,
    fields,
    fingerprint: computeAgreementFingerprint(details, planCode, version, billingCycle),
  };
}

export function canReachOnboardingStatus(
  current: VendorOnboardingStatus,
  required: VendorOnboardingStatus,
): boolean {
  return ONBOARDING_STATUS_ORDER.indexOf(current) >= ONBOARDING_STATUS_ORDER.indexOf(required);
}

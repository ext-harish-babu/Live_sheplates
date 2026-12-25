/**
 * Authoritative billing & accounting mapper between Sheplates PostgreSQL tables and Zoho Books v3 modules.
 *
 * Design principles:
 * 1. Sheplates remains the source of truth for invoice numbers (`order_invoices.invoice_no`),
 *    billing formats (Bill of Supply, Receipt, Tax Invoice, Section 9(5)), HSN/SAC codes, and totals.
 * 2. Marketplace GMV is NEVER classified wholesale as Sheplates revenue:
 *    - Vendor Subscriptions & P0 Taster Fees = 100% Platform B2B Revenue + 18% GST.
 *    - Customer Orders / Food Drops / Weekly Plans separate gross collection, platform commission,
 *      delivery pass-through, vendor payout liability, and Section 9(5) vs Vendor GST.
 * 3. Unapproved flows (Customer Orders live posting, Refunds/Credit Notes, Weekly Vendor Payouts,
 *    and Razorpay Fee bills) remain gated/disabled until explicit Founder & CA confirmation.
 */

import { roundCurrency, inrToPaise } from "./billing.ts";
import { hsnFor } from "./invoice.ts";
import { getBillingCycleMeta, getPlanLimits, normalizeBillingCycle, normalizePlanCode } from "./plans.ts";

export type ZohoBillingTransactionType =
  | "vendor_subscription"
  | "p0_activation"
  | "customer_order"
  | "food_drop_order"
  | "weekly_schedule_order"
  | "customer_refund"
  | "vendor_settlement";

export type ZohoInvoiceFormatKind =
  | "bill_of_supply"
  | "receipt"
  | "tax_invoice"
  | "section_9_5"
  | "subscription_invoice"
  | "p0_activation_invoice"
  | "pending_approval";

export type ZohoLineItemPayload = {
  name: string;
  description: string;
  hsn_or_sac?: string;
  quantity: number;
  rate: number;
  discount?: number;
  tax_percentage?: number;
  tax_name?: string;
  account_name: string;
};

export type ZohoMappedContact = {
  entityType: "vendor" | "customer";
  entityId: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  companyName?: string;
  legalName?: string;
  billingAddress?: string;
  gstTreatment: "business_gst" | "business_none" | "consumer";
  gstin?: string;
  placeOfSupplyStateCode?: string;
};

export type ZohoMappedBillingRecord = {
  idempotencyKey: string;
  sourceTable:
    | "vendor_subscription_payments"
    | "p0_vendor_payments"
    | "orders"
    | "payment_reversals"
    | "vendor_settlement_statements";
  sourceRecordId: string;
  sourceOrderId?: string | null;
  transactionType: ZohoBillingTransactionType;
  sheplatesInvoiceNumber: string;
  sheplatesInvoiceKind: ZohoInvoiceFormatKind;
  razorpayPaymentId: string;
  razorpayOrderId?: string | null;
  paymentDate: string; // YYYY-MM-DD (Asia/Kolkata)
  contact: ZohoMappedContact;
  currency: "INR";
  grossAmountInr: number;
  platformRevenueInr: number;
  vendorPayableInr: number;
  taxAmountInr: number;
  discountAmountInr: number;
  deliveryFeeInr: number;
  gstMode: "none" | "vendor" | "platform" | "platform_subscription";
  sacHsnCode: string;
  lineItems: ZohoLineItemPayload[];
  notes: string[];
  approvalRequired: boolean;
  approvalReason?: string;
  sendInvoiceEmail: false; // Explicitly disabled unless later approved
  metadata: Record<string, unknown>;
};

export type ZohoMappingCatalogEntry = {
  sheplatesType: string;
  sourceTables: string[];
  invoiceFormats: string[];
  zohoModules: string[];
  revenueAndTaxTreatment: string;
  phase2MockSyncEnabled: boolean;
  requiresFounderOrCaApproval: boolean;
  pendingDecisions: string[];
};

export const ZOHO_ACCOUNTING_MAPPING_CATALOG: readonly ZohoMappingCatalogEntry[] = [
  {
    sheplatesType: "Vendor Subscription Payments (Crave / Thrive / Crown — Onboarding, Renewal, Plan/Cycle Change)",
    sourceTables: ["vendor_subscription_payments", "vendors", "vendor_plans"],
    invoiceFormats: ["Tax Invoice (B2B Platform SaaS/Listing)"],
    zohoModules: ["Contacts (Vendor)", "Sales Invoices", "Customer Payments"],
    revenueAndTaxTreatment:
      "100% of base_amount_inr is Sheplates subscription revenue; 18% GST (gst_amount_inr) credited to Output GST (CGST/SGST or IGST by vendor state). Carries plan code, billing cycle, period_start & period_end.",
    phase2MockSyncEnabled: true,
    requiresFounderOrCaApproval: true,
    pendingDecisions: [
      "Confirm Zoho Income Account name (e.g. 'Platform Subscription Revenue') and SAC code (998314 vs 998599).",
      "Confirm GST Place-of-Supply rule (Vendor GSTIN state vs Sheplates Tamil Nadu code 33) when vendor is outside Tamil Nadu.",
    ],
  },
  {
    sheplatesType: "P0 Connect / Taster Activation Fees",
    sourceTables: ["p0_vendor_payments", "vendors"],
    invoiceFormats: ["Tax Invoice (B2B Activation Fee)"],
    zohoModules: ["Contacts (Vendor)", "Sales Invoices", "Customer Payments"],
    revenueAndTaxTreatment:
      "100% of base_amount_inr is Sheplates activation/listing fee revenue + 18% GST (gst_amount_inr).",
    phase2MockSyncEnabled: true,
    requiresFounderOrCaApproval: true,
    pendingDecisions: [
      "Confirm whether Taster Activation Fee posts to the same Subscription Revenue account or a separate 'Onboarding & Listing Fees' ledger.",
    ],
  },
  {
    sheplatesType: "Customer Food Orders, Food Drops & Weekly Meal Plan Orders",
    sourceTables: ["orders", "order_items", "order_invoices", "payments", "vendors"],
    invoiceFormats: [
      "Bill of Supply (gst_mode='none')",
      "Tax Invoice (gst_mode='vendor')",
      "Special Tax Invoice Section 9(5) (gst_mode='platform', SAC 996331)",
      "Receipt (scheduled order coverage)",
    ],
    zohoModules: ["Contacts (Customer)", "Sales Invoices (or Commission/Clearing Entry)", "Customer Payments"],
    revenueAndTaxTreatment:
      "Separates gross customer_total, platform commission_amount (0% on Taster), delivery_fee pass-through (100% vendor, 0% commission), vendor_payout liability, and Section 9(5) ECO GST (SAC 996331) vs Vendor GST.",
    phase2MockSyncEnabled: false,
    requiresFounderOrCaApproval: true,
    pendingDecisions: [
      "Choose whether Zoho Books records (a) full pass-through Sales Invoice + Vendor Bill liability or (b) Marketplace Clearing + Commission Tax Invoice only.",
      "Confirm CA treatment for Section 9(5) ECO GST liability (SAC 996331) payable via GSTR-3B vs vendor-collected GST.",
      "Confirm whether GST (18%) applies on Sheplates' platform commission (currently settlementCommissionGstPercent defaults to 0).",
    ],
  },
  {
    sheplatesType: "Customer Refunds & Cancellations",
    sourceTables: ["cancellation_requests", "payment_reversals"],
    invoiceFormats: ["Credit Note (Hold / Disabled)"],
    zohoModules: ["Credit Notes", "Refunds"],
    revenueAndTaxTreatment:
      "Held & disabled in Phase 2 (`ZOHO_SYNC_REFUNDS_AND_PAYOUTS=false`). Refund policy distinguishes pre-acceptance full refund vs partial cancellation_fee.",
    phase2MockSyncEnabled: false,
    requiresFounderOrCaApproval: true,
    pendingDecisions: [
      "Confirm Credit Note attribution (food refund vs delivery/Section 9(5) GST reversal) before enabling refund sync.",
    ],
  },
  {
    sheplatesType: "Weekly Vendor Payouts & Razorpay Gateway Fees",
    sourceTables: ["vendor_settlement_statements", "vendor_statement_orders"],
    invoiceFormats: ["Vendor Settlement Statement PDF (Wednesday Payout)"],
    zohoModules: ["Bills / Vendor Payments", "Expenses (Razorpay MDR + GST)"],
    revenueAndTaxTreatment:
      "Held & disabled in Phase 2 (`ZOHO_SYNC_REFUNDS_AND_PAYOUTS=false`). Weekly Wednesday payout equals food + delivery + vendor GST - commission - adjustments.",
    phase2MockSyncEnabled: false,
    requiresFounderOrCaApproval: true,
    pendingDecisions: [
      "Confirm Wednesday settlement bank clearing ledger & TDS applicability (Section 194-O).",
      "Confirm Razorpay MDR (~2% + 18% GST) recording from Razorpay Settlement Reports vs webhook deduction.",
    ],
  },
] as const;

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function formatIstIsoDate(isoOrDate?: string | null): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function cleanGstin(raw?: string | null): string | undefined {
  const clean = String(raw || "").trim().toUpperCase();
  return GSTIN_REGEX.test(clean) ? clean : undefined;
}

const GST_PREFIX_TO_ZOHO_STATE: Record<string, string> = {
  "01": "JK",
  "02": "HP",
  "03": "PB",
  "04": "CH",
  "05": "UK",
  "06": "HR",
  "07": "DL",
  "08": "RJ",
  "09": "UP",
  "10": "BR",
  "11": "SK",
  "12": "AR",
  "13": "NL",
  "14": "MN",
  "15": "MZ",
  "16": "TR",
  "17": "ML",
  "18": "AS",
  "19": "WB",
  "20": "JH",
  "21": "OR",
  "22": "CT",
  "23": "MP",
  "24": "GJ",
  "26": "DN",
  "27": "MH",
  "28": "AP",
  "29": "KA",
  "30": "GA",
  "31": "LD",
  "32": "KL",
  "33": "TN",
  "34": "PY",
  "35": "AN",
  "36": "TS",
  "37": "AP",
  "38": "LA",
};

export function resolveZohoPlaceOfSupply(gstin?: string | null, fallbackStateCode = "TN"): string {
  const validGstin = cleanGstin(gstin);
  if (validGstin) {
    const mapped = GST_PREFIX_TO_ZOHO_STATE[validGstin.slice(0, 2)];
    if (mapped) return mapped;
  }
  return fallbackStateCode;
}

export function isPhase3LiveInvoiceEligible(sourceTable: string, transactionType: string): boolean {
  return (
    (sourceTable === "vendor_subscription_payments" && transactionType === "vendor_subscription") ||
    (sourceTable === "p0_vendor_payments" && transactionType === "p0_activation")
  );
}

export function formatSubscriptionInvoiceTypeLabel(changeType?: string | null): string {
  const c = String(changeType || "onboarding").toLowerCase();
  if (c === "renewal") return "Subscription Renewal Invoice";
  if (c === "upgrade") return "Subscription Upgrade Invoice";
  if (c === "downgrade") return "Subscription Downgrade Invoice";
  if (c === "cycle_change") return "Billing Cycle Change Invoice";
  return "Vendor Onboarding Subscription Invoice";
}

export function validateZohoInvoiceAmountMatch(
  expectedTotalInr: number,
  zohoTotalInr: number,
  toleranceInr = 0.05,
): { matched: boolean; differenceInr: number } {
  const diff = roundCurrency(Math.abs(Number(zohoTotalInr || 0) - Number(expectedTotalInr || 0)));
  return { matched: diff <= toleranceInr, differenceInr: diff };
}

export type VendorSubscriptionBillingInput = {
  paymentId: string;
  vendorId: string;
  vendorName: string;
  legalBusinessName?: string | null;
  tradeName?: string | null;
  billingAddress?: string | null;
  gstRegistered?: boolean | null;
  vendorEmail?: string | null;
  vendorPhone?: string | null;
  vendorGstin?: string | null;
  planCode: string;
  billingCycle?: string | null;
  changeType?: string | null;
  baseAmountInr: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  razorpayPaymentId: string;
  razorpayOrderId?: string | null;
  paymentReference?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  paidAt?: string | null;
  revenueAccountName?: string;
};

export function mapVendorSubscriptionBillingToZoho(
  input: VendorSubscriptionBillingInput,
): ZohoMappedBillingRecord {
  const planCode = normalizePlanCode(input.planCode);
  const planName = getPlanLimits(planCode).name;
  const cycle = normalizeBillingCycle(input.billingCycle);
  const cycleMeta = getBillingCycleMeta(cycle);
  const baseInr = roundCurrency(Math.max(0, Number(input.baseAmountInr || 0)));
  const gstInr = roundCurrency(Math.max(0, Number(input.gstAmountInr || 0)));
  const totalInr = roundCurrency(Math.max(0, Number(input.totalAmountInr || baseInr + gstInr)));
  const gstPct = roundCurrency(Number.isFinite(Number(input.gstPercent)) ? Number(input.gstPercent) : 18);
  const gstin = cleanGstin(input.vendorGstin);

  // Verify paise reconciliation without altering stored Sheplates amounts
  const expectedTotalPaise = inrToPaise(baseInr) + inrToPaise(gstInr);
  const actualTotalPaise = inrToPaise(totalInr);
  const roundingDiffInr = roundCurrency((actualTotalPaise - expectedTotalPaise) / 100);

  const invoiceRef =
    (input.paymentReference || "").trim() ||
    `SUB-${input.paymentId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 20).toUpperCase()}`;
  const startLabel = input.periodStart ? formatIstIsoDate(input.periodStart) : "TBD";
  const endLabel = input.periodEnd ? formatIstIsoDate(input.periodEnd) : "TBD";
  const changeLabel = String(input.changeType || "onboarding").replace(/_/g, " ");
  const invoiceTypeLabel = formatSubscriptionInvoiceTypeLabel(input.changeType);
  const sacCode = "998314";
  const tradeOrDisplayName = (input.tradeName || input.vendorName || "").trim() || `Vendor ${input.vendorId.slice(0, 8)}`;
  const legalName = (input.legalBusinessName || tradeOrDisplayName).trim();
  const billingAddress = (input.billingAddress || "").trim() || undefined;
  const isGstRegistered = Boolean(gstin || input.gstRegistered);
  const placeOfSupplyCode = resolveZohoPlaceOfSupply(gstin, "TN");

  return {
    idempotencyKey: `vendor_subscription:${input.paymentId}`,
    sourceTable: "vendor_subscription_payments",
    sourceRecordId: input.paymentId,
    sourceOrderId: null,
    transactionType: "vendor_subscription",
    sheplatesInvoiceNumber: invoiceRef,
    sheplatesInvoiceKind: "subscription_invoice",
    razorpayPaymentId: input.razorpayPaymentId,
    razorpayOrderId: input.razorpayOrderId || null,
    paymentDate: formatIstIsoDate(input.paidAt),
    contact: {
      entityType: "vendor",
      entityId: input.vendorId,
      contactName: tradeOrDisplayName,
      contactEmail: input.vendorEmail?.trim() || undefined,
      contactPhone: input.vendorPhone?.trim() || undefined,
      companyName: legalName,
      legalName,
      billingAddress,
      gstTreatment: gstin ? "business_gst" : "business_none",
      gstin,
      placeOfSupplyStateCode: placeOfSupplyCode,
    },
    currency: "INR",
    grossAmountInr: totalInr,
    platformRevenueInr: baseInr,
    vendorPayableInr: 0,
    taxAmountInr: gstInr,
    discountAmountInr: 0,
    deliveryFeeInr: 0,
    gstMode: "platform_subscription",
    sacHsnCode: sacCode,
    lineItems: [
      {
        name: `Sheplates ${planName} Plan (${cycleMeta.label})`,
        description: `${invoiceTypeLabel} · Plan: ${planName} | Billing Cycle: ${cycleMeta.label} (${cycleMeta.durationLabel}) | Change: ${changeLabel} | Period: ${startLabel} to ${endLabel}`,
        hsn_or_sac: sacCode,
        quantity: 1,
        rate: baseInr,
        tax_percentage: gstPct,
        tax_name: `GST ${gstPct}%`,
        account_name: input.revenueAccountName || "Sheplates Subscription Revenue",
      },
    ],
    notes: [
      `Sheplates Invoice Number: ${invoiceRef}`,
      `Razorpay Payment Reference: ${input.razorpayPaymentId}`,
      `Plan: ${planName} (${cycleMeta.label}) · Period: ${startLabel} to ${endLabel}`,
      ...(Math.abs(roundingDiffInr) > 0 ? [`Rounding adjustment note: ₹${roundingDiffInr.toFixed(2)}`] : []),
    ],
    approvalRequired: false,
    sendInvoiceEmail: false,
    metadata: {
      vendorName: tradeOrDisplayName,
      legalBusinessName: legalName,
      billingAddress: billingAddress || null,
      gstRegistered: isGstRegistered,
      gstin: gstin || null,
      placeOfSupplyCode,
      invoiceTypeLabel,
      planCode,
      planName,
      billingCycle: cycle,
      periodStart: input.periodStart || null,
      periodEnd: input.periodEnd || null,
      changeType: input.changeType || "onboarding",
      sacCode,
      baseAmountInr: baseInr,
      gstPercent: gstPct,
      gstAmountInr: gstInr,
      totalAmountInr: totalInr,
      roundingDiffInr,
    },
  };
}

export type P0ActivationBillingInput = {
  paymentId: string;
  vendorId: string;
  vendorName: string;
  legalBusinessName?: string | null;
  tradeName?: string | null;
  billingAddress?: string | null;
  gstRegistered?: boolean | null;
  vendorGstin?: string | null;
  businessEmail?: string | null;
  contactPhone?: string | null;
  planCode?: string | null;
  paymentReference: string;
  baseAmountInr: number;
  gstPercent: number;
  gstAmountInr: number;
  totalAmountInr: number;
  razorpayPaymentId: string;
  razorpayOrderId?: string | null;
  paidAt?: string | null;
  revenueAccountName?: string;
};

export function mapP0ActivationBillingToZoho(input: P0ActivationBillingInput): ZohoMappedBillingRecord {
  const planCode = normalizePlanCode(input.planCode || "taster");
  const planName = getPlanLimits(planCode).name;
  const baseInr = roundCurrency(Math.max(0, Number(input.baseAmountInr || 0)));
  const gstInr = roundCurrency(Math.max(0, Number(input.gstAmountInr || 0)));
  const totalInr = roundCurrency(Math.max(0, Number(input.totalAmountInr || baseInr + gstInr)));
  const gstPct = roundCurrency(Number.isFinite(Number(input.gstPercent)) ? Number(input.gstPercent) : 18);
  const sacCode = "998314";
  const gstin = cleanGstin(input.vendorGstin);
  const tradeOrDisplayName = (input.tradeName || input.vendorName || "").trim() || `Taster Vendor ${input.vendorId.slice(0, 8)}`;
  const legalName = (input.legalBusinessName || tradeOrDisplayName).trim();
  const billingAddress = (input.billingAddress || "").trim() || undefined;
  const isGstRegistered = Boolean(gstin || input.gstRegistered);
  const placeOfSupplyCode = resolveZohoPlaceOfSupply(gstin, "TN");

  return {
    idempotencyKey: `p0_activation:${input.paymentId}`,
    sourceTable: "p0_vendor_payments",
    sourceRecordId: input.paymentId,
    sourceOrderId: null,
    transactionType: "p0_activation",
    sheplatesInvoiceNumber: input.paymentReference,
    sheplatesInvoiceKind: "p0_activation_invoice",
    razorpayPaymentId: input.razorpayPaymentId,
    razorpayOrderId: input.razorpayOrderId || null,
    paymentDate: formatIstIsoDate(input.paidAt),
    contact: {
      entityType: "vendor",
      entityId: input.vendorId,
      contactName: tradeOrDisplayName,
      contactEmail: input.businessEmail?.trim() || undefined,
      contactPhone: input.contactPhone?.trim() || undefined,
      companyName: legalName,
      legalName,
      billingAddress,
      gstTreatment: gstin ? "business_gst" : "business_none",
      gstin,
      placeOfSupplyStateCode: placeOfSupplyCode,
    },
    currency: "INR",
    grossAmountInr: totalInr,
    platformRevenueInr: baseInr,
    vendorPayableInr: 0,
    taxAmountInr: gstInr,
    discountAmountInr: 0,
    deliveryFeeInr: 0,
    gstMode: "platform_subscription",
    sacHsnCode: sacCode,
    lineItems: [
      {
        name: `Sheplates Taster Listing Fee (${planName})`,
        description: `P0 Connect / Taster Vendor activation & listing fee · Ref ${input.paymentReference}`,
        hsn_or_sac: sacCode,
        quantity: 1,
        rate: baseInr,
        tax_percentage: gstPct,
        tax_name: `GST ${gstPct}%`,
        account_name: input.revenueAccountName || "Sheplates Taster Activation Fees",
      },
    ],
    notes: [
      `Sheplates Invoice Reference: ${input.paymentReference}`,
      `Razorpay Payment Reference: ${input.razorpayPaymentId}`,
    ],
    approvalRequired: false,
    sendInvoiceEmail: false,
    metadata: {
      vendorName: tradeOrDisplayName,
      legalBusinessName: legalName,
      billingAddress: billingAddress || null,
      gstRegistered: isGstRegistered,
      gstin: gstin || null,
      placeOfSupplyCode,
      invoiceTypeLabel: "Taster (P0) Activation Fee Invoice",
      planCode,
      planName,
      billingCycle: "one_time",
      vendorKind: "p0_connect",
      sacCode,
      baseAmountInr: baseInr,
      gstPercent: gstPct,
      gstAmountInr: gstInr,
      totalAmountInr: totalInr,
    },
  };
}

export type CustomerOrderBillingInput = {
  orderId: string;
  orderNumber: string;
  sheplatesInvoiceNumber?: string | null;
  customerId: string;
  customerName?: string | null;
  customerEmail?: string | null;
  vendorId: string;
  vendorName?: string | null;
  vendorCategory?: string | null;
  scheduleId?: string | null;
  foodDropId?: string | null;
  gstMode: "none" | "vendor" | "platform";
  gstRatePercent: number;
  subtotalInr: number;
  gstAmountInr: number;
  deliveryFeeInr: number;
  discountAmountInr: number;
  totalAmountInr: number;
  commissionPercent: number;
  commissionAmountInr: number;
  vendorPayoutInr: number;
  razorpayPaymentId: string;
  razorpayOrderId?: string | null;
  paidAt?: string | null;
  items: Array<{
    name: string;
    quantity: number;
    customerPrice: number;
    hsnCode?: string | null;
  }>;
  customerOrdersSyncEnabled?: boolean;
};

export function mapCustomerOrderBillingToZoho(input: CustomerOrderBillingInput): ZohoMappedBillingRecord {
  const txType: ZohoBillingTransactionType = input.foodDropId
    ? "food_drop_order"
    : input.scheduleId
      ? "weekly_schedule_order"
      : "customer_order";

  const gstMode = input.gstMode;
  const gstInr = roundCurrency(Math.max(0, Number(input.gstAmountInr || 0)));
  const invoiceKind: ZohoInvoiceFormatKind =
    gstMode === "platform"
      ? "section_9_5"
      : gstMode === "vendor" && gstInr > 0
        ? "tax_invoice"
        : "bill_of_supply";

  const category = String(input.vendorCategory || "");
  const defaultHsn = gstMode === "platform" ? "996331" : hsnFor(category);
  const safeItems = Array.isArray(input.items) ? input.items : [];
  const itemHsns = safeItems.map((i) => String(i.hsnCode || "").trim()).filter(Boolean);
  const sacHsnCode = gstMode === "platform" ? "996331" : itemHsns[0] || defaultHsn;

  const grossInr = roundCurrency(Math.max(0, Number(input.totalAmountInr || 0)));
  const commissionInr = roundCurrency(Math.max(0, Number(input.commissionAmountInr || 0)));
  const deliveryInr = roundCurrency(Math.max(0, Number(input.deliveryFeeInr || 0)));
  const discountInr = roundCurrency(Math.max(0, Number(input.discountAmountInr || 0)));
  const vendorPayableInr = roundCurrency(Math.max(0, Number(input.vendorPayoutInr || 0)));

  const lineItems: ZohoLineItemPayload[] = safeItems.map((item) => ({
    name: item.name,
    description: `${gstMode === "platform" ? "Section 9(5) ECO Supply · " : ""}${input.vendorName || "Vendor"} (${input.orderNumber})`,
    hsn_or_sac: String(item.hsnCode || "").trim() || sacHsnCode,
    quantity: Math.max(0.001, Number(item.quantity || 1)),
    rate: roundCurrency(Math.max(0, Number(item.customerPrice || 0))),
    tax_percentage: gstMode === "none" ? 0 : roundCurrency(Number(input.gstRatePercent || 0)),
    tax_name: gstMode === "platform" ? `CGST+SGST ${input.gstRatePercent}% (Sec 9(5))` : gstMode === "vendor" ? `Vendor GST ${input.gstRatePercent}%` : "Exempt / Unregistered",
    account_name: gstMode === "platform" ? "Marketplace Collections (Section 9(5) Clearing)" : "Marketplace Escrow Collections (Vendor Clearing)",
  }));

  if (deliveryInr > 0) {
    lineItems.push({
      name: "Delivery charges (Vendor pass-through)",
      description: `Paid 100% to ${input.vendorName || "vendor"} (0% commission)`,
      hsn_or_sac: sacHsnCode,
      quantity: 1,
      rate: deliveryInr,
      tax_percentage: 0,
      account_name: "Vendor Delivery Pass-Through Clearing",
    });
  }

  const approvalRequired = !input.customerOrdersSyncEnabled;

  return {
    idempotencyKey: `customer_order:${input.orderId}`,
    sourceTable: "orders",
    sourceRecordId: input.orderId,
    sourceOrderId: input.orderId,
    transactionType: txType,
    sheplatesInvoiceNumber: (input.sheplatesInvoiceNumber || "").trim() || input.orderNumber,
    sheplatesInvoiceKind: invoiceKind,
    razorpayPaymentId: input.razorpayPaymentId,
    razorpayOrderId: input.razorpayOrderId || null,
    paymentDate: formatIstIsoDate(input.paidAt),
    contact: {
      entityType: "customer",
      entityId: input.customerId,
      contactName: input.customerName?.trim() || `Customer ${input.customerId.slice(0, 8)}`,
      contactEmail: input.customerEmail?.trim() || undefined,
      gstTreatment: "consumer",
      placeOfSupplyStateCode: "33",
    },
    currency: "INR",
    grossAmountInr: grossInr,
    // CRITICAL: Never classify full marketplace GMV as Sheplates revenue!
    platformRevenueInr: commissionInr,
    vendorPayableInr,
    taxAmountInr: gstInr,
    discountAmountInr: discountInr,
    deliveryFeeInr: deliveryInr,
    gstMode,
    sacHsnCode,
    lineItems,
    notes: [
      `Sheplates Order: ${input.orderNumber} (${invoiceKind})`,
      `Sheplates Invoice No: ${(input.sheplatesInvoiceNumber || "").trim() || "Generated on demand"}`,
      `Gross Collection: ₹${grossInr.toFixed(2)} | Commission Revenue: ₹${commissionInr.toFixed(2)} | Vendor Payable: ₹${vendorPayableInr.toFixed(2)} | GST (${gstMode}): ₹${gstInr.toFixed(2)}`,
      ...(gstMode === "platform" ? ["Section 9(5) ECO food service supply (SAC 996331) — GST liability on Sheplates."] : []),
    ],
    approvalRequired,
    approvalReason: approvalRequired
      ? "Customer marketplace order ledger mapping awaits founder/accountant sign-off (ZOHO_SYNC_CUSTOMER_ORDERS=false)."
      : undefined,
    sendInvoiceEmail: false,
    metadata: {
      orderNumber: input.orderNumber,
      vendorId: input.vendorId,
      vendorName: input.vendorName || null,
      scheduleId: input.scheduleId || null,
      foodDropId: input.foodDropId || null,
      commissionPercent: input.commissionPercent,
      gstRatePercent: input.gstRatePercent,
      subtotalInr: roundCurrency(input.subtotalInr),
    },
  };
}

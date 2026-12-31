import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  VENDOR_TYPES,
  BUSINESS_ENTITIES,
  PREMISES_OWNERSHIP_OPTIONS,
  FSSAI_LICENCE_TYPES,
  GST_SUPPLY_TYPES,
  allowedBusinessEntitiesForVendorType,
  vendorTypeToMarketplaceCategory,
  requiresAdminSpecialReview,
  formatLifecycleStage,
  isVendorActivatedForOperations,
  defaultSupplyTypeForVendorType,
  canReachOnboardingStatus,
  calculatePlanBilling,
  buildFilledAgreement,
} from "../lib/vendor-onboarding-config.ts";
import {
  COMPLIANCE_DOCS,
  GOV_ID_TYPES,
  getComplianceDocSpecs,
  getRequiredComplianceKeys,
  getSupportingPremisesProofChoices,
  validateGstPanConsistency,
  emailFieldProblem,
  phoneFieldProblem,
  fssaiClassificationAdvisory,
  maskAadhaarForStorage,
  documentEntry,
  EMPTY_COMPLIANCE_FIELDS,
  CONFIDENTIAL_DOCUMENT_RETENTION_POLICY,
} from "../lib/vendor-compliance.ts";
import {
  CATALOGUE_TEMPLATE_CSV,
  readCatalogueText,
  rowProblems,
  validateProductGstFields,
  parseGstRateInput,
  normalizeHsnCode,
} from "../lib/catalogue-import.ts";
import {
  verifyRazorpayCheckoutSignature,
  verifyRazorpayPaymentLinkSignature,
  confirmVendorSubscriptionPayment,
} from "../lib/vendor-subscription-server.ts";
import { signAwsSesRequest } from "../lib/email/transport.ts";
import { extractNotificationType, resolveNotificationTarget } from "../lib/notification-router.ts";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function createMockSupabase(initialState) {
  const state = {
    vendor_subscription_payments: [...(initialState.vendor_subscription_payments || [])],
    vendors: [...(initialState.vendors || [])],
    vendor_onboarding_drafts: [...(initialState.vendor_onboarding_drafts || [])],
    profiles: [...(initialState.profiles || [])],
    notifications: [...(initialState.notifications || [])],
    vendor_plans: [...(initialState.vendor_plans || [])],
    vendor_agreement_records: [...(initialState.vendor_agreement_records || [])],
    vendor_plan_changes: [...(initialState.vendor_plan_changes || [])],
    audit_logs: [...(initialState.audit_logs || [])],
  };

  const makeChain = (table) => {
    const filters = [];
    let neqFilter = null;
    let inFilter = null;
    let limitCount = Infinity;
    let pendingUpdate = null;

    const applyFilters = (rows) =>
      rows.filter((row) => {
        for (const [k, v] of filters) {
          if (row[k] !== v) return false;
        }
        if (neqFilter && row[neqFilter[0]] === neqFilter[1]) return false;
        if (inFilter && !inFilter[1].includes(row[inFilter[0]])) return false;
        return true;
      });

    const api = {
      select() {
        if (pendingUpdate) {
          const matched = applyFilters(state[table] || []);
          for (const row of matched) Object.assign(row, pendingUpdate);
          pendingUpdate = null;
          return {
            maybeSingle: async () => ({ data: matched[0] || null, error: null }),
          };
        }
        return api;
      },
      update(patch) {
        pendingUpdate = patch;
        return api;
      },
      insert(payload) {
        const rows = Array.isArray(payload) ? payload : [payload];
        for (const r of rows) state[table].push({ id: `${table}-${state[table].length + 1}`, ...r });
        return Promise.resolve({ data: rows, error: null });
      },
      eq(k, v) {
        filters.push([k, v]);
        return api;
      },
      neq(k, v) {
        neqFilter = [k, v];
        return api;
      },
      in(k, vals) {
        inFilter = [k, vals];
        return api;
      },
      limit(n) {
        limitCount = n;
        return api;
      },
      async single() {
        const rows = applyFilters(state[table] || []).slice(0, limitCount);
        if (pendingUpdate) {
          for (const row of rows) Object.assign(row, pendingUpdate);
          pendingUpdate = null;
        }
        if (!rows.length) {
          return { data: null, error: { code: "PGRST116", message: "Row not found" } };
        }
        return { data: rows[0], error: null };
      },
      async maybeSingle() {
        const rows = applyFilters(state[table] || []).slice(0, limitCount);
        if (pendingUpdate) {
          for (const row of rows) Object.assign(row, pendingUpdate);
          pendingUpdate = null;
        }
        return { data: rows[0] || null, error: null };
      },
      then(resolve) {
        const rows = applyFilters(state[table] || []).slice(0, limitCount);
        if (pendingUpdate) {
          for (const row of rows) Object.assign(row, pendingUpdate);
          pendingUpdate = null;
        }
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return api;
  };

  return {
    state,
    from: (table) => makeChain(table),
  };
}

test("Phase 3: All 12 Vendor Types x 6 Business Entities matrix & Admin special review triggers", () => {
  assert.equal(VENDOR_TYPES.length, 12);
  assert.equal(BUSINESS_ENTITIES.length, 6);
  assert.equal(PREMISES_OWNERSHIP_OPTIONS.length, 3);
  assert.equal(FSSAI_LICENCE_TYPES.length, 4);
  assert.equal(GST_SUPPLY_TYPES.length, 3);

  for (const vt of ["Home Chef", "Home Baker"]) {
    assert.deepEqual(allowedBusinessEntitiesForVendorType(vt), ["Individual", "Sole Proprietorship"]);
    assert.equal(defaultSupplyTypeForVendorType(vt), "restaurant_services");
  }
  for (const vt of VENDOR_TYPES.filter((t) => t !== "Home Chef" && t !== "Home Baker")) {
    assert.deepEqual(allowedBusinessEntitiesForVendorType(vt), [...BUSINESS_ENTITIES]);
  }
  assert.equal(vendorTypeToMarketplaceCategory("Home Chef"), "Home food");
  assert.equal(vendorTypeToMarketplaceCategory("Home Baker"), "Bakery");
  assert.equal(vendorTypeToMarketplaceCategory("Spices & Papads"), "Groceries");

  assert.equal(requiresAdminSpecialReview("Other", "Owned"), true);
  assert.equal(requiresAdminSpecialReview("Vegetable Shop", "Other / Third-party or Shared Premises"), true);
  assert.equal(requiresAdminSpecialReview("Vegetable Shop", "Owned"), false);
});

test("Phase 3: Conditional document tabs across all entity types, premises ownerships & privacy controls", () => {
  assert.equal(COMPLIANCE_DOCS.some((d) => d.key === "product_information"), false);
  assert.ok(GOV_ID_TYPES.includes("Passport"));
  assert.ok(GOV_ID_TYPES.includes("PAN Card (Personal KYC)"));
  assert.ok(GOV_ID_TYPES.length > 1, "Aadhaar must not be the only Gov ID option");

  assert.deepEqual(
    getRequiredComplianceKeys({ businessEntity: "Individual", premisesOwnership: "Owned", gstRegistered: false }),
    ["pan", "government_id", "address_proof", "bank_details"],
  );
  assert.deepEqual(
    getRequiredComplianceKeys({ businessEntity: "Sole Proprietorship", premisesOwnership: "Rented / Leased", gstRegistered: true }),
    ["pan", "government_id", "address_proof", "premises_supporting_proof", "bank_details", "entity_proof"],
  );
  assert.deepEqual(
    getRequiredComplianceKeys({ businessEntity: "Partnership Firm", premisesOwnership: "Owned", repDesignation: "Authorised Signatory" }),
    ["pan", "government_id", "address_proof", "bank_details", "entity_proof", "rep_authorisation"],
  );
  assert.deepEqual(
    getRequiredComplianceKeys({ businessEntity: "Private Limited Company", premisesOwnership: "Other / Third-party or Shared Premises", repDesignation: "Director" }),
    ["pan", "government_id", "address_proof", "premises_supporting_proof", "bank_details", "entity_incorporation", "entity_moa", "entity_aoa"],
  );
  assert.ok(
    getComplianceDocSpecs({ businessEntity: "LLP", premisesOwnership: "Owned" }).some((s) => s.key === "entity_proof"),
  );

  // Supporting premises choices include GST Certificate only when GST-registered
  assert.ok(getSupportingPremisesProofChoices("Rented / Leased", true).includes("GST Registration Certificate"));
  assert.equal(getSupportingPremisesProofChoices("Rented / Leased", false).includes("GST Registration Certificate"), false);

  // Masked Aadhaar storage & PAN/GSTIN consistency checks
  assert.equal(maskAadhaarForStorage("123456789012"), "XXXX-XXXX-9012");
  const entry = documentEntry("government_id", {
    ...EMPTY_COMPLIANCE_FIELDS,
    govIdType: "Aadhaar Card",
    govIdNumber: "1234 5678 9012",
  });
  assert.equal(entry.documentNumber, "XXXX-XXXX-9012");
  assert.equal(entry.metadata?.maskedAadhaar, true);

  const mismatch = validateGstPanConsistency({
    gstRegistered: true,
    gstin: "33ABCDE1234F1Z5",
    panNumber: "ZZZZZ9999Z",
    legalBusinessName: "Priya Kitchen",
    businessEntity: "Private Limited Company",
  });
  assert.ok(mismatch.errors.some((e) => e.includes("does not match")));
  assert.ok(mismatch.warnings.some((w) => w.includes("'C'")));

  assert.equal(emailFieldProblem("vendor@kitchen.in"), null);
  assert.ok(emailFieldProblem("not-an-email") !== null);
  assert.equal(phoneFieldProblem("+91 9876543210"), null);
  assert.ok(phoneFieldProblem("5123456789") !== null);
  assert.ok(fssaiClassificationAdvisory("12345678901234", "Basic Registration")?.includes("FoSCoS"));
  assert.ok(CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.rules.length >= 4);
});

test("Phase 3: Plan billing, Partnership Agreement fill & onboarding lifecycle gating", () => {
  for (const plan of ["taster", "crave", "thrive", "crown"]) {
    const billing = calculatePlanBilling(plan, 18);
    assert.ok(billing.totalInr >= billing.baseInr);
    assert.equal(billing.totalPaise, Math.round(billing.totalInr * 100));
  }

  const filled = buildFilledAgreement(
    {
      businessName: "Asha Home Kitchen",
      legalBusinessName: "Asha Devi",
      vendorType: "Home Chef",
      businessEntity: "Individual",
      category: "Home food",
      ownerName: "Asha Devi",
      ownerRole: "Proprietor",
      phone: "9876543210",
      email: "asha@example.com",
      address: "12 Gandhi Road, Chennai, 600001",
      radiusKm: 5,
      delivery: true,
      pickup: true,
      fssaiNumber: "22425001000123",
      fssaiExpiry: "2028-12-31",
    },
    "thrive",
    { todayDate: "2026-12-10", startDate: "2026-12-10", agreementVersion: "1.0", gstPercent: 18 },
  );
  assert.ok(filled.text.includes("Asha Home Kitchen"));
  assert.ok(filled.text.includes("Thrive"));
  assert.ok(filled.fingerprint.length >= 64);

  assert.equal(
    formatLifecycleStage({ onboardingStatus: "submitted_for_verification", verificationStatus: "submitted" }),
    "Submitted for Verification",
  );
  assert.equal(
    formatLifecycleStage({ onboardingStatus: "verified_awaiting_payment", verificationStatus: "verified" }),
    "Verified – Awaiting Payment",
  );
  assert.equal(
    formatLifecycleStage({ onboardingStatus: "payment_confirmed_awaiting_activation", verificationStatus: "verified", operationalStatus: "inactive" }),
    "Payment Confirmed – Awaiting Activation",
  );
  assert.equal(
    isVendorActivatedForOperations({ onboardingStatus: "payment_confirmed_awaiting_activation", verificationStatus: "verified", operationalStatus: "inactive" }),
    false,
  );
  assert.equal(
    isVendorActivatedForOperations({ onboardingStatus: "active", verificationStatus: "verified", operationalStatus: "active" }),
    true,
  );
  assert.equal(canReachOnboardingStatus("payment_link_sent", "verified_awaiting_payment"), true);
  assert.equal(canReachOnboardingStatus("submitted_for_verification", "verified_awaiting_payment"), false);
});

test("Phase 3: Razorpay Payment Link signatures, expiry, amount mismatch, duplicate prevention & Operations notification", async () => {
  const secret = "test_rzp_webhook_secret_123";
  const checkoutSig = crypto.createHmac("sha256", secret).update("order_123|pay_456").digest("hex");
  assert.equal(verifyRazorpayCheckoutSignature("order_123", "pay_456", checkoutSig, secret), true);
  assert.equal(verifyRazorpayCheckoutSignature("order_123", "pay_456", `${"0".repeat(checkoutSig.length)}`, secret), false);

  const linkSig = crypto.createHmac("sha256", secret).update("plink_1|ref_1|paid|pay_999").digest("hex");
  assert.equal(verifyRazorpayPaymentLinkSignature("plink_1", "ref_1", "paid", "pay_999", linkSig, secret), true);
  assert.equal(verifyRazorpayPaymentLinkSignature("plink_1", "ref_1", "paid", "pay_other", linkSig, secret), false);

  // 1) Expired link timestamp rejected and marked expired
  const expiredDb = createMockSupabase({
    vendor_subscription_payments: [
      {
        id: "payrow-exp",
        vendor_id: "v-1",
        user_id: "u-1",
        plan_code: "thrive",
        amount_paise: 176882,
        total_amount_inr: 1768.82,
        payment_link_id: "plink_exp",
        change_type: "onboarding",
        status: "pending",
        expires_at: "2025-01-01T00:00:00.000Z",
      },
    ],
  });
  const expRes = await confirmVendorSubscriptionPayment(expiredDb, {
    paymentLinkId: "plink_exp",
    razorpayPaymentId: "pay_x",
    amountPaise: 176882,
  });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.reason, "payment_expired");
  assert.equal(expiredDb.state.vendor_subscription_payments[0].status, "expired");

  // 2) Amount mismatch rejected
  const futureIso = new Date(Date.now() + 86400_000).toISOString();
  const activeMock = createMockSupabase({
    vendor_subscription_payments: [
      {
        id: "payrow-1",
        vendor_id: "v-1",
        user_id: "u-1",
        plan_code: "thrive",
        amount_paise: 176882,
        total_amount_inr: 1768.82,
        payment_link_id: "plink_ok",
        change_type: "onboarding",
        status: "pending",
        expires_at: futureIso,
      },
    ],
    vendors: [{ id: "v-1", name: "Asha Home Kitchen", onboarding_status: "payment_link_sent", verification_status: "verified", operational_status: "inactive" }],
    vendor_onboarding_drafts: [{ id: "d-1", user_id: "u-1", onboarding_status: "payment_link_sent" }],
    vendor_plans: [{ id: "plan-thrive", code: "thrive" }],
    profiles: [{ id: "ops-1", role: "operations" }, { id: "admin-1", role: "admin" }],
  });

  const mismatchRes = await confirmVendorSubscriptionPayment(activeMock, {
    paymentLinkId: "plink_ok",
    razorpayPaymentId: "pay_bad",
    amountPaise: 100,
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.reason, "amount_mismatch");

  // 3) Valid confirmation sets payment_confirmed_awaiting_activation, keeps shop closed, notifies Operations
  const okRes = await confirmVendorSubscriptionPayment(activeMock, {
    paymentLinkId: "plink_ok",
    razorpayPaymentId: "pay_live_001",
    amountPaise: 176882,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.alreadyPaid, false);
  assert.equal(activeMock.state.vendors[0].onboarding_status, "payment_confirmed_awaiting_activation");
  assert.equal(activeMock.state.vendors[0].operational_status, "inactive");
  assert.equal(activeMock.state.vendors[0].store_open_today, false);
  assert.equal(activeMock.state.vendors[0].marketplace_visible, false);
  assert.equal(activeMock.state.notifications.filter((n) => n.kind === "vendor_payment_confirmed").length, 2);

  // 4) Duplicate webhook / second link idempotency check
  const dupRes = await confirmVendorSubscriptionPayment(activeMock, {
    paymentLinkId: "plink_ok",
    razorpayPaymentId: "pay_live_001",
    amountPaise: 176882,
  });
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.alreadyPaid, true);
});

test("Phase 3: Product Catalogue HSN Code & GST Rate validation across manual, bulk CSV and AI rules", () => {
  assert.equal(normalizeHsnCode(" 9963 31 "), "996331");
  assert.equal(validateProductGstFields({ gstRegistered: true, hsnCode: "9963-31", gstRate: 5 }).ok, false);
  assert.deepEqual(parseGstRateInput("0%"), { value: 0 });
  assert.deepEqual(parseGstRateInput(""), { value: null });

  // GST Registered: mandatory HSN (4-8 digits) & numeric GST rate (0% allowed)
  assert.equal(validateProductGstFields({ gstRegistered: true, hsnCode: "996331", gstRate: 0 }).ok, true);
  assert.equal(validateProductGstFields({ gstRegistered: true, hsnCode: "99", gstRate: 5 }).ok, false);
  assert.equal(validateProductGstFields({ gstRegistered: true, hsnCode: "996331", gstRate: null }).ok, false);

  // GST Unregistered: optional fields allowed as null; validated if filled
  const unregOmitted = validateProductGstFields({ gstRegistered: false, hsnCode: "", gstRate: null });
  assert.equal(unregOmitted.ok, true);
  assert.equal(unregOmitted.hsnCode, null);
  assert.equal(unregOmitted.gstRate, null);

  assert.equal(rowProblems({ name: "Idli Pack", price: 60, stock: 10 }, { gstRegistered: true }).length, 2);
  assert.equal(rowProblems({ name: "Idli Pack", price: 60, stock: 10, hsnCode: "996331", gstRate: 0 }, { gstRegistered: true }).length, 0);
  assert.equal(rowProblems({ name: "Idli Pack", price: 60, stock: 10 }, { gstRegistered: false }).length, 0);

  const parsedTemplate = readCatalogueText(CATALOGUE_TEMPLATE_CSV, {
    categories: ["Home food", "Eggs", "Rice & staples"],
    defaultCategory: "Home food",
  });
  assert.equal(parsedTemplate.rows.length, 5);
  assert.equal(parsedTemplate.rows[0].hsnCode, "996331");
  assert.equal(parsedTemplate.rows[0].gstRate, 5);
  assert.equal(parsedTemplate.rows[3].gstRate, 0);
});

test("Phase 3: API RBAC gates, Operations Store/Product lockouts, responsiveness & AWS SES SigV4 transport", () => {
  const flowRoute = read("app/api/vendor/onboarding-flow/route.ts");
  assert.match(flowRoute, /if \(action === "create_payment_link"\)/);
  assert.match(flowRoute, /Payment link can only be generated after Operations verifies the vendor\./);
  assert.match(flowRoute, /if \(action === "activate_vendor"\)/);
  assert.match(flowRoute, /activate_verified_paid_vendor/);
  assert.match(flowRoute, /if \(action === "admin_special_review"\)/);
  assert.match(flowRoute, /Only Super Admin can complete special-case review\./);

  const ui = read("components/sheplates-v3.tsx");
  assert.match(ui, /if \(patch\.openToday === true && !vendorActivated\)/);
  assert.match(ui, /Your payment has been successfully confirmed\. Your store is awaiting final activation by the Operations team\./);
  assert.match(ui, /active: isVendorActivated \? editingProduct\.active : false/);
  assert.match(ui, /lg:grid/);
  assert.match(ui, /lg:hidden/);

  const transportSrc = read("lib/email/transport.ts");
  assert.doesNotMatch(transportSrc, /@aws-sdk\/client-sesv2/);
  const headers = signAwsSesRequest({
    url: "https://email.ap-south-1.amazonaws.com/v2/email/outbound-emails",
    body: JSON.stringify({ test: true }),
    region: "ap-south-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    amzDate: "20261210T120000Z",
  });
  assert.match(headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261210\/ap-south-1\/ses\/aws4_request/);
  assert.equal(headers["x-amz-date"], "20261210T120000Z");

  assert.match(flowRoute, /sync_pending_payments/);
  assert.match(flowRoute, /reconcilePendingRazorpayLinks/);
  assert.match(flowRoute, /fetchRazorpayPaymentLinkOnServer/);
  assert.match(ui, /razorpay_payment_link_id/);
  assert.match(ui, /Check Payment Status/);
  assert.match(ui, /Sync Payment Status/);

  const paymentConfirmedType = extractNotificationType({
    id: "n-1",
    recipient: "admin@sheplates.com",
    recipientRole: "admin",
    kind: "vendor_payment_confirmed",
    title: "Subscription payment confirmed — Ready for activation",
    body: "Vendor paid",
    entityType: "vendor",
    entityId: "ven-123",
  });
  assert.equal(paymentConfirmedType, "vendor_verification_update");
  const routed = resolveNotificationTarget({
    id: "n-1",
    recipient: "admin@sheplates.com",
    recipientRole: "admin",
    kind: "vendor_payment_confirmed",
    title: "Subscription payment confirmed — Ready for activation",
    body: "Vendor paid",
    entityType: "vendor",
    entityId: "ven-123",
  }, { email: "admin@sheplates.com", role: "admin" });
  assert.equal(routed.view, "Vendor verification");
  assert.equal(routed.queryParams?.vendorId, "ven-123");
});

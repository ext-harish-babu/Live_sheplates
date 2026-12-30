import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  allowedBusinessEntitiesForVendorType,
  buildFilledAgreement,
  calculatePlanBilling,
  canReachOnboardingStatus,
  computeAgreementFingerprint,
  formatLifecycleStage,
  getConfigurablePlans,
  isVendorActivatedForOperations,
  requiresAdminSpecialReview,
  validateAgreementDetails,
  vendorTypeToMarketplaceCategory,
} from "../lib/vendor-onboarding-config.ts";
import { confirmVendorSubscriptionPayment, verifyRazorpayCheckoutSignature } from "../lib/vendor-subscription-server.ts";
import { passwordProblem } from "../lib/password-rules.ts";
import fs from "node:fs";

const sampleDetails = {
  businessName: "Kandan Foods",
  category: "Home food",
  ownerName: "Kandan M",
  ownerRole: "Proprietor",
  phone: "9876543210",
  email: "kandan@example.com",
  address: "12 Gandhi Road, RS Puram, Coimbatore, Tamil Nadu, 641002",
  radiusKm: 5,
  delivery: true,
  pickup: true,
  fssaiNumber: "12345678901234",
  fssaiExpiry: "2028-12-31",
};

test("Password rules reject numbers-only passwords and short passwords", () => {
  assert.ok(passwordProblem("12345678"));
  assert.ok(passwordProblem("short"));
  assert.equal(passwordProblem("Vendor@123"), null);
});

test("Missing details block agreement generation", () => {
  const res = validateAgreementDetails({ businessName: "Test Shop" });
  assert.equal(res.ok, false);
  assert.ok(res.missingFields.includes("Vendor full name"));
  assert.ok(res.missingFields.includes("FSSAI licence number"));
});

test("Agreement auto-fill populates all fields with no blank placeholders", () => {
  const filled = buildFilledAgreement(sampleDetails, "thrive", {
    todayDate: "2026-11-30",
    startDate: "2026-11-30",
    agreementVersion: "1.0",
    gstPercent: 18,
  });
  assert.equal(filled.text.includes("____"), false);
  assert.equal(filled.text.includes("Kandan M"), true);
  assert.equal(filled.text.includes("Kandan Foods"), true);
  assert.equal(filled.text.includes("12345678901234"), true);
  assert.equal(filled.text.includes("Thrive"), true);
  assert.equal(filled.text.includes("₹799.00"), true);
  assert.equal(filled.text.includes("Coimbatore - 641002"), true);
});

test("Changing a detail or plan invalidates agreement fingerprint", () => {
  const fp1 = computeAgreementFingerprint(sampleDetails, "crave", "1.0");
  const fp2 = computeAgreementFingerprint({ ...sampleDetails, phone: "9998887776" }, "crave", "1.0");
  const fp3 = computeAgreementFingerprint(sampleDetails, "crown", "1.0");
  assert.notEqual(fp1, fp2);
  assert.notEqual(fp1, fp3);
});

test("Plan configuration includes all 4 plans and GST (AI credits are not sold: the assistant is fair use)", () => {
  const plans = getConfigurablePlans(18);
  assert.deepEqual(plans.map((p) => p.code), ["taster", "crave", "thrive", "crown"]);
  const crown = calculatePlanBilling("crown", 18);
  assert.equal(crown.baseInr, 999);
  assert.equal(crown.gstInr, 179.82);
  assert.equal(crown.totalInr, 1178.82);
  assert.equal(crown.totalPaise, 117882);
  assert.equal("includedAiCredits" in crown, false);
});

test("Onboarding status gating enforces step order", () => {
  assert.equal(canReachOnboardingStatus("registered", "email_verified"), false);
  assert.equal(canReachOnboardingStatus("email_verified", "details_complete"), false);
  assert.equal(canReachOnboardingStatus("details_complete", "plan_selected"), false);
  assert.equal(canReachOnboardingStatus("agreement_signed", "agreement_signed"), true);
  assert.equal(canReachOnboardingStatus("under_review", "details_complete"), true);
});

test("Razorpay checkout signature verification rejects tampered signatures", () => {
  const secret = "rzp_test_secret_123";
  const orderId = "order_123";
  const paymentId = "pay_456";
  const validSig = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  assert.equal(verifyRazorpayCheckoutSignature(orderId, paymentId, validSig, secret), true);
  assert.equal(verifyRazorpayCheckoutSignature(orderId, paymentId, "0".repeat(64), secret), false);
});

test("Vendor Type vs Business Entity conditional matrix and Admin review triggers", () => {
  assert.deepEqual(allowedBusinessEntitiesForVendorType("Home Chef"), ["Individual", "Sole Proprietorship"]);
  assert.deepEqual(allowedBusinessEntitiesForVendorType("Home Baker"), ["Individual", "Sole Proprietorship"]);
  assert.equal(allowedBusinessEntitiesForVendorType("Meat Shop").length, 6);
  assert.equal(allowedBusinessEntitiesForVendorType("Other").length, 6);
  assert.equal(vendorTypeToMarketplaceCategory("Home Baker"), "Bakery");
  assert.equal(vendorTypeToMarketplaceCategory("Home Chef"), "Home food");
  assert.equal(requiresAdminSpecialReview("Other", "Owned"), true);
  assert.equal(requiresAdminSpecialReview("Egg Shop", "Other / Third-party or Shared Premises"), true);
  assert.equal(requiresAdminSpecialReview("Egg Shop", "Owned"), false);
});

test("Lifecycle stage & activation gating keep pre-activation vendors locked and legacy active vendors intact", () => {
  assert.equal(
    formatLifecycleStage({ onboardingStatus: "payment_confirmed_awaiting_activation", verificationStatus: "verified", operationalStatus: "inactive" }),
    "Payment Confirmed – Awaiting Activation",
  );
  assert.equal(
    isVendorActivatedForOperations({ vendorKind: "subscription", onboardingStatus: "payment_confirmed_awaiting_activation", verificationStatus: "verified", operationalStatus: "inactive" }),
    false,
  );
  assert.equal(
    isVendorActivatedForOperations({ vendorKind: "subscription", onboardingStatus: "active", verificationStatus: "verified", operationalStatus: "active" }),
    true,
  );
  // Existing active subscription vendors without new onboarding_status stay active
  assert.equal(
    isVendorActivatedForOperations({ vendorKind: "subscription", onboardingStatus: "live", verificationStatus: "verified", operationalStatus: "active" }),
    true,
  );
});

test("Step 3 Fulfilment Controls removed Operating Duration: 7 hours and Step 6 submits for verification without immediate payment", () => {
  const v3Ui = fs.readFileSync(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(v3Ui, /Operating duration: 7 hours/);
  assert.match(v3Ui, /Your payment has been successfully confirmed\. Your store is awaiting final activation by the Operations team\./);

  const flowUi = fs.readFileSync(new URL("../components/vendor-onboarding-flow.tsx", import.meta.url), "utf8");
  assert.match(flowUi, /Submit for Verification/);
  assert.doesNotMatch(flowUi, /Pay ₹/);
});

test("Subscription payment confirmation moves onboarding to awaiting activation instead of auto-activating", async () => {
  const updates = [];
  const notifications = [];
  const adminStub = {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        limit() { return this; },
        async single() { return this.maybeSingle(); },
        then(resolve) { resolve({ data: [], error: null }); }, // No previously paid subscription
        async maybeSingle() {
          if (table === "vendor_subscription_payments") {
            return {
              data: {
                id: "pay-row-1",
                vendor_id: "ven-1",
                user_id: "usr-1",
                plan_code: "crave",
                change_type: "onboarding",
                amount_paise: 82482,
                base_amount_inr: 699,
                gst_percent: 18,
                gst_amount_inr: 125.82,
                total_amount_inr: 824.82,
                status: "pending",
              },
              error: null,
            };
          }
          if (table === "vendor_plans") return { data: { id: "plan-crave", code: "crave" }, error: null };
          if (table === "vendors") return { data: { name: "Nila Kitchen" }, error: null };
          return { data: null, error: null };
        },
        update(payload) {
          updates.push({ table, payload });
          return {
            eq() { return this; },
            in() { return this; },
            select() { return this; },
            async maybeSingle() {
              return { data: { id: "pay-row-1", ...payload, plan_code: "crave", change_type: "onboarding", vendor_id: "ven-1", user_id: "usr-1", base_amount_inr: 699, gst_percent: 18, gst_amount_inr: 125.82, total_amount_inr: 824.82 }, error: null };
            },
          };
        },
        async insert(payload) {
          if (table === "notifications") notifications.push(...(Array.isArray(payload) ? payload : [payload]));
          return { data: payload, error: null };
        },
      };
    },
    auth: { admin: { async getUserById() { return { data: { user: { email: "vendor@example.com" } } }; } } },
  };
  const res = await confirmVendorSubscriptionPayment(adminStub, { paymentLinkId: "plink_1", razorpayPaymentId: "pay_1", amountPaise: 82482 });
  assert.equal(res.ok, true);
  const vendorUpdate = updates.find((u) => u.table === "vendors");
  assert.equal(vendorUpdate?.payload.onboarding_status, "payment_confirmed_awaiting_activation");
  assert.equal(Date.parse(vendorUpdate.payload.period_end) - Date.parse(vendorUpdate.payload.period_start), 35 * 86400000);
  assert.equal(vendorUpdate?.payload.operational_status, "inactive");
  assert.equal(vendorUpdate?.payload.store_open_today, false);
});

test("Step 2 supports GPS detection, address search, and autocomplete suggestions for Business / Registered Address as well as Principal Operating Address", () => {
  const v3Ui = fs.readFileSync(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
  assert.match(v3Ui, /LocationSuggestions query=\{form\.registeredAddress\}/);
  assert.match(v3Ui, /detectLocation\("registered"\)/);
  assert.match(v3Ui, /locateAddressFor\("registered"\)/);
  assert.match(v3Ui, /detectLocation\("operating"\)/);
  assert.match(v3Ui, /locateAddressFor\("operating"\)/);
  assert.match(v3Ui, /applyAddressLocation/);
});


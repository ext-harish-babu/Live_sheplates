import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  clearLocalCustomerOnboardingDraft,
  clearLocalVendorOnboardingDraft,
  getCustomerOnboardingDraftKey,
  getVendorOnboardingDraftKey,
  loadLocalCustomerOnboardingDraft,
  loadLocalVendorOnboardingDraft,
  mergeCustomerDraftSources,
  saveLocalCustomerOnboardingDraft,
  saveLocalVendorOnboardingDraft,
} from "../lib/onboarding-draft.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

function withMockWindowStorage(fn) {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
    },
  };
  try {
    return fn(store);
  } finally {
    globalThis.window = prevWindow;
  }
}

test("customer onboarding draft keys are user-scoped and persist/restore all typed fields", () => {
  assert.notEqual(
    getCustomerOnboardingDraftKey("cust-a@example.com"),
    getCustomerOnboardingDraftKey("cust-b@example.com"),
  );

  withMockWindowStorage(() => {
    saveLocalCustomerOnboardingDraft("user-1", {
      step: 2,
      address: "24 Park Street, T Nagar, Chennai 600017",
      coords: { lat: 13.0418, lng: 80.2341 },
      household: 4,
      diet: "Vegetarian",
      allergies: ["Peanuts", "Dairy"],
      goals: ["High protein"],
      dislikes: "Mild spice only",
      privateAccount: true,
      termsAccepted: false,
    });

    const loaded = loadLocalCustomerOnboardingDraft("user-1");
    assert.ok(loaded);
    assert.equal(loaded.step, 2);
    assert.equal(loaded.address, "24 Park Street, T Nagar, Chennai 600017");
    assert.equal(loaded.coords.lat, 13.0418);
    assert.equal(loaded.coords.lng, 80.2341);
    assert.equal(loaded.household, 4);
    assert.equal(loaded.diet, "Vegetarian");
    assert.deepEqual(loaded.allergies, ["Peanuts", "Dairy"]);
    assert.deepEqual(loaded.goals, ["High protein"]);
    assert.equal(loaded.dislikes, "Mild spice only");
    assert.equal(loaded.privateAccount, true);

    clearLocalCustomerOnboardingDraft("user-1");
    assert.equal(loadLocalCustomerOnboardingDraft("user-1"), null);
  });
});

test("mergeCustomerDraftSources hydrates incomplete Supabase preferences cleanly and ignores completed profiles", () => {
  const fromIncompleteRemote = mergeCustomerDraftSources({
    localDraft: null,
    remotePreference: {
      address: "10 Anna Salai, Chennai",
      latitude: 13.0604,
      longitude: 80.2496,
      householdSize: 3,
      diet: "Eggetarian",
      allergies: ["Soy"],
      goals: ["Balanced meals"],
      dislikes: "No onion",
      onboardingComplete: false,
    },
  });
  assert.ok(fromIncompleteRemote);
  assert.equal(fromIncompleteRemote.address, "10 Anna Salai, Chennai");
  assert.equal(fromIncompleteRemote.household, 3);
  assert.equal(fromIncompleteRemote.diet, "Eggetarian");

  const alreadyComplete = mergeCustomerDraftSources({
    localDraft: null,
    remotePreference: {
      address: "10 Anna Salai, Chennai",
      latitude: 13.0604,
      longitude: 80.2496,
      onboardingComplete: true,
    },
  });
  assert.equal(alreadyComplete, null);
});

test("vendor onboarding draft save/load/clear restores all steps, entity, GST, phone OTP, and compliance fields", () => {
  assert.notEqual(
    getVendorOnboardingDraftKey("ven-1@example.com"),
    getVendorOnboardingDraftKey("ven-2@example.com"),
  );

  withMockWindowStorage(() => {
    saveLocalVendorOnboardingDraft("ven-user-1", {
      step: 3,
      phase: "details",
      form: {
        legalBusinessName: "Lakshmi Homemade Kitchen LLP",
        businessName: "Lakshmi's Kitchen",
        vendorType: "Home Chef",
        businessEntity: "Individual",
        ownerName: "Lakshmi N",
        ownerEmail: "lakshmi@example.com",
        category: "Home food",
        registeredAddress: "14 Boat Club Rd, Chennai 600028",
        sameAsRegisteredAddress: true,
        address: "14 Boat Club Rd, Chennai 600028",
        premisesOwnership: "Owned",
        lat: 13.0285,
        lng: 80.2512,
        radius: 8,
        fixedDeliveryCharge: "",
        delivery: true,
        pickup: false,
        fssai: "12345678901234",
        expiry: "2028-12-31",
        fssaiLicenceType: "Basic Registration",
        fssaiBusinessName: "Lakshmi Homemade Kitchen LLP",
        fssaiPremisesAddress: "14 Boat Club Rd, Chennai 600028",
        fssaiFoodActivity: "Home Cooked Meals",
        ownerRole: "Proprietor",
        phone: "9876543210",
        whatsappNumber: "9876543210",
        whatsappSameAsPhone: true,
        repContactSameAsBusiness: true,
        repMobile: "",
        repEmail: "",
        bio: "Fresh millet meals",
      },
      otherCategory: "",
      gstRegistered: true,
      gstSupplyType: "restaurant_services",
      gstUnregisteredDeclaration: false,
      gstEnrolmentEligible: false,
      gstEnrolmentNumber: "",
      addressFssaiConfirmed: true,
      phoneVerified: true,
      termsOk: false,
      selectedPlanCode: "thrive",
      selectedBillingCycle: "quarterly",
      docFields: { panNumber: "ABCDE1234F", businessRegNumber: "33ABCDE1234F1Z5" },
      attachedFileNames: { food_certificate: "fssai-cert.pdf" },
    });

    const restored = loadLocalVendorOnboardingDraft("ven-user-1");
    assert.ok(restored);
    assert.equal(restored.step, 3);
    assert.equal(restored.form.legalBusinessName, "Lakshmi Homemade Kitchen LLP");
    assert.equal(restored.form.radius, 8);
    assert.equal(restored.gstRegistered, true);
    assert.equal(restored.phoneVerified, true);
    assert.equal(restored.selectedPlanCode, "thrive");
    assert.equal(restored.selectedBillingCycle, "quarterly");
    assert.equal(restored.docFields?.panNumber, "ABCDE1234F");
    assert.equal(restored.attachedFileNames?.food_certificate, "fssai-cert.pdf");

    clearLocalVendorOnboardingDraft("ven-user-1");
    assert.equal(loadLocalVendorOnboardingDraft("ven-user-1"), null);
  });
});

test("customer and vendor onboarding screens expose Save draft controls and backend allows partial draft save", async () => {
  const [v3Src, planFlowSrc, apiSrc] = await Promise.all([
    fs.readFile(path.join(root, "components/sheplates-v3.tsx"), "utf8"),
    fs.readFile(path.join(root, "components/vendor-onboarding-flow.tsx"), "utf8"),
    fs.readFile(path.join(root, "app/api/vendor/onboarding-flow/route.ts"), "utf8"),
  ]);

  assert.match(v3Src, /data-testid="customer-save-draft"/);
  assert.match(v3Src, /data-testid="vendor-save-draft"/);
  assert.match(v3Src, /saveLiveCustomerOnboardingDraft/);
  assert.match(v3Src, /loadLocalVendorOnboardingDraft/);
  assert.match(planFlowSrc, /data-testid="vendor-plan-save-draft"/);
  assert.match(apiSrc, /if\s*\(finalizeDetails\s*&&\s*mergedDetails\.phone\)/);
  assert.match(apiSrc, /if\s*\(finalizeDetails\s*&&\s*mergedDetails\.fssaiNumber\)/);
});

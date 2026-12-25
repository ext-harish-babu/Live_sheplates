import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildP0UpgradePrefill,
  extractReusableVerifiedP0Docs,
  inferVendorTypeFromP0Category,
  isActiveP0UpgradeInvitationStatus,
  reusableDocsToMap,
} from "../lib/p0-upgrade-onboarding.ts";
import {
  EMPTY_COMPLIANCE_FIELDS,
  requiredComplianceProblems,
} from "../lib/vendor-compliance.ts";
import { renderEmail } from "../lib/email/templates.ts";

const upgradeMigration = await readFile(
  new URL("../supabase/migrations/20261225000100_p0_upgrade_full_onboarding.sql", import.meta.url),
  "utf8",
);
const upgradeCompleteApi = await readFile(
  new URL("../app/api/p0/upgrade/complete/route.ts", import.meta.url),
  "utf8",
);
const onboardingApi = await readFile(
  new URL("../app/api/vendor/onboarding/route.ts", import.meta.url),
  "utf8",
);
const acceptanceUi = await readFile(
  new URL("../components/p0-upgrade-acceptance.tsx", import.meta.url),
  "utf8",
);

function sqlFunctionBody(source, name) {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  assert.notEqual(start, -1, `migration defines ${name}`);
  const end = source.indexOf("$function$;", start);
  assert.notEqual(end, -1, `${name} body terminates`);
  return source.slice(start, end);
}

test("inferVendorTypeFromP0Category maps Taster categories to canonical Onboarding Vendor Types", () => {
  assert.equal(inferVendorTypeFromP0Category("Home food"), "Home Chef");
  assert.equal(inferVendorTypeFromP0Category("Home Meals"), "Home Chef");
  assert.equal(inferVendorTypeFromP0Category("Bakery"), "Home Baker");
  assert.equal(inferVendorTypeFromP0Category("Meat & fish"), "Meat Shop");
  assert.equal(inferVendorTypeFromP0Category("Food Brands"), "Food Brands");
  assert.equal(inferVendorTypeFromP0Category("Groceries"), "Other");
  assert.equal(inferVendorTypeFromP0Category(""), "Home Chef");
});

test("buildP0UpgradePrefill populates Taster vendor details and strips +91 cleanly", () => {
  const prefill = buildP0UpgradePrefill(
    {
      name: "Amma Kitchen",
      category: "Home food",
      description: "Daily fresh lunch meals",
      locality: "RS Puram",
      address: "12 DB Road, RS Puram, Coimbatore",
      latitude: 11.01,
      longitude: 76.95,
      service_radius_km: 8,
      p0_contact_name: "Lakshmi",
      p0_contact_phone: "9876543210",
      whatsapp_number: "+919876543210",
      p0_business_email: "amma@example.com",
      logo_url: "https://cdn.example/shop.jpg",
      banner_url: "https://cdn.example/cover.jpg",
    },
    "invitee@example.com",
  );

  assert.equal(prefill.businessName, "Amma Kitchen");
  assert.equal(prefill.vendorType, "Home Chef");
  assert.equal(prefill.ownerName, "Lakshmi");
  assert.equal(prefill.ownerEmail, "amma@example.com");
  assert.equal(prefill.phone, "9876543210");
  assert.equal(prefill.whatsappNumber, "9876543210");
  assert.equal(prefill.whatsappSameAsPhone, true);
  assert.equal(prefill.address, "12 DB Road, RS Puram, Coimbatore");
  assert.equal(prefill.registeredAddress, "12 DB Road, RS Puram, Coimbatore");
  assert.equal(prefill.latitude, 11.01);
  assert.equal(prefill.longitude, 76.95);
  assert.equal(prefill.radiusKm, 8);
  assert.equal(prefill.logoUrl, "https://cdn.example/shop.jpg");
  assert.equal(prefill.bannerUrl, "https://cdn.example/cover.jpg");
});

test("extractReusableVerifiedP0Docs keeps only verified non-expired latest documents with valid storage paths", () => {
  const docs = [
    {
      id: "doc-gov-new",
      document_type: "government_id",
      document_number: "XXXX-XXXX-4321",
      file_name: "aadhaar-verified.pdf",
      document_status: "verified",
      verification_status: "verified",
      storage_path: "staff-1/gov.pdf",
      created_at: "2026-12-20T10:00:00Z",
    },
    {
      id: "doc-gov-old",
      document_type: "government_id",
      document_number: "OLD123",
      file_name: "old-gov.pdf",
      document_status: "rejected",
      verification_status: "rejected",
      storage_path: "staff-1/old-gov.pdf",
      created_at: "2026-12-10T10:00:00Z",
    },
    {
      id: "doc-bank-unverified",
      document_type: "bank_details",
      document_number: "123456",
      file_name: "cheque.pdf",
      document_status: "uploaded",
      verification_status: "submitted",
      storage_path: "staff-1/bank.pdf",
      created_at: "2026-12-20T10:00:00Z",
    },
    {
      id: "doc-fssai-expired",
      document_type: "food_certificate",
      document_number: "12426018000123",
      file_name: "expired-fssai.pdf",
      expiry_date: "2026-12-01",
      document_status: "verified",
      verification_status: "verified",
      storage_path: "staff-1/fssai.pdf",
      created_at: "2026-12-15T10:00:00Z",
    },
    {
      id: "doc-addr-verified",
      document_type: "address_proof",
      file_name: "eb-bill.pdf",
      document_status: "verified",
      verification_status: "verified",
      storage_path: "staff-1/eb.pdf",
      created_at: "2026-12-21T10:00:00Z",
    },
  ];

  const reusable = extractReusableVerifiedP0Docs(docs, "2026-12-25");
  const map = reusableDocsToMap(reusable);

  assert.equal(reusable.length, 2);
  assert.equal(map.government_id?.sourceDocumentId, "doc-gov-new");
  assert.equal(map.address_proof?.sourceDocumentId, "doc-addr-verified");
  assert.equal(map.bank_details, undefined);
  assert.equal(map.food_certificate, undefined);
});

test("requiredComplianceProblems honours verified reused Taster docs while enforcing missing mandatory docs (PAN, Bank, Entity)", () => {
  const fields = {
    ...EMPTY_COMPLIANCE_FIELDS,
    govIdType: "Aadhaar Card",
    govIdNumber: "XXXX-XXXX-4321",
    panNumber: "",
    bankName: "",
    bankAccountNumber: "",
    bankIfsc: "",
  };

  const problems = requiredComplianceProblems(
    {},
    fields,
    { businessEntity: "Individual", premisesOwnership: "Owned" },
    { government_id: true, address_proof: true },
  );

  assert.equal(problems.some((p) => p.key === "government_id"), false);
  assert.equal(problems.some((p) => p.key === "address_proof"), false);
  assert.equal(problems.some((p) => p.key === "pan"), true);
  assert.equal(problems.some((p) => p.key === "bank_details"), true);
});

test("Taster upgrade SQL migration and APIs enforce full onboarding and atomic activation cutover", () => {
  assert.equal(isActiveP0UpgradeInvitationStatus("sent"), true);
  assert.equal(isActiveP0UpgradeInvitationStatus("onboarding_in_progress"), true);
  assert.equal(isActiveP0UpgradeInvitationStatus("onboarding_submitted"), false);
  assert.equal(isActiveP0UpgradeInvitationStatus("completed"), false);

  const completeFn = sqlFunctionBody(upgradeMigration, "p0_complete_upgrade");
  assert.match(completeFn, /status='onboarding_in_progress'/i);
  assert.doesNotMatch(completeFn, /UPDATE\s+public\.vendors[\s\S]*?vendor_kind='subscription'/i);

  const activateFn = sqlFunctionBody(upgradeMigration, "activate_verified_paid_vendor");
  assert.match(activateFn, /upgraded_from_p0_vendor_id/i);
  assert.match(activateFn, /INSERT INTO public\.p0_vendor_history/i);
  assert.match(activateFn, /p0_upgraded_to_vendor_id\s*=\s*target_vendor/i);
  assert.match(activateFn, /UPDATE public\.p0_upgrade_invitations[\s\S]*?status\s*=\s*'completed'/i);

  assert.match(upgradeCompleteApi, /onboardingRequired:\s*true/);
  assert.match(upgradeCompleteApi, /completed:\s*false/);
  assert.match(onboardingApi, /reusedDocuments/);
  assert.match(onboardingApi, /status:\s*"onboarding_submitted"/);
  assert.match(acceptanceUi, /Continue to Vendor Onboarding/);
  assert.doesNotMatch(acceptanceUi, /Confirm and upgrade/);
});

test("p0 upgrade email delivery works for existing accounts and wrong-account access shows clear mismatch guidance", async () => {
  const vendorsApi = await readFile(new URL("../app/api/p0/vendors/route.ts", import.meta.url), "utf8");
  const rendered = renderEmail("p0_upgrade_invite", {
    vendorName: "Amma Kitchen",
    planName: "Crave",
    inviteUrl: "https://app.sheplates.com/p0/upgrade?invitation=1234",
  });

  assert.match(rendered.subject, /Crave Upgrade Onboarding/i);
  assert.match(rendered.html, /Continue to Vendor Onboarding/);
  assert.match(rendered.html, /Amma Kitchen/);
  assert.match(rendered.html, /https:\/\/app\.sheplates\.com\/p0\/upgrade\?invitation=1234/);
  assert.match(rendered.text, /Taster listing stays live/i);

  assert.match(vendorsApi, /sendP0UpgradeEmailViaSupabaseAuth/);
  assert.match(vendorsApi, /template:\s*"p0_upgrade_invite"/);
  assert.match(upgradeCompleteApi, /mismatch:\s*true/);
  assert.match(upgradeCompleteApi, /invitedEmailMasked/);
  assert.match(acceptanceUi, /Wrong account signed in/);
  assert.match(acceptanceUi, /Boolean\(accountMismatch\)/);
});

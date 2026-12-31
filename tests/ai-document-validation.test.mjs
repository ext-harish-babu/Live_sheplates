import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DOCUMENT_VALIDATION_STATUS_LABELS,
  hasValidImageSignature,
  hasValidPdfSignature,
  resolveDocumentValidationSpec,
} from "../lib/document-validation.ts";
import { validateVendorDocumentWithAi } from "../lib/document-validation-server.ts";

const validationApi = await readFile(new URL("../app/api/document-validate/route.ts", import.meta.url), "utf8");
const certUploadApi = await readFile(new URL("../app/api/certificate-upload/route.ts", import.meta.url), "utf8");
const signUploadApi = await readFile(new URL("../app/api/vendor/sign/upload/route.ts", import.meta.url), "utf8");
const onboardingApi = await readFile(new URL("../app/api/vendor/onboarding/route.ts", import.meta.url), "utf8");
const onboardingFlowApi = await readFile(new URL("../app/api/vendor/onboarding-flow/route.ts", import.meta.url), "utf8");
const complianceUi = await readFile(new URL("../components/vendor-compliance.tsx", import.meta.url), "utf8");
const badgeUi = await readFile(new URL("../components/document-validation-badge.tsx", import.meta.url), "utf8");
const signingUi = await readFile(new URL("../components/vendor-signing.tsx", import.meta.url), "utf8");
const p0Ui = await readFile(new URL("../components/p0-vendor-management.tsx", import.meta.url), "utf8");
const appUi = await readFile(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");

test("Document validation specs cover all 14+ onboarding, KYC, entity, FSSAI, GST, premises, bank, and agreement types", () => {
  const cases = [
    ["pan", null, "pan_card"],
    ["government_id", "Aadhaar Card", "aadhaar_card"],
    ["government_id", "Passport", "government_id"],
    ["food_certificate", "Basic Registration", "fssai_certificate"],
    ["business_details", "GSTIN Certificate", "gst_certificate"],
    ["gst_certificate", null, "gst_certificate"],
    ["address_proof", "Electricity Bill", "address_proof"],
    ["bank_details", null, "bank_proof"],
    ["entity_proof", "Udyam Registration Certificate", "udyam_certificate"],
    ["entity_proof", "Partnership Deed", "partnership_deed"],
    ["address_proof", "Rent Agreement", "rent_lease_agreement"],
    ["entity_incorporation", "Certificate of Incorporation", "certificate_of_incorporation"],
    ["entity_incorporation", "LLP Agreement", "llp_agreement"],
    ["entity_moa", null, "moa"],
    ["entity_aoa", null, "aoa"],
    ["rep_authorisation", null, "authorisation_document"],
    ["vendor_partnership_agreement", null, "vendor_partnership_agreement"],
  ];

  for (const [key, sub, expectedCanonical] of cases) {
    const spec = resolveDocumentValidationSpec(key, sub);
    assert.equal(spec.canonicalType, expectedCanonical, `expected canonical type for ${key}/${sub}`);
  }
  assert.equal(resolveDocumentValidationSpec("vendor_partnership_agreement").allowImages, true);
  assert.equal(Boolean(resolveDocumentValidationSpec("pan").allowImages), false);
});

test("Status labels expose exact Validating, Accepted, Invalid Document, and Manual Verification Required states", () => {
  assert.equal(DOCUMENT_VALIDATION_STATUS_LABELS.validating, "Validating");
  assert.equal(DOCUMENT_VALIDATION_STATUS_LABELS.accepted, "Accepted");
  assert.equal(DOCUMENT_VALIDATION_STATUS_LABELS.invalid_document, "Invalid Document");
  assert.equal(DOCUMENT_VALIDATION_STATUS_LABELS.manual_verification_required, "Manual Verification Required");
  for (const label of Object.values(DOCUMENT_VALIDATION_STATUS_LABELS)) {
    assert.ok(badgeUi.includes(label), `Badge renders ${label}`);
  }
});

test("Corrupted, empty, or wrong-format files are rejected immediately as Invalid Document", async () => {
  const emptyRes = await validateVendorDocumentWithAi({
    bytes: new Uint8Array([]),
    mimeType: "application/pdf",
    fileName: "empty.pdf",
    expectedType: "pan",
  });
  assert.equal(emptyRes.status, "invalid_document");
  assert.equal(emptyRes.canProceed, false);

  const blankRes = await validateVendorDocumentWithAi({
    bytes: new TextEncoder().encode("%PDF-1.4\n%%EOF\n"),
    mimeType: "application/pdf",
    fileName: "blank.pdf",
    expectedType: "food_certificate",
  });
  assert.equal(blankRes.status, "invalid_document");
  assert.equal(blankRes.canProceed, false);

  const fakePdf = new TextEncoder().encode("THIS IS NOT A REAL PDF FILE DATA AT ALL");
  assert.equal(hasValidPdfSignature(fakePdf), false);
  const corruptRes = await validateVendorDocumentWithAi({
    bytes: fakePdf,
    mimeType: "application/pdf",
    fileName: "pan.pdf",
    expectedType: "pan",
  });
  assert.equal(corruptRes.status, "invalid_document");
  assert.equal(corruptRes.canProceed, false);

  // PNG magic header detection for manual agreement upload
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  assert.equal(hasValidImageSignature(pngBytes), "image/png");
});

test("Valid PDF structure falls back to Manual Verification Required when AI is unavailable rather than falsely rejecting", async () => {
  const prevUruv = process.env.URUV_API_KEY;
  const prevUrv = process.env.URV_API_KEY;
  const prevAi = process.env.AI_API_KEY;
  delete process.env.URUV_API_KEY;
  delete process.env.URV_API_KEY;
  delete process.env.AI_API_KEY;

  try {
    const validPdfBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF");
    const res = await validateVendorDocumentWithAi({
      bytes: validPdfBytes,
      mimeType: "application/pdf",
      fileName: "scanned-pan.pdf",
      expectedType: "pan",
    });
    assert.equal(res.status, "manual_verification_required");
    assert.equal(res.statusLabel, "Manual Verification Required");
    assert.equal(res.canProceed, true);
  } finally {
    if (prevUruv !== undefined) process.env.URUV_API_KEY = prevUruv;
    if (prevUrv !== undefined) process.env.URV_API_KEY = prevUrv;
    if (prevAi !== undefined) process.env.AI_API_KEY = prevAi;
  }
});

test("Backend routes enforce AI validation and never bypass manual Operations approval", () => {
  assert.match(validationApi, /validateVendorDocumentWithAi/);
  assert.match(certUploadApi, /validateVendorDocumentWithAi/);
  assert.match(certUploadApi, /aiValidation\.status === "invalid_document"/);
  assert.match(certUploadApi, /status:\s*422/);
  assert.match(certUploadApi, /verification_status:\s*"submitted"/);

  assert.match(signUploadApi, /vendor_partnership_agreement/);
  assert.match(signUploadApi, /aiValidation\.status === "invalid_document"/);
  assert.match(signUploadApi, /status:\s*422/);

  assert.match(onboardingApi, /validateStorageDocumentWithAi/);
  assert.match(onboardingApi, /document_status:\s*"uploaded"/);
  assert.match(onboardingFlowApi, /validateStorageDocumentWithAi/);
});

test("Onboarding, Verification, Agreement Signing, Outlets, and P0 Connect UIs integrate AI validation and block invalid submissions", () => {
  assert.match(complianceUi, /requestDocumentValidation/);
  assert.match(complianceUi, /DocumentValidationBadge/);
  assert.match(appUi, /validationStates=\{docValidations\}/);
  assert.match(appUi, /handleResubmitRejectedDoc/);
  assert.match(appUi, /editCertValidation/);
  assert.match(appUi, /outletFileValidations/);
  assert.match(appUi, /addOutletCertValidation/);
  assert.match(appUi, /addOutletGstValidation/);
  assert.match(signingUi, /pickSignedFile/);
  assert.match(signingUi, /vendor_partnership_agreement/);
  assert.match(p0Ui, /validateP0Doc/);
  assert.match(p0Ui, /certCardValidations/);
});

test("Invalid documents are rejected before storing and prompt the user to re-upload", () => {
  assert.match(complianceUi, /if \(res\?\.status === "invalid_document"\) \{[\s\S]*?return;[\s\S]*?\}[\s\S]*?setFile\(next\)/);
  assert.match(complianceUi, /Upload rejected · Re-upload/);
  assert.match(signingUi, /if \(res\.status === "invalid_document"\) \{[\s\S]*?return;[\s\S]*?\}[\s\S]*?setFiles\(/);
  assert.match(p0Ui, /if \(res\.status === "invalid_document"\) \{[\s\S]*?onAccepted\?\.\(null\);[\s\S]*?return;[\s\S]*?\}[\s\S]*?onAccepted\?\.\(file\)/);
  assert.match(p0Ui, /Rejected · Re-upload/);
});

test("Operating proof AI checks gas supply and rental agreements", () => {
  assert.match(resolveDocumentValidationSpec("address_proof", "Gas Bill").expectedSignals, /gas supply address/i);
  assert.equal(resolveDocumentValidationSpec("address_proof", "Rental Agreement").canonicalType, "rent_lease_agreement");
});

test("Cross-validation rejects another vendor's document even if AI classifies document type as accepted", async () => {
  const { readFileSync } = await import("node:fs");
  const ts = (await import("typescript")).default;
  const validationMod = await import("../lib/document-validation.ts");

  let mockAiResponse = {
    clearlyMarkedSample: false,
    identifierMatch: "mismatch",
    nameMatch: "mismatch",
    addressMatch: "mismatch",
    mismatchedFields: ["FSSAI number", "FBO / business name"],
    detectedType: "fssai_certificate",
    detectedLabel: "FSSAI Certificate",
    matchesExpected: true,
    isReadable: true,
    confidence: 0.96,
    validationStatus: "accepted",
    reason: "Document matches FSSAI layout but belongs to 12345678901234.",
  };

  const js = ts.transpileModule(readFileSync(new URL("../lib/document-validation-server.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("exports", "require", "process", js)(
    exports,
    (key) => {
      if (key === "./document-validation.ts") return validationMod;
      if (key === "./uruv-ai.ts") {
        return {
          uruvApiKey: () => "mock-key",
          UruvAiError: class extends Error {},
          uruvChat: async () => ({ choices: [{ message: { content: JSON.stringify(mockAiResponse) } }] }),
        };
      }
      throw new Error(`Unexpected import: ${key}`);
    },
    { env: { NODE_ENV: "production" } },
  );

  const validPdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF");
  const details = {
    businessName: "Vendor Alpha Kitchen",
    legalBusinessName: "Vendor Alpha Foods",
    fssaiNumber: "11223344556677",
    address: "12 Anna Salai, Chennai 600002",
  };

  // 1. Mismatch must be rejected even if AI claims validationStatus=accepted & matchesExpected=true
  const mismatch = await exports.validateVendorDocumentWithAi({
    bytes: validPdf,
    mimeType: "application/pdf",
    fileName: "other-vendor-fssai.pdf",
    expectedType: "food_certificate",
    expectedDetails: details,
  });
  assert.equal(mismatch.status, "invalid_document");
  assert.equal(mismatch.matchesExpected, false);
  assert.equal(mismatch.canProceed, false);
  assert.equal(mismatch.detailsVerified, false);
  assert.ok(!mismatch.reason.includes("11223344556677"), "Must not echo raw FSSAI number");
  assert.ok(!mismatch.reason.includes("12345678901234"), "Must not echo raw document number");

  // 2. Uncertain ownership must downgrade accepted -> manual_verification_required
  mockAiResponse = {
    ...mockAiResponse,
    identifierMatch: "match",
    nameMatch: "uncertain",
    addressMatch: "match",
    mismatchedFields: [],
  };
  const uncertain = await exports.validateVendorDocumentWithAi({
    bytes: validPdf,
    mimeType: "application/pdf",
    fileName: "blurry-fssai.pdf",
    expectedType: "food_certificate",
    expectedDetails: details,
  });
  assert.equal(uncertain.status, "manual_verification_required");
  assert.equal(uncertain.detailsVerified, false);

  // 3. All fields matching returns accepted + detailsVerified: true
  mockAiResponse = {
    ...mockAiResponse,
    identifierMatch: "match",
    nameMatch: "match",
    addressMatch: "match",
    mismatchedFields: [],
  };
  const matched = await exports.validateVendorDocumentWithAi({
    bytes: validPdf,
    mimeType: "application/pdf",
    fileName: "alpha-fssai.pdf",
    expectedType: "food_certificate",
    expectedDetails: details,
  });
  assert.equal(matched.status, "accepted");
  assert.equal(matched.detailsVerified, true);
  assert.equal(matched.canProceed, true);

  // 4. Utility bill address proof with landlord name mismatch (address matches) -> manual review, not hard reject
  mockAiResponse = {
    ...mockAiResponse,
    detectedType: "address_proof",
    detectedLabel: "Electricity Bill",
    identifierMatch: "not_provided",
    nameMatch: "mismatch",
    addressMatch: "match",
    mismatchedFields: ["name"],
  };
  const utilityBill = await exports.validateVendorDocumentWithAi({
    bytes: validPdf,
    mimeType: "application/pdf",
    fileName: "eb-bill.pdf",
    expectedType: "address_proof",
    expectedSubType: "Electricity Bill",
    expectedDetails: {
      businessName: "Vendor Alpha Kitchen",
      address: "12 Anna Salai, Chennai 600002",
    },
  });
  assert.equal(utilityBill.status, "manual_verification_required");
});

test("Server onboarding and upload routes forward vendor details for cross-validation", () => {
  assert.match(validationApi, /expectedDetails/);
  assert.match(onboardingApi, /expectedDetails:/);
  assert.match(onboardingFlowApi, /expectedDetails:/);
  assert.match(certUploadApi, /expectedDetails:/);
  assert.match(complianceUi, /expectedDetailsForDocKey/);
  assert.match(p0Ui, /expectedDetails:/);
});

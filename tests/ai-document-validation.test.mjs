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

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  RESTRICTED_VERIFIED_DOC_MESSAGE,
  canRoleInspectAgreement,
  canRoleInspectVendorDocument,
  effectiveDocStatus,
  sanitizeDocumentRowForRole,
} from "../lib/document-privacy.ts";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Operations can inspect active documents only during verification and is blocked once verified", () => {
  for (const status of ["uploaded", "under_review", "rejected"]) {
    assert.deepEqual(
      canRoleInspectVendorDocument({ role: "operations", documentStatus: status, isHistory: false }),
      { allowed: true },
      `Operations allowed when status=${status}`,
    );
  }

  const verifiedRes = canRoleInspectVendorDocument({
    role: "operations",
    documentStatus: "verified",
    verificationStatus: "verified",
    isHistory: false,
  });
  assert.equal(verifiedRes.allowed, false);
  assert.equal(verifiedRes.reason, RESTRICTED_VERIFIED_DOC_MESSAGE);

  const revokedRes = canRoleInspectVendorDocument({
    role: "operations",
    documentStatus: "uploaded",
    accessRevokedAt: "2026-12-14T10:00:00.000Z",
    isHistory: false,
  });
  assert.equal(revokedRes.allowed, false);
  assert.equal(revokedRes.reason, RESTRICTED_VERIFIED_DOC_MESSAGE);
});

test("When a replacement document is uploaded, Operations can inspect only the newly submitted version", () => {
  const olderVersion = canRoleInspectVendorDocument({
    role: "operations",
    documentStatus: "rejected",
    isHistory: true,
  });
  assert.equal(olderVersion.allowed, false);
  assert.equal(olderVersion.code, "DOCUMENT_HISTORY_RESTRICTED");

  const newerSubmission = canRoleInspectVendorDocument({
    role: "operations",
    documentStatus: "uploaded",
    isHistory: false,
  });
  assert.deepEqual(newerSubmission, { allowed: true });
});

test("Super Admin retains document inspection access before/after verification and on historical versions", () => {
  for (const status of ["uploaded", "under_review", "verified", "rejected"]) {
    assert.deepEqual(
      canRoleInspectVendorDocument({ role: "admin", documentStatus: status, isHistory: false }),
      { allowed: true },
    );
    assert.deepEqual(
      canRoleInspectVendorDocument({ role: "admin", documentStatus: status, isHistory: true, accessRevokedAt: "2026-12-14T10:00:00.000Z" }),
      { allowed: true },
    );
  }
  assert.equal(effectiveDocStatus({ verification_status: "verified" }), "verified");
});

test("Signed agreements follow role-based restrictions (Operations only pending uploads; Super Admin full access)", () => {
  assert.deepEqual(
    canRoleInspectAgreement({ role: "operations", kind: "upload", uploadStatus: "pending" }),
    { allowed: true },
  );
  const opsAccepted = canRoleInspectAgreement({ role: "operations", kind: "upload", uploadStatus: "accepted" });
  assert.equal(opsAccepted.allowed, false);
  assert.equal(opsAccepted.reason, RESTRICTED_VERIFIED_DOC_MESSAGE);

  const opsSignedOnline = canRoleInspectAgreement({ role: "operations", kind: "signed" });
  assert.equal(opsSignedOnline.allowed, false);
  assert.equal(opsSignedOnline.reason, RESTRICTED_VERIFIED_DOC_MESSAGE);

  assert.deepEqual(canRoleInspectAgreement({ role: "admin", kind: "signed" }), { allowed: true });
  assert.deepEqual(canRoleInspectAgreement({ role: "admin", kind: "upload", uploadStatus: "accepted" }), { allowed: true });
});

test("sanitizeDocumentRowForRole strips storage paths and sensitive numbers for Operations once verified or superseded", () => {
  const verifiedRow = {
    id: "doc-1",
    document_type: "pan",
    file_name: "pan-card.pdf",
    document_number: "ABCDE1234F",
    storage_path: "vendor-1/main/pan.pdf",
    document_status: "verified",
    reviewed_at: "2026-12-14T10:00:00.000Z",
    review_remark: "Clear scan",
  };

  const opsView = sanitizeDocumentRowForRole(verifiedRow, "operations");
  assert.equal(opsView.access_restricted, true);
  assert.equal(opsView.file_name, "pan-card.pdf");
  assert.equal(opsView.document_status, "verified");
  assert.equal(opsView.reviewed_at, "2026-12-14T10:00:00.000Z");
  assert.equal(opsView.review_remark, "Clear scan");
  assert.equal("storage_path" in opsView, false);
  assert.equal("document_number" in opsView, false);

  const adminView = sanitizeDocumentRowForRole(verifiedRow, "admin");
  assert.equal(adminView.storage_path, "vendor-1/main/pan.pdf");
  assert.equal(adminView.document_number, "ABCDE1234F");
});

test("Backend APIs, Storage RLS migration, audit logging, and UI enforce role-based privacy rules", () => {
  const migration = read("supabase/migrations/20261214000200_role_based_document_privacy.sql");
  const accessApi = read("app/api/vendor/documents/access/route.ts");
  const p0Api = read("app/api/p0/vendors/route.ts");
  const signApi = read("app/api/vendor/sign/route.ts");
  const signReviewApi = read("app/api/vendor/sign/review/route.ts");
  const onboardingApi = read("app/api/vendor/onboarding-flow/route.ts");
  const complianceUi = read("components/vendor-compliance.tsx");
  const signingUi = read("components/vendor-signing.tsx");
  const p0Ui = read("components/p0-vendor-management.tsx");
  const v3Ui = read("components/sheplates-v3.tsx");

  assert.match(migration, /ADD COLUMN IF NOT EXISTS access_revoked_at timestamptz/i);
  assert.match(migration, /DROP POLICY IF EXISTS vendor_certificate_read ON storage\.objects/i);
  assert.match(migration, /DROP POLICY IF EXISTS signed_agreements_role_read ON storage\.objects/i);
  assert.match(migration, /trg_revoke_verified_vendor_doc_access/i);

  assert.match(accessApi, /vendor_document_accessed/);
  assert.match(accessApi, /user_name/);
  assert.match(accessApi, /document_type/);
  assert.match(accessApi, /accessed_at/);
  assert.match(accessApi, /Cache-Control": "no-store/);
  assert.match(accessApi, /canRoleInspectVendorDocument/);
  assert.match(accessApi, /canRoleInspectAgreement/);

  assert.match(p0Api, /canRoleInspectVendorDocument/);
  assert.match(p0Api, /sanitizeDocumentRowForRole/);
  assert.match(p0Api, /\/api\/vendor\/documents\/access/);
  assert.match(signApi, /canRoleInspectAgreement/);
  assert.match(signReviewApi, /access_revoked_at/);
  assert.match(onboardingApi, /canRoleInspectAgreement/);
  assert.match(onboardingApi, /sanitizeDocumentRowForRole/);

  assert.match(complianceUi, /RESTRICTED_VERIFIED_DOC_MESSAGE/);
  assert.match(complianceUi, /canRoleInspectVendorDocument/);
  assert.match(complianceUi, /viewerRole/);
  assert.match(signingUi, /RESTRICTED_VERIFIED_DOC_MESSAGE/);
  assert.match(signingUi, /viewerRole/);
  assert.match(p0Ui, /viewerRole=\{role\}/);
  assert.match(v3Ui, /viewerRole=\{session\.role === "admin" \? "admin" : "operations"\}/);
});

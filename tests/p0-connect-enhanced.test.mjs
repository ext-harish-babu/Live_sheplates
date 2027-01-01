import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(
  new URL("../supabase/migrations/20261211000200_p0_email_payment_activation_images.sql", import.meta.url),
  "utf8",
);
const api = await readFile(new URL("../app/api/p0/vendors/route.ts", import.meta.url), "utf8");
const paymentHelper = await readFile(new URL("../lib/p0-payment-server.ts", import.meta.url), "utf8");
const paymentStatusApi = await readFile(new URL("../app/api/p0/payment-status/route.ts", import.meta.url), "utf8");
const payPage = await readFile(new URL("../app/p0/pay/page.tsx", import.meta.url), "utf8");
const webhook = await readFile(new URL("../app/api/payments/razorpay/webhook/route.ts", import.meta.url), "utf8");
const ui = await readFile(new URL("../components/p0-vendor-management.tsx", import.meta.url), "utf8");

test("P0 migration adds business email, payment tracking, activation gate, and 4 optional image columns while preserving legacy active vendors", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS p0_business_email text/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS business_image_url text/i);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS product_image_url text/i);
  assert.match(migration, /p0_payment_status IN \('awaiting_payment', 'payment_link_sent', 'paid', 'failed'\)/i);
  assert.match(migration, /UPDATE public\.vendors[\s\S]*?SET p0_payment_status = 'paid'[\s\S]*?WHERE vendor_kind = 'p0_connect'[\s\S]*?AND verification_status = 'verified'[\s\S]*?AND operational_status = 'active'/i);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.p0_vendor_payments/i);
});

test("Approving a P0 vendor verifies without automatically activating or exposing on Customer Marketplace", () => {
  const start = migration.indexOf("CREATE OR REPLACE FUNCTION public.review_vendor_and_notify");
  const end = migration.indexOf("$function$;", start);
  const reviewBody = migration.slice(start, end);

  assert.match(reviewBody, /is_already_active := verified AND current_p0_payment_status='paid' AND current_operational='active'/i);
  assert.match(reviewBody, /operational_status=\(CASE WHEN is_already_active THEN 'active' ELSE 'inactive' END\)/i);
  assert.match(reviewBody, /marketplace_visible=is_already_active/i);
  assert.match(reviewBody, /connect_enabled=is_already_active/i);
  assert.doesNotMatch(reviewBody, /operational_status=\(CASE WHEN verified THEN 'active'/i);
});

test("Activate Vendor RPC and API enforce verified + paid prerequisites", () => {
  const start = migration.indexOf("CREATE OR REPLACE FUNCTION public.p0_activate_vendor");
  const end = migration.indexOf("$function$;", start);
  const activateBody = migration.slice(start, end);

  assert.match(activateBody, /IF vendor_row\.verification_status <> 'verified' THEN/i);
  assert.match(activateBody, /IF vendor_row\.p0_payment_status IS DISTINCT FROM 'paid' THEN/i);
  assert.match(activateBody, /operational_status='active'[\s\S]*marketplace_visible=true[\s\S]*connect_enabled=true/i);
  assert.match(api, /if \(action === "activate"\)/);
  assert.match(api, /p0_activate_vendor/);
  assert.match(ui, /disabled=\{busy \|\| !paymentReadyForActivation\}[\s\S]*?>\s*Activate Vendor\s*</);
});

test("Business email is mandatory on create, validated server-side and editable for existing P0 vendors", () => {
  assert.match(ui, /Business Email Address/);
  assert.match(ui, /emailFieldProblem\(form\.businessEmail/);
  assert.match(ui, /Edit email/);
  assert.match(ui, /Save email/);
  assert.match(api, /emailFieldProblem\(businessEmailRaw/);
  assert.match(api, /if \(action === "update_email"\)/);
  assert.match(api, /p0_update_business_email/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.p0_update_business_email/i);
});

test("P0 payment link reuses Razorpay, dispatches email via Supabase Auth resetPasswordForEmail, notifies Operations on paid, and updates webhook", () => {
  assert.match(paymentHelper, /https:\/\/api\.razorpay\.com\/v1\/payment_links/);
  assert.match(paymentHelper, /resetPasswordForEmail/);
  assert.match(paymentHelper, /confirmP0VendorPayment/);
  assert.match(paymentHelper, /kind: "p0_payment_confirmed"/);
  assert.match(paymentHelper, /\.in\("role", \["operations", "admin"\]\)/);
  assert.match(paymentHelper, /markP0VendorPaymentFailed/);
  assert.match(webhook, /confirmP0VendorPayment/);
  assert.match(webhook, /markP0VendorPaymentFailed/);
  assert.match(api, /action === "send_payment_link"/);
  assert.match(api, /sendP0PaymentLinkViaSupabaseAuth/);
  assert.match(paymentStatusApi, /verifyRazorpayPaymentLinkSignature/);
  assert.match(payPage, /Complete your Sheplates Taster payment/);
});

test("All four optional P0 images (shop, cover, business, product) support independent PNG/JPG/WebP <= 10 MB upload, preview, replace and remove", () => {
  for (const label of [
    "Shop image (optional)",
    "Cover image (optional)",
    "Business image (optional)",
    "Product image (optional)",
  ]) {
    assert.ok(ui.includes(label), `Create form contains ${label}`);
  }
  for (const key of ["logo_url", "banner_url", "business_image_url", "product_image_url"]) {
    assert.ok(ui.includes(key), `Card management handles ${key}`);
    assert.ok(api.includes(key), `API selects and updates ${key}`);
  }
  assert.ok(api.includes("p0-connect/business/"));
  assert.ok(api.includes("p0-connect/products/"));
  assert.match(api, /10 \* 1024 \* 1024/);
  assert.match(ui, /Send Payment Link/);
  assert.match(ui, /Awaiting Payment/);
  assert.match(ui, /Payment Link Sent/);
  assert.match(ui, /Paid/);
  assert.match(ui, /Payment Failed/);
});

test("Super Admin can approve P0 vendors they created while Operations creator separation remains enforced", () => {
  const start = migration.indexOf("CREATE OR REPLACE FUNCTION public.review_vendor_and_notify");
  const end = migration.indexOf("$function$;", start);
  const reviewBody = migration.slice(start, end);

  assert.match(reviewBody, /IF creator=actor AND public\.current_app_role\(\) IS DISTINCT FROM 'admin'::public\.app_role THEN/i);
  assert.match(reviewBody, /self_approved_by_admin/i);
  assert.match(api, /teamCanWrite:\s*!deniedWrite/);
  assert.match(ui, /teamCanWrite/);
});

test("Taster Vendors document inspection, per-doc review actions, custom modal preview, and approval gate are wired", async () => {
  const docMigration = await readFile(
    new URL("../supabase/migrations/20261214000100_taster_doc_inspection_and_public_images.sql", import.meta.url),
    "utf8",
  );
  const staffAccess = await readFile(new URL("../lib/staff-access.ts", import.meta.url), "utf8");
  const sheplatesV3 = await readFile(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
  const complianceUi = await readFile(new URL("../components/vendor-compliance.tsx", import.meta.url), "utf8");

  // Requirement 1: Document inspection, Under Review / Verify / Reject, DocumentPreviewModal, and mandatory gate
  assert.match(docMigration, /CREATE OR REPLACE FUNCTION public\.p0_review_vendor_document/i);
  assert.match(docMigration, /All mandatory compliance documents must be inspected and verified before approving this Taster vendor/i);
  assert.match(api, /inspectDocumentId/);
  assert.match(api, /if \(action === "review_document"\)/);
  assert.match(api, /p0_review_vendor_document/);
  assert.match(api, /All mandatory compliance documents must be verified before approving this Taster vendor/);
  assert.doesNotMatch(api, /\.eq\("document_type",\s*"food_certificate"\)/);
  assert.match(ui, /<ComplianceDocumentList/);
  assert.match(ui, /resolveDocumentUrl=\{resolveTasterDocumentUrl\}/);
  assert.match(ui, /verifiedCountByStatus/);
  assert.match(ui, /Mandatory: \{verifiedMandatoryCount\} of \{mandatoryTypes\.length\} verified/);
  assert.match(ui, /disabled=\{busy \|\| !allMandatoryDocsVerified\}/);
  assert.match(complianceUi, /<PdfPreviewDialog doc=\{open\}/);
  assert.match(complianceUi, /Under Review/);

  // Bank proof removed from Taster vendor mandatory requirements & upload layout fixed
  const removeBankMigration = await readFile(
    new URL("../supabase/migrations/20261231000100_taster_remove_bank_proof_requirement.sql", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(api, /"bank_details"/);
  assert.doesNotMatch(ui, /Bank proof \(PDF\)/);
  assert.match(ui, /FSSAI certificate <span className="text-red-600">\*<\/span>/);
  assert.match(api, /p_fssai_required: true/);
  assert.match(ui, /col-span-full grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-1/);
  assert.match(ui, /overflow-hidden rounded-\[12px\]/);
  assert.doesNotMatch(removeBankMigration, /'bank_details'/);

  // Requirement 2: Rename P0 Connect vendors to Taster Vendors in Admin & Operations UI and notifications
  assert.match(staffAccess, /p0_connect:\s*"Taster Vendors"/);
  assert.doesNotMatch(sheplatesV3, /"P0 Connect vendors"/);
  assert.match(sheplatesV3, /if \(active === "Taster Vendors"\) return <P0VendorManagement role="operations"/);
  assert.match(sheplatesV3, /if \(active === "Taster Vendors"\) return <P0VendorManagement role="admin"/);
  assert.match(ui, /<TwoTone text="Taster Vendors" \/>/);
  assert.match(ui, />Add a Taster Vendor</);
  assert.match(ui, /Create pending Taster vendor/);
  assert.match(paymentHelper, /Taster vendor payment confirmed — Ready for activation/);
});

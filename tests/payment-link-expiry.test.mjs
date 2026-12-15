import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("48-hour payment link expiry helpers compute exact 2-day validity and detect expiry", async () => {
  const {
    PAYMENT_LINK_VALIDITY_HOURS,
    PAYMENT_LINK_VALIDITY_MS,
    PAYMENT_LINK_VALIDITY_NOTICE,
    computePaymentLinkExpiry,
    isPaymentLinkExpired,
    formatPaymentLinkExpiryIst,
  } = await import("../lib/payment-link-expiry.ts");

  assert.equal(PAYMENT_LINK_VALIDITY_HOURS, 48);
  assert.equal(PAYMENT_LINK_VALIDITY_MS, 48 * 60 * 60 * 1000);
  assert.equal(
    PAYMENT_LINK_VALIDITY_NOTICE,
    "This payment link is valid for 48 hours from the time of generation.",
  );

  const generatedAtMs = Date.UTC(2026, 11, 14, 7, 0, 0);
  const expiresAt = computePaymentLinkExpiry(generatedAtMs);
  assert.equal(expiresAt.getTime() - generatedAtMs, 48 * 60 * 60 * 1000);

  // Still valid 47h 59m later
  assert.equal(isPaymentLinkExpired(expiresAt.toISOString(), "pending", generatedAtMs + 47 * 3600_000), false);
  // Expired at exactly 48h
  assert.equal(isPaymentLinkExpired(expiresAt.toISOString(), "pending", generatedAtMs + 48 * 3600_000), true);
  // Paid links never report expired
  assert.equal(isPaymentLinkExpired(expiresAt.toISOString(), "paid", generatedAtMs + 72 * 3600_000), false);
  // Explicit expired status is always expired
  assert.equal(isPaymentLinkExpired(null, "expired", generatedAtMs), true);

  assert.match(formatPaymentLinkExpiryIst(expiresAt.toISOString()), /IST$/);
});

test("vendor_payment_link email template displays expiry date/time and required 48-hour notice", async () => {
  const templatesTs = read("lib/email/templates.ts");
  assert.match(templatesTs, /case "vendor_payment_link":/);
  assert.match(templatesTs, /PAYMENT_LINK_VALIDITY_NOTICE/);
  assert.match(templatesTs, /Valid until/);

  const expiryTs = read("lib/payment-link-expiry.ts");
  assert.match(expiryTs, /This payment link is valid for 48 hours from the time of generation\./);
});

test("both regular Vendor and P0 Vendor routes enforce 48-hour validity, gateway expire_by, auto-expiry, and resend", () => {
  const onboardingFlow = read("app/api/vendor/onboarding-flow/route.ts");
  const subExpiry = read("lib/vendor-subscription-expiry.ts");
  const p0Vendors = read("app/api/p0/vendors/route.ts");
  const p0Status = read("app/api/p0/payment-status/route.ts");
  const p0Server = read("lib/p0-payment-server.ts");
  const subServer = read("lib/vendor-subscription-server.ts");
  const p0PayPage = read("app/p0/pay/page.tsx");
  const p0Ui = read("components/p0-vendor-management.tsx");
  const v3Ui = read("components/sheplates-v3.tsx");

  // Neither route uses the old 7-day expiry
  assert.doesNotMatch(onboardingFlow, /7 \* 86_400_000/);
  assert.doesNotMatch(p0Vendors, /7 \* 86_400_000/);

  // Both use computePaymentLinkExpiry and pass expire_by to Razorpay
  assert.match(onboardingFlow, /computePaymentLinkExpiry/);
  assert.match(subExpiry, /expire_by:\s*input\.expiresAtUnix/);
  assert.match(p0Vendors, /computePaymentLinkExpiry/);
  assert.match(p0Server, /expire_by:\s*input\.expiresAtUnix/);

  // Both automatically mark unpaid links expired and block payment after expiry
  assert.match(onboardingFlow, /isPaymentLinkExpired/);
  assert.match(subServer, /payment_expired/);
  assert.match(p0Server, /isPaymentLinkExpired/);
  assert.match(p0Server, /payment_expired/);
  assert.match(p0Status, /isExpired/);

  // UI displays expiry and supports resending after expiry
  assert.match(p0PayPage, /Payment Link Expired/);
  assert.match(p0Ui, /Generate & Resend Payment Link/);
  assert.match(v3Ui, /Generate & Resend Payment Link/);
});

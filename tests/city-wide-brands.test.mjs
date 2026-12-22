import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("Food Brand helpers validate Fixed Delivery Charge and Chennai service area", async () => {
  const {
    FOOD_BRAND_CATEGORY,
    CHENNAI_OUTSIDE_AREA_ERROR,
    isFoodBrandVendor,
    isCityWideBrandsVendor,
    isWithinChennaiServiceArea,
    isChennaiAddressText,
    validateChennaiDeliveryAddress,
    validateFixedDeliveryCharge,
  } = await import("../lib/city-wide-brands.ts");

  assert.equal(FOOD_BRAND_CATEGORY, "Food Brands");
  assert.equal(isFoodBrandVendor("Food Brands"), true);
  assert.equal(isCityWideBrandsVendor("City-wide Brands"), true);
  assert.equal(isFoodBrandVendor("Home food"), false);

  // Chennai coordinates (Anna Nagar / Adyar / Tambaram) are inside service area
  assert.equal(isWithinChennaiServiceArea(13.0827, 80.2707), true);
  assert.equal(isWithinChennaiServiceArea(12.9249, 80.1000), true);
  // Outside Chennai (Dindigul / Bengaluru)
  assert.equal(isWithinChennaiServiceArea(10.3624, 77.9695), false);
  assert.equal(isWithinChennaiServiceArea(12.9716, 77.5946), false);
  assert.equal(isWithinChennaiServiceArea(null, null), false);

  // Mandatory Fixed Delivery Charge validation
  assert.equal(validateFixedDeliveryCharge("").ok, false);
  assert.equal(validateFixedDeliveryCharge(0).ok, false);
  assert.equal(validateFixedDeliveryCharge(-10).ok, false);
  assert.equal(validateFixedDeliveryCharge(6000).ok, false);
  assert.deepEqual(validateFixedDeliveryCharge("75"), { ok: true, value: 75 });
  assert.equal(
    CHENNAI_OUTSIDE_AREA_ERROR,
    "This brand currently delivers only within Chennai. Please select an eligible delivery address to continue.",
  );

  // Delivery address validation (coords + text-only addresses)
  assert.equal(isChennaiAddressText("12 Anna Nagar, Chennai, 600040"), true);
  assert.equal(isChennaiAddressText("Tharamaipadi, Dindigul, 624005"), false);
  assert.equal(validateChennaiDeliveryAddress({ deliveryAddress: "12 Anna Salai, Chennai, 600002" }).ok, true);
  assert.deepEqual(
    validateChennaiDeliveryAddress({ deliveryAddress: "Tharamaipadi, Dindigul, 624005" }),
    { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR },
  );
  assert.deepEqual(
    validateChennaiDeliveryAddress({ latitude: 13.0827, longitude: 80.2707, deliveryAddress: "Tharamaipadi, Dindigul, 624005" }),
    { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR },
  );
  assert.deepEqual(
    validateChennaiDeliveryAddress({ latitude: 10.3624, longitude: 77.9695, deliveryAddress: "Dindigul" }),
    { ok: false, error: CHENNAI_OUTSIDE_AREA_ERROR },
  );
});

test("City-wide Brands billing applies fixed delivery charge regardless of distance within Chennai and preserves other categories", async () => {
  const { calculateDeliveryFee, calculateBillingSummary } = await import("../lib/billing.ts");

  // City-wide Brands: 22 km apart within Chennai -> uses fixed ₹65, NOT distance-based ₹150!
  const cityWide = calculateDeliveryFee({
    mode: "Vendor delivery",
    vendorCategory: "City-wide Brands",
    fixedDeliveryCharge: 65,
    serviceRadiusKm: 5,
    vendorCoords: { latitude: 13.0827, longitude: 80.2707 }, // Chennai Central
    customerCoords: { latitude: 12.9010, longitude: 80.2279 }, // Sholinganallur (~20+ km)
  });
  assert.equal(cityWide.isWithinRadius, true);
  assert.equal(cityWide.fee, 65);

  // City-wide Brands: customer outside Chennai -> blocked
  const outsideChennai = calculateDeliveryFee({
    mode: "Vendor delivery",
    vendorCategory: "City-wide Brands",
    fixedDeliveryCharge: 65,
    vendorCoords: { latitude: 13.0827, longitude: 80.2707 },
    customerCoords: { latitude: 10.3624, longitude: 77.9695 }, // Dindigul
  });
  assert.equal(outsideChennai.isWithinRadius, false);

  // Other category (Home food): unchanged distance-based fee & radius enforcement
  const normalVendor = calculateDeliveryFee({
    mode: "Vendor delivery",
    vendorCategory: "Home food",
    serviceRadiusKm: 5,
    vendorCoords: { latitude: 13.0827, longitude: 80.2707 },
    customerCoords: { latitude: 13.0827, longitude: 80.2800 }, // ~1 km
  });
  assert.equal(normalVendor.isWithinRadius, true);
  assert.equal(normalVendor.fee, 20);

  const summary = calculateBillingSummary({
    items: [{ name: "Brand Spice Pack", price: 200, quantity: 2 }],
    mode: "Vendor delivery",
    vendorCategory: "City-wide Brands",
    fixedDeliveryCharge: 65,
    vendorCoords: { latitude: 13.0827, longitude: 80.2707 },
    customerCoords: { latitude: 12.9249, longitude: 80.1000 },
  });
  assert.equal(summary.deliveryFee, 65);
  assert.equal(summary.isWithinRadius, true);

  // Text-only delivery address without coords (e.g. "Use a new address" in Schedule/Cart)
  const textOnlyOutside = calculateBillingSummary({
    items: [{ name: "Brand Spice Pack", price: 200, quantity: 1 }],
    mode: "Vendor delivery",
    vendorCategory: "City-wide Brands",
    fixedDeliveryCharge: 65,
    customerAddress: "45 Bypass Road, Madurai, 625010",
  });
  assert.equal(textOnlyOutside.isWithinRadius, false);
  assert.equal(
    textOnlyOutside.warningMessage,
    "This brand currently delivers only within Chennai. Please select an eligible delivery address to continue.",
  );

  const textOnlyChennai = calculateBillingSummary({
    items: [{ name: "Brand Spice Pack", price: 200, quantity: 1 }],
    mode: "Vendor delivery",
    vendorCategory: "City-wide Brands",
    fixedDeliveryCharge: 65,
    customerAddress: "14 Besant Nagar, Chennai, 600090",
  });
  assert.equal(textOnlyChennai.isWithinRadius, true);
  assert.equal(textOnlyChennai.deliveryFee, 65);
});

test("Food Brand category is wired with Crown default, no self pickup, and 6-hour same-day rules across UI, backend, and SQL", async () => {
  const { VENDOR_TYPES, vendorTypeToMarketplaceCategory } = await import("../lib/vendor-onboarding-config.ts");
  const { MARKET_GROUPS, groupMatches } = await import("../lib/market-groups.ts");

  assert.ok(VENDOR_TYPES.includes("Food Brands"));
  assert.equal(vendorTypeToMarketplaceCategory("Food Brands"), "Food Brands");
  assert.ok(MARKET_GROUPS.some((g) => g.key === "Food Brands"));
  assert.equal(groupMatches("Food Brands", "Food Brands"), true);
  assert.equal(groupMatches("Food Brands", "City-wide Brands"), true);

  const v3Ui = read("components/sheplates-v3.tsx");
  const onboardingFlowUi = read("components/vendor-onboarding-flow.tsx");
  assert.match(v3Ui, /vendor-fixed-delivery-charge-input/);
  assert.match(v3Ui, /Fixed Delivery Charge \(₹\)/);
  assert.match(v3Ui, /Food Brands Hub:/);
  assert.match(v3Ui, /Unavailable — < 6 hrs left/);
  assert.match(v3Ui, /Not available for Food Brands/);
  assert.match(onboardingFlowUi, /Food Brand vendors are enrolled in the <b>Crown<\/b> plan by default/);
  assert.match(v3Ui, /<VendorPlanAndPaymentFlow[\s\S]*fixedDeliveryCharge:\s*isCityWideBrandsVendor/);

  const { validateAgreementDetails } = await import("../lib/vendor-onboarding-config.ts");
  const missingCharge = validateAgreementDetails({
    businessName: "Shop",
    legalBusinessName: "Haziraaa",
    vendorType: "Food Brands",
    category: "Food Brands",
    ownerName: "Hazira",
    phone: "9656567677",
    email: "hacecig617@datingbomb.com",
    address: "Chennai",
    radiusKm: 5,
    delivery: true,
    pickup: false,
    fssaiNumber: "12345678901234",
    fssaiExpiry: "2028-01-01",
  });
  assert.equal(missingCharge.ok, false);
  assert.ok(missingCharge.missingFields.includes("Fixed Delivery Charge (₹)"));

  const withCharge = validateAgreementDetails({
    businessName: "Shop",
    legalBusinessName: "Haziraaa",
    vendorType: "Food Brands",
    category: "Food Brands",
    fixedDeliveryCharge: 200,
    serviceArea: "chennai",
    ownerName: "Hazira",
    phone: "9656567677",
    email: "hacecig617@datingbomb.com",
    address: "12 Anna Salai, Chennai, 600002",
    radiusKm: 5,
    delivery: true,
    pickup: false,
    fssaiNumber: "12345678901234",
    fssaiExpiry: "2028-01-01",
  });
  assert.equal(withCharge.ok, true);
  assert.deepEqual(withCharge.missingFields, []);

  const onboardingRoute = read("app/api/vendor/onboarding/route.ts");
  const onboardingFlowRoute = read("app/api/vendor/onboarding-flow/route.ts");
  const adminPlanRoute = read("app/api/admin/vendor-plan/route.ts");
  assert.match(onboardingRoute, /validateFixedDeliveryCharge/);
  assert.match(onboardingRoute, /Food Brand vendors must be on the Crown plan/);
  assert.match(onboardingRoute, /pickup_enabled: isCityWideBrand \? false/);
  assert.match(onboardingFlowRoute, /Food Brand vendors must subscribe to the Crown plan/);
  assert.match(adminPlanRoute, /Food Brand vendors must remain on the Crown plan/);

  const migrationSql = read("supabase/migrations/20261218000100_food_brand_updates.sql");
  assert.match(migrationSql, /category = 'Food Brands'/);
  assert.match(migrationSql, /pickup_enabled = false/);
  assert.match(migrationSql, /p\.code = 'crown'/);

  const razorpayRoute = read("app/api/payments/razorpay/route.ts");
  assert.match(razorpayRoute, /validateChennaiDeliveryAddress/);
  const commerceRoute = read("app/api/commerce/route.ts");
  assert.match(commerceRoute, /validateChennaiDeliveryAddress/);
  assert.match(commerceRoute, /Self pickup is not available for Food Brand vendors/);
});

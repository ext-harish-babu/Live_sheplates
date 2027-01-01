import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  customerFoodDropLimitCheck,
  dropDisplayStatus,
  effectiveFoodDropPurchasedCount,
  maxFoodDropPurchaseLimitMessage,
  validateFoodDropMaxPerCustomer,
} from "../lib/food-drops.ts";

function sampleDrop(overrides = {}) {
  return {
    id: "drop-1",
    vendorId: "vendor-1",
    productId: "prod-1",
    title: "Evening Millet Bowl",
    dropPrice: 120,
    originalPrice: 180,
    totalQuantity: 10,
    remainingQuantity: 6,
    maxQuantityPerCustomer: 2,
    startsAt: "2026-12-17T06:00:00.000Z",
    endsAt: "2026-12-20T18:00:00.000Z",
    status: "active",
    ...overrides,
  };
}

test("Maximum Quantity per Customer validation enforces positive whole numbers not exceeding Food Drop stock", () => {
  assert.deepEqual(validateFoodDropMaxPerCustomer("2", 10), { valid: true, maxPerCustomer: 2 });
  assert.deepEqual(validateFoodDropMaxPerCustomer("10", 10), { valid: true, maxPerCustomer: 10 });

  for (const invalid of ["", "0", "-1", "1.5", "2abc", "NaN"]) {
    const res = validateFoodDropMaxPerCustomer(invalid, 10);
    assert.equal(res.valid, false, `Expected '${invalid}' to fail`);
  }

  const exceeds = validateFoodDropMaxPerCustomer("11", 10);
  assert.equal(exceeds.valid, false);
  assert.match(exceeds.error || "", /cannot exceed.*total Food Drop stock/i);
});

test("Customer cumulative purchase limit uses exact validation message and prevents split-order bypass", () => {
  const drop = sampleDrop({ remainingQuantity: 8, maxQuantityPerCustomer: 2 });
  assert.equal(
    maxFoodDropPurchaseLimitMessage(2),
    "You can purchase a maximum of 2 unit(s) per Food Drop.",
  );

  // Within limit: prior 0, requested 2
  const firstOrder = customerFoodDropLimitCheck({ drop, priorPurchasedQty: 0, inCartQty: 0, requestedQty: 2 });
  assert.equal(firstOrder.allowed, true);
  assert.equal(firstOrder.maxSelectable, 2);

  // After buying 1 in first order, second order for 1 is allowed, 2 is rejected with exact message
  const secondOrderOne = customerFoodDropLimitCheck({ drop, priorPurchasedQty: 1, inCartQty: 0, requestedQty: 1 });
  assert.equal(secondOrderOne.allowed, true);
  const secondOrderTwo = customerFoodDropLimitCheck({ drop, priorPurchasedQty: 1, inCartQty: 0, requestedQty: 2 });
  assert.equal(secondOrderTwo.allowed, false);
  assert.equal(secondOrderTwo.error, "You can purchase a maximum of 2 unit(s) per Food Drop.");

  // Split across cart + another attempt also blocked cleanly
  const cartPlusNew = customerFoodDropLimitCheck({ drop, priorPurchasedQty: 0, inCartQty: 1, requestedQty: 2 });
  assert.equal(cartPlusNew.allowed, false);
  assert.equal(cartPlusNew.error, "You can purchase a maximum of 2 unit(s) per Food Drop.");

  // Already hit limit across paid orders (excluding unpaid / failed / cancelled)
  const orders = [
    { foodDropId: "drop-1", customerEmail: "c@example.com", payment: "Paid", status: "Confirmed", quantity: 1 },
    { foodDropId: "drop-1", customerEmail: "c@example.com", payment: "Failed", status: "Payment failed", quantity: 1 },
    { foodDropId: "drop-1", customerEmail: "c@example.com", payment: "Pending", status: "Awaiting payment", quantity: 1 },
    { foodDropId: "drop-1", customerEmail: "c@example.com", payment: "Paid", status: "Cancelled", quantity: 1 },
  ];
  assert.equal(effectiveFoodDropPurchasedCount("drop-1", { orders, customerEmail: "c@example.com" }), 1);

  const serverHigher = effectiveFoodDropPurchasedCount("drop-1", { serverCounts: { "drop-1": 2 }, orders, customerEmail: "c@example.com" });
  assert.equal(serverHigher, 2);
  const blocked = customerFoodDropLimitCheck({ drop, priorPurchasedQty: serverHigher, inCartQty: 0, requestedQty: 1 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.error, "You can purchase a maximum of 2 unit(s) per Food Drop.");
});

test("Sold out drops display sold_out status cleanly and limit check rejects sold out quantity", () => {
  const soldOut = sampleDrop({ remainingQuantity: 0, maxQuantityPerCustomer: 2 });
  assert.equal(dropDisplayStatus(soldOut, new Date("2026-12-17T12:00:00.000Z")), "sold_out");
  const check = customerFoodDropLimitCheck({ drop: soldOut, priorPurchasedQty: 0, inCartQty: 0, requestedQty: 1 });
  assert.equal(check.allowed, false);
  assert.match(check.error || "", /sold out/i);
});

test("Preorder, cart mutations, and unpaid checkout never decrement food_drops.remaining_quantity; payment confirmation does atomically", () => {
  const commerce = fs.readFileSync(new URL("../app/api/commerce/route.ts", import.meta.url), "utf8");
  const razorpay = fs.readFileSync(new URL("../app/api/payments/razorpay/route.ts", import.meta.url), "utf8");
  const webhookConfirm = fs.readFileSync(new URL("../lib/payment-confirm.ts", import.meta.url), "utf8");
  const dropServer = fs.readFileSync(new URL("../lib/food-drop-server.ts", import.meta.url), "utf8");
  const migration = fs.readFileSync(new URL("../supabase/migrations/20261217000100_food_drop_limits_and_payment_stock.sql", import.meta.url), "utf8");
  const v3 = fs.readFileSync(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
  const discover = fs.readFileSync(new URL("../components/customer-v2/discover.tsx", import.meta.url), "utf8");
  const profile = fs.readFileSync(new URL("../components/customer-v2/profile.tsx", import.meta.url), "utf8");

  // 1. Vendor dialogs include mandatory Maximum Quantity per Customer input & validation
  assert.match(v3, /id="food-drop-max-per-customer-input"/);
  assert.match(v3, /id="edit-food-drop-max-per-customer-input"/);
  assert.match(v3, /validateFoodDropMaxPerCustomer/);

  // 2. Cart & Schedule do NOT decrement food_drops.remaining_quantity
  const createScheduleIdx = commerce.indexOf('action === "create_schedule"');
  const checkoutCartIdx = commerce.indexOf('action === "checkout_cart"');
  assert.ok(createScheduleIdx !== -1 && checkoutCartIdx !== -1);
  const createScheduleBlock = commerce.slice(createScheduleIdx, commerce.indexOf('action === "claim_food_drop"'));
  assert.doesNotMatch(createScheduleBlock, /\.from\("food_drops"\)\s*\.update\(\{\s*remaining_quantity/);
  assert.doesNotMatch(commerce.slice(checkoutCartIdx, createScheduleIdx), /rpc\("claim_food_drops"/);

  // 3. Payment initiation revalidates before Razorpay order creation (via shared preparePendingOrder helper)
  assert.match(razorpay, /const preparePendingOrder = async[\s\S]*validateFoodDropPurchaseBeforePayment/);
  assert.match(razorpay, /action === "create_order"[\s\S]*await preparePendingOrder\(orderId\)/);

  // 4. All payment confirmation paths call atomic finalization + handle race conflicts + idempotency
  assert.match(razorpay, /const finalizeVerifiedOrder = async[\s\S]*finalizeFoodDropOrderPayment/);
  assert.match(razorpay, /action === "verify_payment"[\s\S]*await finalizeVerifiedOrder\(orderId, razorpayPaymentId\)/);
  assert.match(webhookConfirm, /finalizeFoodDropOrderPayment/);
  assert.match(commerce, /action === "mark_paid"[\s\S]*finalizeFoodDropOrderPayment/);
  assert.match(dropServer, /markFoodDropConflictAndRefund/);
  assert.match(migration, /for update/i);
  assert.match(migration, /idx_food_drop_claims_order_drop_unique/);
  assert.match(migration, /max_quantity_per_customer/);

  // 5. Customer UI disables increments at limit, displays max per customer, and renders Sold Out
  assert.match(discover, /Max .*maxQuantityPerCustomer.* per customer/);
  assert.match(discover, /"Sold Out"/);
  assert.match(profile, /Max .*maxQuantityPerCustomer.*customer/);
  assert.match(profile, /"Sold Out"/);
  assert.match(v3, /customerFoodDropLimitCheck/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const migration = fs.readFileSync(new URL("../supabase/V9_13_FOOD_DROP_CART_CHECKOUT.sql", import.meta.url), "utf8");
const commerce = fs.readFileSync(new URL("../app/api/commerce/route.ts", import.meta.url), "utf8");
const customer = fs.readFileSync(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
const discover = fs.readFileSync(new URL("../components/customer-v2/discover.tsx", import.meta.url), "utf8");

test("Food Drop cart items retain their drop identity in the commerce cart", () => {
  assert.match(migration, /add column if not exists food_drop_id uuid/i);
  assert.match(migration, /references public\.food_drops\(id\)/i);
  assert.match(commerce, /food_drop_id: item\.foodDropId/);
  assert.match(customer, /foodDropId: row\.food_drop_id/);
});

test("Food Drop checkout validates stock without deducting until backend payment confirmation", () => {
  const newMigration = fs.readFileSync(new URL("../supabase/migrations/20261217000100_food_drop_limits_and_payment_stock.sql", import.meta.url), "utf8");
  const razorpay = fs.readFileSync(new URL("../app/api/payments/razorpay/route.ts", import.meta.url), "utf8");
  const webhookConfirm = fs.readFileSync(new URL("../lib/payment-confirm.ts", import.meta.url), "utf8");
  assert.match(migration, /function public\.claim_food_drops\(p_drop_ids uuid\[\], p_quantities int\[\]\)/i);
  assert.match(newMigration, /function public\.finalize_food_drop_order_payment\(p_order_id uuid\)/i);
  assert.match(commerce, /validateFoodDropPurchaseBeforePayment/);
  assert.match(commerce, /finalizeFoodDropOrderPayment/);
  assert.match(razorpay, /finalizeFoodDropOrderPayment/);
  assert.match(webhookConfirm, /finalizeFoodDropOrderPayment/);
  assert.match(commerce, /drop\.drop_price/);
  assert.match(commerce, /grouped\.get\(String\(product\.vendor_id\)\)/);
  assert.match(commerce, /food_drop_id/);
});

test("Food Drop Preorder routes into the standard schedule and checkout flow", () => {
  assert.match(commerce, /action === "create_schedule"/);
  assert.match(commerce, /foodDropId/);
  assert.match(customer, /function preorderDrop\(drop: FoodDrop\)/);
  assert.match(customer, /foodDropId: foodDrop\?\.id/);
  assert.doesNotMatch(discover, /aria-label="Add to cart"/);
  assert.match(discover, /"Preorder"/);
});

test("Only the store can hand a Food Drop over, with the customer's code; the store never receives the code", () => {
  assert.match(commerce, /action === "verify_food_drop_pickup"/);
  assert.match(commerce, /Too many wrong codes/);
  assert.match(commerce, /provider_reference: "FOOD_DROP_CODE:"/);
  assert.match(customer, /verifyLiveFoodDropPickup\(order\.id, code\)/);
  assert.doesNotMatch(customer, /Verify Food Received/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  isFoodDropPickupOrder,
  isOrderPaidOrFoodDropPickup,
  isServerFoodDropPickup,
} from "../lib/food-drops.ts";

test("Preorder schedule awaiting payment stays visible in Cart even when foodDropId is present", () => {
  const optimisticPreorder = {
    scheduleId: "sch-1",
    foodDropId: "drop-1",
    description: "Aloo bhujia sev (Preorder)",
    status: "Awaiting payment",
    payment: "Pending",
    paymentProvider: "checkout",
  };

  assert.equal(isFoodDropPickupOrder(optimisticPreorder), false);

  // Even without paymentProvider (e.g. legacy local state), Awaiting payment must never be hidden.
  assert.equal(
    isFoodDropPickupOrder({ ...optimisticPreorder, paymentProvider: undefined }),
    false,
  );
});

test("Preorder schedule remains in Cart if server status falls back from awaiting_payment to awarded/Scheduled", () => {
  const fallbackPreorder = {
    scheduleId: "sch-1",
    foodDropId: "drop-1",
    description: "Food Drop: Aloo bhujia sev",
    status: "Scheduled",
    payment: "Pending",
    paymentProvider: "checkout",
  };

  assert.equal(isFoodDropPickupOrder(fallbackPreorder), false);
  assert.equal(isOrderPaidOrFoodDropPickup(fallbackPreorder), false);
});

test("Server reconciliation does not misclassify Preorder or cart checkout as food_drop_pickup", () => {
  assert.equal(
    isServerFoodDropPickup({
      scheduleId: "sch-1",
      orderStatus: "awaiting_payment",
      paymentProvider: "checkout",
      paymentReference: null,
      itemNames: ["Aloo bhujia sev"],
    }),
    false,
  );

  // Even if the item name mentions Food Drop or the DB fell back to awarded, checkout orders are online-paid.
  assert.equal(
    isServerFoodDropPickup({
      scheduleId: null,
      orderStatus: "awarded",
      paymentProvider: "checkout",
      paymentReference: null,
      itemNames: ["Food Drop Special — Aloo bhujia sev"],
    }),
    false,
  );
});

test("Genuine pay-at-store Food Drop pickup claims are classified as food_drop_pickup for both customer and vendor", () => {
  assert.equal(
    isServerFoodDropPickup({
      scheduleId: null,
      orderStatus: "confirmed",
      paymentProvider: "food_drop_pickup",
      paymentReference: "FOOD_DROP_CODE:482910",
      itemNames: ["Food Drop: Evening Surplus — Aloo bhujia sev"],
    }),
    true,
  );

  // Vendor snapshots mask the 6-digit code to "FOOD_DROP_CODE:"
  assert.equal(
    isServerFoodDropPickup({
      scheduleId: null,
      orderStatus: "confirmed",
      paymentProvider: "food_drop_pickup",
      paymentReference: "FOOD_DROP_CODE:",
      itemNames: ["Food Drop: Evening Surplus — Aloo bhujia sev"],
    }),
    true,
  );

  const pickupClaimOrder = {
    foodDropId: "drop-1",
    description: "Food Drop: Evening Surplus — Aloo bhujia sev",
    status: "Confirmed",
    payment: "Pending",
    paymentProvider: "food_drop_pickup",
    verificationCode: "482910",
  };
  assert.equal(isFoodDropPickupOrder(pickupClaimOrder), true);
  assert.equal(isOrderPaidOrFoodDropPickup(pickupClaimOrder), true);
});

test("Online-paid Preorder schedule uses normal paid-order timeline and is visible to vendor only after payment", () => {
  const paidPreorder = {
    scheduleId: "sch-1",
    foodDropId: "drop-1",
    description: "Aloo bhujia sev (Preorder)",
    status: "Scheduled",
    payment: "Paid",
    paymentProvider: "razorpay",
  };

  assert.equal(isFoodDropPickupOrder(paidPreorder), false);
  assert.equal(isOrderPaidOrFoodDropPickup(paidPreorder), true);
});

test("sheplates-v3 delegates server and client Food Drop classification to shared helpers", () => {
  const ui = fs.readFileSync(new URL("../components/sheplates-v3.tsx", import.meta.url), "utf8");
  assert.match(ui, /isServerFoodDropPickup\(/);
  assert.match(ui, /isFoodDropPickupOrder\(/);
  assert.match(ui, /isOrderPaidOrFoodDropPickup\(/);
  assert.match(ui, /paymentProvider:\s*"checkout"/);
  assert.doesNotMatch(ui, /\|\|\s*Boolean\(existing\?\.foodDropId\)/);
});

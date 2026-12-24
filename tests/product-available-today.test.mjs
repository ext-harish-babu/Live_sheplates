import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  getIstNow,
  getVendorEligibleTodaySlots,
  isCartOrderableToday,
  isProductAvailableTodayFlag,
  isProductOrderableToday,
  isSlotEligibleForDate,
} from "../lib/same-day-scheduling.ts";

const activeOpenVendor = {
  id: "v1",
  openToday: true,
  operational: "active",
  verification: "verified",
  marketplaceVisible: true,
};

const sampleSlots = [
  { vendorId: "v1", slotName: "Morning", startTime: "09:00 AM", endTime: "10:00 AM", isActive: true },
  { vendorId: "v1", slotName: "Lunch", startTime: "12:30 PM", endTime: "01:30 PM", isActive: true },
  { vendorId: "v1", slotName: "Evening", startTime: "06:00 PM", endTime: "07:00 PM", isActive: true },
];

// 2026-12-23T03:30:00Z = 09:00 IST (9h before 06:00 PM Evening slot; <6h before Lunch)
const morning0900Ist = new Date("2026-12-23T03:30:00Z");
// 2026-12-23T07:00:00Z = 12:30 IST (5.5h before 06:00 PM Evening slot -> all today slots expired)
const afternoon1230Ist = new Date("2026-12-23T07:00:00Z");
// 2026-12-23T18:29:59Z = 2026-12-23 23:59:59 IST
const beforeMidnightIst = new Date("2026-12-23T18:29:59Z");
// 2026-12-23T18:30:01Z = 2026-12-24 00:00:01 IST
const afterMidnightIst = new Date("2026-12-23T18:30:01Z");

test("isProductAvailableTodayFlag defaults to false and resets at Asia/Kolkata midnight", () => {
  assert.equal(isProductAvailableTodayFlag({ active: true, stock: 5 }, morning0900Ist), false);
  assert.equal(isProductAvailableTodayFlag({ availableToday: false, availableTodayDate: "2026-12-23" }, morning0900Ist), false);
  assert.equal(isProductAvailableTodayFlag({ availableToday: true }, morning0900Ist), false);
  assert.equal(isProductAvailableTodayFlag({ availableToday: true, availableTodayDate: "2026-12-22" }, morning0900Ist), false);

  const enabledFor23rd = { availableToday: true, availableTodayDate: "2026-12-23", active: true, stock: 5 };
  assert.equal(getIstNow(beforeMidnightIst).dateIso, "2026-12-23");
  assert.equal(isProductAvailableTodayFlag(enabledFor23rd, beforeMidnightIst), true);

  assert.equal(getIstNow(afterMidnightIst).dateIso, "2026-12-24");
  assert.equal(isProductAvailableTodayFlag(enabledFor23rd, afterMidnightIst), false);
});

test("6-hour cutoff controls today slot visibility, Available Today tag, and future-date fallback", () => {
  const productEnabled = {
    availableToday: true,
    availableTodayDate: "2026-12-23",
    active: true,
    stock: 10,
  };
  const productDisabled = {
    availableToday: false,
    availableTodayDate: null,
    active: true,
    stock: 10,
  };

  // At 09:00 IST only Evening (06:00 PM) meets the 6-hour advance rule
  const eligibleMorning = getVendorEligibleTodaySlots("v1", sampleSlots, morning0900Ist, true);
  assert.deepEqual(eligibleMorning, ["Evening (06:00 PM - 07:00 PM)"]);

  const enabledCheckMorning = isProductOrderableToday(
    { vendor: activeOpenVendor, product: productEnabled, quantity: 1, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(enabledCheckMorning.eligible, true);
  assert.equal(enabledCheckMorning.showAvailableTodayTag, true);

  // Exact Evening slot allowed; Morning slot blocked for <6h
  assert.equal(isSlotEligibleForDate("Evening (06:00 PM - 07:00 PM)", "2026-12-23", morning0900Ist, true).eligible, true);
  assert.equal(isSlotEligibleForDate("Morning (09:00 AM - 10:00 AM)", "2026-12-23", morning0900Ist, true).eligible, false);

  // At 12:30 IST, even Evening (06:00 PM) is <6 hours away -> tag removed & same-day blocked
  const eligibleAfternoon = getVendorEligibleTodaySlots("v1", sampleSlots, afternoon1230Ist, true);
  assert.deepEqual(eligibleAfternoon, []);

  const enabledCheckAfternoon = isProductOrderableToday(
    { vendor: activeOpenVendor, product: productEnabled, quantity: 1, deliverySlots: sampleSlots },
    afternoon1230Ist,
  );
  assert.equal(enabledCheckAfternoon.eligible, false);
  assert.equal(enabledCheckAfternoon.showAvailableTodayTag, false);
  assert.equal(enabledCheckAfternoon.reason, "lead_time");

  // Disabled Available Today hides badge and blocks same-day, while future-date slot remains eligible
  const disabledCheck = isProductOrderableToday(
    { vendor: activeOpenVendor, product: productDisabled, quantity: 1, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(disabledCheck.eligible, false);
  assert.equal(disabledCheck.showAvailableTodayTag, false);
  assert.equal(disabledCheck.reason, "not_available_today");
  assert.equal(isSlotEligibleForDate("Morning (09:00 AM - 10:00 AM)", "2026-12-24", morning0900Ist, false).eligible, true);
});

test("Stock, shop active/open status, and multi-item cart validation enforce same-day rules", () => {
  const readyProduct = { availableToday: true, availableTodayDate: "2026-12-23", active: true, stock: 3 };
  const disabledProduct = { availableToday: false, availableTodayDate: null, active: true, stock: 5 };

  // Stock insufficiency blocks same-day order and hides Available Today badge
  const lowStock = isProductOrderableToday(
    { vendor: activeOpenVendor, product: readyProduct, quantity: 4, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(lowStock.eligible, false);
  assert.equal(lowStock.showAvailableTodayTag, false);
  assert.equal(lowStock.reason, "out_of_stock");

  // Inactive product blocked
  const inactiveProduct = isProductOrderableToday(
    { vendor: activeOpenVendor, product: { ...readyProduct, active: false }, quantity: 1, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(inactiveProduct.eligible, false);
  assert.equal(inactiveProduct.showAvailableTodayTag, false);

  // Shop closed blocks same-day order and hides Available Today badge
  const closedVendor = { ...activeOpenVendor, openToday: false };
  const closedCheck = isProductOrderableToday(
    { vendor: closedVendor, product: readyProduct, quantity: 1, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(closedCheck.eligible, false);
  assert.equal(closedCheck.showAvailableTodayTag, false);
  assert.equal(closedCheck.reason, "shop_closed");

  // Suspended / unverified shop blocked
  const suspendedCheck = isProductOrderableToday(
    { vendor: { ...activeOpenVendor, operational: "suspended" }, product: readyProduct, quantity: 1, deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(suspendedCheck.eligible, false);
  assert.equal(suspendedCheck.showAvailableTodayTag, false);
  assert.equal(suspendedCheck.reason, "shop_inactive");

  // Cart validation: passes when all items are eligible
  const validCart = isCartOrderableToday(
    { vendor: activeOpenVendor, items: [{ product: readyProduct, quantity: 2 }], deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(validCart.eligible, true);

  // Cart validation: fails if any item disables Available Today or exceeds stock
  const mixedCart = isCartOrderableToday(
    {
      vendor: activeOpenVendor,
      items: [
        { product: readyProduct, quantity: 1 },
        { product: disabledProduct, quantity: 1 },
      ],
      deliverySlots: sampleSlots,
    },
    morning0900Ist,
  );
  assert.equal(mixedCart.eligible, false);
  assert.equal(mixedCart.reason, "not_available_today");

  const overStockCart = isCartOrderableToday(
    { vendor: activeOpenVendor, items: [{ product: readyProduct, quantity: 5 }], deliverySlots: sampleSlots },
    morning0900Ist,
  );
  assert.equal(overStockCart.eligible, false);
  assert.equal(overStockCart.reason, "out_of_stock");
});

test("Migration, API validation, cron reset, and UI wiring exist cleanly", () => {
  const migrationSql = fs.readFileSync(
    path.join(process.cwd(), "supabase", "migrations", "20261223000400_product_available_today.sql"),
    "utf8",
  );
  assert.match(migrationSql, /available_today\s+boolean\s+not null\s+default\s+false/i);
  assert.match(migrationSql, /available_today_date\s+date/i);
  assert.match(migrationSql, /reset_stale_available_today_flags/i);
  assert.match(migrationSql, /product_today_availability/i);
  assert.match(migrationSql, /Asia\/Kolkata/);
  assert.doesNotMatch(migrationSql, /update\s+public\.orders/i);

  const commerceApi = fs.readFileSync(path.join(process.cwd(), "app", "api", "commerce", "route.ts"), "utf8");
  assert.match(commerceApi, /isProductAvailableTodayFlag/);
  assert.match(commerceApi, /today_availability/);
  assert.match(commerceApi, /stock_quantity/);
  assert.match(commerceApi, /operational_status/);
  assert.match(commerceApi, /verification_status/);
  assert.match(commerceApi, /isSlotEligibleForDate/);

  const supabaseLib = fs.readFileSync(path.join(process.cwd(), "lib", "supabase.ts"), "utf8");
  assert.match(supabaseLib, /product_today_availability/);
  assert.match(supabaseLib, /today_availability/);

  const cronRoute = fs.readFileSync(path.join(process.cwd(), "app", "api", "cron", "schedule-deadline", "route.ts"), "utf8");
  assert.match(cronRoute, /reset_stale_available_today_flags/);
  assert.match(cronRoute, /resetAvailableTodayCount/);

  const v3Ui = fs.readFileSync(path.join(process.cwd(), "components", "sheplates-v3.tsx"), "utf8");
  const homeUi = fs.readFileSync(path.join(process.cwd(), "components", "customer-v2", "home-sections.tsx"), "utf8");
  const profileUi = fs.readFileSync(path.join(process.cwd(), "components", "customer-v2", "profile.tsx"), "utf8");
  assert.match(v3Ui, /Available Today/);
  assert.match(v3Ui, /setAvailableToday/);
  assert.match(v3Ui, /isCartOrderableToday/);
  assert.match(v3Ui, /isProductOrderableToday/);
  assert.match(homeUi, /available-today-tag/);
  assert.match(profileUi, /available-today-tag/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("IST same-day 4-hour scheduling rules parse slots and enforce exact lead time", async () => {
  const {
    SAME_DAY_LEAD_ERROR,
    getIstNow,
    parseSlotStartMinutes,
    isSlotEligibleForDate,
  } = await import("../lib/same-day-scheduling.ts");

  assert.equal(
    SAME_DAY_LEAD_ERROR,
    "Same-day orders must be placed at least 6 hours before the scheduled delivery slot. Please select another available slot.",
  );

  // Slot parsing across all formats
  assert.equal(parseSlotStartMinutes("06:00–07:00 AM"), 6 * 60);
  assert.equal(parseSlotStartMinutes("12:00–01:00 PM"), 12 * 60);
  assert.equal(parseSlotStartMinutes("05:00–06:00 PM"), 17 * 60);
  assert.equal(parseSlotStartMinutes("Morning (06:00 AM - 07:00 AM)"), 6 * 60);
  assert.equal(parseSlotStartMinutes("Dinner (08:30 PM - 09:30 PM)"), 20 * 60 + 30);
  assert.equal(parseSlotStartMinutes("Store pickup"), null);

  // 2026-12-17 10:00 AM IST = 2026-12-17 04:30 UTC
  const tenAmIst = new Date(Date.UTC(2026, 11, 17, 4, 30, 0));
  const ist = getIstNow(tenAmIst);
  assert.equal(ist.dateIso, "2026-12-17");
  assert.equal(ist.minutesOfDay, 10 * 60);

  // 12:00 PM slot is 2 hours away (< 6h) -> blocked with exact message
  const tooSoon = isSlotEligibleForDate("12:00–01:00 PM", "2026-12-17", tenAmIst, true);
  assert.equal(tooSoon.eligible, false);
  assert.equal(tooSoon.reason, "lead_time");
  assert.equal(tooSoon.message, SAME_DAY_LEAD_ERROR);

  // 02:00 PM slot is 4 hours away (< 6h) -> blocked under 6-hour rule
  const fourHours = isSlotEligibleForDate("Afternoon (02:00 PM - 03:00 PM)", "2026-12-17", tenAmIst, true);
  assert.equal(fourHours.eligible, false);
  assert.equal(fourHours.reason, "lead_time");

  // 04:00 PM slot is exactly 6 hours away -> eligible
  const exactSixHours = isSlotEligibleForDate("Evening (04:00 PM - 05:00 PM)", "2026-12-17", tenAmIst, true);
  assert.equal(exactSixHours.eligible, true);

  // 05:00 PM slot is 7 hours away -> eligible
  const sevenHours = isSlotEligibleForDate("05:00–06:00 PM", "2026-12-17", tenAmIst, true);
  assert.equal(sevenHours.eligible, true);

  // Closed shop blocks same-day ordering even for evening slots
  const closedToday = isSlotEligibleForDate("07:00–08:00 PM", "2026-12-17", tenAmIst, false);
  assert.equal(closedToday.eligible, false);
  assert.equal(closedToday.reason, "shop_closed");

  // Future dates remain eligible even when shop is closed today
  const futureOpen = isSlotEligibleForDate("06:00–07:00 AM", "2026-12-18", tenAmIst, false);
  assert.equal(futureOpen.eligible, true);
});

test("Customer UI, View Store hanging board, and commerce API enforce same-day rules and shop status", () => {
  const v3Ui = read("components/sheplates-v3.tsx");
  const profileUi = read("components/customer-v2/profile.tsx");
  const commerceRoute = read("app/api/commerce/route.ts");

  // Frontend ScheduleDialog & CartView
  assert.match(v3Ui, /isSlotEligibleForDate/);
  assert.match(v3Ui, /SAME_DAY_LEAD_ERROR/);
  assert.match(v3Ui, /disabled=\{!eligible\}/);
  assert.match(v3Ui, /min=\{minScheduleDate\}/);
  assert.match(v3Ui, /min=\{minCartDeliveryDate\}/);

  // Hanging Shop Open / Closed status board in View Store (ShopStatusBoard component rendered in profile.tsx)
  const kitUi = read("components/customer-v2/kit.tsx");
  assert.match(profileUi, /ShopStatusBoard/);
  assert.match(profileUi, /vendor\.openToday/);
  assert.match(kitUi, /data-testid="shop-status-board"/);
  assert.match(kitUi, /SHOP OPEN/);
  assert.match(kitUi, /SHOP CLOSED/);
  assert.match(kitUi, /bg-emerald-600/);
  assert.match(kitUi, /bg-rose-600/);

  // Backend commerce route
  assert.match(commerceRoute, /store_open_today/);
  assert.match(commerceRoute, /isSlotEligibleForDate/);
  assert.match(commerceRoute, /SAME_DAY_LEAD_ERROR/);
  assert.match(commerceRoute, /SHOP_CLOSED_SAME_DAY_ERROR/);

  // Database migration updates enforce_order_date and product_schedules start_date check for IST same-day orders
  const migrationSql = read("supabase/migrations/20261217000100_same_day_order_scheduling.sql");
  assert.match(migrationSql, /create or replace function public\.enforce_order_date/);
  assert.match(migrationSql, /Asia\/Kolkata/);
  assert.match(migrationSql, /enforce_schedule_start_date/);
});

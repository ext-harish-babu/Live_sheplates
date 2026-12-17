import { test } from "node:test";
import assert from "node:assert/strict";
import { getVendorOrderAcceptanceStatus } from "../lib/same-day-scheduling.ts";

// IST is UTC+5:30.
// 2026-12-17T08:00:00+05:30 = 2026-12-17T02:30:00Z (morning: 4+ hours before 12:00 PM & 07:00 PM slots)
// 2026-12-17T16:00:00+05:30 = 2026-12-17T10:30:00Z (4 PM IST: <4 hrs before 07:00 PM slot, all default slots past cutoff)

test("getVendorOrderAcceptanceStatus handles all shop status and IST 4-hour cutoff states", () => {
  const morningIst = new Date("2026-12-17T02:30:00Z"); // 08:00 IST
  const lateIst = new Date("2026-12-17T10:30:00Z"); // 16:00 IST

  const slots = [
    { vendorId: "v1", slotName: "Lunch", startTime: "12:30 PM", endTime: "01:30 PM", isActive: true },
    { vendorId: "v1", slotName: "Dinner", startTime: "07:00 PM", endTime: "08:00 PM", isActive: true },
  ];

  // 1. Open & both today and future slots eligible
  assert.deepEqual(getVendorOrderAcceptanceStatus({ id: "v1", openToday: true }, slots, morningIst), {
    tone: "green",
    label: "Accepting today's & future orders",
    todayAvailable: true,
    futureAvailable: true,
  });

  // 2. Open & all today slots crossed 4-hour cutoff, future slots available
  assert.deepEqual(getVendorOrderAcceptanceStatus({ id: "v1", openToday: true }, slots, lateIst), {
    tone: "amber",
    label: "Accepting future orders only",
    todayAvailable: false,
    futureAvailable: true,
  });

  // 3. Closed & future slots available
  assert.deepEqual(getVendorOrderAcceptanceStatus({ id: "v1", openToday: false }, slots, morningIst), {
    tone: "amber",
    label: "Accepting pre-orders only",
    todayAvailable: false,
    futureAvailable: true,
  });

  // 4. Open & all configured slots inactive -> no slots currently available
  const inactiveSlots = slots.map((s) => ({ ...s, isActive: false }));
  assert.deepEqual(getVendorOrderAcceptanceStatus({ id: "v1", openToday: true }, inactiveSlots, morningIst), {
    tone: "red",
    label: "No slots currently available",
    todayAvailable: false,
    futureAvailable: false,
  });

  // 5. Closed & all configured slots inactive -> currently not accepting orders
  assert.deepEqual(getVendorOrderAcceptanceStatus({ id: "v1", openToday: false }, inactiveSlots, morningIst), {
    tone: "red",
    label: "Currently not accepting orders",
    todayAvailable: false,
    futureAvailable: false,
  });
});

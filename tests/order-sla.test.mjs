import test from "node:test";
import assert from "node:assert/strict";
import {
  getOrderSlaDeadlines,
  getOrderSlaMilestoneLabel,
  isOrderSlaMilestoneSatisfied,
  parseSlotRange,
} from "../lib/order-sla.mjs";

test("parses slot ranges and applies the configured IST milestone offsets", () => {
  const slot = parseSlotRange("7:00 AM - 8:00 AM");
  assert.deepEqual(slot, { startMinutes: 420, endMinutes: 480 });

  const deadlines = getOrderSlaDeadlines({
    created_at: "2026-12-07T18:00:00.000Z",
    scheduled_date: "2026-12-08",
    scheduled_slot: "Morning",
  }, { start_time: "07:00:00", end_time: "08:00:00" });

  assert.equal(deadlines.prepare.toISOString(), "2026-12-08T00:00:00.000Z");
  assert.equal(deadlines.ready.toISOString(), "2026-12-08T00:30:00.000Z");
  assert.equal(deadlines.dispatch.toISOString(), "2026-12-08T02:00:00.000Z");
  assert.equal(deadlines.complete.toISOString(), "2026-12-08T03:00:00.000Z");
  assert.equal(deadlines.accept.toISOString(), "2026-12-07T18:10:00.000Z");
});

test("inherits meridiem and handles overnight text slot ranges", () => {
  assert.deepEqual(parseSlotRange("11 PM - 1 AM"), { startMinutes: 1380, endMinutes: 1500 });
  assert.deepEqual(parseSlotRange("7 - 8 AM"), { startMinutes: 420, endMinutes: 480 });
  const deadlines = getOrderSlaDeadlines({
    created_at: "2026-12-07T18:00:00.000Z",
    scheduled_date: "2026-12-08",
    scheduled_slot: "by vendor",
  });
  assert.ok(deadlines);
  assert.equal(deadlines.accept.toISOString(), "2026-12-07T18:10:00.000Z");
  assert.equal(deadlines.prepare, null);
});

test("a 17:12 IST order reaches its acceptance deadline at 17:22 IST", () => {
  const deadlines = getOrderSlaDeadlines({
    created_at: "2026-12-08T11:42:00.000Z",
    scheduled_date: "2026-12-09",
    scheduled_slot: "12 PM to 1 PM",
  });

  assert.equal(deadlines.accept.toISOString(), "2026-12-08T11:52:00.000Z");
  assert.equal(deadlines.prepare.toISOString(), "2026-12-09T05:00:00.000Z");
  assert.equal(deadlines.ready.toISOString(), "2026-12-09T05:30:00.000Z");
  assert.equal(deadlines.dispatch.toISOString(), "2026-12-09T07:00:00.000Z");
  assert.equal(deadlines.complete.toISOString(), "2026-12-09T08:00:00.000Z");
});

test("pickup and delivery milestones use their own completion states", () => {
  assert.equal(isOrderSlaMilestoneSatisfied("awarded", "vendor_delivery", "accept"), false);
  assert.equal(isOrderSlaMilestoneSatisfied("awaiting_payment", "vendor_delivery", "accept"), false);
  assert.equal(isOrderSlaMilestoneSatisfied("confirmed", "vendor_delivery", "accept"), true);
  assert.equal(isOrderSlaMilestoneSatisfied("preparing", "vendor_delivery", "prepare"), true);
  assert.equal(isOrderSlaMilestoneSatisfied("ready_for_pickup", "self_pickup", "dispatch"), false);
  assert.equal(isOrderSlaMilestoneSatisfied("order_completed", "third_party_delivery", "dispatch"), true);
  assert.equal(isOrderSlaMilestoneSatisfied("out_for_delivery", "vendor_delivery", "complete"), false);
  assert.equal(getOrderSlaMilestoneLabel("dispatch", "self_pickup"), "Record the pickup handover");
});

const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;

function parseTimePart(value, inheritedMeridiem) {
  const match = String(value || "").trim().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(AM|PM)?$/i);
  if (!match) return null;

  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  const meridiem = (match[3] || inheritedMeridiem || "").toUpperCase();
  if (minute > 59 || hour > 24 || hour < 0) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (meridiem === "PM" ? 12 : 0);
  }
  if (hour > 23) return null;
  return hour * 60 + minute;
}

export function parseSlotRange(value, configuredSlot) {
  if (configuredSlot?.start_time && configuredSlot?.end_time) {
    const start = parseTimePart(configuredSlot.start_time, "");
    const end = parseTimePart(configuredSlot.end_time, "");
    if (start !== null && end !== null && end > start) return { startMinutes: start, endMinutes: end };
  }

  const range = String(value || "").trim().match(/^(.+?)\s*(?:-|–|—|\bto\b)\s*(.+)$/i);
  if (!range) return null;
  const meridiem = range[2].match(/\b(AM|PM)\b/i)?.[1] || range[1].match(/\b(AM|PM)\b/i)?.[1] || "";
  const start = parseTimePart(range[1], meridiem);
  let end = parseTimePart(range[2], meridiem);
  if (start === null || end === null) return null;
  if (end <= start) end += 24 * 60;
  return { startMinutes: start, endMinutes: end };
}

function istWallTimeToDate(date, minutes) {
  const [year, month, day] = String(date || "").split("-").map(Number);
  if (!year || !month || !day) return null;
  const utcMillis = Date.UTC(year, month - 1, day, 0, minutes) - IST_OFFSET_MINUTES * MINUTE_MS;
  const parsed = new Date(utcMillis);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function getOrderSlaDeadlines(order, configuredSlot) {
  const createdAt = new Date(order.created_at || "").getTime();
  if (!Number.isFinite(createdAt)) return null;
  const slot = parseSlotRange(order.scheduled_slot, configuredSlot);
  const start = slot ? istWallTimeToDate(order.scheduled_date, slot.startMinutes) : null;
  const end = slot ? istWallTimeToDate(order.scheduled_date, slot.endMinutes) : null;
  return {
    accept: new Date(createdAt + 10 * MINUTE_MS),
    prepare: start ? new Date(start.getTime() - 90 * MINUTE_MS) : null,
    ready: start ? new Date(start.getTime() - 60 * MINUTE_MS) : null,
    dispatch: end ? new Date(end.getTime() - 30 * MINUTE_MS) : null,
    complete: end ? new Date(end.getTime() + 30 * MINUTE_MS) : null,
  };
}

export function isOrderSlaMilestoneSatisfied(status, mode, milestone) {
  const current = String(status || "").toLowerCase();
  const fulfillment = String(mode || "").toLowerCase();
  if (["cancelled", "expired"].includes(current)) return true;

  if (milestone === "accept") return current !== "awarded" && current !== "awaiting_payment";
  if (milestone === "prepare") return ["preparing", "ready", "ready_for_pickup", "out_for_delivery", "delivered", "completed", "order_completed"].includes(current);
  if (milestone === "ready") return ["ready", "ready_for_pickup", "out_for_delivery", "delivered", "completed", "order_completed"].includes(current);
  if (milestone === "dispatch") {
    return fulfillment === "vendor_delivery"
      ? ["out_for_delivery", "delivered", "completed", "order_completed"].includes(current)
      : ["delivered", "completed", "order_completed", "picked_up_by_user", "picked_up_by_third_party_for_user"].includes(current);
  }
  if (milestone === "complete") {
    return ["delivered", "completed", "order_completed"].includes(current);
  }
  return false;
}

export function getOrderSlaMilestoneLabel(milestone, mode) {
  const pickup = String(mode || "").toLowerCase() !== "vendor_delivery";
  const labels = {
    accept: "Accept the order",
    prepare: "Move the order to Preparing",
    ready: pickup ? "Mark the order Ready for pickup" : "Mark the order Ready",
    dispatch: pickup ? "Record the pickup handover" : "Mark the order Out for delivery",
    complete: pickup ? "Mark the order Order Completed" : "Mark the order Delivered",
  };
  return labels[milestone] || "Update the order";
}

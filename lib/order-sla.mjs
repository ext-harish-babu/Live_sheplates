const IST_OFFSET_MINUTES = 330;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const PERIOD_WINDOWS = {
  morning: { min: 240, max: 720, label: "Morning" },      // 04:00 AM - 11:59 AM
  afternoon: { min: 720, max: 1020, label: "Afternoon" }, // 12:00 PM - 04:59 PM
  evening: { min: 960, max: 1320, label: "Evening" },     // 04:00 PM - 09:59 PM
  night: { min: 1200, max: 300, label: "Night" },         // 08:00 PM - 04:59 AM (wraps)
};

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

function parseRawTimeRange(text) {
  const range = String(text || "").trim().match(/^(.+?)\s*(?:-|–|—|\bto\b)\s*(.+)$/i);
  if (!range) return null;
  const meridiem = range[2].match(/\b(AM|PM)\b/i)?.[1] || range[1].match(/\b(AM|PM)\b/i)?.[1] || "";
  const start = parseTimePart(range[1], meridiem);
  let end = parseTimePart(range[2], meridiem);
  if (start === null || end === null) return null;
  if (end <= start) end += 24 * 60;
  return { startMinutes: start, endMinutes: end };
}

export function extractBaseSlotName(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const parenMatch = raw.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch && parseRawTimeRange(parenMatch[2])) {
    return parenMatch[1].trim();
  }
  return raw;
}

export function parseSlotRange(value, configuredSlot) {
  if (configuredSlot?.start_time && configuredSlot?.end_time) {
    const start = parseTimePart(configuredSlot.start_time, "");
    const end = parseTimePart(configuredSlot.end_time, "");
    if (start !== null && end !== null && end > start) return { startMinutes: start, endMinutes: end };
  }

  const raw = String(value || "").trim();
  if (!raw) return null;
  const parenMatch = raw.match(/\(([^()]+)\)\s*$/);
  if (parenMatch) {
    const inner = parseRawTimeRange(parenMatch[1]);
    if (inner) return inner;
  }

  return parseRawTimeRange(raw);
}

export function deriveSlotPeriodName(startMinutes) {
  const normalized = ((Number(startMinutes) % 1440) + 1440) % 1440;
  if (normalized >= 240 && normalized < 720) return "Morning";
  if (normalized >= 720 && normalized < 1020) return "Afternoon";
  if (normalized >= 1020 && normalized < 1260) return "Evening";
  return "Night";
}

export function isSlotPeriodMismatched(slotName, startMinutes) {
  const normalizedName = String(slotName || "").trim().toLowerCase();
  const window = PERIOD_WINDOWS[normalizedName];
  if (!window || !Number.isFinite(startMinutes)) return false;
  const m = ((Number(startMinutes) % 1440) + 1440) % 1440;
  if (window.min < window.max) {
    return m < window.min || m >= window.max;
  }
  return m < window.min && m >= window.max;
}

export function formatMinutes12(minutes) {
  const normalized = ((Number(minutes) % 1440) + 1440) % 1440;
  let hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  const meridiem = hour >= 12 ? "PM" : "AM";
  hour = hour % 12;
  if (hour === 0) hour = 12;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${meridiem}`;
}

export function formatAccurateSlotDisplay(scheduledSlot, configuredSlot) {
  const raw = String(scheduledSlot || "").trim();
  const range = parseSlotRange(raw, configuredSlot);
  if (!range) return raw || "Time not set";

  const timeRange = `${formatMinutes12(range.startMinutes)} – ${formatMinutes12(range.endMinutes)}`;
  const rawBase = extractBaseSlotName(raw);
  const hasExplicitRangeInRaw = Boolean(parseRawTimeRange(raw)) || /\(([^()]+)\)\s*$/.test(raw);
  const candidateLabel = !hasExplicitRangeInRaw && configuredSlot?.slot_name
    ? String(configuredSlot.slot_name).trim()
    : (parseRawTimeRange(rawBase) ? "" : rawBase);

  if (!candidateLabel) {
    return configuredSlot?.slot_name
      ? `${isSlotPeriodMismatched(configuredSlot.slot_name, range.startMinutes) ? deriveSlotPeriodName(range.startMinutes) : String(configuredSlot.slot_name).trim()} (${timeRange})`
      : timeRange;
  }

  const normalizedLabel = isSlotPeriodMismatched(candidateLabel, range.startMinutes)
    ? deriveSlotPeriodName(range.startMinutes)
    : candidateLabel;
  return `${normalizedLabel} (${timeRange})`;
}

export function istDateKey(dateOrMs = Date.now()) {
  const ms = typeof dateOrMs === "number" ? dateOrMs : new Date(dateOrMs).getTime();
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + IST_OFFSET_MINUTES * MINUTE_MS).toISOString().slice(0, 10);
}

export function shiftIstDateKey(dateKey, deltaDays) {
  const [year, month, day] = String(dateKey || "").split("-").map(Number);
  if (!year || !month || !day) return "";
  return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
}

export function isOrderEligibleForNewSlaAlerts(order, nowMs = Date.now()) {
  const current = String(order?.status || "").toLowerCase();
  if (["delivered", "completed", "order_completed", "cancelled", "expired", "awaiting_payment"].includes(current)) {
    return false;
  }
  const todayIst = istDateKey(nowMs);
  const cutoffDate = shiftIstDateKey(todayIst, -1);
  const createdAtMs = new Date(order?.created_at || "").getTime();
  const recentCreated = Number.isFinite(createdAtMs) && createdAtMs >= nowMs - 2 * DAY_MS;
  const scheduledDate = String(order?.scheduled_date || "").trim();
  if (scheduledDate && cutoffDate && scheduledDate >= cutoffDate) return true;
  return recentCreated;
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

export function getExpectedOrderStatusLabel(milestone, mode) {
  const pickup = String(mode || "").toLowerCase() !== "vendor_delivery";
  const labels = {
    accept: "Confirmed",
    prepare: "Preparing",
    ready: pickup ? "Ready For Pickup" : "Ready",
    dispatch: pickup ? "Picked Up" : "Out For Delivery",
    complete: pickup ? "Order Completed" : "Delivered",
  };
  return labels[milestone] || "Updated";
}

export function formatOverdueDuration(deadlineAt, referenceMs = Date.now()) {
  const deadlineMs = new Date(deadlineAt || "").getTime();
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(referenceMs)) return "0m";
  const diffMinutes = Math.max(0, Math.floor((referenceMs - deadlineMs) / MINUTE_MS));
  const days = Math.floor(diffMinutes / 1440);
  const hours = Math.floor((diffMinutes % 1440) / 60);
  const minutes = diffMinutes % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

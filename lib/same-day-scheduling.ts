export const SAME_DAY_MIN_LEAD_MINUTES = 4 * 60;
export const SAME_DAY_LEAD_ERROR =
  "Same-day orders must be placed at least 4 hours before the scheduled delivery slot. Please select another available slot.";
export const SHOP_CLOSED_SAME_DAY_ERROR =
  "This shop is currently closed for same-day orders. Please select a future delivery date.";

export type IstNow = {
  dateIso: string;
  minutesOfDay: number;
};

/** Returns the current date (YYYY-MM-DD) and minutes since midnight in Asia/Kolkata (IST). */
export function getIstNow(now: Date = new Date()): IstNow {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "00";
  const dateIso = `${part("year")}-${part("month")}-${part("day")}`;
  const hour = Number(part("hour")) || 0;
  const minute = Number(part("minute")) || 0;
  return { dateIso, minutesOfDay: hour * 60 + minute };
}

/**
 * Parses the start time (in minutes since midnight) from any Sheplates slot label:
 * - "06:00–07:00 AM" -> 360
 * - "12:00–01:00 PM" -> 720
 * - "05:00–06:00 PM" -> 1020
 * - "Morning (06:00 AM - 07:00 AM)" -> 360
 * - "Lunch (12:00 PM - 01:00 PM)" -> 720
 * - "14:00 - 15:00" -> 840
 * Returns null for non-time labels such as "Store pickup" or "Vendor to confirm".
 */
export function parseSlotStartMinutes(slotLabel: string): number | null {
  const text = String(slotLabel || "").trim();
  if (!text) return null;

  // Case 1: Start time has an explicit AM/PM right after it, e.g. "Morning (06:00 AM - 07:00 AM)"
  const explicitStart = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(text);
  // Case 2: Range shares a trailing AM/PM, e.g. "05:00–06:00 PM"
  const rangeWithTrailingMeridiem = /(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(text);

  let hour: number;
  let minute: number;
  let meridiem = "";

  if (rangeWithTrailingMeridiem && !/(\d{1,2}):(\d{2})\s*(AM|PM)\s*[–-]/i.test(text)) {
    hour = Number(rangeWithTrailingMeridiem[1]);
    minute = Number(rangeWithTrailingMeridiem[2]);
    meridiem = rangeWithTrailingMeridiem[5].toUpperCase();
  } else if (explicitStart) {
    hour = Number(explicitStart[1]);
    minute = Number(explicitStart[2]);
    meridiem = explicitStart[3].toUpperCase();
  } else {
    const plain24 = /(\d{1,2}):(\d{2})/.exec(text);
    if (!plain24) return null;
    hour = Number(plain24[1]);
    minute = Number(plain24[2]);
  }

  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) return null;
  if (meridiem === "PM" && hour < 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  if (hour < 0 || hour > 23) return null;
  return hour * 60 + minute;
}

export type SlotEligibility = {
  eligible: boolean;
  reason?: "past_date" | "shop_closed" | "lead_time";
  message?: string;
  minutesRemaining?: number;
};

/**
 * Validates whether a delivery slot is bookable for the given date (YYYY-MM-DD) in IST.
 * Future dates (> today IST) are always eligible.
 * Same-day orders require the vendor shop to be open today and at least 4 hours (240 mins)
 * before the scheduled delivery slot start time in IST.
 */
export function isSlotEligibleForDate(
  slotLabel: string,
  dateIso: string,
  now: Date = new Date(),
  vendorOpenToday = true,
): SlotEligibility {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
    return { eligible: false, reason: "past_date", message: "Choose a valid delivery date." };
  }
  const ist = getIstNow(now);
  if (dateIso > ist.dateIso) return { eligible: true };
  if (dateIso < ist.dateIso) {
    return { eligible: false, reason: "past_date", message: "Choose today or a future delivery date." };
  }

  if (!vendorOpenToday) {
    return { eligible: false, reason: "shop_closed", message: SHOP_CLOSED_SAME_DAY_ERROR };
  }

  const startMinutes = parseSlotStartMinutes(slotLabel);
  if (startMinutes === null) {
    return { eligible: true };
  }

  const minutesRemaining = startMinutes - ist.minutesOfDay;
  if (minutesRemaining < SAME_DAY_MIN_LEAD_MINUTES) {
    return {
      eligible: false,
      reason: "lead_time",
      message: SAME_DAY_LEAD_ERROR,
      minutesRemaining,
    };
  }
  return { eligible: true, minutesRemaining };
}

export type MapVendorOrderStatus = {
  tone: "green" | "amber" | "red";
  label: string;
  todayAvailable: boolean;
  futureAvailable: boolean;
};

const DEFAULT_VENDOR_SLOT_LABELS = [
  "06:00–07:00 AM",
  "07:00–08:00 AM",
  "08:00–09:00 AM",
  "12:00–01:00 PM",
  "05:00–06:00 PM",
  "07:00–08:00 PM",
];

function addOneDayIso(dateIso: string): string {
  const d = new Date(`${dateIso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Computes the dynamic order acceptance status based on shop open/closed status,
 * active delivery slots, and the 4-hour same-day ordering cutoff in IST.
 */
export function getVendorOrderAcceptanceStatus(
  vendor: { id: string; openToday?: boolean },
  deliverySlots: Array<{ vendorId: string; slotName: string; startTime: string; endTime: string; isActive: boolean }> = [],
  now: Date = new Date(),
): MapVendorOrderStatus {
  const vendorId = String(vendor.id || "").toLowerCase();
  const allVendorSlots = deliverySlots.filter((s) => String(s.vendorId || "").toLowerCase() === vendorId);
  const activeSlotLabels = allVendorSlots.length > 0
    ? allVendorSlots.filter((s) => s.isActive).map((s) => `${s.slotName} (${s.startTime} - ${s.endTime})`)
    : DEFAULT_VENDOR_SLOT_LABELS;

  const todayIst = getIstNow(now).dateIso;
  const tomorrowIst = addOneDayIso(todayIst);
  const todayAvailable = Boolean(vendor.openToday) && activeSlotLabels.some(
    (label) => isSlotEligibleForDate(label, todayIst, now, true).eligible,
  );
  const futureAvailable = activeSlotLabels.some(
    (label) => isSlotEligibleForDate(label, tomorrowIst, now, true).eligible,
  );

  if (vendor.openToday) {
    if (todayAvailable && futureAvailable) {
      return { tone: "green", label: "Accepting today's & future orders", todayAvailable, futureAvailable };
    }
    if (todayAvailable) {
      return { tone: "green", label: "Accepting orders today", todayAvailable, futureAvailable };
    }
    if (futureAvailable) {
      return { tone: "amber", label: "Accepting future orders only", todayAvailable, futureAvailable };
    }
    return { tone: "red", label: "No slots currently available", todayAvailable, futureAvailable };
  }

  if (futureAvailable) {
    return { tone: "amber", label: "Accepting pre-orders only", todayAvailable, futureAvailable };
  }
  return { tone: "red", label: "Currently not accepting orders", todayAvailable, futureAvailable };
}

export const getMapVendorOrderStatus = getVendorOrderAcceptanceStatus;

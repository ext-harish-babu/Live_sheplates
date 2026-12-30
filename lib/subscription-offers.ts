import { addBillingCycleMonth, getIstDateKey, getBillingCycleMeta } from "./plans.ts";

export type Offer = { code: string; active: boolean; starts_on: string | null; ends_on: string | null };
export const benefits = new Map([
  ["WELCOME2027", { cycle: "monthly", months: 0, label: "Extended access through 14 March 2027 inclusive" }],
  ["QUARTERPLUS1", { cycle: "quarterly", months: 4, label: "1 month free · 4 months total" }],
  ["HALFYEARPLUS2", { cycle: "half_yearly", months: 8, label: "2 months free · 8 months total" }],
  ["ANNUALPLUS3", { cycle: "yearly", months: 15, label: "3 months free · 15 months total" }],
]);

export function offerError(offer: Offer, cycle: string, firstPurchase: boolean, now = new Date()) {
  const rule = benefits.get(offer.code);
  if (!rule || !offer.active) return "This offer is unavailable.";
  if (cycle !== rule.cycle) return "Select " + getBillingCycleMeta(rule.cycle).label + " billing to use this offer.";
  if (offer.code === "WELCOME2027" && !firstPurchase) return "This offer is for new vendors only.";
  const today = getIstDateKey(now);
  if (offer.starts_on && today < offer.starts_on) return "This offer has not started.";
  if (offer.ends_on && today > offer.ends_on) return "This offer has expired.";
  return "";
}

export function offerEnd(code: string, anchor: string) {
  const rule = benefits.get(code);
  if (!rule) throw new Error("Unknown offer code.");
  if (code === "WELCOME2027") return "2027-03-14T23:59:59.999+05:30";
  // Clamp once in the billing time zone, including payments just after midnight.
  const offset = 330 * 60000;
  const local = new Date(Date.parse(anchor) + offset);
  return new Date(addBillingCycleMonth(local, rule.months).getTime() - offset).toISOString();
}

/**
 * Home-food weekly menu. A home chef cooks a different menu each weekday, in up to three meals, as separate veg and non-veg plans.
 * - The PRICE belongs to a plan: one product per meal and diet (for example "Veg Lunch plan"), the same flat price every day.
 *   That product is what the customer buys, so checkout, payment, GST and settlement work exactly as for any other product.
 * - The DISHES belong to a weekday: what the chef cooks in that plan on that day. Customers see them before they order.
 * A customer can order one day, subscribe to chosen weekdays, or subscribe to the whole week, always starting tomorrow or later.
 */
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const WEEKDAY_NAMES: Record<Weekday, string> = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
export const MEALS = ["breakfast", "lunch", "dinner"] as const;
export const DIETS = ["veg", "non_veg"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type Meal = (typeof MEALS)[number];
export type Diet = (typeof DIETS)[number];
export const MEAL_LABEL: Record<Meal, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
export const DIET_LABEL: Record<Diet, string> = { veg: "Veg", non_veg: "Non-veg" };
export const MAX_DISHES = 12, MAX_DISH_LENGTH = 60;

export const CUISINE_TAGS = [
  "Chettinad",
  "Kongu Cuisine",
  "Nellai Cuisine",
  "South Indian",
  "North Indian",
  "Kerala Cuisine",
  "Andhra Cuisine",
  "Other",
] as const;
export type CuisineTag = (typeof CUISINE_TAGS)[number];

export const HEALTH_TAGS = [
  "Diabetic Friendly",
  "Renal-Friendly",
  "Paleo",
  "Keto",
  "Vegan",
  "Gluten-Free",
  "High Protein",
  "Low Carb",
  "Other",
] as const;
export type HealthTag = (typeof HEALTH_TAGS)[number];

export const CLINICAL_REVIEW_HEALTH_TAGS = new Set<string>(["Diabetic Friendly", "Renal-Friendly"]);
export type HealthTagVerificationStatus = "unverified" | "pending_review" | "verified" | "rejected";

export function normalizeCuisineTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const valid = new Set<string>(CUISINE_TAGS);
  const seen = new Set<string>();
  return input
    .map((x) => String(x || "").trim())
    .filter((x) => valid.has(x) && (!seen.has(x) ? (seen.add(x), true) : false));
}

export function normalizeHealthTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const valid = new Set<string>(HEALTH_TAGS);
  const seen = new Set<string>();
  return input
    .map((x) => String(x || "").trim())
    .filter((x) => valid.has(x) && (!seen.has(x) ? (seen.add(x), true) : false));
}

export function normalizeHealthTagStatus(value: unknown, healthTags: string[] = []): HealthTagVerificationStatus {
  if (!healthTags.length) return "unverified";
  const s = String(value || "").toLowerCase();
  if (s === "verified" || s === "rejected" || s === "pending_review") return s;
  return "pending_review";
}

export function requiresHealthTagVerification(healthTags: string[]): boolean {
  return healthTags.length > 0;
}

export function hasSensitiveMedicalHealthTag(healthTags: string[]): boolean {
  return healthTags.some((tag) => CLINICAL_REVIEW_HEALTH_TAGS.has(tag));
}

/** `price` is what the chef earns for that day's plan (before Sheplates adds its markup). */
export type MenuCell = {
  id?: string;
  vendorId: string;
  weekday: Weekday;
  meal: Meal;
  diet: Diet;
  dishes: string[];
  open: boolean;
  price?: number | null;
  cuisineTags?: string[];
  healthTags?: string[];
  healthTagsStatus?: HealthTagVerificationStatus;
  healthTagsReviewNote?: string | null;
};

/** The catalogue name of the plan product. It is how the plan is found again, so it is always built from this one function. */
export const planName = (meal: Meal, diet: Diet) => `${DIET_LABEL[diet]} ${MEAL_LABEL[meal].toLowerCase()} plan`;
export function parsePlanName(name: string): { meal: Meal; diet: Diet } | null {
  for (const meal of MEALS) for (const diet of DIETS) if (planName(meal, diet).toLowerCase() === String(name || "").trim().toLowerCase()) return { meal, diet };
  return null;
}

/** One dish per line (or comma separated). Blank lines and repeats are dropped; very long lines are cut. */
export function normalizeDishes(input: string | string[]): string[] {
  const parts = (Array.isArray(input) ? input : String(input || "").split(/[\n,]+/)).map((d) => d.replace(/\s+/g, " ").trim().slice(0, MAX_DISH_LENGTH)).filter(Boolean);
  const seen = new Set<string>();
  return parts.filter((d) => (seen.has(d.toLowerCase()) ? false : (seen.add(d.toLowerCase()), true))).slice(0, MAX_DISHES);
}

export function cellFor(menus: MenuCell[], vendorId: string, weekday: Weekday, meal: Meal, diet: Diet): MenuCell | undefined {
  return menus.find((c) => c.vendorId === vendorId && c.weekday === weekday && c.meal === meal && c.diet === diet);
}
/** A day can be ordered only when the chef opened it and listed at least one dish. */
export const isOrderable = (cell?: MenuCell) => Boolean(cell && cell.open && cell.dishes.length > 0);
export function orderableDays(menus: MenuCell[], vendorId: string, meal: Meal, diet: Diet): Weekday[] {
  return WEEKDAYS.filter((day) => isOrderable(cellFor(menus, vendorId, day, meal, diet)));
}
export function plansOffered(menus: MenuCell[], vendorId: string): { meal: Meal; diet: Diet }[] {
  return MEALS.flatMap((meal) => DIETS.map((diet) => ({ meal, diet }))).filter((p) => orderableDays(menus, vendorId, p.meal, p.diet).length > 0);
}

export function planTagsFor(
  menus: MenuCell[],
  vendorId: string,
  meal: Meal,
  diet: Diet,
): {
  cuisineTags: string[];
  healthTags: string[];
  healthTagsStatus: HealthTagVerificationStatus;
  healthTagsReviewNote?: string | null;
} {
  const cells = menus.filter((c) => c.vendorId === vendorId && c.meal === meal && c.diet === diet);
  const cuisineSet = new Set<string>();
  const healthSet = new Set<string>();
  let status: HealthTagVerificationStatus = "unverified";
  let reviewNote: string | null | undefined;
  for (const c of cells) {
    for (const tag of normalizeCuisineTags(c.cuisineTags)) cuisineSet.add(tag);
    for (const tag of normalizeHealthTags(c.healthTags)) healthSet.add(tag);
    if (c.healthTagsReviewNote) reviewNote = c.healthTagsReviewNote;
    if (c.healthTagsStatus === "rejected") status = "rejected";
    else if (c.healthTagsStatus === "pending_review" && status !== "rejected") status = "pending_review";
    else if (c.healthTagsStatus === "verified" && status === "unverified") status = "verified";
  }
  const healthTags = [...healthSet];
  return {
    cuisineTags: [...cuisineSet],
    healthTags,
    healthTagsStatus: normalizeHealthTagStatus(status, healthTags),
    healthTagsReviewNote: reviewNote,
  };
}

export function visibleCustomerHealthTags(healthTags: string[], status: HealthTagVerificationStatus): {
  tags: string[];
  isVerified: boolean;
  label: string;
} {
  if (!healthTags.length || status === "rejected") {
    return { tags: [], isVerified: false, label: "" };
  }
  if (status === "verified") {
    return { tags: healthTags, isVerified: true, label: "Reviewed dietary suitability (non-medical)" };
  }
  return {
    tags: healthTags,
    isVerified: false,
    label: hasSensitiveMedicalHealthTag(healthTags)
      ? "Chef-declared · Pending verification (not medically certified)"
      : "Chef-declared · Pending verification",
  };
}

export function allVendorPlanTags(menus: MenuCell[], vendorId: string): { cuisineTags: string[]; healthTags: string[] } {
  const offered = plansOffered(menus, vendorId);
  const cuisineSet = new Set<string>();
  const healthSet = new Set<string>();
  for (const p of offered) {
    const t = planTagsFor(menus, vendorId, p.meal, p.diet);
    for (const c of t.cuisineTags) cuisineSet.add(c);
    for (const h of visibleCustomerHealthTags(t.healthTags, t.healthTagsStatus).tags) healthSet.add(h);
  }
  return { cuisineTags: [...cuisineSet], healthTags: [...healthSet] };
}

export const weekdayOfDate = (dateISO: string): Weekday => (["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const)[new Date(`${dateISO}T12:00:00Z`).getUTCDay()];
export function addDays(dateISO: string, days: number) { const d = new Date(`${dateISO}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
/** The first date on or after `fromISO` that falls on `weekday`. Pass tomorrow as `fromISO`: nothing is ever ordered for today. */
export function nextDateForWeekday(weekday: Weekday, fromISO: string): string {
  for (let i = 0; i < 7; i++) { const date = addDays(fromISO, i); if (weekdayOfDate(date) === weekday) return date; }
  return fromISO;
}

export type PlanChoice = { startDate: string; recurrence: "Once" | "Weekly" | "Custom"; weekdays: Weekday[] };
/** What the customer chose, turned into the schedule the existing order dialog already understands. */
export function planChoice(kind: "single_day" | "weekly_day" | "whole_week", weekday: Weekday, openDays: Weekday[], tomorrowISO: string): PlanChoice {
  if (kind === "whole_week") { const days = openDays.length ? openDays : [weekday]; const start = days.map((d) => nextDateForWeekday(d, tomorrowISO)).sort()[0]; return { startDate: start, recurrence: "Custom", weekdays: days }; }
  const start = nextDateForWeekday(weekday, tomorrowISO);
  return kind === "single_day" ? { startDate: start, recurrence: "Once", weekdays: [] } : { startDate: start, recurrence: "Weekly", weekdays: [weekday] };
}

/** The dishes of one day for the order, so the kitchen and the customer both read what was promised. */
export function describeOrderDishes(cell?: MenuCell): string { return cell?.dishes.length ? cell.dishes.join(", ") : ""; }

export function validateCell(input: { dishes: string[]; open: boolean }): string | null {
  if (input.open && input.dishes.length === 0) return "Add at least one dish, or switch the day off.";
  return null;
}
export function validatePlanPrice(price: number): string | null {
  return !Number.isFinite(price) || price < 10 || price > 5000 ? "The plan price must be between ₹10 and ₹5,000." : null;
}

/** Each day has its own price. A day that is cooking needs a valid one. */
export function validateDayPrice(price: number): string | null {
  return !Number.isFinite(price) || price < 10 || price > 5000 ? "enter a price between ₹10 and ₹5,000" : null;
}
/** The price a day is sold at: its own price, or the plan's lowest price when the chef has not set one. */
export function dayPrice(cell: MenuCell | undefined, fallback: number): number { return cell?.price != null && Number.isFinite(Number(cell.price)) ? Number(cell.price) : fallback; }
export const withMarkup = (base: number, markupPercent: number) => Math.round(base * (1 + Math.max(0, markupPercent) / 100) * 100) / 100;

const PLAN_ORDER_LABEL = /^(Veg|Non-veg) (breakfast|lunch|dinner) plan · (Mon|Tue|Wed|Thu|Fri|Sat|Sun): /i;
/** What to print for an order's item: a home-food plan order carries that day's dishes, everything else keeps the product name. */
export function orderItemLabel(productName: string | undefined, description: string | undefined): string {
  if (description && PLAN_ORDER_LABEL.test(description)) return description;
  return productName || description || "Item";
}

export type WeeklyPlanDayDraft = { open: boolean; text: string; price: string };
export type WeeklyPlanProductSummary = {
  id: string;
  vendorPrice: number;
  cuisineTags?: string[];
  healthTags?: string[];
};

/** Build initial/synced weekday editor state from saved cells and plan product metadata. */
export function buildWeeklyPlanDraft(
  menus: MenuCell[],
  vendorId: string,
  meal: Meal,
  diet: Diet,
  product?: WeeklyPlanProductSummary,
): Record<Weekday, WeeklyPlanDayDraft> {
  return Object.fromEntries(
    WEEKDAYS.map((d) => {
      const c = cellFor(menus, vendorId, d, meal, diet);
      return [
        d,
        {
          open: c ? c.open : true,
          text: (c?.dishes || []).join("\n"),
          price: c?.price != null ? String(c.price) : product && c ? String(product.vendorPrice) : "",
        },
      ];
    }),
  ) as Record<Weekday, WeeklyPlanDayDraft>;
}

/** Deterministic signature used by PlanEditor to detect async hydration of saved weekly menus. */
export function weeklyPlanSyncSignature(
  menus: MenuCell[],
  vendorId: string,
  meal: Meal,
  diet: Diet,
  product?: WeeklyPlanProductSummary,
): string {
  const dayParts = WEEKDAYS.map((d) => {
    const c = cellFor(menus, vendorId, d, meal, diet);
    if (!c) return `${d}:-`;
    return [
      d,
      c.open ? "1" : "0",
      c.price ?? "",
      c.dishes.join("|"),
      (c.cuisineTags || []).join(","),
      (c.healthTags || []).join(","),
      c.healthTagsStatus || "",
      c.healthTagsReviewNote || "",
    ].join(":");
  });
  const prodPart = product
    ? `${product.id}:${product.vendorPrice}:${(product.cuisineTags || []).join(",")}:${(product.healthTags || []).join(",")}`
    : "no-prod";
  return `${vendorId}::${meal}::${diet}::${prodPart}::${dayParts.join(";")}`;
}

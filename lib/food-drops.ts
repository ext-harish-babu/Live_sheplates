// Food Drops — vendor-created, time-limited offers on an existing product.
// Pure, deterministic helpers only: no AI, no randomness. The actual
// overselling guard lives in the database (see
// supabase/V9_12_PLANS_AND_DAILY_FOOD_DROPS.sql's claim_food_drop()), called
// during checkout after an item has been added to the normal customer cart.
// This module only formats and derives display state from server data.

export type FoodDrop = {
  id: string;
  vendorId: string;
  productId: string;
  title: string;
  description?: string;
  imageUrl?: string;
  dropPrice: number;
  originalPrice: number;
  totalQuantity: number;
  remainingQuantity: number;
  maxQuantityPerCustomer: number;
  startsAt: string;
  endsAt: string;
  status: "active" | "cancelled";
};

export type FoodDropClaim = {
  id: string;
  dropId: string;
  customerEmail: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  claimedAt: string;
  orderId?: string;
  orderNumber?: string;
  verificationCode?: string;
  remainingQuantity?: number;
};

export type DropDisplayStatus = "scheduled" | "live" | "sold_out" | "ended" | "cancelled";

const FOOD_DROP_TIME_ZONE_OFFSET_MS = 330 * 60_000;
/** Food Drops are claimable every evening from 6 PM to 10 PM IST. Change the two hours here and in the database trigger (V9_38) together. */
export const FOOD_DROP_OPEN_HOUR = 18;
export const FOOD_DROP_CLOSE_HOUR = 22;
export const FOOD_DROP_WINDOW_LABEL = "6 PM to 10 PM";
const FOOD_DROP_WINDOW_MS = (FOOD_DROP_CLOSE_HOUR - FOOD_DROP_OPEN_HOUR) * 60 * 60_000;

function istClock(now: Date) {
  return new Date(now.getTime() + FOOD_DROP_TIME_ZONE_OFFSET_MS);
}

function istOpeningFor(now: Date) {
  const local = istClock(now);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), FOOD_DROP_OPEN_HOUR) - FOOD_DROP_TIME_ZONE_OFFSET_MS);
}

export function isFoodDropPurchaseWindow(_now: Date = new Date()): boolean {
  return true;
}

export function nextFoodDropWindow(now: Date = new Date()): { startsAt: Date; endsAt: Date } {
  const startsAt = new Date(now.getTime());
  const endsAt = new Date(startsAt.getTime() + 7 * 24 * 60 * 60_000);
  return { startsAt, endsAt };
}

/** Respects the vendor-configured discount start and end timestamps directly. */
export function normalizeDropWindow(drop: FoodDrop): { startsAt: Date; endsAt: Date } {
  return {
    startsAt: new Date(drop.startsAt),
    endsAt: new Date(drop.endsAt),
  };
}

export function foodDropSchedule(drop: FoodDrop): { startsAt: Date; endsAt: Date } {
  return normalizeDropWindow(drop);
}

export function dropDisplayStatus(drop: FoodDrop, now: Date = new Date()): DropDisplayStatus {
  if (drop.status === "cancelled") return "cancelled";
  if (drop.remainingQuantity <= 0) return "sold_out";
  const { startsAt, endsAt } = normalizeDropWindow(drop);
  const t = now.getTime();
  if (t < startsAt.getTime()) return "scheduled";
  if (t >= endsAt.getTime()) return "ended";
  return "live";
}

export function discountPercent(drop: Pick<FoodDrop, "dropPrice" | "originalPrice">): number {
  if (drop.originalPrice <= 0) return 0;
  return Math.round((1 - drop.dropPrice / drop.originalPrice) * 100);
}

export function claimedPercent(drop: Pick<FoodDrop, "totalQuantity" | "remainingQuantity">): number {
  if (drop.totalQuantity <= 0) return 0;
  return Math.round(((drop.totalQuantity - drop.remainingQuantity) / drop.totalQuantity) * 100);
}

/** Displays every second so the daily closing countdown stays live. */
export function formatCountdown(targetIso: string, now: Date = new Date()): string {
  const ms = new Date(targetIso).getTime() - now.getTime();
  if (ms <= 0) return "Ended";
  const totalSeconds = Math.ceil(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const clock = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  if (days > 0) return `${days}d ${clock}`;
  if (hours > 0) return clock;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function validateFoodDropUnits(
  rawUnits: unknown,
  productStock: number,
  productName: string
): { valid: boolean; quantity?: number; error?: string } {
  if (rawUnits === undefined || rawUnits === null || String(rawUnits).trim() === "") {
    return { valid: false, error: "Please enter the number of units available." };
  }
  const trimmed = String(rawUnits).trim();
  const num = Number(trimmed);
  if (Number.isNaN(num)) {
    return { valid: false, error: "Please enter a valid number of units." };
  }
  if (!Number.isInteger(num)) {
    return { valid: false, error: "Please enter a whole number of units." };
  }
  if (num < 0) {
    return { valid: false, error: "Units available cannot be negative." };
  }
  if (num === 0) {
    return { valid: false, error: "Units available must be at least 1." };
  }
  if (productStock <= 0) {
    return { valid: false, error: "This product is out of stock. Add stock first." };
  }
  if (num > productStock) {
    return {
      valid: false,
      error: `You entered ${num} units, but only ${productStock} are in stock for ${productName}. Please enter ${productStock} or fewer, or update your stock first.`,
    };
  }
  return { valid: true, quantity: num };
}

export function validateFoodDropEditUnits(
  rawUnits: unknown,
  currentTotalQuantity: number,
  claimedQuantity: number,
  productStock: number,
  productName: string
): { valid: boolean; quantity?: number; additionalUnits?: number; error?: string } {
  if (rawUnits === undefined || rawUnits === null || String(rawUnits).trim() === "") {
    return { valid: false, error: "Please enter the number of units available." };
  }
  const trimmed = String(rawUnits).trim();
  const num = Number(trimmed);
  if (Number.isNaN(num)) {
    return { valid: false, error: "Please enter a valid number of units." };
  }
  if (!Number.isInteger(num)) {
    return { valid: false, error: "Please enter a whole number of units." };
  }
  if (num < 0) {
    return { valid: false, error: "Units available cannot be negative." };
  }
  if (num === 0) {
    return { valid: false, error: "Units available must be at least 1." };
  }
  if (num < claimedQuantity) {
    return {
      valid: false,
      error: `Cannot reduce units below ${claimedQuantity} already claimed by customers.`,
    };
  }
  const diff = num - currentTotalQuantity;
  if (diff > 0 && diff > productStock) {
    return {
      valid: false,
      error: `You entered ${num} units, but only ${productStock} more are in stock for ${productName}. Please enter ${currentTotalQuantity + productStock} or fewer, or update your stock first.`,
    };
  }
  return { valid: true, quantity: num, additionalUnits: diff };
}

export function validateFoodDropMaxPerCustomer(
  rawLimit: unknown,
  totalDropQuantity: number
): { valid: boolean; maxPerCustomer?: number; error?: string } {
  if (rawLimit === undefined || rawLimit === null || String(rawLimit).trim() === "") {
    return { valid: false, error: "Please enter the maximum quantity per customer." };
  }
  const num = Number(String(rawLimit).trim());
  if (Number.isNaN(num)) {
    return { valid: false, error: "Please enter a valid maximum quantity per customer." };
  }
  if (!Number.isInteger(num)) {
    return { valid: false, error: "Maximum quantity per customer must be a whole number." };
  }
  if (num <= 0) {
    return { valid: false, error: "Maximum quantity per customer must be at least 1." };
  }
  if (totalDropQuantity > 0 && num > totalDropQuantity) {
    return {
      valid: false,
      error: `Maximum quantity per customer (${num}) cannot exceed the total Food Drop stock (${totalDropQuantity}).`,
    };
  }
  return { valid: true, maxPerCustomer: num };
}

export function maxFoodDropPurchaseLimitMessage(limit: number): string {
  return `You can purchase a maximum of ${limit} unit(s) per Food Drop.`;
}

export function customerFoodDropLimitCheck(input: {
  drop: Pick<FoodDrop, "remainingQuantity" | "totalQuantity" | "maxQuantityPerCustomer">;
  priorPurchasedQty?: number;
  inCartQty?: number;
  requestedQty: number;
}): {
  allowed: boolean;
  maxPerCustomer: number;
  priorPurchasedQty: number;
  remainingForCustomer: number;
  maxSelectable: number;
  reason?: "sold_out" | "limit_exceeded" | "insufficient_stock";
  error?: string;
} {
  const maxPerCustomer = Math.max(1, Number(input.drop.maxQuantityPerCustomer || input.drop.totalQuantity || 1));
  const priorPurchasedQty = Math.max(0, Number(input.priorPurchasedQty || 0));
  const inCartQty = Math.max(0, Number(input.inCartQty || 0));
  const remainingStock = Math.max(0, Number(input.drop.remainingQuantity || 0));
  const remainingForCustomer = Math.max(0, maxPerCustomer - priorPurchasedQty - inCartQty);
  const maxSelectable = Math.min(remainingStock, Math.max(0, maxPerCustomer - priorPurchasedQty));

  if (remainingStock <= 0) {
    return {
      allowed: false,
      maxPerCustomer,
      priorPurchasedQty,
      remainingForCustomer,
      maxSelectable: 0,
      reason: "sold_out",
      error: "This Food Drop is Sold Out.",
    };
  }
  if (!Number.isInteger(input.requestedQty) || input.requestedQty <= 0) {
    return {
      allowed: false,
      maxPerCustomer,
      priorPurchasedQty,
      remainingForCustomer,
      maxSelectable,
      reason: "insufficient_stock",
      error: "Quantity must be a positive whole number.",
    };
  }
  if (priorPurchasedQty + inCartQty + input.requestedQty > maxPerCustomer) {
    return {
      allowed: false,
      maxPerCustomer,
      priorPurchasedQty,
      remainingForCustomer,
      maxSelectable,
      reason: "limit_exceeded",
      error: maxFoodDropPurchaseLimitMessage(maxPerCustomer),
    };
  }
  if (input.requestedQty > remainingStock) {
    return {
      allowed: false,
      maxPerCustomer,
      priorPurchasedQty,
      remainingForCustomer,
      maxSelectable,
      reason: "insufficient_stock",
      error: `Only ${remainingStock} unit(s) remaining in this Food Drop.`,
    };
  }
  return {
    allowed: true,
    maxPerCustomer,
    priorPurchasedQty,
    remainingForCustomer,
    maxSelectable,
  };
}

export function effectiveFoodDropPurchasedCount(
  dropId: string,
  options: {
    serverCounts?: Record<string, number>;
    orders?: Array<{ foodDropId?: string; customerEmail?: string; payment?: string; status?: string; quantity?: number }>;
    customerEmail?: string;
  }
): number {
  if (!dropId) return 0;
  if (options.serverCounts && Object.prototype.hasOwnProperty.call(options.serverCounts, dropId)) {
    return Math.max(0, Number(options.serverCounts[dropId] || 0));
  }
  if (!options.orders?.length || !options.customerEmail) return 0;
  return options.orders
    .filter(
      (o) =>
        o.foodDropId === dropId &&
        o.customerEmail === options.customerEmail &&
        o.payment === "Paid" &&
        o.status !== "Cancelled"
    )
    .reduce((sum, o) => sum + Math.max(0, Number(o.quantity || 0)), 0);
}

export type FoodDropOrderLike = {
  status?: string;
  payment?: string;
  scheduleId?: string;
  paymentProvider?: string;
  foodDropId?: string;
  verificationCode?: string;
  description?: string;
};

/**
 * True only for pay-at-store Food Drop pickup claims (e.g. `claim_food_drop`),
 * never for online-checkout Preorder schedules (`scheduleId` / `checkout` / `razorpay`)
 * or orders awaiting online payment.
 */
export function isFoodDropPickupOrder(order: FoodDropOrderLike): boolean {
  if (order.status === "Awaiting payment") return false;
  if (order.paymentProvider === "food_drop_pickup") return true;
  if (order.scheduleId || order.paymentProvider === "checkout" || order.paymentProvider === "razorpay") {
    return false;
  }
  return Boolean(order.foodDropId || order.verificationCode || /^food drop/i.test(order.description || ""));
}

/**
 * Vendor-visibility predicate: an order is visible to the vendor once paid online
 * or when it is a genuine pay-at-store Food Drop pickup claim.
 */
export function isOrderPaidOrFoodDropPickup(order: FoodDropOrderLike): boolean {
  if (order.status === "Awaiting payment" || order.status === "Payment failed" || order.status === "Expired") {
    return false;
  }
  return order.payment === "Paid" || isFoodDropPickupOrder(order);
}

/**
 * Classifies a server order row from `/api/commerce` as a pay-at-store Food Drop
 * pickup claim vs. an online-checkout order (including discounted Preorder schedules).
 */
export function isServerFoodDropPickup(input: {
  scheduleId?: string | null;
  orderStatus?: string | null;
  paymentProvider?: string | null;
  paymentReference?: string | null;
  itemNames?: string[];
}): boolean {
  const provider = String(input.paymentProvider || "").trim().toLowerCase();
  const status = String(input.orderStatus || "").trim().toLowerCase();
  const ref = String(input.paymentReference || "").trim();
  if (provider === "food_drop_pickup" || ref.startsWith("FOOD_DROP_CODE:")) return true;
  if (input.scheduleId || provider === "checkout" || provider === "razorpay" || status === "awaiting_payment") {
    return false;
  }
  return (input.itemNames || []).some((name) => /food drop/i.test(name));
}

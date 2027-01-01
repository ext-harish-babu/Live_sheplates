import { NextResponse } from "next/server";
import { insertOrderWithBilling, priceExistingSchedule, priceSchedule, updateOrderWithBilling } from "@/lib/schedule-billing";
import { canCancelOrder } from "@/lib/order-cancel-rules";
import { canProcessCancellations, canUpdateOrders, maskOrdersForStaff, canRead } from "@/lib/staff-access";
import { pauseScheduleServer, resumeScheduleServer, closeScheduleServer, processScheduleDeadlines } from "@/lib/schedule-pause";
import { CAMPAIGN_CHANNEL } from "@/lib/campaigns-rules";
import { POSTER_LIMIT, posterMime, storeCampaignPoster } from "@/lib/campaign-poster";
import { createClient } from "@supabase/supabase-js";
import { generateDeliveryVerificationCode, hashDeliveryVerificationCode } from "@/lib/third-party-delivery.mjs";
import {
  generateOrderVerificationCode,
  hashOrderVerificationCode,
  encryptOrderVerificationCode,
  decryptOrderVerificationCode,
  verifyOrderVerificationCode,
  getCustomerCodeLabel,
  isCodeVisibleToCustomer, orderCodeSecret } from "@/lib/order-verification";
import { calculateBillingSummary } from "@/lib/billing";
import { loadCustomerCoords, loadVendorBillingTerms } from "@/lib/billing-server";
import { validateSkuSelection } from "@/lib/sku-master";
import { LIMITS, nameProblem, phoneProblem } from "@/lib/field-rules";
import { canAddDeliveryStaff, canAddDeliverySlot, extractPlanCode } from "@/lib/plans";
import { staffGuard } from "@/lib/staff-guard";
import { mustChangePassword } from "@/lib/password-rules";
import { outletCertificationProblem } from "@/lib/vendor-compliance";
import {
  extractOrderFoodDropQuantities,
  finalizeFoodDropOrderPayment,
  getCustomerPurchasedFoodDropQuantities,
  validateFoodDropPurchaseBeforePayment,
} from "@/lib/food-drop-server";
import { assertVendorSubscriptionAllowsCustomerOrders } from "@/lib/vendor-subscription-guard";
import {
  PRODUCT_NOT_AVAILABLE_TODAY_ERROR,
  SAME_DAY_LEAD_ERROR,
  SHOP_CLOSED_SAME_DAY_ERROR,
  isProductAvailableTodayFlag,
  isSlotEligibleForDate,
} from "@/lib/same-day-scheduling";
import {
  isCityWideBrandsVendor,
  validateChennaiDeliveryAddress,
} from "@/lib/city-wide-brands";
import { runOrderSlaCheck, configuredSlot, type SlaOrderRow, type SlaSlotRow } from "@/lib/order-sla-check";
import {
  deriveSlotPeriodName,
  formatAccurateSlotDisplay,
  formatOverdueDuration,
  getExpectedOrderStatusLabel,
  getOrderSlaDeadlines,
  getOrderSlaMilestoneLabel,
  isOrderSlaMilestoneSatisfied,
  isSlotPeriodMismatched,
  istDateKey,
  shiftIstDateKey,
} from "@/lib/order-sla.mjs";

type Role = "customer" | "vendor" | "operations" | "admin";
const pickupAttempts = new Map<string, { count: number; since: number }>();

function clients(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !service || !token) return null;
  return {
    token,
    caller: createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } }),
    admin: createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } }),
  };
}

type AdminClient = NonNullable<ReturnType<typeof clients>>["admin"];

function errorDetails(error: unknown) {
  if (error instanceof Error) return { message: error.message, code: "" };
  if (typeof error === "object" && error !== null) {
    const value = error as { message?: unknown; code?: unknown };
    return {
      message: typeof value.message === "string" ? value.message : "",
      code: typeof value.code === "string" ? value.code : "",
    };
  }
  return { message: "", code: "" };
}

async function identity(request: Request) {
  const c = clients(request);
  if (!c) return null;
  const { data: authData } = await c.caller.auth.getUser(c.token);
  if (!authData.user || mustChangePassword(authData.user)) return null;
  let profileResult = await c.caller.from("profiles").select("id,full_name,role,vendor_id,staff_team,staff_level,staff_active").eq("id", authData.user.id).maybeSingle();
  // A database that has not had the staff-access update yet has no such columns: fall back to the plain row.
  if (profileResult.error && /staff_(team|level|active)/i.test(profileResult.error.message || "")) profileResult = await c.caller.from("profiles").select("id,full_name,role,vendor_id").eq("id", authData.user.id).maybeSingle() as typeof profileResult;
  const profile = profileResult.data as ({ id: string; full_name: string; role: string; vendor_id: string | null; staff_team?: string | null; staff_level?: string | null; staff_active?: boolean | null }) | null;
  if (!profile) return null;
  // A staff member whose access has been switched off is signed out of everything at once.
  if ((profile.role === "operations" || profile.role === "admin") && profile.staff_active === false) return null;
  // The second sign-in step and the session time limit, when the Super Admin has switched them on.
  if (profile.role === "operations" || profile.role === "admin") {
    const secure = await c.caller.rpc("staff_security_ok");
    if (!secure.error && secure.data === false) return null;
  }
  let vendorId = (profile as { vendor_id?: string | null }).vendor_id || null;
  if (!vendorId && (profile as { role?: string }).role === "vendor") {
    const { data: ownedVendor } = await c.admin.from("vendors").select("id").eq("owner_id", authData.user.id).maybeSingle();
    if (ownedVendor?.id) vendorId = ownedVendor.id;
  }
  return { ...c, user: authData.user, profile: { ...profile, vendor_id: vendorId, email: authData.user.email || "" } as { id: string; full_name: string; role: Role; vendor_id: string | null; email: string; staff_team?: string | null; staff_level?: string | null; staff_active?: boolean | null } };
}

function orderNumber() {
  return `SP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function recurrence(value: string) {
  const v = value.toLowerCase();
  return ["once", "daily", "weekly", "custom"].includes(v) ? v : "once";
}

function todayInIndia() {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function fulfilment(value: string) {
  if (/third[\s-]*party/i.test(value)) return "third_party_delivery";
  return /pickup/i.test(value) ? "self_pickup" : "vendor_delivery";
}

function resolveFulfilmentMode(vendor: { delivery_enabled?: boolean | null; pickup_enabled?: boolean | null; category?: string | null; vendor_type?: string | null } | null | undefined, requestedMode: string) {
  const isFoodBrand = isCityWideBrandsVendor(vendor?.category) || isCityWideBrandsVendor(vendor?.vendor_type);
  const deliveryEnabled = vendor?.delivery_enabled !== false;
  const pickupEnabled = !isFoodBrand && vendor?.pickup_enabled === true;
  const requested = fulfilment(requestedMode);
  if (isFoodBrand && requested === "self_pickup") return null;
  if (requested === "third_party_delivery") return requested;
  if (requested === "self_pickup" && pickupEnabled) return "self_pickup";
  if (requested === "vendor_delivery" && deliveryEnabled) return "vendor_delivery";
  if (deliveryEnabled) return "vendor_delivery";
  if (pickupEnabled) return "self_pickup";
  return null;
}

const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function timeToMinutes(timeStr: string): number {
  const parts = String(timeStr || "").split(":");
  const h = parseInt(parts[0], 10) || 0;
  const m = parseInt(parts[1], 10) || 0;
  return h * 60 + m;
}

function slotsOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return timeToMinutes(startA) < timeToMinutes(endB) && timeToMinutes(startB) < timeToMinutes(endA);
}

function addDays(dateISO: string, days: number) { const date = new Date(`${dateISO}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); }
function isValidIsoDate(dateISO: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return false;
  const parsed = new Date(`${dateISO}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateISO;
}
function isFutureDate(dateISO: string) {
  return isValidIsoDate(dateISO) && dateISO > todayInIndia();
}
/** Customers can plan from today (6+ hrs before slot) or tomorrow up to 15 days ahead in IST. */
const ORDER_WINDOW_DAYS = 15;
function withinOrderWindow(dateISO: string) { return dateISO <= addDays(todayInIndia(), ORDER_WINDOW_DAYS); }
function scheduleDates(schedule: { start_date: string; end_date?: string | null; recurrence: string; weekdays?: number[] | null }) {
  const start = String(schedule.start_date);
  const mode = String(schedule.recurrence || "once");
  if (mode === "once") return [start];
  const defaultHorizon = mode === "daily" ? 29 : mode === "weekly" ? 27 : 27;
  const end = schedule.end_date ? String(schedule.end_date) : addDays(start, defaultHorizon);
  const out: string[] = [];
  for (let cursor = start, guard = 0; cursor <= end && guard < 366; cursor = addDays(cursor, 1), guard++) {
    const day = new Date(`${cursor}T12:00:00Z`).getUTCDay();
    if (mode === "daily" || (mode === "weekly" && day === new Date(`${start}T12:00:00Z`).getUTCDay()) || (mode === "custom" && (schedule.weekdays || []).includes(day))) out.push(cursor);
  }
  return out.length ? out : [start];
}

async function serviceableProductsForCustomer(admin: AdminClient, customerId: string) {
  const { data: preference } = await admin.from("customer_preferences").select("latitude,longitude").eq("customer_id", customerId).maybeSingle();
  const latitude = preference?.latitude == null ? Number.NaN : Number(preference.latitude);
  const longitude = preference?.longitude == null ? Number.NaN : Number(preference.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return new Map<string, Record<string, unknown>>();
  const marketplace = await admin.rpc("marketplace_menu_nearby", { customer_lat: latitude, customer_lng: longitude });
  if (marketplace.error) throw marketplace.error;
  const rows = (marketplace.data || []) as Array<Record<string, unknown>>;
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const id = String(row.item_id || "");
    if (id) byId.set(id, row);
  }
  return byId;
}

async function draftCartForCustomer(admin: AdminClient, customerId: string) {
  const cart = await admin.from("commerce_carts").select("id,status,created_by,created_at,updated_at").eq("customer_id", customerId).eq("status", "draft").order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (cart.error) throw cart.error;
  if (!cart.data) return { cart: null, items: [] as Array<Record<string, unknown>> };
  let items = await admin.from("commerce_cart_items").select("id,cart_id,menu_item_id,vendor_id,quantity,unit,unit_price,food_drop_id,created_at").eq("cart_id", cart.data.id).order("created_at", { ascending: true });
  // A database without the V9_13 Food Drop cart update has no food_drop_id column: the basket must still load.
  if (items.error && /food_drop_id/i.test(items.error.message || "")) items = await admin.from("commerce_cart_items").select("id,cart_id,menu_item_id,vendor_id,quantity,unit,unit_price,created_at").eq("cart_id", cart.data.id).order("created_at", { ascending: true }) as unknown as typeof items;
  if (items.error) throw items.error;
  return { cart: cart.data as Record<string, unknown>, items: (items.data || []) as Array<Record<string, unknown>> };
}

async function commerceSnapshot(ctx: Awaited<ReturnType<typeof identity>>) {
  if (!ctx) throw new Error("Unauthorised");
  const { admin, profile } = ctx;
  const role = profile.role;
  await processScheduleDeadlines(admin).catch(() => {});
  const selectWithBilling = "id,order_number,schedule_id,food_drop_id,customer_id,vendor_id,vendor_base_total,markup_total,tax_amount,delivery_fee,customer_total,delivery_address,fulfilment_mode,scheduled_date,scheduled_slot,status,tracking_latitude,tracking_longitude,cancellation_fee,created_at,subtotal,gst_rate,gst_amount,discount_amount,total_amount,currency,delivery_distance,commission_percent,commission_amount,vendor_payout,invoice_type,order_items(id,product_name,quantity,unit,vendor_base_price,customer_price,food_drop_id),payments(id,amount,status,provider,provider_reference,created_at)";
  const selectBase = "id,order_number,schedule_id,customer_id,vendor_id,vendor_base_total,markup_total,tax_amount,delivery_fee,customer_total,delivery_address,fulfilment_mode,scheduled_date,scheduled_slot,status,tracking_latitude,tracking_longitude,cancellation_fee,created_at,order_items(id,product_name,quantity,unit,vendor_base_price,customer_price),payments(id,amount,status,provider,provider_reference,created_at)";

  let orderQuery = admin.from("orders").select(selectWithBilling).order("created_at", { ascending: false }).limit(500);
  if (role === "customer") orderQuery = orderQuery.eq("customer_id", profile.id);
  if (role === "vendor") {
    if (!profile.vendor_id) return { orders: [], schedules: [], staff: [], assignments: [], deliverySlots: [], thirdPartyDeliveries: [], thirdPartyDeliveryAvailable: true };
    orderQuery = orderQuery.eq("vendor_id", profile.vendor_id);
  }
  const schedulesSelectWithPause = "id,customer_id,vendor_id,menu_item_id,start_date,end_date,recurrence,weekdays,scheduled_slot,quantity,unit,fulfilment_mode,status,next_delivery_at,whatsapp_reminder_enabled,created_at,paused_at,resume_by,closed_at,closure_reason";
  const schedulesSelectBase = "id,customer_id,vendor_id,menu_item_id,start_date,end_date,recurrence,weekdays,scheduled_slot,quantity,unit,fulfilment_mode,status,next_delivery_at,whatsapp_reminder_enabled,created_at";

  let schedulesQuery = admin.from("product_schedules").select(schedulesSelectWithPause).order("start_date", { ascending: true }).limit(500);
  if (role === "customer") schedulesQuery = schedulesQuery.eq("customer_id", profile.id);
  if (role === "vendor" && profile.vendor_id) schedulesQuery = schedulesQuery.eq("vendor_id", profile.vendor_id);

  let orders = (await orderQuery) as Awaited<typeof orderQuery>;
  let schedules = (await schedulesQuery) as Awaited<typeof schedulesQuery>;
  if (schedules.error && (schedules.error.code === "42703" || /column .* does not exist/i.test(schedules.error.message || ""))) {
    let fallbackSchedulesQuery = admin.from("product_schedules").select(schedulesSelectBase).order("start_date", { ascending: true }).limit(500);
    if (role === "customer") fallbackSchedulesQuery = fallbackSchedulesQuery.eq("customer_id", profile.id);
    if (role === "vendor" && profile.vendor_id) fallbackSchedulesQuery = fallbackSchedulesQuery.eq("vendor_id", profile.vendor_id);
    schedules = (await fallbackSchedulesQuery) as unknown as typeof schedules;
  }
  if (orders.error && (orders.error.code === "42703" || /column .* does not exist/i.test(orders.error.message || ""))) {
    let fallbackOrderQuery = admin.from("orders").select(selectBase).order("created_at", { ascending: false }).limit(500);
    if (role === "customer") fallbackOrderQuery = fallbackOrderQuery.eq("customer_id", profile.id);
    if (role === "vendor" && profile.vendor_id) fallbackOrderQuery = fallbackOrderQuery.eq("vendor_id", profile.vendor_id);
    orders = (await fallbackOrderQuery) as Awaited<typeof orders>;
  }
  if (orders.error) throw orders.error;
  if (schedules.error) throw schedules.error;
  const orderIds = (orders.data || []).map((order) => String(order.id));
  // Asked in batches: a long list of order ids makes the request too large once there are a few hundred orders.
  const deliveryBatch = (ids: string[]) => admin.from("third_party_delivery_requests")
    .select("order_id,customer_id,vendor_id,customer_notes,status,accepted_at,code_expires_at,code_issued_count,delivered_at,created_at,updated_at")
    .in("order_id", ids);
  const idBatches = orderIds.length
    ? Array.from({ length: Math.ceil(orderIds.length / 100) }, (_, i) => orderIds.slice(i * 100, (i + 1) * 100))
    : [];
  const batchResults = idBatches.length ? await Promise.all(idBatches.map(deliveryBatch)) : [];
  const deliveryRequests = {
    data: batchResults.flatMap((result) => result.data || []),
    error: batchResults.find((result) => result.error)?.error || null,
  };
  const deliveryMigrationMissing = Boolean(deliveryRequests.error && (
    deliveryRequests.error.code === "42P01" ||
    deliveryRequests.error.code === "PGRST205" ||
    /third_party_delivery_requests.*(does not exist|not found)|could not find the table .*third_party_delivery_requests/i.test(deliveryRequests.error.message || "")
  ));
  if (deliveryRequests.error && !deliveryMigrationMissing) throw deliveryRequests.error;

  let staff: unknown[] = [];
  let assignments: Array<{ delivery_staff_id?: unknown;[key: string]: unknown }> = [];
  if (role === "vendor" && profile.vendor_id) {
    const [staffResult, assignmentResult] = await Promise.all([
      admin.from("vendor_delivery_staff").select("id,vendor_id,full_name,phone,active,created_at,updated_at").eq("vendor_id", profile.vendor_id).order("created_at"),
      admin.from("delivery_assignments").select("id,order_id,vendor_id,delivery_staff_id,assigned_at,completed_at").eq("vendor_id", profile.vendor_id),
    ]);
    if (staffResult.error) throw staffResult.error;
    if (assignmentResult.error) throw assignmentResult.error;
    staff = staffResult.data || [];
    assignments = assignmentResult.data || [];
  } else if (role === "customer" && orders.data?.length) {
    const customerOrderIds = orders.data.map((order) => String(order.id));
    const assignmentResult = await admin.from("delivery_assignments")
      .select("id,order_id,vendor_id,delivery_staff_id,assigned_at,completed_at")
      .in("order_id", customerOrderIds);
    if (assignmentResult.error) throw assignmentResult.error;
    assignments = assignmentResult.data || [];
    const assignedStaffIds = [...new Set(assignments.map((assignment) => String(assignment.delivery_staff_id)))];
    if (assignedStaffIds.length) {
      const staffResult = await admin.from("vendor_delivery_staff")
        .select("id,vendor_id,full_name,phone,active")
        .in("id", assignedStaffIds);
      if (staffResult.error) throw staffResult.error;
      staff = staffResult.data || [];
    }
  } else if (role === "operations" || role === "admin") {
    const [staffResult, assignmentResult] = await Promise.all([
      admin.from("vendor_delivery_staff").select("id,vendor_id,full_name,phone,active,created_at,updated_at").order("created_at"),
      admin.from("delivery_assignments").select("id,order_id,vendor_id,delivery_staff_id,assigned_at,completed_at"),
    ]);
    if (!staffResult.error) staff = staffResult.data || [];
    if (!assignmentResult.error) assignments = assignmentResult.data || [];
  }
  let cart: Record<string, unknown> | null = null;
  let cartItems: Array<Record<string, unknown>> = [];
  if (role === "customer") {
    const draft = await draftCartForCustomer(admin, profile.id);
    cart = draft.cart;
    cartItems = draft.items;
  }
  let deliverySlots: unknown[] = [];
  try {
    const slotsQuery = admin.from("vendor_delivery_slots")
      .select("id,vendor_id,slot_name,start_time,end_time,is_active,created_at,updated_at")
      .order("start_time");
    if (role === "vendor" && profile.vendor_id) {
      slotsQuery.eq("vendor_id", profile.vendor_id);
    } else if (role === "customer") {
      slotsQuery.eq("is_active", true);
    }
    const slotsResult = await slotsQuery;
    if (!slotsResult.error) {
      deliverySlots = slotsResult.data || [];
    }
  } catch {
    deliverySlots = [];
  }

  let returnedOrders = orders.data || [];
  if (role === "vendor") {
    const today = new Date().toISOString().slice(0, 10);
    const nonActiveScheduleIds = new Set(
      (schedules.data || [])
        .filter((s: { status?: string }) => s.status === "paused" || s.status === "closed")
        .map((s: { id: unknown }) => String(s.id))
    );
    returnedOrders = returnedOrders.filter((order) => {
      // Paused and closed schedules must not appear in vendor upcoming orders
      if (order.schedule_id && nonActiveScheduleIds.has(String(order.schedule_id))) {
        return false;
      }
      const pmts = Array.isArray(order.payments) ? order.payments : [];
      const isPaid = pmts.some((p: { status?: string }) => ["paid", "captured", "success"].includes(String(p.status || "").toLowerCase()));
      const isFoodDrop = pmts.some((p: { provider?: string }) => p.provider === "food_drop_pickup");
      if (!isPaid && !isFoodDrop) return false;
      const st = String(order.status || "").toLowerCase();
      if (st === "awaiting_payment" || st === "payment_failed" || st === "expired") return false;
      if (order.scheduled_date && order.scheduled_date < today && !isPaid) return false;
      return true;
    });
  }

  // The pick-up code of a Food Drop order belongs to the customer: the store and staff see the order, never the code.
  const unmaskedOrders = role === "customer" ? returnedOrders : returnedOrders.map((order) => {
    const row = order as unknown as { payments?: Array<{ provider_reference?: string | null }> };
    if (!Array.isArray(row.payments)) return order;
    return { ...order, payments: row.payments.map((pay) => (pay.provider_reference?.startsWith("FOOD_DROP_CODE:") ? { ...pay, provider_reference: "FOOD_DROP_CODE:" } : pay)) } as typeof order;
  });
  // Operations teams see only what their access allows (Vendor Growth, Customer Experience and Finance each get a different view).
  const indiaNow = Date.now() + 5.5 * 3600_000; // deliveries are dated in Indian time
  const today = new Date(indiaNow).toISOString().slice(0, 10);
  const tomorrow = new Date(indiaNow + 86400000).toISOString().slice(0, 10);
  const visibleOrders = role === "operations"
    ? (maskOrdersForStaff(unmaskedOrders as unknown as Array<Record<string, unknown>>, { role, team: profile.staff_team, active: profile.staff_active }, today, tomorrow) as unknown as typeof unmaskedOrders)
    : unmaskedOrders;
  // The cancellation queue is shared: Operations and the Super Admin read the same rows, so a cancellation raised by a customer, Operations or the Super Admin shows on both pages.
  let cancellations: unknown[] | undefined;
  if ((role === "operations" || role === "admin") && canRead({ role, team: profile.staff_team, active: profile.staff_active }, "cancellations")) {
    const rows = await admin.from("cancellation_requests").select("id,order_id,customer_id,reason,ai_decision,ai_confidence,recommended_refund,status,operations_note,decided_at,created_at").order("created_at", { ascending: false }).limit(300);
    if (!rows.error) cancellations = rows.data || [];
  }
  let foodDrops: unknown[] = [];
  let foodDropPurchased: Record<string, number> = {};
  try {
    let fdQuery = admin.from("food_drops")
      .select("id,vendor_id,product_id,title,description,image_url,drop_price,original_price,total_quantity,remaining_quantity,max_quantity_per_customer,starts_at,ends_at,status")
      .order("ends_at", { ascending: true });
    if (role === "vendor" && profile.vendor_id) {
      fdQuery = admin.from("food_drops")
        .select("id,vendor_id,product_id,title,description,image_url,drop_price,original_price,total_quantity,remaining_quantity,max_quantity_per_customer,starts_at,ends_at,status")
        .eq("vendor_id", profile.vendor_id)
        .order("created_at", { ascending: false });
    } else {
      fdQuery = fdQuery.eq("status", "active").gt("ends_at", new Date().toISOString());
    }
    let fdRes = await fdQuery;
    if (fdRes.error && /max_quantity_per_customer|image_url/i.test(fdRes.error.message || "")) {
      let fbQuery = admin.from("food_drops")
        .select("id,vendor_id,product_id,title,description,drop_price,original_price,total_quantity,remaining_quantity,starts_at,ends_at,status");
      if (role === "vendor" && profile.vendor_id) fbQuery = fbQuery.eq("vendor_id", profile.vendor_id);
      else fbQuery = fbQuery.eq("status", "active").gt("ends_at", new Date().toISOString());
      fdRes = await fbQuery as typeof fdRes;
    }
    if (!fdRes.error) foodDrops = fdRes.data || [];
    if (role === "customer") {
      // These service-role reads bypass the customer RLS policies.
      const ids = [...new Set([...foodDrops, ...deliverySlots].map(row => (row as { vendor_id: string }).vendor_id))];
      if (ids.length) {
        const stores = await admin.from("vendors").select("id").in("id", ids).eq("marketplace_visible", true);
        const visible = new Set((stores.data || []).map(row => row.id));
        const published = (row: unknown) => visible.has((row as { vendor_id: string }).vendor_id);
        foodDrops = foodDrops.filter(published);
        deliverySlots = deliverySlots.filter(published);
      }
      foodDropPurchased = await getCustomerPurchasedFoodDropQuantities(admin, profile.id);
    }
  } catch { /* ignore */ }
  return { orders: visibleOrders, schedules: schedules.data || [], staff, assignments, cart, cartItems, cancellations,
    thirdPartyDeliveries: deliveryRequests.data || [],
    thirdPartyDeliveryAvailable: !deliveryMigrationMissing,
    deliverySlots,
    foodDrops,
    foodDropPurchased,
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("action") === "today_availability") {
    try {
      const rawIds = String(searchParams.get("ids") || "");
      const ids = Array.from(
        new Set(
          rawIds
            .split(",")
            .map((s) => s.trim())
            .filter((s) => /^[0-9a-f-]{36}$/i.test(s)),
        ),
      ).slice(0, 200);
      if (!ids.length) {
        return NextResponse.json({ ok: true, items: [] });
      }
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !service) {
        return NextResponse.json({ ok: true, items: [] });
      }
      const admin = createClient(url, service, { auth: { persistSession: false } });
      const { data, error } = await admin
        .from("vendor_menu_items")
        .select("id, available_today, available_today_date, active, vendor:vendors!inner(verification_status, marketplace_visible)")
        .in("id", ids)
        .eq("active", true);
      if (error) {
        if (/available_today/i.test(error.message || "")) {
          return NextResponse.json({ ok: true, items: [], migrationPending: true });
        }
        throw error;
      }
      const items = (data || [])
        .filter((row: Record<string, unknown>) => {
          const v = Array.isArray(row.vendor) ? row.vendor[0] : row.vendor;
          const vr = v as Record<string, unknown> | null | undefined;
          return vr && String(vr.verification_status || "") === "verified" && vr.marketplace_visible === true;
        })
        .map((row: Record<string, unknown>) => ({
          id: String(row.id),
          available_today: Boolean(row.available_today),
          available_today_date: (row.available_today_date as string | null) ?? null,
        }));
      return NextResponse.json({ ok: true, items });
    } catch (error) {
      const { message } = errorDetails(error);
      return NextResponse.json({ error: message || "Could not load today's availability." }, { status: 500 });
    }
  }

  if (searchParams.get("action") === "product_media") {
    try {
      const rawIds = String(searchParams.get("ids") || "");
      const ids = Array.from(
        new Set(
          rawIds
            .split(",")
            .map((s) => s.trim())
            .filter((s) => /^[0-9a-f-]{36}$/i.test(s)),
        ),
      ).slice(0, 200);
      if (!ids.length) {
        return NextResponse.json({ ok: true, items: [] });
      }
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !service) {
        return NextResponse.json({ ok: true, items: [] });
      }
      const admin = createClient(url, service, { auth: { persistSession: false } });
      const { data, error } = await admin
        .from("vendor_menu_items")
        .select("id, gallery_images, spin_video_url, active, vendor:vendors!inner(verification_status, marketplace_visible)")
        .in("id", ids)
        .eq("active", true);
      if (error) {
        if (/gallery_images|spin_video_url/i.test(error.message || "")) {
          return NextResponse.json({ ok: true, items: [], migrationPending: true });
        }
        throw error;
      }
      const items = (data || [])
        .filter((row: Record<string, unknown>) => {
          const v = Array.isArray(row.vendor) ? row.vendor[0] : row.vendor;
          const vr = v as Record<string, unknown> | null | undefined;
          return vr && String(vr.verification_status || "") === "verified" && vr.marketplace_visible === true;
        })
        .map((row: Record<string, unknown>) => ({
          id: String(row.id),
          gallery_images: Array.isArray(row.gallery_images) ? row.gallery_images : [],
          spin_video_url: (row.spin_video_url as string | null) ?? null,
        }));
      return NextResponse.json({ ok: true, items });
    } catch (error) {
      const { message } = errorDetails(error);
      return NextResponse.json({ error: message || "Could not load product media." }, { status: 500 });
    }
  }

  const ctx = await identity(request);
  if (!ctx) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  try {
    return NextResponse.json(await commerceSnapshot(ctx));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Commerce data is unavailable." }, { status: 500 });
  }
}

/**
 * Whether a Food Drop can be bought right now. The drop's own start and end times (set by the database when the drop is
 * created: 6 PM to 10 PM IST) are the only window; the database repeats this check atomically when the stock is taken.
 * While a basket is only being saved (isCartSync) the remaining stock is not enforced yet, because it is checked again at payment.
 */
function isFoodDropAvailable(drop: Record<string, unknown> | undefined, quantity: number, now: number = Date.now(), isCartSync: boolean = false): boolean {
  if (!drop || drop.status !== "active") return false;
  if (!Number.isInteger(quantity) || quantity <= 0) return false;
  if (!isCartSync && Number(drop.remaining_quantity || 0) < quantity) return false;
  const start = new Date(String(drop.starts_at || 0)).getTime();
  const end = new Date(String(drop.ends_at || 0)).getTime();
  return Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end;
}

function parseCampaignPoster(value: unknown) {
  if (typeof value !== "string" || value.length > 4 * Math.ceil(POSTER_LIMIT / 3) + 32) return null;
  const header = /^data:(image\/(?:jpeg|png|webp));base64,/.exec(value);
  if (!header) return null;
  const bytes = Buffer.from(value.slice(header[0].length), "base64");
  if (bytes.length < 16 || bytes.length > POSTER_LIMIT || posterMime(bytes) !== header[1]) return null;
  return { bytes, contentType: header[1], extension: header[1].slice(6) };
}

export async function POST(request: Request) {
  const ctx = await identity(request);
  if (!ctx) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const body = await request.json() as Record<string, unknown>;
  const action = String(body.action || "");
  const { admin, profile } = ctx;
  try {
    if (action === "list_order_sla_alerts") {
      if (profile.role !== "admin" && profile.role !== "operations") return NextResponse.json({ error: "Operations or Super Admin access required." }, { status: 403 });
      if (!canRead({ role: profile.role, team: profile.staff_team, active: profile.staff_active }, "orders")) {
        return NextResponse.json({ error: "Your team does not have access to order monitoring." }, { status: 403 });
      }
      await runOrderSlaCheck(admin);
      const includeMessages = profile.role === "admin";
      const canEscalate = profile.role === "operations" && canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active });
      const canResolveEscalations = profile.role === "admin";
      const offset = Math.max(0, Math.min(100_000, Math.floor(Number(body.offset) || 0)));
      const includeHistory = body.includeHistory === true;
      const filter = String(body.filter || (includeHistory ? "all_alerts" : "open_breaches"));
      const vendorSearch = String(body.vendorSearch || "").trim().slice(0, 100);
      const orderSearch = String(body.orderSearch || "").trim().slice(0, 100);
      const slaStatusFilter = String(body.slaStatus || "all").trim().toLowerCase();
      const escalationStatusFilter = String(body.escalationStatus || "all").trim().toLowerCase();
      const milestoneFilter = String(body.milestone || "all").trim().toLowerCase();
      const fulfilmentModeFilter = String(body.fulfilmentMode || "all").trim().toLowerCase();
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dateFrom || "")) ? String(body.dateFrom) : "";
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dateTo || "")) ? String(body.dateTo) : "";
      const emptySummary = {
        totalOrders: 0,
        withinSla: 0,
        openBreaches: 0,
        resolvedBreaches: 0,
        delayedPreparation: 0,
        delayedReadiness: 0,
        delayedDelivery: 0,
        delayedCompletion: 0,
        escalationsSent: 0,
        pendingEscalations: 0,
        resolvedEscalations: 0,
      };
      let matchingVendorIds: string[] | null = null;
      if (vendorSearch) {
        const searchPattern = vendorSearch.replace(/[\\%_]/g, "\\$&");
        matchingVendorIds = [];
        for (let vendorOffset = 0; ; vendorOffset += 500) {
          const vendorsResult = await admin.from("vendors").select("id")
            .ilike("name", `%${searchPattern}%`)
            .range(vendorOffset, vendorOffset + 499);
          if (vendorsResult.error) throw vendorsResult.error;
          const page = vendorsResult.data || [];
          matchingVendorIds.push(...page.map((vendor) => String(vendor.id)));
          if (page.length < 500) break;
        }
        if (!matchingVendorIds.length) {
          return NextResponse.json({
            total: 0,
            openCount: 0,
            resolvedCount: 0,
            canEscalate,
            canResolveEscalations,
            summary: emptySummary,
            alerts: [],
            monitoredOrders: [],
          });
        }
      }

      // Summary queries across non-superseded alerts, monitored orders, and escalations
      const nowMs = Date.now();
      const cutoffDate = shiftIstDateKey(istDateKey(nowMs), -1);
      const recentCreatedIso = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString();
      const activeStatuses = ["awarded", "confirmed", "preparing", "ready", "ready_for_pickup", "out_for_delivery"];

      const loadNonSupersededAlertsSummary = async () => {
        const rows: Array<{ id: string; order_id: string; vendor_id: string; milestone: string; status: string }> = [];
        for (let p = 0; ; p += 1000) {
          let q = admin.from("order_sla_alerts")
            .select("id,order_id,vendor_id,milestone,status")
            .neq("status", "superseded");
          if (matchingVendorIds) q = q.in("vendor_id", matchingVendorIds);
          const res = await q.range(p, p + 999);
          if (res.error) throw res.error;
          const page = res.data || [];
          rows.push(...page.map((r) => ({
            id: String(r.id),
            order_id: String(r.order_id),
            vendor_id: String(r.vendor_id),
            milestone: String(r.milestone),
            status: String(r.status),
          })));
          if (page.length < 1000) break;
        }
        return rows;
      };

      const loadMonitoredActiveOrders = async () => {
        const rows: SlaOrderRow[] = [];
        for (let p = 0; ; p += 500) {
          let q = admin.from("orders")
            .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status,created_at")
            .in("status", activeStatuses)
            .order("created_at", { ascending: false });
          if (cutoffDate) q = q.or(`scheduled_date.gte.${cutoffDate},created_at.gte.${recentCreatedIso}`);
          if (matchingVendorIds) q = q.in("vendor_id", matchingVendorIds);
          const res = await q.range(p, p + 499);
          if (res.error) throw res.error;
          const page = (res.data || []) as SlaOrderRow[];
          rows.push(...page);
          if (page.length < 500) break;
        }
        return rows;
      };

      const loadEscalationSummary = async () => {
        const rows: Array<{ id: string; alert_id: string; status: string }> = [];
        for (let p = 0; ; p += 1000) {
          let q = admin.from("order_sla_escalations").select("id,alert_id,status");
          if (matchingVendorIds) q = q.in("vendor_id", matchingVendorIds);
          const res = await q.range(p, p + 999);
          if (res.error) throw res.error;
          const page = res.data || [];
          rows.push(...page.map((r) => ({ id: String(r.id), alert_id: String(r.alert_id), status: String(r.status) })));
          if (page.length < 1000) break;
        }
        return rows;
      };

      const loadVendorSlots = async () => {
        const rows: SlaSlotRow[] = [];
        for (let p = 0; ; p += 500) {
          let q = admin.from("vendor_delivery_slots").select("vendor_id,slot_name,start_time,end_time").eq("is_active", true);
          if (matchingVendorIds) q = q.in("vendor_id", matchingVendorIds);
          const res = await q.range(p, p + 499);
          if (res.error) throw res.error;
          const page = (res.data || []) as SlaSlotRow[];
          rows.push(...page);
          if (page.length < 500) break;
        }
        return rows;
      };

      const [summaryAlertRows, activeMonitoredRows, escalationSummaryRows, allVendorSlots] = await Promise.all([
        loadNonSupersededAlertsSummary(),
        loadMonitoredActiveOrders(),
        loadEscalationSummary(),
        loadVendorSlots(),
      ]);

      const breachedOrderIds = [...new Set(summaryAlertRows.map((row) => row.order_id))];
      const monitoredOrderMap = new Map<string, SlaOrderRow>(activeMonitoredRows.map((row) => [String(row.id), row]));
      const missingBreachedOrderIds = breachedOrderIds.filter((id) => !monitoredOrderMap.has(id));
      for (let p = 0; p < missingBreachedOrderIds.length; p += 200) {
        const chunk = missingBreachedOrderIds.slice(p, p + 200);
        const res = await admin.from("orders")
          .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status,created_at")
          .in("id", chunk);
        if (res.error) throw res.error;
        for (const row of (res.data || []) as SlaOrderRow[]) {
          monitoredOrderMap.set(String(row.id), row);
        }
      }

      const openBreachesByOrder = new Map<string, number>();
      const totalBreachesByOrder = new Map<string, number>();
      const delayedPrepareOrders = new Set<string>();
      const delayedReadyOrders = new Set<string>();
      const delayedDispatchOrders = new Set<string>();
      const delayedCompleteOrders = new Set<string>();
      for (const row of summaryAlertRows) {
        totalBreachesByOrder.set(row.order_id, (totalBreachesByOrder.get(row.order_id) || 0) + 1);
        if (row.status === "open") {
          openBreachesByOrder.set(row.order_id, (openBreachesByOrder.get(row.order_id) || 0) + 1);
        }
        if (row.milestone === "prepare") delayedPrepareOrders.add(row.order_id);
        if (row.milestone === "ready") delayedReadyOrders.add(row.order_id);
        if (row.milestone === "dispatch") delayedDispatchOrders.add(row.order_id);
        if (row.milestone === "complete") delayedCompleteOrders.add(row.order_id);
      }

      const escalatedAlertIdsAll = [...new Set(escalationSummaryRows.map((row) => row.alert_id))];
      const escalatedAlertIdsPending = [...new Set(escalationSummaryRows.filter((row) => row.status === "pending_admin_review").map((row) => row.alert_id))];
      const escalatedAlertIdsResolved = [...new Set(escalationSummaryRows.filter((row) => row.status === "resolved").map((row) => row.alert_id))];

      const monitoredList = [...monitoredOrderMap.values()];
      const withinSlaList = monitoredList.filter((order) => (totalBreachesByOrder.get(String(order.id)) || 0) === 0);

      let openCountQuery = admin.from("order_sla_alerts").select("id", { count: "exact", head: true }).eq("status", "open");
      let resolvedCountQuery = admin.from("order_sla_alerts").select("id", { count: "exact", head: true }).eq("status", "resolved");
      if (matchingVendorIds) {
        openCountQuery = openCountQuery.in("vendor_id", matchingVendorIds);
        resolvedCountQuery = resolvedCountQuery.in("vendor_id", matchingVendorIds);
      }
      const [openCountResult, resolvedCountResult] = await Promise.all([openCountQuery, resolvedCountQuery]);
      if (openCountResult.error) throw openCountResult.error;
      if (resolvedCountResult.error) throw resolvedCountResult.error;

      const summary = {
        totalOrders: monitoredList.length,
        withinSla: withinSlaList.length,
        openBreaches: openCountResult.count || 0,
        resolvedBreaches: resolvedCountResult.count || 0,
        delayedPreparation: delayedPrepareOrders.size,
        delayedReadiness: delayedReadyOrders.size,
        delayedDelivery: delayedDispatchOrders.size,
        delayedCompletion: delayedCompleteOrders.size,
        escalationsSent: escalationSummaryRows.length,
        pendingEscalations: escalationSummaryRows.filter((row) => row.status === "pending_admin_review").length,
        resolvedEscalations: escalationSummaryRows.filter((row) => row.status === "resolved").length,
      };

      if (filter === "total_orders" || filter === "within_sla") {
        const orderNeedle = orderSearch.toLowerCase();
        const sourceOrders = (filter === "within_sla" ? withinSlaList : monitoredList)
          .filter((order) => {
            if (orderNeedle && !String(order.order_number || "").toLowerCase().includes(orderNeedle) && !String(order.id).toLowerCase().includes(orderNeedle)) {
              return false;
            }
            if (fulfilmentModeFilter !== "all" && String(order.fulfilment_mode || "").toLowerCase() !== fulfilmentModeFilter) {
              return false;
            }
            const orderDate = String(order.scheduled_date || istDateKey(Date.parse(order.created_at)) || "");
            if (dateFrom && orderDate && orderDate < dateFrom) return false;
            if (dateTo && orderDate && orderDate > dateTo) return false;
            return true;
          })
          .slice()
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        const pageOrders = sourceOrders.slice(offset, offset + 100);
        const pageVendorIds = [...new Set(pageOrders.map((order) => String(order.vendor_id)))];
        const vendorsRes = pageVendorIds.length
          ? await admin.from("vendors").select("id,name").in("id", pageVendorIds)
          : { data: [], error: null };
        if (vendorsRes.error) throw vendorsRes.error;
        const vendorNameMap = new Map((vendorsRes.data || []).map((v) => [String(v.id), String(v.name)]));
        const monitoredOrders = pageOrders.map((order) => {
          const slot = configuredSlot(order, allVendorSlots);
          const deadlines = getOrderSlaDeadlines(order, slot);
          let nextMilestone: string | null = null;
          let nextDeadlineAt: string | null = null;
          if (deadlines) {
            for (const m of ["accept", "prepare", "ready", "dispatch", "complete"] as const) {
              if (!isOrderSlaMilestoneSatisfied(order.status, order.fulfilment_mode, m) && deadlines[m]) {
                nextMilestone = getOrderSlaMilestoneLabel(m, order.fulfilment_mode);
                nextDeadlineAt = deadlines[m]!.toISOString();
                break;
              }
            }
          }
          const openBreaches = openBreachesByOrder.get(String(order.id)) || 0;
          const totalBreaches = totalBreachesByOrder.get(String(order.id)) || 0;
          return {
            id: String(order.id),
            orderNumber: String(order.order_number || order.id),
            vendorId: String(order.vendor_id),
            vendorName: vendorNameMap.get(String(order.vendor_id)) || "Vendor",
            status: String(order.status),
            fulfilmentMode: String(order.fulfilment_mode || ""),
            scheduledDate: String(order.scheduled_date || ""),
            scheduledSlot: formatAccurateSlotDisplay(order.scheduled_slot, slot),
            createdAt: String(order.created_at),
            openBreaches,
            totalBreaches,
            withinSla: totalBreaches === 0,
            nextMilestone,
            nextDeadlineAt,
          };
        });
        return NextResponse.json({
          total: sourceOrders.length,
          openCount: summary.openBreaches,
          resolvedCount: summary.resolvedBreaches,
          canEscalate,
          canResolveEscalations,
          summary,
          alerts: [],
          monitoredOrders,
        });
      }

      let matchingOrderIdsByFilter: string[] | null = null;
      if (orderSearch || (fulfilmentModeFilter !== "all" && ["vendor_delivery", "self_pickup", "third_party_delivery"].includes(fulfilmentModeFilter))) {
        matchingOrderIdsByFilter = [];
        const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderSearch);
        const orderPattern = orderSearch.replace(/[\\%_]/g, "\\$&");
        for (let orderOffset = 0; ; orderOffset += 500) {
          let oq = admin.from("orders").select("id");
          if (matchingVendorIds) oq = oq.in("vendor_id", matchingVendorIds);
          if (fulfilmentModeFilter !== "all") oq = oq.eq("fulfilment_mode", fulfilmentModeFilter);
          if (orderSearch) {
            oq = uuidLike ? oq.or(`id.eq.${orderSearch},order_number.ilike.%${orderPattern}%`) : oq.ilike("order_number", `%${orderPattern}%`);
          }
          const oRes = await oq.range(orderOffset, orderOffset + 499);
          if (oRes.error) throw oRes.error;
          const page = oRes.data || [];
          matchingOrderIdsByFilter.push(...page.map((o) => String(o.id)));
          if (page.length < 500) break;
        }
        if (!matchingOrderIdsByFilter.length) {
          return NextResponse.json({
            total: 0,
            openCount: summary.openBreaches,
            resolvedCount: summary.resolvedBreaches,
            canEscalate,
            canResolveEscalations,
            summary,
            alerts: [],
            monitoredOrders: [],
          });
        }
      }

      const emptyAlertListForFilter =
        (filter === "escalations_total" && !escalatedAlertIdsAll.length)
        || (filter === "escalations_pending" && !escalatedAlertIdsPending.length)
        || (filter === "escalations_resolved" && !escalatedAlertIdsResolved.length)
        || (escalationStatusFilter === "pending_admin_review" && !escalatedAlertIdsPending.length)
        || (escalationStatusFilter === "resolved" && !escalatedAlertIdsResolved.length);

      if (emptyAlertListForFilter) {
        return NextResponse.json({
          total: 0,
          openCount: summary.openBreaches,
          resolvedCount: summary.resolvedBreaches,
          canEscalate,
          canResolveEscalations,
          summary,
          alerts: [],
          monitoredOrders: [],
        });
      }

      let alertsQuery = admin.from("order_sla_alerts")
        .select("id,order_id,vendor_id,milestone,deadline_at,current_status,status,breached_at,resolved_at", { count: "exact" })
        .order("breached_at", { ascending: false, nullsFirst: false });

      if (slaStatusFilter === "open" || slaStatusFilter === "resolved" || slaStatusFilter === "superseded") {
        alertsQuery = alertsQuery.eq("status", slaStatusFilter);
      } else if (filter === "open_breaches") {
        alertsQuery = alertsQuery.eq("status", "open");
      } else if (filter === "resolved_breaches") {
        alertsQuery = alertsQuery.eq("status", "resolved");
      } else if (filter === "delayed_prepare" || filter === "delayed_ready" || filter === "delayed_dispatch" || filter === "delayed_complete") {
        alertsQuery = alertsQuery.neq("status", "superseded");
      } else if (!includeHistory && !["escalations_total", "escalations_pending", "escalations_resolved", "all_alerts"].includes(filter)) {
        alertsQuery = alertsQuery.eq("status", "open");
      }

      if (["accept", "prepare", "ready", "dispatch", "complete"].includes(milestoneFilter)) {
        alertsQuery = alertsQuery.eq("milestone", milestoneFilter);
      } else if (filter === "delayed_prepare") alertsQuery = alertsQuery.eq("milestone", "prepare");
      else if (filter === "delayed_ready") alertsQuery = alertsQuery.eq("milestone", "ready");
      else if (filter === "delayed_dispatch") alertsQuery = alertsQuery.eq("milestone", "dispatch");
      else if (filter === "delayed_complete") alertsQuery = alertsQuery.eq("milestone", "complete");

      if (escalationStatusFilter === "pending_admin_review") {
        alertsQuery = alertsQuery.in("id", escalatedAlertIdsPending);
      } else if (escalationStatusFilter === "resolved") {
        alertsQuery = alertsQuery.in("id", escalatedAlertIdsResolved);
      } else if (escalationStatusFilter === "not_escalated" && escalatedAlertIdsAll.length) {
        alertsQuery = alertsQuery.not("id", "in", `(${escalatedAlertIdsAll.slice(0, 150).join(",")})`);
      } else if (filter === "escalations_total") {
        alertsQuery = alertsQuery.in("id", escalatedAlertIdsAll);
      } else if (filter === "escalations_pending") {
        alertsQuery = alertsQuery.in("id", escalatedAlertIdsPending);
      } else if (filter === "escalations_resolved") {
        alertsQuery = alertsQuery.in("id", escalatedAlertIdsResolved);
      }

      if (dateFrom) {
        alertsQuery = alertsQuery.gte("breached_at", `${dateFrom}T00:00:00+05:30`);
      }
      if (dateTo) {
        alertsQuery = alertsQuery.lte("breached_at", `${dateTo}T23:59:59.999+05:30`);
      }

      if (matchingVendorIds) {
        alertsQuery = alertsQuery.in("vendor_id", matchingVendorIds);
      }
      if (matchingOrderIdsByFilter) {
        alertsQuery = alertsQuery.in("order_id", matchingOrderIdsByFilter.slice(0, 200));
      }

      const alertsResult = await alertsQuery.range(offset, offset + 99);
      if (alertsResult.error) throw alertsResult.error;
      const rows = alertsResult.data || [];
      const orderIds = [...new Set(rows.map((row) => String(row.order_id)))];
      const vendorIds = [...new Set(rows.map((row) => String(row.vendor_id)))];
      const alertIds = rows.map((row) => String(row.id));
      const [ordersResult, vendorsResult, messagesResult, escalationsResult, escalationMessagesResult] = await Promise.all([
        orderIds.length ? admin.from("orders").select("id,order_number,vendor_id,status,fulfilment_mode,scheduled_date,scheduled_slot").in("id", orderIds) : Promise.resolve({ data: [], error: null }),
        vendorIds.length ? admin.from("vendors").select("id,name").in("id", vendorIds) : Promise.resolve({ data: [], error: null }),
        includeMessages && alertIds.length ? admin.from("order_sla_vendor_messages").select("id,alert_id,sender_id,message,created_at").in("alert_id", alertIds).order("created_at", { ascending: true }) : Promise.resolve({ data: [], error: null }),
        alertIds.length ? admin.from("order_sla_escalations").select("id,alert_id,order_id,vendor_id,vendor_name,order_number,current_order_status,expected_order_status,sla_breach_details,sla_deadline_at,sender_id,sender_name,remarks,status,resolved_by,resolved_by_name,resolution_note,resolved_at,created_at,updated_at").in("alert_id", alertIds).order("created_at", { ascending: false }) : Promise.resolve({ data: [], error: null }),
        alertIds.length ? admin.from("order_sla_escalation_messages").select("id,escalation_id,alert_id,sender_id,sender_role,sender_name,message,created_at").in("alert_id", alertIds).order("created_at", { ascending: true }) : Promise.resolve({ data: [], error: null }),
      ]);
      if (ordersResult.error) throw ordersResult.error;
      if (vendorsResult.error) throw vendorsResult.error;
      if (messagesResult.error) throw messagesResult.error;
      if (escalationsResult.error) throw escalationsResult.error;
      if (escalationMessagesResult.error) throw escalationMessagesResult.error;

      const senderIds = [...new Set((messagesResult.data || []).map((message) => String(message.sender_id)))];
      const sendersResult = senderIds.length
        ? await admin.from("profiles").select("id,full_name").in("id", senderIds)
        : { data: [], error: null };
      if (sendersResult.error) throw sendersResult.error;
      const orderMap = new Map((ordersResult.data || []).map((order) => [String(order.id), order]));
      const vendorMap = new Map((vendorsResult.data || []).map((vendor) => [String(vendor.id), vendor.name]));
      const senderMap = new Map((sendersResult.data || []).map((sender) => [String(sender.id), sender.full_name]));
      const messagesByAlert = new Map<string, Array<Record<string, unknown>>>();
      for (const message of messagesResult.data || []) {
        const key = String(message.alert_id);
        const list = messagesByAlert.get(key) || [];
        list.push({
          id: String(message.id),
          message: String(message.message),
          createdAt: String(message.created_at),
          senderName: String(senderMap.get(String(message.sender_id)) || "Admin"),
        });
        messagesByAlert.set(key, list);
      }

      const escalationsByAlert = new Map<string, Array<Record<string, unknown>>>();
      for (const esc of escalationsResult.data || []) {
        const key = String(esc.alert_id);
        const list = escalationsByAlert.get(key) || [];
        list.push({
          id: String(esc.id),
          alertId: String(esc.alert_id),
          orderId: String(esc.order_id),
          orderNumber: String(esc.order_number),
          vendorName: String(esc.vendor_name),
          currentOrderStatus: String(esc.current_order_status),
          expectedOrderStatus: String(esc.expected_order_status),
          slaBreachDetails: String(esc.sla_breach_details),
          slaDeadlineAt: String(esc.sla_deadline_at),
          senderName: String(esc.sender_name),
          remarks: String(esc.remarks),
          status: String(esc.status),
          resolvedByName: esc.resolved_by_name ? String(esc.resolved_by_name) : null,
          resolutionNote: esc.resolution_note ? String(esc.resolution_note) : null,
          resolvedAt: esc.resolved_at ? String(esc.resolved_at) : null,
          createdAt: String(esc.created_at),
          updatedAt: String(esc.updated_at),
        });
        escalationsByAlert.set(key, list);
      }

      const escMessagesByAlert = new Map<string, Array<Record<string, unknown>>>();
      for (const msg of escalationMessagesResult.data || []) {
        const key = String(msg.alert_id);
        const list = escMessagesByAlert.get(key) || [];
        list.push({
          id: String(msg.id),
          escalationId: String(msg.escalation_id),
          senderRole: String(msg.sender_role),
          senderName: String(msg.sender_name),
          message: String(msg.message),
          createdAt: String(msg.created_at),
        });
        escMessagesByAlert.set(key, list);
      }

      return NextResponse.json({
        total: alertsResult.count || 0,
        openCount: summary.openBreaches,
        resolvedCount: summary.resolvedBreaches,
        canEscalate,
        canResolveEscalations,
        summary,
        monitoredOrders: [],
        alerts: rows.map((alert) => {
          const order = orderMap.get(String(alert.order_id));
          const slot = order ? configuredSlot({ vendor_id: String(order.vendor_id), scheduled_slot: String(order.scheduled_slot || "") }, allVendorSlots) : undefined;
          const liveOrderStatus = String(order?.status || alert.current_status);
          const fulfilmentMode = String(order?.fulfilment_mode || "");
          const alertEscalations = escalationsByAlert.get(String(alert.id)) || [];
          const latestEscalation = alertEscalations[0] as { status?: string } | undefined;
          const escalationStatus = latestEscalation?.status === "pending_admin_review"
            ? "pending_admin_review"
            : latestEscalation?.status === "resolved"
              ? "resolved"
              : "not_escalated";
          const refMs = alert.resolved_at ? new Date(String(alert.resolved_at)).getTime() : nowMs;
          const deadlineMs = new Date(String(alert.deadline_at)).getTime();
          const overdueMinutes = Number.isFinite(deadlineMs) && Number.isFinite(refMs)
            ? Math.max(0, Math.floor((refMs - deadlineMs) / 60_000))
            : 0;
          return {
            id: String(alert.id),
            orderId: String(alert.order_id),
            orderNumber: String(order?.order_number || alert.order_id),
            vendorId: String(alert.vendor_id),
            vendorName: String(vendorMap.get(String(alert.vendor_id)) || "Vendor"),
            milestone: String(alert.milestone),
            deadlineAt: String(alert.deadline_at),
            currentStatus: liveOrderStatus,
            expectedStatus: getExpectedOrderStatusLabel(String(alert.milestone), fulfilmentMode),
            overdueMinutes,
            overdueLabel: formatOverdueDuration(String(alert.deadline_at), refMs),
            status: String(alert.status),
            breachedAt: String(alert.breached_at),
            resolvedAt: alert.resolved_at ? String(alert.resolved_at) : null,
            fulfilmentMode,
            scheduledDate: String(order?.scheduled_date || ""),
            scheduledSlot: formatAccurateSlotDisplay(String(order?.scheduled_slot || ""), slot),
            messages: messagesByAlert.get(String(alert.id)) || [],
            escalationStatus,
            escalations: alertEscalations,
            escalationMessages: escMessagesByAlert.get(String(alert.id)) || [],
          };
        }),
      });
    }

    if (action === "send_order_sla_vendor_message") {
      if (profile.role !== "admin") return NextResponse.json({ error: "Super Admin access required." }, { status: 403 });
      const alertId = String(body.alertId || "");
      const message = String(body.message || "").trim();
      if (!alertId) return NextResponse.json({ error: "Choose an SLA alert first." }, { status: 400 });
      if (message.length < 1 || message.length > 2000) return NextResponse.json({ error: "Message must be between 1 and 2000 characters." }, { status: 400 });
      const sent = await admin.rpc("send_order_sla_vendor_message", {
        p_alert_id: alertId,
        p_sender_id: profile.id,
        p_message: message,
      });
      if (sent.error) throw sent.error;
      return NextResponse.json({ ok: true, id: (sent.data as { id?: string } | null)?.id || null });
    }

    if (action === "escalate_order_sla_alert") {
      if (profile.role !== "operations") return NextResponse.json({ error: "Operations access required to escalate SLA alerts." }, { status: 403 });
      if (!canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active })) {
        return NextResponse.json({ error: "Your team has view-only access to order monitoring." }, { status: 403 });
      }
      const alertId = String(body.alertId || "").trim();
      const remarks = String(body.remarks || "").trim();
      if (!alertId) return NextResponse.json({ error: "Choose an SLA alert first." }, { status: 400 });
      if (remarks.length < 1 || remarks.length > 2000) return NextResponse.json({ error: "Escalation remarks must be between 1 and 2000 characters." }, { status: 400 });

      const alertResult = await admin.from("order_sla_alerts")
        .select("id,order_id,vendor_id,milestone,deadline_at,current_status,status")
        .eq("id", alertId)
        .maybeSingle();
      if (alertResult.error) throw alertResult.error;
      if (!alertResult.data) return NextResponse.json({ error: "SLA alert not found." }, { status: 404 });

      const orderResult = await admin.from("orders")
        .select("id,order_number,vendor_id,fulfilment_mode,scheduled_date,scheduled_slot,status")
        .eq("id", alertResult.data.order_id)
        .maybeSingle();
      if (orderResult.error) throw orderResult.error;

      const slotsResult = orderResult.data
        ? await admin.from("vendor_delivery_slots").select("vendor_id,slot_name,start_time,end_time").eq("vendor_id", orderResult.data.vendor_id).eq("is_active", true)
        : { data: [], error: null };
      if (slotsResult.error) throw slotsResult.error;

      const fulfilmentMode = String(orderResult.data?.fulfilment_mode || "");
      const slot = orderResult.data
        ? configuredSlot({ vendor_id: String(orderResult.data.vendor_id), scheduled_slot: String(orderResult.data.scheduled_slot || "") }, (slotsResult.data || []) as SlaSlotRow[])
        : undefined;
      const slotLabel = formatAccurateSlotDisplay(String(orderResult.data?.scheduled_slot || ""), slot);
      const expectedStatus = getExpectedOrderStatusLabel(String(alertResult.data.milestone), fulfilmentMode);
      const overdue = formatOverdueDuration(String(alertResult.data.deadline_at));
      const slaBreachDetails = `${getOrderSlaMilestoneLabel(String(alertResult.data.milestone), fulfilmentMode)} · Expected ${expectedStatus} · Overdue by ${overdue} · Slot: ${slotLabel}`;

      const escalated = await admin.rpc("create_order_sla_escalation", {
        p_alert_id: alertId,
        p_sender_id: profile.id,
        p_remarks: remarks,
        p_sla_breach_details: slaBreachDetails,
      });
      if (escalated.error) throw escalated.error;
      return NextResponse.json({ ok: true, escalation: escalated.data });
    }

    if (action === "resolve_order_sla_escalation") {
      if (profile.role !== "admin") return NextResponse.json({ error: "Super Admin access required to resolve escalations." }, { status: 403 });
      const escalationId = String(body.escalationId || "").trim();
      const resolutionNote = String(body.resolutionNote || "").trim();
      if (!escalationId) return NextResponse.json({ error: "Choose an escalation first." }, { status: 400 });
      if (resolutionNote.length > 2000) return NextResponse.json({ error: "Resolution note cannot exceed 2000 characters." }, { status: 400 });
      const resolved = await admin.rpc("resolve_order_sla_escalation", {
        p_escalation_id: escalationId,
        p_admin_id: profile.id,
        p_resolution_note: resolutionNote || null,
      });
      if (resolved.error) throw resolved.error;
      return NextResponse.json({ ok: true, escalation: resolved.data });
    }
    if (action === "sync_cart") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const requested = Array.isArray(body.items) ? body.items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object")) : [];
      const boundedRequested = requested.slice(0, 100);
      const allowed = await serviceableProductsForCustomer(admin, profile.id);
      const requestedDrops = [...new Set(boundedRequested.map((item) => String(item.foodDropId || "")).filter(Boolean))];
      const dropQuery = requestedDrops.length
        ? await admin.from("food_drops").select("id,product_id,vendor_id,title,drop_price,remaining_quantity,starts_at,ends_at,status").in("id", requestedDrops)
        : { data: [], error: null };
      if (dropQuery.error) throw dropQuery.error;
      const dropMap = new Map((dropQuery.data || []).map((drop) => [String(drop.id), drop as Record<string, unknown>]));
      const requestedDropItems: Array<{ dropId: string; quantity: number }> = [];
      const normalized: Array<{ productId: string; vendorId: string; quantity: number; unit: string; unitPrice: number; foodDropId?: string }> = [];
      for (const item of boundedRequested) {
        const productId = String(item.productId || item.menuItemId || "");
        const row = allowed.get(productId);
        const quantity = Math.max(0.001, Number(item.quantity || 1));
        const foodDropId = String(item.foodDropId || "");
        if (!Number.isFinite(quantity) || quantity <= 0) continue;
        if (foodDropId) {
          const drop = dropMap.get(foodDropId);
          if (!drop || String(drop.product_id) !== productId || !isFoodDropAvailable(drop, quantity, Date.now(), true)) {
            return NextResponse.json({ error: "This Food Drop is no longer available." }, { status: 409 });
          }
          requestedDropItems.push({ dropId: foodDropId, quantity });
          const productResult = row
            ? { data: row, error: null }
            : await admin.from("vendor_menu_items").select("id,vendor_id,unit,active").eq("id", productId).maybeSingle();
          if (productResult.error) throw productResult.error;
          if (!productResult.data || productResult.data.active === false || String(productResult.data.vendor_id) !== String(drop.vendor_id)) {
            return NextResponse.json({ error: "The product in this Food Drop is no longer available." }, { status: 409 });
          }
          normalized.push({ productId, vendorId: String(drop.vendor_id), quantity, unit: String(productResult.data.unit || "pack"), unitPrice: Number(drop.drop_price), foodDropId });
          continue;
        }
        if (!row) continue;
        const stock = Number(row.stock_quantity || 0);
        if (stock <= 0) continue;
        normalized.push({ productId, vendorId: String(row.vendor_id), quantity: Math.min(quantity, stock), unit: String(row.unit || "pack"), unitPrice: Math.max(0, Number(row.customer_price || 0)) });
      }
      if (requestedDropItems.length) {
        const dropLimitCheck = await validateFoodDropPurchaseBeforePayment(admin, {
          customerId: profile.id,
          items: requestedDropItems,
          requireActiveWindow: true,
        });
        if (!dropLimitCheck.ok) {
          return NextResponse.json({ error: dropLimitCheck.message }, { status: dropLimitCheck.status });
        }
      }
      const draft = await draftCartForCustomer(admin, profile.id);
      let cartId = draft.cart?.id ? String(draft.cart.id) : "";
      if (!cartId) {
        const created = await admin.from("commerce_carts").insert({ customer_id: profile.id, status: "draft", created_by: String(body.createdBy || "customer") === "she_agent" ? "she_agent" : "customer" }).select("id").single();
        if (created.error) throw created.error;
        cartId = created.data.id;
      }
      const removed = await admin.from("commerce_cart_items").delete().eq("cart_id", cartId);
      if (removed.error) throw removed.error;
      if (normalized.length) {
        const added = await admin.from("commerce_cart_items").insert(normalized.map((item) => ({ cart_id: cartId, menu_item_id: item.productId, vendor_id: item.vendorId, quantity: item.quantity, unit: item.unit, unit_price: item.unitPrice, ...(item.foodDropId ? { food_drop_id: item.foodDropId } : {}) })));
        if (added.error) throw added.error;
      }
      await admin.from("commerce_carts").update({ updated_at: new Date().toISOString(), created_by: String(body.createdBy || "customer") === "she_agent" ? "she_agent" : "customer" }).eq("id", cartId);
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "checkout_cart") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const deliveryAddress = String(body.deliveryAddress || "").trim();
      if (!deliveryAddress) return NextResponse.json({ error: "Choose or enter a delivery address before checkout." }, { status: 400 });
      const requestedMode = String(body.mode || "Vendor delivery");
      const isThirdParty = fulfilment(requestedMode) === "third_party_delivery";
      const customerNotes = String(body.deliveryInstructions || "").trim();
      if (isThirdParty && (!customerNotes || customerNotes.length > 1000)) {
        return NextResponse.json({ error: "Enter delivery instructions (up to 1,000 characters) for third-party delivery." }, { status: 400 });
      }
      const draft = await draftCartForCustomer(admin, profile.id);
      const cartId = draft.cart?.id ? String(draft.cart.id) : "";
      if (!cartId || !draft.items.length) return NextResponse.json({ error: "Your cart is empty." }, { status: 409 });
      const productIds = [...new Set(draft.items.map((item) => String(item.menu_item_id)))];
      let products = await admin.from("vendor_menu_items").select("id,vendor_id,name,unit,vendor_base_price,active,stock_quantity,available_today,available_today_date").in("id", productIds);
      if (products.error && /available_today/i.test(products.error.message || "")) {
        products = await admin.from("vendor_menu_items").select("id,vendor_id,name,unit,vendor_base_price,active,stock_quantity").in("id", productIds) as typeof products;
      }
      if (products.error) throw products.error;
      const productMap = new Map((products.data || []).map((item) => [String(item.id), item]));
      const dropIds = [...new Set(draft.items.map((item) => String(item.food_drop_id || "")).filter(Boolean))];
      const drops = dropIds.length
        ? await admin.from("food_drops").select("id,product_id,vendor_id,title,drop_price,original_price,remaining_quantity,starts_at,ends_at,status").in("id", dropIds)
        : { data: [], error: null };
      if (drops.error) throw drops.error;
      const dropMap = new Map((drops.data || []).map((drop) => [String(drop.id), drop]));
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const item of draft.items) {
        const product = productMap.get(String(item.menu_item_id));
        const foodDropId = String(item.food_drop_id || "");
        const drop = foodDropId ? dropMap.get(foodDropId) : undefined;
        if (!product || !product.active) continue;
        if (foodDropId) {
          if (!drop || String(drop.product_id) !== String(product.id) || String(drop.vendor_id) !== String(product.vendor_id)
            || !isFoodDropAvailable(drop, Number(item.quantity), Date.now(), false)) {
            return NextResponse.json({ error: "A Food Drop in your cart is no longer available." }, { status: 409 });
          }
        } else if (Number(product.stock_quantity || 0) <= 0) continue;
        const list = grouped.get(String(product.vendor_id)) || [];
        list.push({ ...item, product, drop });
        grouped.set(String(product.vendor_id), list);
      }
      if (!grouped.size) return NextResponse.json({ error: "The items in your cart are no longer available." }, { status: 409 });
      const containsFoodDrop = draft.items.some((item) => Boolean(item.food_drop_id));
      const todayIst = todayInIndia();
      const scheduledDate = String(body.scheduledDate || (containsFoodDrop ? todayIst : addDays(todayIst, 1)));
      const isAllowedDate = isValidIsoDate(scheduledDate) && scheduledDate >= todayIst;
      if (!isAllowedDate) return NextResponse.json({ error: "Choose today or a future delivery date." }, { status: 400 });
      if (!withinOrderWindow(scheduledDate)) return NextResponse.json({ error: `Choose a delivery date within the next ${ORDER_WINDOW_DAYS} days.` }, { status: 400 });
      const scheduledSlot = String(body.slot || "07:00–08:00 AM");
      const vendorFulfilments = new Map<string, string>();
      for (const vendorId of grouped.keys()) {
        const subGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, vendorId);
        if (!subGuard.allowed) {
          return NextResponse.json({ error: subGuard.error || "This store is temporarily unavailable for new orders." }, { status: subGuard.status || 409 });
        }
        const vendor = await admin.from("vendors").select("category,vendor_type,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status").eq("id", vendorId).maybeSingle();
        if (scheduledDate === todayIst && !containsFoodDrop) {
          if (vendor.data?.store_open_today !== true || vendor.data?.operational_status !== "active" || vendor.data?.verification_status !== "verified") {
            return NextResponse.json({ error: SHOP_CLOSED_SAME_DAY_ERROR }, { status: 409 });
          }
          const vendorItems = grouped.get(vendorId) || [];
          for (const entry of vendorItems) {
            const p = entry.product as Record<string, unknown>;
            const reqQty = Number(entry.quantity || 1);
            if (Number(p.stock_quantity || 0) < reqQty) {
              return NextResponse.json({ error: `Insufficient stock for same-day order of ${String(p.name || "this product")}.` }, { status: 409 });
            }
            if (!isProductAvailableTodayFlag(p)) {
              return NextResponse.json({ error: PRODUCT_NOT_AVAILABLE_TODAY_ERROR }, { status: 409 });
            }
          }
        }
        const isFoodBrandVendorRow = isCityWideBrandsVendor(vendor.data?.category) || isCityWideBrandsVendor(vendor.data?.vendor_type);
        if (isFoodBrandVendorRow && fulfilment(requestedMode) === "self_pickup") {
          return NextResponse.json({ error: "Self pickup is not available for Food Brand vendors." }, { status: 400 });
        }
        const mode = resolveFulfilmentMode(vendor.data, requestedMode);
        if (!mode) return NextResponse.json({ error: "This vendor does not currently support delivery or pickup." }, { status: 409 });
        vendorFulfilments.set(vendorId, mode);
      }
      if (scheduledDate === todayIst && !containsFoodDrop) {
        const slotCheck = isSlotEligibleForDate(scheduledSlot, scheduledDate, new Date(), true);
        if (!slotCheck.eligible) {
          return NextResponse.json({ error: slotCheck.message || SAME_DAY_LEAD_ERROR }, { status: 400 });
        }
      }
      // Take the basket: only one request can turn it into orders. A double click, or the same basket open in two tabs, would
      // otherwise create every order twice. If anything below fails, the basket is handed back and nothing is left half done.
      const taken = await admin.from("commerce_carts").update({ status: "converted", updated_at: new Date().toISOString() }).eq("id", cartId).eq("customer_id", profile.id).eq("status", "draft").select("id");
      if (taken.error) throw taken.error;
      if (!taken.data?.length) return NextResponse.json({ error: "This basket is already being checked out." }, { status: 409 });
      const orderIds: string[] = [];
      const handBack = async () => {
        for (const orderId of orderIds) {
          await admin.from("third_party_delivery_requests").delete().eq("order_id", orderId);
          await admin.from("payments").delete().eq("order_id", orderId);
          await admin.from("order_items").delete().eq("order_id", orderId);
          await admin.from("notifications").delete().eq("recipient_id", profile.id).eq("entity_id", orderId);
          await admin.from("orders").delete().eq("id", orderId);
        }
        await admin.from("commerce_carts").update({ status: "draft", updated_at: new Date().toISOString() }).eq("id", cartId).eq("customer_id", profile.id);
      };
      const refuse = async (message: string, status: number) => { await handBack(); return NextResponse.json({ error: message }, { status }); };
      try {
      // Revalidate Food Drop stock and per-customer limit before creating awaiting_payment orders.
      // Stock is NOT deducted here; it is deducted atomically only upon confirmed backend payment.
      const foodDropItems = [...grouped.values()].flat().filter((item) => Boolean(item.food_drop_id));
      if (foodDropItems.length) {
        const dropCheck = await validateFoodDropPurchaseBeforePayment(admin, {
          customerId: profile.id,
          items: foodDropItems.map((item) => ({ dropId: String(item.food_drop_id), quantity: Number(item.quantity) })),
          requireActiveWindow: true,
        });
        if (!dropCheck.ok) return refuse(dropCheck.message, dropCheck.status);
      }
      for (const [vendorId, items] of grouped.entries()) {
        const isFoodDrop = items.some((item) => Boolean(item.food_drop_id));
        const fulfilmentMode = isFoodDrop ? "self_pickup" : vendorFulfilments.get(vendorId);
        if (!fulfilmentMode) return refuse("This vendor's fulfilment settings could not be loaded.", 409);

        const customerCoords = await loadCustomerCoords(admin, profile.id, { latitude: body.customerLatitude, longitude: body.customerLongitude });
        const terms = await loadVendorBillingTerms(admin, vendorId);

        let vendorBaseTotal = 0;
        const orderItems = items.map((item) => {
          const product = item.product as Record<string, unknown>;
          const drop = item.drop as Record<string, unknown> | undefined;
          const quantity = Math.max(0.001, Number(item.quantity || 1));
          const base = Math.max(0, Number(product.vendor_base_price || 0));
          const price = drop ? Math.max(0, Number(drop.drop_price)) : Math.max(0, Number(item.unit_price ?? base));
          vendorBaseTotal += base * quantity;
          return {
            product_name: drop ? `${String(drop.title)} — ${String(product.name || "Product")}` : String(product.name || "Product"),
            quantity,
            unit: String(item.unit || product.unit || "pack"),
            vendor_base_price: base,
            markup_percent: base > 0 ? Math.max(0, ((price / base) - 1) * 100) : 0,
            customer_price: price,
            food_drop_id: drop ? String(drop.id) : (item.food_drop_id ? String(item.food_drop_id) : null),
          };
        });

        const billing = calculateBillingSummary({
          items: orderItems.map((item) => ({
            name: item.product_name,
            price: item.customer_price,
            quantity: item.quantity,
          })),
          mode: fulfilmentMode,
          customerCoords,
          vendorCoords: { latitude: terms.latitude, longitude: terms.longitude },
          serviceRadiusKm: terms.radiusKm,
          vendorCustomFee: terms.deliveryFeeOverride,
          fixedDeliveryCharge: terms.fixedDeliveryCharge,
          gstMode: terms.gstMode,
          vendorCategory: terms.category,
          vendorPlan: terms.plan,
          commissionPercentOverride: terms.commissionPercent,
        });

        if (fulfilmentMode === "vendor_delivery" && isCityWideBrandsVendor(terms.category)) {
          const hasExplicitCoords = body.customerLatitude != null && body.customerLongitude != null;
          const addrCheck = validateChennaiDeliveryAddress({
            latitude: hasExplicitCoords ? Number(body.customerLatitude) : undefined,
            longitude: hasExplicitCoords ? Number(body.customerLongitude) : undefined,
            deliveryAddress,
          });
          if (!addrCheck.ok) {
            return refuse(addrCheck.error, 400);
          }
        }
        if (!billing.isWithinRadius && fulfilmentMode === "vendor_delivery") {
          return refuse(billing.warningMessage || "Delivery address is beyond the vendor's service radius.", 400);
        }

        const uniqueOrderDropIds = [...new Set(orderItems.map((it) => it.food_drop_id).filter(Boolean))];
        const baseOrder = {
          order_number: orderNumber(),
          customer_id: profile.id,
          vendor_id: vendorId,
          ...(uniqueOrderDropIds.length === 1 ? { food_drop_id: uniqueOrderDropIds[0] } : {}),
          vendor_base_total: vendorBaseTotal,
          markup_total: Math.max(0, billing.subtotal - vendorBaseTotal),
          tax_amount: billing.gstAmount,
          delivery_fee: billing.deliveryFee,
          customer_total: billing.totalAmount,
          delivery_address: deliveryAddress,
          fulfilment_mode: fulfilmentMode,
          scheduled_date: scheduledDate,
          scheduled_slot: scheduledSlot,
          status: "awaiting_payment",
        };
        // The bill breakdown, commission and invoice type are stored when the database has those columns (V9_22). Without
        // them the order is still created with its totals, so checkout never breaks on a missing migration.
        const breakdown = {
          subtotal: billing.subtotal, gst_amount: billing.gstAmount, gst_rate: billing.gstRate, delivery_distance: billing.deliveryDistanceKm,
          commission_percent: billing.commissionPercent, commission_amount: billing.commissionAmount, vendor_payout: billing.vendorPayout,
          invoice_type: billing.invoiceType, gst_mode: billing.gstMode, discount_amount: billing.discountAmount, total_amount: billing.totalAmount, currency: billing.currency,
        };
        const isStatusEnumError = (e: { code?: string; message?: string; details?: string } | null | undefined) =>
          Boolean(e && (
            e.code === "22P02" ||
            /invalid input value for enum/i.test(e.message || "") ||
            /invalid input syntax for type .*order_status/i.test(e.message || "") ||
            /order_status/i.test(e.message || "") ||
            /order_status/i.test(e.details || "")
          ));
        const isMissingCol = (e: { code?: string; message?: string } | null | undefined) =>
          Boolean(e && (e.code === "42703" || e.code === "PGRST204" || /column .* (does not exist|of relation)|schema cache/i.test(e.message || "")));

        let inserted = await admin.from("orders").insert({ ...baseOrder, ...breakdown }).select("id,order_number").single();
        if (inserted.error && isStatusEnumError(inserted.error)) {
          baseOrder.status = "awarded";
          inserted = await admin.from("orders").insert({ ...baseOrder, ...breakdown }).select("id,order_number").single();
        }
        if (inserted.error && isMissingCol(inserted.error)) {
          inserted = await admin.from("orders").insert(baseOrder).select("id,order_number").single();
          if (inserted.error && isStatusEnumError(inserted.error)) {
            baseOrder.status = "awarded";
            inserted = await admin.from("orders").insert(baseOrder).select("id,order_number").single();
          }
        }
        if (inserted.error && isStatusEnumError(inserted.error) && baseOrder.status === "awaiting_payment") {
          baseOrder.status = "awarded";
          inserted = await admin.from("orders").insert(baseOrder).select("id,order_number").single();
        }
        if (inserted.error) throw inserted.error;
        orderIds.push(inserted.data.id);
        if (fulfilmentMode === "third_party_delivery") {
          const requestInsert = await admin.from("third_party_delivery_requests").insert({
            order_id: inserted.data.id, customer_id: profile.id, vendor_id: vendorId, customer_notes: customerNotes,
          });
          if (requestInsert.error) throw requestInsert.error;
        }
        let itemInsert = await admin.from("order_items").insert(orderItems.map((item) => ({ order_id: inserted.data.id, ...item })));
        if (itemInsert.error && isMissingCol(itemInsert.error)) {
          itemInsert = await admin.from("order_items").insert(orderItems.map(({ food_drop_id: _fd, ...rest }) => { void _fd; return { order_id: inserted.data.id, ...rest }; }));
        }
        if (itemInsert.error) throw itemInsert.error;
          const payment = await admin.from("payments").insert({ order_id: inserted.data.id, customer_id: profile.id, amount: billing.totalAmount, status: "pending", provider: "checkout" });
          if (payment.error) throw payment.error;
          await admin.from("notifications").insert({ recipient_id: profile.id, kind: "payment", title: "Complete payment", body: `${inserted.data.order_number} is ready for payment.`, entity_type: "order", entity_id: inserted.data.id });
      }
      await admin.from("commerce_carts").update({ status: "converted", updated_at: new Date().toISOString() }).eq("id", cartId).eq("customer_id", profile.id);
      return NextResponse.json({ ok: true, orderIds, snapshot: await commerceSnapshot(ctx) });
      } catch (error) {
        await handBack();
        throw error;
      }
    }

    if (action === "create_schedule") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const productId = String(body.productId || "");
      const foodDropId = body.foodDropId ? String(body.foodDropId) : "";
      let prodRes = await admin.from("vendor_menu_items").select("id,vendor_id,name,unit,vendor_base_price,active,stock_quantity,available_today,available_today_date").eq("id", productId).maybeSingle();
      if (prodRes.error && /available_today/i.test(prodRes.error.message || "")) {
        prodRes = await admin.from("vendor_menu_items").select("id,vendor_id,name,unit,vendor_base_price,active,stock_quantity").eq("id", productId).maybeSingle() as typeof prodRes;
      }
      const { data: product, error: productError } = prodRes;
      if (productError || !product || !product.active || (!foodDropId && Number(product.stock_quantity) <= 0)) return NextResponse.json({ error: "This product is no longer available." }, { status: 409 });
      const schedSubGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, String(product.vendor_id));
      if (!schedSubGuard.allowed) {
        return NextResponse.json({ error: schedSubGuard.error || "This store is temporarily unavailable for new orders." }, { status: schedSubGuard.status || 409 });
      }
      const vendorRow = await admin.from("vendors").select("category,vendor_type,delivery_enabled,pickup_enabled,store_open_today,verification_status,operational_status").eq("id", product.vendor_id).maybeSingle();
      if ((isCityWideBrandsVendor(vendorRow.data?.category) || isCityWideBrandsVendor(vendorRow.data?.vendor_type)) && fulfilment(String(body.mode || "Vendor delivery")) === "self_pickup") {
        return NextResponse.json({ error: "Self pickup is not available for Food Brand vendors." }, { status: 400 });
      }
      const fulfilmentMode = resolveFulfilmentMode(vendorRow.data, String(body.mode || "Vendor delivery"));
      if (!fulfilmentMode) return NextResponse.json({ error: "This vendor does not currently support delivery or pickup." }, { status: 409 });
      const requestedRecurrence = recurrence(String(body.recurrence || "once"));
      const customerNotes = String(body.deliveryInstructions || "").trim();
      // A delivery needs an address; a pick-up does not. It is saved on the first order and copied to every later delivery of the schedule.
      const scheduleAddress = String(body.deliveryAddress || "").trim().slice(0, 500);
      if (fulfilmentMode !== "self_pickup" && scheduleAddress.length < 8) return NextResponse.json({ error: "Choose the delivery address for this schedule." }, { status: 400 });
      if (fulfilmentMode === "third_party_delivery" && requestedRecurrence !== "once") {
        return NextResponse.json({ error: "Third-party delivery is available for one-time plans only." }, { status: 400 });
      }
      if (fulfilmentMode === "third_party_delivery" && (!customerNotes || customerNotes.length > 1000)) {
        return NextResponse.json({ error: "Enter delivery instructions (up to 1,000 characters) for third-party delivery." }, { status: 400 });
      }
      const quantity = Math.max(0.001, Number(body.quantity || 1));
      // A plan is for whole packs: 1 or more, never a fraction or a negative.
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 99 || !Number.isInteger(quantity)) return NextResponse.json({ error: "Choose a quantity from 1 to 99." }, { status: 400 });
      let overrideUnitPrice: number | undefined = undefined;
      let activeDrop: { id: string; remaining_quantity: number; drop_price: number } | null = null;
      if (foodDropId) {
        const dropLimitCheck = await validateFoodDropPurchaseBeforePayment(admin, {
          customerId: profile.id,
          items: [{ dropId: foodDropId, quantity }],
          requireActiveWindow: true,
        });
        if (!dropLimitCheck.ok) {
          return NextResponse.json({ error: dropLimitCheck.message }, { status: dropLimitCheck.status });
        }
        const { data: dropRow } = await admin
          .from("food_drops")
          .select("id,product_id,drop_price,remaining_quantity,starts_at,ends_at,status")
          .eq("id", foodDropId)
          .maybeSingle();
        if (!dropRow || String(dropRow.product_id) !== productId) {
          return NextResponse.json({ error: "This discounted offer is no longer available." }, { status: 409 });
        }
        overrideUnitPrice = Number(dropRow.drop_price);
        activeDrop = { id: String(dropRow.id), remaining_quantity: Number(dropRow.remaining_quantity), drop_price: Number(dropRow.drop_price) };
      }
      const todayIst = todayInIndia();
      const startDate = String(body.startDate || "");
      const endDate = body.endDate ? String(body.endDate) : "";
      if (!isValidIsoDate(startDate) || startDate < todayIst) return NextResponse.json({ error: "Choose today or a future delivery date." }, { status: 400 });
      if (!withinOrderWindow(startDate)) return NextResponse.json({ error: `The first delivery can be at most ${ORDER_WINDOW_DAYS} days from today.` }, { status: 400 });
      if (endDate && (!isValidIsoDate(endDate) || endDate < startDate)) return NextResponse.json({ error: "Choose an end date on or after the first delivery date." }, { status: 400 });
      if (startDate === todayIst) {
        if (vendorRow.data?.store_open_today !== true || vendorRow.data?.operational_status !== "active" || vendorRow.data?.verification_status !== "verified") {
          return NextResponse.json({ error: SHOP_CLOSED_SAME_DAY_ERROR }, { status: 409 });
        }
        if (!foodDropId) {
          if (Number(product.stock_quantity || 0) < quantity) {
            return NextResponse.json({ error: `Insufficient stock for same-day order of ${String(product.name || "this product")}.` }, { status: 409 });
          }
          if (!isProductAvailableTodayFlag(product)) {
            return NextResponse.json({ error: PRODUCT_NOT_AVAILABLE_TODAY_ERROR }, { status: 409 });
          }
        }
        const slotCheck = isSlotEligibleForDate(String(body.slot || ""), startDate, new Date(), true);
        if (!slotCheck.eligible) {
          return NextResponse.json({ error: slotCheck.message || SAME_DAY_LEAD_ERROR }, { status: 400 });
        }
      }
      // The subscription is priced on the server, delivery by delivery, exactly like a cart order: product price (a home-food plan has
      // its own price per weekday), plus GST, plus the delivery fee. The browser's prices are never used.
      const weekdayNumbers: number[] = Array.isArray(body.weekdays) ? body.weekdays.map((d) => weekdayMap[String(d)]).filter((n) => Number.isInteger(n)) : [];
      if (requestedRecurrence === "custom") {
        if (!weekdayNumbers.length) return NextResponse.json({ error: "Choose at least one weekday." }, { status: 400 });
        const probe = scheduleDates({ start_date: startDate, end_date: endDate || null, recurrence: "custom", weekdays: weekdayNumbers });
        if (!weekdayNumbers.includes(new Date(`${probe[0]}T12:00:00Z`).getUTCDay())) return NextResponse.json({ error: "This schedule has no delivery dates. Adjust the dates or repeat pattern." }, { status: 400 });
      }
      const priced = await priceSchedule(admin, { customerId: profile.id, vendorId: product.vendor_id, menuItem: { id: product.id, name: product.name, vendor_base_price: Number(product.vendor_base_price) }, quantity, fulfilmentMode, dates: scheduleDates({ start_date: startDate, end_date: endDate || null, recurrence: requestedRecurrence, weekdays: weekdayNumbers }), overrideUnitPrice });
      if (priced.isPlan && (!priced.deliveries.length || priced.deliveries[0].date !== startDate)) return NextResponse.json({ error: "The kitchen is not cooking on that day. Choose a day shown on its weekly menu." }, { status: 409 });
      if (!priced.deliveries.length) return NextResponse.json({ error: "This schedule has no delivery dates." }, { status: 400 });
      if (fulfilmentMode === "vendor_delivery") {
        const vCategory = await admin.from("vendors").select("category").eq("id", product.vendor_id).maybeSingle();
        if (isCityWideBrandsVendor(vCategory.data?.category)) {
          const hasExplicitCoords = body.customerLatitude != null && body.customerLongitude != null;
          const addrCheck = validateChennaiDeliveryAddress({
            latitude: hasExplicitCoords ? Number(body.customerLatitude) : undefined,
            longitude: hasExplicitCoords ? Number(body.customerLongitude) : undefined,
            deliveryAddress: scheduleAddress,
          });
          if (!addrCheck.ok) {
            return NextResponse.json({ error: addrCheck.error }, { status: 400 });
          }
        }
      }
      if (!priced.withinRadius && fulfilmentMode === "vendor_delivery") return NextResponse.json({ error: priced.warning || "Your delivery address is beyond this vendor's delivery radius." }, { status: 400 });
      const firstDelivery = priced.deliveries[0];
      const scheduleBasePayload = {
        customer_id: profile.id, vendor_id: product.vendor_id, menu_item_id: product.id,
        ...(activeDrop ? { food_drop_id: activeDrop.id } : {}),
        start_date: startDate, end_date: endDate || null,
        recurrence: requestedRecurrence,
        weekdays: weekdayNumbers,
        scheduled_slot: String(body.slot || "Vendor to confirm"), quantity, unit: String(body.unit || product.unit),
        fulfilment_mode: fulfilmentMode, status: "awaiting_payment",
        whatsapp_reminder_enabled: fulfilmentMode === "third_party_delivery" ? false : body.whatsappReminder !== false,
      };
      let scheduleInsert = await admin.from("product_schedules").insert(scheduleBasePayload).select("id").single();
      if (scheduleInsert.error && /food_drop_id/i.test(scheduleInsert.error.message || "")) {
        const { food_drop_id: _fd, ...withoutDrop } = scheduleBasePayload as Record<string, unknown>;
        void _fd;
        scheduleInsert = await admin.from("product_schedules").insert(withoutDrop).select("id").single();
      }
      if (scheduleInsert.error && (scheduleInsert.error.code === "23514" || /violates check constraint/i.test(scheduleInsert.error.message || ""))) {
        const fallbackActive = { ...scheduleBasePayload, status: "active" };
        scheduleInsert = await admin.from("product_schedules").insert(fallbackActive).select("id").single();
        if (scheduleInsert.error && /food_drop_id/i.test(scheduleInsert.error.message || "")) {
          const { food_drop_id: _fd, ...withoutDropActive } = fallbackActive as Record<string, unknown>;
          void _fd;
          scheduleInsert = await admin.from("product_schedules").insert(withoutDropActive).select("id").single();
        }
      }
      if (scheduleInsert.error) throw scheduleInsert.error;
      const orderInsert = await insertOrderWithBilling(admin, {
        order_number: orderNumber(), schedule_id: scheduleInsert.data.id,
        ...(activeDrop ? { food_drop_id: activeDrop.id } : {}),
        customer_id: profile.id, vendor_id: product.vendor_id,
        fulfilment_mode: fulfilmentMode, delivery_address: fulfilmentMode === "self_pickup" ? "Store pickup" : scheduleAddress, scheduled_date: firstDelivery.date || startDate, // the first date that fits the pattern (a Mon/Wed/Fri plan that starts on a Saturday begins on Monday)
        scheduled_slot: String(body.slot || "Vendor to confirm"), status: "awaiting_payment",
      }, firstDelivery);
      if (orderInsert.error) throw orderInsert.error;
      if (fulfilmentMode === "third_party_delivery") {
        const requestInsert = await admin.from("third_party_delivery_requests").insert({
          order_id: orderInsert.data.id, customer_id: profile.id, vendor_id: String(product.vendor_id), customer_notes: customerNotes,
        });
        if (requestInsert.error) throw requestInsert.error;
      }
      let itemInsert = await admin.from("order_items").insert({
        order_id: orderInsert.data.id,
        ...(activeDrop ? { food_drop_id: activeDrop.id } : {}),
        product_name: firstDelivery.label || product.name, quantity, unit: String(body.unit || product.unit),
        vendor_base_price: firstDelivery.baseUnit, markup_percent: firstDelivery.baseUnit > 0 ? Math.max(0, ((firstDelivery.customerUnit / firstDelivery.baseUnit) - 1) * 100) : 0,
        customer_price: firstDelivery.customerUnit,
      });
      if (itemInsert.error && /food_drop_id/i.test(itemInsert.error.message || "")) {
        itemInsert = await admin.from("order_items").insert({
          order_id: orderInsert.data.id, product_name: firstDelivery.label || product.name, quantity, unit: String(body.unit || product.unit),
          vendor_base_price: firstDelivery.baseUnit, markup_percent: firstDelivery.baseUnit > 0 ? Math.max(0, ((firstDelivery.customerUnit / firstDelivery.baseUnit) - 1) * 100) : 0,
          customer_price: firstDelivery.customerUnit,
        });
      }
      if (itemInsert.error) throw itemInsert.error;
      await admin.from("payments").insert({ order_id: orderInsert.data.id, customer_id: profile.id, amount: priced.total, status: "pending", provider: "checkout" });
      // Do NOT decrease food_drops.remaining_quantity here: stock is deducted atomically only upon confirmed backend payment.
      await admin.from("notifications").insert({ recipient_id: profile.id, kind: "payment", title: "Complete payment", body: `${product.name} is reserved for ${firstDelivery.date || startDate}. Complete payment to send the order to the vendor.`, entity_type: "order", entity_id: orderInsert.data.id });
      await admin.from("communication_outbox").insert({ recipient_id: profile.id, channel: "in_app", template_key: "payment_reminder", payload: { orderId: orderInsert.data.id, orderNumber: orderInsert.data.order_number }, scheduled_for: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
      return NextResponse.json({ ok: true, scheduleId: scheduleInsert.data.id, orderId: orderInsert.data.id, orderNumber: orderInsert.data.order_number });
    }

    if (action === "claim_food_drop") {
      // A Food Drop is claimed on its own, not through the basket: the units are taken at once (so the count on every screen goes
      // down), a pick-up order is created for today, and the customer gets a 6-digit pick-up code to show at the store.
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const dropId = String(body.dropId || "");
      const quantity = Number(body.quantity ?? 1);
      if (!dropId) return NextResponse.json({ error: "Choose a Food Drop to claim." }, { status: 400 });
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 20) return NextResponse.json({ error: "Choose between 1 and 20 units." }, { status: 400 });
      const dropResult = await admin.from("food_drops").select("id,product_id,vendor_id,title,drop_price,original_price,remaining_quantity,starts_at,ends_at,status").eq("id", dropId).maybeSingle();
      if (dropResult.error) throw dropResult.error;
      const drop = dropResult.data as Record<string, unknown> | null;
      if (!drop || !isFoodDropAvailable(drop, quantity, Date.now(), false)) return NextResponse.json({ error: "This Food Drop is no longer available." }, { status: 409 });
      const dropLimitCheck = await validateFoodDropPurchaseBeforePayment(admin, {
        customerId: profile.id,
        items: [{ dropId, quantity }],
        requireActiveWindow: true,
      });
      if (!dropLimitCheck.ok) {
        return NextResponse.json({ error: dropLimitCheck.message }, { status: dropLimitCheck.status });
      }
      const dropSubGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, String(drop.vendor_id));
      if (!dropSubGuard.allowed) {
        return NextResponse.json({ error: dropSubGuard.error || "This store is not taking claims right now." }, { status: dropSubGuard.status || 409 });
      }
      const [productResult, vendorResult] = await Promise.all([
        admin.from("vendor_menu_items").select("id,vendor_id,name,unit,vendor_base_price,active").eq("id", String(drop.product_id)).maybeSingle(),
        admin.from("vendors").select("id,owner_id,name,verification_status,operational_status").eq("id", String(drop.vendor_id)).maybeSingle(),
      ]);
      const product = productResult.data as Record<string, unknown> | null;
      const vendor = vendorResult.data as Record<string, unknown> | null;
      if (!product || product.active === false || String(product.vendor_id) !== String(drop.vendor_id)) return NextResponse.json({ error: "The product in this Food Drop is no longer available." }, { status: 409 });
      if (!vendor || vendor.verification_status !== "verified" || vendor.operational_status !== "active") return NextResponse.json({ error: "This store is not taking claims right now." }, { status: 409 });
      // The database takes the units in one conditional update, so two customers can never take the last one.
      const claim = await ctx.caller.rpc("claim_food_drop", { p_drop_id: dropId, p_quantity: quantity });
      if (claim.error) return NextResponse.json({ error: claim.error.message || "This Food Drop could not be claimed." }, { status: 409 });
      const claimRow = (Array.isArray(claim.data) ? claim.data[0] : claim.data) as { id?: string } | null;
      let createdOrderId = "";
      try {
        const terms = await loadVendorBillingTerms(admin, String(drop.vendor_id));
        const customerCoords = await loadCustomerCoords(admin, profile.id, { latitude: body.customerLatitude, longitude: body.customerLongitude });
        const price = Math.max(0, Number(drop.drop_price));
        const base = Math.max(0, Number(product.vendor_base_price || 0));
        const itemName = `Food Drop: ${String(drop.title)} — ${String(product.name || "Product")}`;
        const billing = calculateBillingSummary({
          items: [{ name: itemName, price, quantity }], mode: "self_pickup", customerCoords,
          vendorCoords: { latitude: terms.latitude, longitude: terms.longitude }, serviceRadiusKm: terms.radiusKm, vendorCustomFee: terms.deliveryFeeOverride,
          gstMode: terms.gstMode, vendorCategory: terms.category, vendorPlan: terms.plan, commissionPercentOverride: terms.commissionPercent,
        });
        const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
        const today = new Date().toISOString().slice(0, 10);
        const baseOrder = {
          order_number: orderNumber(), customer_id: profile.id, vendor_id: String(drop.vendor_id), vendor_base_total: base * quantity,
          markup_total: Math.max(0, billing.subtotal - base * quantity), tax_amount: billing.gstAmount, delivery_fee: 0, customer_total: billing.totalAmount,
          delivery_address: "Pick up at the store", fulfilment_mode: "self_pickup", scheduled_date: today, scheduled_slot: "Food Drop pick-up (6 PM to 10 PM)", status: "confirmed",
        };
        const breakdown = {
          subtotal: billing.subtotal, gst_amount: billing.gstAmount, gst_rate: billing.gstRate, delivery_distance: 0,
          commission_percent: billing.commissionPercent, commission_amount: billing.commissionAmount, vendor_payout: billing.vendorPayout,
          invoice_type: billing.invoiceType, gst_mode: billing.gstMode, discount_amount: billing.discountAmount, total_amount: billing.totalAmount, currency: billing.currency,
        };
        let inserted = await admin.from("orders").insert({ ...baseOrder, ...breakdown }).select("id,order_number").single();
        if (inserted.error && (inserted.error.code === "42703" || inserted.error.code === "PGRST204" || /column .* (does not exist|of relation)|schema cache/i.test(inserted.error.message || ""))) {
          inserted = await admin.from("orders").insert(baseOrder).select("id,order_number").single();
        }
        if (inserted.error) throw inserted.error;
        createdOrderId = String(inserted.data.id);
        const itemInsert = await admin.from("order_items").insert({ order_id: createdOrderId, product_name: itemName, quantity, unit: String(product.unit || "pack"), vendor_base_price: base, markup_percent: base > 0 ? Math.max(0, ((price / base) - 1) * 100) : 0, customer_price: price });
        if (itemInsert.error) throw itemInsert.error;
        // The code is kept with the payment record. The customer's own copy shows it; the store's copy never does (see the snapshot).
        const payment = await admin.from("payments").insert({ order_id: createdOrderId, customer_id: profile.id, amount: billing.totalAmount, status: "pending", provider: "food_drop_pickup", provider_reference: `FOOD_DROP_CODE:${code}` });
        if (payment.error) throw payment.error;
        await admin.from("notifications").insert([
          { recipient_id: profile.id, kind: "order", title: "Food Drop claimed 🎉", body: `${inserted.data.order_number}: show pick-up code ${code} at ${String(vendor.name)} and pay there.`, entity_type: "order", entity_id: createdOrderId },
          ...(vendor.owner_id ? [{ recipient_id: String(vendor.owner_id), kind: "order", title: "Food Drop claimed", body: `${quantity} × ${String(drop.title)} was claimed (${inserted.data.order_number}). Ask the customer for their 6-digit code at pick-up.`, entity_type: "order", entity_id: createdOrderId }] : []),
        ]);
        const after = await admin.from("food_drops").select("remaining_quantity").eq("id", dropId).maybeSingle();
        return NextResponse.json({ success: true, orderId: createdOrderId, orderNumber: inserted.data.order_number, verificationCode: code, remainingQuantity: Number(after.data?.remaining_quantity ?? 0), snapshot: await commerceSnapshot(ctx) });
      } catch (error) {
        // Give the units back and remove anything half made, so a failed claim never costs the customer a unit or leaves a stray order.
        if (createdOrderId) {
          await admin.from("payments").delete().eq("order_id", createdOrderId);
          await admin.from("order_items").delete().eq("order_id", createdOrderId);
          await admin.from("notifications").delete().eq("entity_id", createdOrderId);
          await admin.from("orders").delete().eq("id", createdOrderId);
        }
        const row = await admin.from("food_drops").select("remaining_quantity,total_quantity").eq("id", dropId).maybeSingle();
        if (row.data) await admin.from("food_drops").update({ remaining_quantity: Math.min(Number(row.data.total_quantity), Number(row.data.remaining_quantity) + quantity) }).eq("id", dropId);
        if (claimRow?.id) await admin.from("food_drop_claims").delete().eq("id", claimRow.id);
        throw error;
      }
    }
    if (action === "verify_food_drop_pickup") {
      // The store types the 6-digit code the customer shows. A right code hands the order over and records the cash taken at pick-up.
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const code = String(body.code || "").trim();
      if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "Enter the 6-digit pick-up code." }, { status: 400 });
      const orderResult = await admin.from("orders").select("id,vendor_id,customer_id,order_number,status,payments(id,provider,provider_reference,status)").eq("id", orderId).maybeSingle();
      const order = orderResult.data as { id: string; vendor_id: string; customer_id: string; order_number: string; status: string; payments?: Array<{ id: string; provider?: string; provider_reference?: string; status?: string }> } | null;
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (order.vendor_id !== profile.vendor_id) return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
      const pay = (order.payments || []).find((row) => row.provider === "food_drop_pickup");
      if (!pay?.provider_reference?.startsWith("FOOD_DROP_CODE:")) return NextResponse.json({ error: "This is not a Food Drop order." }, { status: 400 });
      if (["completed", "order_completed", "delivered", "cancelled"].includes(order.status)) return NextResponse.json({ error: "This order has already been closed." }, { status: 409 });
      const tries = pickupAttempts.get(orderId) || { count: 0, since: Date.now() };
      if (Date.now() - tries.since > 30 * 60_000) { tries.count = 0; tries.since = Date.now(); }
      if (tries.count >= 5) return NextResponse.json({ error: "Too many wrong codes. Try again in 30 minutes or contact Operations." }, { status: 429 });
      if (pay.provider_reference.replace("FOOD_DROP_CODE:", "") !== code) {
        tries.count += 1; pickupAttempts.set(orderId, tries);
        return NextResponse.json({ error: `That code is not correct. ${Math.max(0, 5 - tries.count)} tries left.` }, { status: 400 });
      }
      pickupAttempts.delete(orderId);
      const done = await admin.from("orders").update({ status: "completed", updated_at: new Date().toISOString() }).eq("id", orderId);
      if (done.error) throw done.error;
      await admin.from("payments").update({ status: "paid" }).eq("id", pay.id);
      await admin.from("notifications").insert({ recipient_id: order.customer_id, kind: "order", title: "Food Drop collected", body: `${order.order_number} was handed over. Enjoy your meal!`, entity_type: "order", entity_id: orderId });
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }
    if (action === "update_order_quantity") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const orderId = String(body.orderId || "").trim();
      const nextQty = Number(body.quantity);
      if (!orderId) return NextResponse.json({ error: "Order ID is required." }, { status: 400 });
      if (!Number.isInteger(nextQty) || nextQty < 1 || nextQty > 99) {
        return NextResponse.json({ error: "Choose a quantity from 1 to 99." }, { status: 400 });
      }

      const { data: order, error: orderErr } = await admin
        .from("orders")
        .select("id,order_number,schedule_id,food_drop_id,customer_id,vendor_id,delivery_fee,fulfilment_mode,scheduled_date,status,order_items(id,product_name,quantity,unit,vendor_base_price,markup_percent,customer_price,food_drop_id)")
        .eq("id", orderId)
        .eq("customer_id", profile.id)
        .maybeSingle();
      if (orderErr || !order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (order.status === "cancelled") return NextResponse.json({ error: "This order has been cancelled." }, { status: 409 });
      if (order.scheduled_date < todayInIndia()) {
        return NextResponse.json({ error: "Cannot change quantity after the scheduled date has passed." }, { status: 409 });
      }

      const { data: payment } = await admin
        .from("payments")
        .select("id,status")
        .eq("order_id", order.id)
        .eq("customer_id", profile.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!payment || payment.status === "paid") {
        return NextResponse.json({ error: "Only unpaid orders awaiting payment can be edited." }, { status: 409 });
      }

      const orderItems = (Array.isArray(order.order_items) ? order.order_items : []) as Array<{
        id: string;
        product_name: string;
        quantity: number;
        unit: string;
        vendor_base_price: number;
        markup_percent: number;
        customer_price: number;
        food_drop_id?: string | null;
      }>;
      if (orderItems.length !== 1) {
        return NextResponse.json({ error: "Edit quantities directly inside your basket for multi-item orders." }, { status: 400 });
      }

      const singleItem = orderItems[0];
      const dropId = singleItem.food_drop_id || (order as { food_drop_id?: string | null }).food_drop_id || null;
      if (dropId) {
        const dropCheck = await validateFoodDropPurchaseBeforePayment(admin, {
          customerId: profile.id,
          items: [{ dropId: String(dropId), quantity: nextQty }],
          excludeOrderId: String(order.id),
          requireActiveWindow: true,
        });
        if (!dropCheck.ok) {
          return NextResponse.json({ error: dropCheck.message }, { status: dropCheck.status });
        }
      }

      const nowIso = new Date().toISOString();

      if (order.schedule_id) {
        const { data: schedule } = await admin
          .from("product_schedules")
          .select("id,menu_item_id,start_date,end_date,recurrence,weekdays,quantity")
          .eq("id", order.schedule_id)
          .eq("customer_id", profile.id)
          .maybeSingle();
        if (!schedule) return NextResponse.json({ error: "Associated schedule not found." }, { status: 404 });

        if (!dropId) {
          const { data: prod } = await admin
            .from("vendor_menu_items")
            .select("stock_quantity,name")
            .eq("id", schedule.menu_item_id)
            .maybeSingle();
          if (prod && order.scheduled_date === todayInIndia() && Number(prod.stock_quantity || 0) < nextQty) {
            return NextResponse.json({ error: `Only ${Number(prod.stock_quantity || 0)} left in stock for ${String(prod.name || "this item")}.` }, { status: 409 });
          }
        }

        const prevQty = Number(schedule.quantity || singleItem.quantity || 1);
        const updSched = await admin.from("product_schedules").update({ quantity: nextQty, updated_at: nowIso }).eq("id", schedule.id);
        if (updSched.error) throw updSched.error;

        const dates = scheduleDates(schedule as { start_date: string; end_date?: string | null; recurrence: string; weekdays?: number[] | null });
        const priced = await priceExistingSchedule(admin, String(order.schedule_id), dates);
        const own = priced?.deliveries.find((d) => d.date === String(order.scheduled_date));
        if (!priced || !own) {
          await admin.from("product_schedules").update({ quantity: prevQty, updated_at: nowIso }).eq("id", schedule.id);
          return NextResponse.json({ error: "Could not recalculate price for the updated quantity." }, { status: 409 });
        }

        await updateOrderWithBilling(admin, String(order.id), own);
        await admin.from("order_items").update({ quantity: nextQty }).eq("id", singleItem.id);
        await admin.from("payments").update({ amount: priced.total, updated_at: nowIso }).eq("id", payment.id);
      } else {
        if (!dropId) {
          const { data: prod } = await admin
            .from("vendor_menu_items")
            .select("stock_quantity,name")
            .eq("vendor_id", order.vendor_id)
            .eq("name", singleItem.product_name)
            .maybeSingle();
          if (prod && order.scheduled_date === todayInIndia() && Number(prod.stock_quantity || 0) < nextQty) {
            return NextResponse.json({ error: `Only ${Number(prod.stock_quantity || 0)} left in stock for ${String(prod.name || "this item")}.` }, { status: 409 });
          }
        }

        const terms = await loadVendorBillingTerms(admin, String(order.vendor_id));
        const baseUnit = Number(singleItem.vendor_base_price || 0);
        const customerUnit = Number(singleItem.customer_price || 0);
        const calculatedBaseTotal = Math.round(baseUnit * nextQty * 100) / 100;
        const billing = calculateBillingSummary({
          items: [{ name: singleItem.product_name, price: customerUnit, quantity: nextQty }],
          mode: order.fulfilment_mode || "vendor_delivery",
          fixedDelivery: { fee: Number(order.delivery_fee || 0), distanceKm: null },
          serviceRadiusKm: terms.radiusKm,
          gstMode: terms.gstMode,
          vendorCategory: terms.category,
          vendorPlan: terms.plan,
          commissionPercentOverride: terms.commissionPercent,
        });

        await admin.from("order_items").update({ quantity: nextQty }).eq("id", singleItem.id);
        const baseUpdatePayload = {
          vendor_base_total: calculatedBaseTotal,
          markup_total: Math.round(Math.max(0, billing.subtotal - calculatedBaseTotal) * 100) / 100,
          tax_amount: billing.gstAmount,
          delivery_fee: billing.deliveryFee,
          customer_total: billing.totalAmount,
          updated_at: nowIso,
        };
        const updRes = await admin.from("orders").update({
          ...baseUpdatePayload,
          subtotal: billing.subtotal,
          gst_amount: billing.gstAmount,
          gst_rate: billing.gstRate,
          discount_amount: billing.discountAmount,
          total_amount: billing.totalAmount,
          currency: billing.currency,
          delivery_distance: billing.deliveryDistanceKm,
          commission_percent: billing.commissionPercent,
          commission_amount: billing.commissionAmount,
          vendor_payout: billing.vendorPayout,
          invoice_type: billing.invoiceType,
          gst_mode: billing.gstMode,
        }).eq("id", order.id);
        if (updRes.error && (updRes.error.code === "42703" || /column .* does not exist/i.test(updRes.error.message || ""))) {
          await admin.from("orders").update(baseUpdatePayload).eq("id", order.id);
        }
        await admin.from("payments").update({ amount: billing.totalAmount, updated_at: nowIso }).eq("id", payment.id);
      }

      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "mark_batch_paid") {
      if (process.env.NEXT_PUBLIC_DEMO_MODE === "false") {
        if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
          return NextResponse.json({ error: "Direct payment marking is disabled in live mode when Razorpay is configured. Complete checkout via Razorpay." }, { status: 403 });
        }
      }
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const rawIds = Array.isArray(body.orderIds) ? body.orderIds : [];
      const orderIds = [...new Set(rawIds.map((v: unknown) => String(v || "").trim()).filter(Boolean))];
      if (!orderIds.length) return NextResponse.json({ error: "Select at least one order to pay." }, { status: 400 });

      const batchRef = String(body.reference || `SIM-BATCH-${Date.now()}`);
      const method = String(body.method || "checkout").toLowerCase();
      const nowIso = new Date().toISOString();

      // Revalidate combined Food Drop purchase limits across the batch first
      const combinedDrops = new Map<string, number>();
      for (const oid of orderIds) {
        const orderDrops = await extractOrderFoodDropQuantities(admin, oid);
        for (const item of orderDrops?.items || []) {
          combinedDrops.set(item.dropId, (combinedDrops.get(item.dropId) || 0) + item.quantity);
        }
      }
      if (combinedDrops.size > 0) {
        const dropCheck = await validateFoodDropPurchaseBeforePayment(admin, {
          customerId: profile.id,
          items: [...combinedDrops.entries()].map(([dropId, quantity]) => ({ dropId, quantity })),
          requireActiveWindow: true,
        });
        if (!dropCheck.ok) {
          return NextResponse.json({ error: dropCheck.message }, { status: dropCheck.status });
        }
      }

      for (const oid of orderIds) {
        const { data: order } = await admin
          .from("orders")
          .select("id,order_number,schedule_id,customer_id,vendor_id,customer_total,scheduled_date,scheduled_slot,fulfilment_mode,delivery_address,vendor_base_total,markup_total,tax_amount,delivery_fee,status,order_items(product_name,quantity,unit,vendor_base_price,markup_percent,customer_price),product_schedules(start_date,end_date,recurrence,weekdays)")
          .eq("id", oid)
          .eq("customer_id", profile.id)
          .maybeSingle();
        if (!order || order.status === "cancelled") continue;
        const paySubGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, String(order.vendor_id));
        if (!paySubGuard.allowed) {
          return NextResponse.json({ error: paySubGuard.error || "This store is temporarily unavailable for new orders." }, { status: paySubGuard.status || 409 });
        }
        const rawSchedule = Array.isArray(order.product_schedules) ? order.product_schedules[0] : order.product_schedules;
        if (order.fulfilment_mode === "third_party_delivery" && rawSchedule && String(rawSchedule.recurrence) !== "once") {
          return NextResponse.json({ error: "Third-party delivery is available for one-time plans only." }, { status: 400 });
        }
        const foodDropFinalize = await finalizeFoodDropOrderPayment(admin, order.id);
        if (!foodDropFinalize.ok) {
          return NextResponse.json({ error: foodDropFinalize.message }, { status: 409 });
        }
        await admin.from("payments").update({ status: "paid", provider: method, provider_reference: batchRef, updated_at: nowIso }).eq("order_id", order.id).eq("customer_id", profile.id);
        await admin.from("orders").update({ status: "awarded", updated_at: nowIso }).eq("id", order.id);
        if (order.schedule_id) await admin.from("product_schedules").update({ status: "active", updated_at: nowIso }).eq("id", order.schedule_id).eq("status", "awaiting_payment");
        if (rawSchedule && order.schedule_id) {
          const dates = scheduleDates(rawSchedule as { start_date: string; end_date?: string | null; recurrence: string; weekdays?: number[] | null });
          const firstItem = Array.isArray(order.order_items) ? order.order_items[0] : order.order_items;
          const remainingDates = dates.filter((date) => date !== String(order.scheduled_date));
          for (const date of remainingDates) {
            const duplicate = await admin.from("orders").select("id").eq("schedule_id", order.schedule_id).eq("scheduled_date", date).maybeSingle();
            if (duplicate.data?.id) continue;
            const created = await admin.from("orders").insert({
              order_number: orderNumber(), schedule_id: order.schedule_id, customer_id: order.customer_id, vendor_id: order.vendor_id,
              vendor_base_total: Number(order.vendor_base_total || 0), markup_total: Number(order.markup_total || 0), tax_amount: Number(order.tax_amount || 0), delivery_fee: Number(order.delivery_fee || 0),
              customer_total: Number(order.customer_total || 0), fulfilment_mode: order.fulfilment_mode, scheduled_date: date, scheduled_slot: order.scheduled_slot, delivery_address: order.delivery_address ?? null, status: "confirmed",
            }).select("id").single();
            if (created.error) throw created.error;
            if (firstItem) {
              const item = firstItem as Record<string, unknown>;
              await admin.from("order_items").insert({ order_id: created.data.id, product_name: String(item.product_name || "Scheduled item"), quantity: Number(item.quantity || 1), unit: String(item.unit || "pack"), vendor_base_price: Number(item.vendor_base_price || 0), markup_percent: Number(item.markup_percent || 0), customer_price: Number(item.customer_price || 0) });
            }
            await admin.from("payments").insert({ order_id: created.data.id, customer_id: profile.id, amount: 0, status: "paid", provider: "schedule_prepaid", provider_reference: `COVERED-${order.id}` });
          }
        }
        const { data: vendor } = await admin.from("vendors").select("owner_id,name").eq("id", order.vendor_id).maybeSingle();
        if (vendor?.owner_id) await admin.from("notifications").insert({ recipient_id: vendor.owner_id, kind: "new_order", title: "New paid order", body: `${order.order_number} is paid and waiting for your acceptance for ${order.scheduled_date}.`, entity_type: "order", entity_id: order.id });
        await admin.from("notifications").insert({ recipient_id: profile.id, kind: "payment", title: "Payment confirmed", body: `${order.order_number} is paid and has been sent to the vendor for acceptance.`, entity_type: "order", entity_id: order.id });
        await admin.from("communication_outbox").update({ status: "cancelled" }).eq("recipient_id", profile.id).eq("template_key", "payment_reminder").contains("payload", { orderId: order.id }).eq("status", "queued");
      }

      return NextResponse.json({ ok: true, orderIds, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "mark_paid") {
      if (process.env.NEXT_PUBLIC_DEMO_MODE === "false") {
        if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
          return NextResponse.json({ error: "Direct payment marking is disabled in live mode when Razorpay is configured. Complete checkout via Razorpay." }, { status: 403 });
        }
      }
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const { data: order } = await admin.from("orders").select("id,order_number,schedule_id,customer_id,vendor_id,customer_total,scheduled_date,scheduled_slot,fulfilment_mode,delivery_address,vendor_base_total,markup_total,tax_amount,delivery_fee,order_items(product_name,quantity,unit,vendor_base_price,markup_percent,customer_price),product_schedules(start_date,end_date,recurrence,weekdays)").eq("id", orderId).eq("customer_id", profile.id).maybeSingle();
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      const paySubGuard = await assertVendorSubscriptionAllowsCustomerOrders(admin, String(order.vendor_id));
      if (!paySubGuard.allowed) {
        return NextResponse.json({ error: paySubGuard.error || "This store is temporarily unavailable for new orders." }, { status: paySubGuard.status || 409 });
      }
      if (order.fulfilment_mode === "vendor_delivery") {
        const vCategory = await admin.from("vendors").select("category").eq("id", order.vendor_id).maybeSingle();
        if (isCityWideBrandsVendor(vCategory.data?.category)) {
          const addrCheck = validateChennaiDeliveryAddress({ deliveryAddress: order.delivery_address });
          if (!addrCheck.ok) {
            return NextResponse.json({ error: addrCheck.error }, { status: 400 });
          }
        }
      }
      const rawSchedule = Array.isArray(order.product_schedules) ? order.product_schedules[0] : order.product_schedules;
      if (order.fulfilment_mode === "third_party_delivery" && rawSchedule && String(rawSchedule.recurrence) !== "once") {
        return NextResponse.json({ error: "Third-party delivery is available for one-time plans only." }, { status: 400 });
      }
      // Atomically validate purchase limit & deduct Food Drop stock ONLY at confirmed payment (idempotent).
      const foodDropFinalize = await finalizeFoodDropOrderPayment(admin, order.id);
      if (!foodDropFinalize.ok) {
        return NextResponse.json({ error: foodDropFinalize.message }, { status: 409 });
      }
      const updated = await admin.from("payments").update({ status: "paid", provider: String(body.method || "checkout").toLowerCase(), provider_reference: String(body.reference || `SIM-${Date.now()}`), updated_at: new Date().toISOString() }).eq("order_id", order.id).eq("customer_id", profile.id);
      if (updated.error) throw updated.error;

      const secret = orderCodeSecret();
      const isThirdParty = String(order.fulfilment_mode || "").toLowerCase().includes("third_party");
      let orderUpdatePayload: Record<string, unknown> = { status: "awarded", updated_at: new Date().toISOString() };
      if (!isThirdParty && secret) {
        try {
          const code = generateOrderVerificationCode();
          const codeHash = hashOrderVerificationCode(order.id, code, secret);
          const codeEncrypted = encryptOrderVerificationCode(order.id, code, secret);
          orderUpdatePayload = {
            ...orderUpdatePayload,
            verification_code_hash: codeHash,
            verification_code_encrypted: codeEncrypted,
            verification_attempts: 0,
          };
        } catch (codeErr) {
          console.error("Verification code generation error in mark_paid:", codeErr);
        }
      }

      let orderUpdate = await admin.from("orders").update(orderUpdatePayload).eq("id", order.id);
      if (orderUpdate.error && /verification_code/i.test(orderUpdate.error.message || "")) {
        orderUpdate = await admin.from("orders").update({ status: "awarded", updated_at: new Date().toISOString() }).eq("id", order.id);
      }
      if (orderUpdate.error) throw orderUpdate.error;
      if (order.schedule_id) await admin.from("product_schedules").update({ status: "active", updated_at: new Date().toISOString() }).eq("id", order.schedule_id).eq("status", "awaiting_payment");
      const dates = rawSchedule ? scheduleDates(rawSchedule as { start_date: string; end_date?: string | null; recurrence: string; weekdays?: number[] | null }) : [String(order.scheduled_date)];
      const firstItem = Array.isArray(order.order_items) ? order.order_items[0] : order.order_items;
      const remainingDates = dates.filter((date) => date !== String(order.scheduled_date));
      for (const date of remainingDates) {
        const duplicate = await admin.from("orders").select("id").eq("schedule_id", order.schedule_id).eq("scheduled_date", date).maybeSingle();
        if (duplicate.data?.id) continue;
        const created = await admin.from("orders").insert({
          order_number: orderNumber(), schedule_id: order.schedule_id, customer_id: order.customer_id, vendor_id: order.vendor_id,
          vendor_base_total: Number(order.vendor_base_total || 0), markup_total: Number(order.markup_total || 0), tax_amount: Number(order.tax_amount || 0), delivery_fee: Number(order.delivery_fee || 0),
          customer_total: Number(order.customer_total || 0), fulfilment_mode: order.fulfilment_mode, scheduled_date: date, scheduled_slot: order.scheduled_slot, delivery_address: order.delivery_address ?? null, status: "confirmed",
        }).select("id").single();
        if (created.error) throw created.error;
        if (!isThirdParty && secret && created.data?.id) {
          try {
            const sCode = generateOrderVerificationCode();
            const sHash = hashOrderVerificationCode(created.data.id, sCode, secret);
            const sEnc = encryptOrderVerificationCode(created.data.id, sCode, secret);
            await admin.from("orders").update({
              verification_code_hash: sHash,
              verification_code_encrypted: sEnc,
              verification_attempts: 0,
            }).eq("id", created.data.id);
          } catch {}
        }
        if (firstItem) {
          const item = firstItem as Record<string, unknown>;
          await admin.from("order_items").insert({ order_id: created.data.id, product_name: String(item.product_name || "Scheduled item"), quantity: Number(item.quantity || 1), unit: String(item.unit || "pack"), vendor_base_price: Number(item.vendor_base_price || 0), markup_percent: Number(item.markup_percent || 0), customer_price: Number(item.customer_price || 0) });
        }
        await admin.from("payments").insert({ order_id: created.data.id, customer_id: profile.id, amount: 0, status: "paid", provider: "schedule_prepaid", provider_reference: `COVERED-${order.id}` });
      }
      const { data: vendor } = await admin.from("vendors").select("owner_id,name").eq("id", order.vendor_id).maybeSingle();
      if (vendor?.owner_id) await admin.from("notifications").insert({ recipient_id: vendor.owner_id, kind: "new_order", title: "New paid order", body: `${order.order_number} is paid and waiting for your acceptance for ${order.scheduled_date}.`, entity_type: "order", entity_id: order.id });
      await admin.from("notifications").insert({ recipient_id: profile.id, kind: "payment", title: "Payment confirmed", body: `${order.order_number} is paid and has been sent to the vendor for acceptance.`, entity_type: "order", entity_id: order.id });
      await admin.from("communication_outbox").update({ status: "cancelled" }).eq("recipient_id", profile.id).eq("template_key", "payment_reminder").contains("payload", { orderId: order.id }).eq("status", "queued");
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "accept_third_party_delivery") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const accepted = await ctx.caller.rpc("accept_third_party_delivery", { p_order_id: String(body.orderId || "") });
      if (accepted.error) throw accepted.error;
      const result = accepted.data as { ok?: boolean; error?: string; status?: string } | null;
      if (!result?.ok) {
        const messages: Record<string, { message: string; status: number }> = {
          unauthorized: { message: "Vendor access required.", status: 403 },
          not_found: { message: "Third-party delivery request not found for this store.", status: 404 },
          payment_required: { message: "The customer must complete payment before this request can be accepted.", status: 409 },
          not_pending: { message: "This delivery request can no longer be accepted.", status: 409 },
        };
        const failure = messages[String(result?.error || "")] || { message: "The delivery request could not be accepted.", status: 409 };
        return NextResponse.json({ error: failure.message }, { status: failure.status });
      }
      return NextResponse.json({ ok: true, status: "accepted" });
    }

    if (action === "issue_third_party_delivery_code") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!secret) return NextResponse.json({ error: "Secure code service is unavailable." }, { status: 503 });
      const code = generateDeliveryVerificationCode();
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const issued = await ctx.caller.rpc("issue_third_party_delivery_code", {
        p_order_id: orderId,
        p_code_hash: hashDeliveryVerificationCode(orderId, code, secret),
        p_code_expires_at: expiresAt,
      });
      if (issued.error) throw issued.error;
      const result = issued.data as { ok?: boolean; error?: string } | null;
      if (!result?.ok) {
        const messages: Record<string, { message: string; status: number }> = {
          unauthorized: { message: "Customer access required.", status: 403 },
          not_found: { message: "Third-party delivery request not found.", status: 404 },
          not_accepted: { message: "Wait for the vendor to accept this delivery request before requesting a code.", status: 409 },
          attempt_limit: { message: "This delivery request has reached its verification-attempt limit.", status: 429 },
          issue_limit: { message: "This delivery request has reached its code-issue limit.", status: 429 },
          invalid_code_request: { message: "A secure code could not be issued. Please try again.", status: 400 },
        };
        const failure = messages[String(result?.error || "")] || { message: "A delivery code could not be issued.", status: 409 };
        return NextResponse.json({ error: failure.message }, { status: failure.status });
      }
      return NextResponse.json({ ok: true, code, expiresAt });
    }

    if (action === "verify_third_party_delivery_code") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const code = String(body.code || "").trim();
      if (!/^\d{6}$/.test(code)) return NextResponse.json({ error: "Enter the six-digit customer handover code." }, { status: 400 });
      const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!secret) return NextResponse.json({ error: "Secure code service is unavailable." }, { status: 503 });
      const verified = await ctx.caller.rpc("verify_third_party_delivery_code", {
        p_order_id: orderId,
        p_code_hash: hashDeliveryVerificationCode(orderId, code, secret),
      });
      if (verified.error) throw verified.error;
      const result = verified.data as { ok?: boolean; error?: string; remaining_attempts?: number } | null;
      if (!result?.ok) {
        const messages: Record<string, { message: string; status: number }> = {
          unauthorized: { message: "Vendor access required.", status: 403 },
          not_found: { message: "Third-party delivery request not found for this store.", status: 404 },
          already_delivered: { message: "This order has already been delivered.", status: 409 },
          attempt_limit: { message: "Verification is locked after five incorrect attempts.", status: 429 },
          code_not_issued: { message: "The customer has not issued a delivery code yet.", status: 409 },
          expired: { message: "This delivery code has expired. Ask the customer to issue a new code.", status: 410 },
          invalid_code: { message: `The code is incorrect. ${result?.remaining_attempts ?? 0} attempt(s) remain.`, status: 400 },
        };
        const failure = messages[String(result?.error || "")] || { message: "The delivery code could not be verified.", status: 409 };
        return NextResponse.json({ error: failure.message }, { status: failure.status });
      }
      return NextResponse.json({ ok: true, status: "order_completed" });
    }

    if (action === "notify_nutrition_review") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const productId = String(body.productId || "");
      const productName = String(body.productName || "Product").trim() || "Product";
      const reason = String(body.reason || "Nutrition is not yet verified.").slice(0, 500);
      const { data: product } = await admin.from("vendor_menu_items").select("id,vendor_id,name").eq("id", productId).eq("vendor_id", profile.vendor_id).maybeSingle();
      if (!product) return NextResponse.json({ error: "Product not found for this store." }, { status: 404 });
      // The status column is added by the v6.1 migration. Ignore the update error so a
      // missing migration never blocks the vendor from selling the product.
      await admin.from("vendor_menu_items").update({ nutrition_status: "pending_review", nutrition_note: reason, updated_at: new Date().toISOString() }).eq("id", productId).eq("vendor_id", profile.vendor_id);
      const { data: operators } = await admin.from("profiles").select("id").eq("role", "operations");
      const rows = (operators || []).map((operator) => ({
        recipient_id: operator.id, kind: "nutrition_review", title: "Nutrition review needed",
        body: `${productName} needs a nutrition review. ${reason}`, entity_type: "product", entity_id: productId,
      }));
      if (rows.length) {
        const notified = await admin.from("notifications").insert(rows);
        if (notified.error) throw notified.error;
      }
      return NextResponse.json({ ok: true, notified: rows.length });
    }


    if (action === "staff_cancel_order") {
      // Operations / Super Admin cancel an order with a reason. A paid order also gets a refund record for Finance to pay out; no money moves here.
      if (profile.role !== "operations" && profile.role !== "admin") return NextResponse.json({ error: "Not authorised." }, { status: 403 });
      const staff = { role: profile.role, team: profile.staff_team, active: profile.staff_active };
      if (!canUpdateOrders(staff) && !canProcessCancellations(staff)) return NextResponse.json({ error: "Your team can view orders but not cancel them." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const reason = String(body.reason || "").trim().slice(0, 500);
      if (reason.length < 5) return NextResponse.json({ error: "Give the reason for cancelling this order (at least a few words). It is kept in the audit log." }, { status: 400 });
      const { data: order } = await admin.from("orders").select("id,order_number,customer_id,vendor_id,status,customer_total,payments(id,status,amount,provider)").eq("id", orderId).maybeSingle();
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (["cancelled", "completed", "order_completed", "delivered"].includes(String(order.status))) return NextResponse.json({ error: `This order is already ${String(order.status).replace(/_/g, " ")} and cannot be cancelled.` }, { status: 409 });
      const pays = (Array.isArray(order.payments) ? order.payments : []) as Array<{ id: string; status?: string; amount?: number; provider?: string }>;
      const paidPayment = pays.find((p) => ["paid", "captured", "success"].includes(String(p.status || "").toLowerCase()));
      const now = new Date().toISOString();
      const updated = await admin.from("orders").update({ status: "cancelled", updated_at: now }).eq("id", orderId);
      if (updated.error) throw updated.error;
      await admin.from("payments").update({ status: "cancelled", updated_at: now }).eq("order_id", orderId).eq("status", "pending");
      let refundDue = 0;
      if (paidPayment) refundDue = Number(paidPayment.amount || order.customer_total || 0);
      // Every staff cancellation is recorded in the shared Cancellations queue (paid or not), so Operations and the Super Admin both see it.
      const req = await admin.from("cancellation_requests").insert({ order_id: orderId, customer_id: order.customer_id, reason, ai_decision: "cancelled_by_staff", status: "approved", operations_decision_by: profile.id, operations_note: reason, decided_at: now, recommended_refund: refundDue }).select("id,order_id,customer_id,reason,ai_decision,ai_confidence,recommended_refund,status,operations_note,decided_at,created_at").single();
      if (req.error) throw req.error;
      if (paidPayment) {
        const reversal = await admin.from("payment_reversals").insert({ cancellation_id: req.data.id, payment_id: paidPayment.id, amount: refundDue, status: "pending", approved_by: profile.id });
        if (reversal.error) throw reversal.error;
      }
      const label = String(order.order_number || orderId.slice(0, 8));
      const { data: vendorRow } = await admin.from("vendors").select("owner_id").eq("id", order.vendor_id).maybeSingle();
      await admin.from("notifications").insert([
        { recipient_id: order.customer_id, kind: "order", title: "Your order was cancelled", body: `Order ${label} was cancelled by Sheplates support. ${refundDue ? `Your payment of ₹${refundDue.toFixed(2)} will be refunded to the original payment method.` : "Nothing was charged."}`, entity_type: "order", entity_id: orderId },
        ...(vendorRow?.owner_id ? [{ recipient_id: String(vendorRow.owner_id), kind: "order", title: "An order was cancelled", body: `Order ${label} was cancelled by Sheplates support. Reason: ${reason}`, entity_type: "order", entity_id: orderId }] : []),
      ]).then(() => undefined, () => undefined);
      await admin.from("audit_logs").insert({ actor_id: profile.id, actor_role: profile.role, action: "order_cancelled_by_staff", entity_type: "order", entity_id: orderId, before_data: { status: order.status, order_number: order.order_number }, after_data: { status: "cancelled", reason, refund_due: refundDue || null } }).then(() => undefined, () => undefined);
      return NextResponse.json({ ok: true, refundDue, cancellation: req.data, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "request_cancellation") {
      // A customer asks Operations to cancel a paid order. The request is saved, so Operations and the Super Admin both see it.
      if (profile.role !== "customer") return NextResponse.json({ error: "Only the customer can request a cancellation." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const reason = String(body.reason || "").trim().slice(0, 500);
      if (reason.length < 3) return NextResponse.json({ error: "Tell us why you want to cancel." }, { status: 400 });
      const { data: order } = await admin.from("orders").select("id,order_number,customer_id,status,customer_total").eq("id", orderId).maybeSingle();
      if (!order || order.customer_id !== profile.id) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (["cancelled", "completed", "order_completed", "delivered", "cancellation_requested"].includes(String(order.status))) return NextResponse.json({ error: "This order can no longer be cancelled, or a request is already with Operations." }, { status: 409 });
      const fee = Math.max(0, Number(body.estimatedCharge || 0));
      const req = await admin.from("cancellation_requests").insert({ order_id: orderId, customer_id: profile.id, reason, ai_decision: `Review with estimated charge ₹${fee.toFixed(2)}`, ai_confidence: 91, status: "awaiting_operations", recommended_refund: Math.max(0, Number(order.customer_total || 0) - fee) }).select("id").single();
      if (req.error) throw req.error;
      await admin.from("orders").update({ status: "cancellation_requested", updated_at: new Date().toISOString() }).eq("id", orderId);
      return NextResponse.json({ ok: true, id: req.data.id, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "decide_cancellation") {
      if (profile.role !== "operations" && profile.role !== "admin") return NextResponse.json({ error: "Not authorised." }, { status: 403 });
      if (!canProcessCancellations({ role: profile.role, team: profile.staff_team, active: profile.staff_active })) return NextResponse.json({ error: "Your team can view cancellations but not decide them." }, { status: 403 });
      const id = String(body.cancellationId || "");
      const decision = String(body.decision || "");
      if (!["approved", "rejected"].includes(decision)) return NextResponse.json({ error: "Choose approve or reject." }, { status: 400 });
      const { data: request } = await admin.from("cancellation_requests").select("id,order_id,customer_id,status,recommended_refund").eq("id", id).maybeSingle();
      if (!request) return NextResponse.json({ error: "Cancellation not found." }, { status: 404 });
      if (request.status !== "awaiting_operations") return NextResponse.json({ error: "This cancellation has already been decided." }, { status: 409 });
      const { data: order } = await admin.from("orders").select("id,order_number,status,customer_total,payments(id,status,amount)").eq("id", request.order_id).maybeSingle();
      const now = new Date().toISOString();
      let refund = Math.max(0, Number(body.refundAmount ?? request.recommended_refund ?? order?.customer_total ?? 0));
      if (order) refund = Math.min(refund, Number(order.customer_total || refund));
      const pays = (Array.isArray(order?.payments) ? order!.payments : []) as Array<{ id: string; status?: string; amount?: number }>;
      const paid = pays.find((p) => ["paid", "captured", "success"].includes(String(p.status || "").toLowerCase()));
      if (decision === "approved") {
        await admin.from("orders").update({ status: "cancelled", updated_at: now }).eq("id", request.order_id);
        if (paid && refund > 0) {
          const reversal = await admin.from("payment_reversals").insert({ cancellation_id: id, payment_id: paid.id, amount: refund, status: "pending", approved_by: profile.id });
          if (reversal.error) throw reversal.error;
        }
      } else if (order?.status === "cancellation_requested") {
        await admin.from("orders").update({ status: "confirmed", updated_at: now }).eq("id", request.order_id);
      }
      const updated = await admin.from("cancellation_requests").update({ status: decision, operations_decision_by: profile.id, operations_note: String(body.note || "").slice(0, 500) || null, decided_at: now, recommended_refund: decision === "approved" ? refund : request.recommended_refund }).eq("id", id);
      if (updated.error) throw updated.error;
      await admin.from("notifications").insert({ recipient_id: request.customer_id, kind: "order", title: decision === "approved" ? "Cancellation approved" : "Cancellation not approved", body: decision === "approved" ? `Order ${order?.order_number || ""} was cancelled.${refund > 0 ? ` A refund of ₹${refund.toFixed(2)} is on its way to your original payment method.` : ""}` : `Operations reviewed order ${order?.order_number || ""} and did not approve the cancellation.`, entity_type: "order", entity_id: String(request.order_id) }).then(() => undefined, () => undefined);
      await admin.from("audit_logs").insert({ actor_id: profile.id, actor_role: profile.role, action: decision === "approved" ? "cancellation_approved" : "cancellation_rejected", entity_type: "cancellation_requests", entity_id: id, after_data: { order_id: request.order_id, refund: decision === "approved" ? refund : null } }).then(() => undefined, () => undefined);
      return NextResponse.json({ ok: true, refund: decision === "approved" ? refund : 0, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "update_order_status") {
      const orderId = String(body.orderId || "");
      const statusMap: Record<string, string> = {
        Scheduled: "awarded",
        Confirmed: "confirmed",
        Preparing: "preparing",
        Ready: "ready",
        "Out for delivery": "out_for_delivery",
        "Ready for pickup": "ready_for_pickup",
        Completed: "completed",
        Delivered: "delivered",
        Cancelled: "cancelled",
      };
      const requestedStatus = String(body.status || "").trim();
      const nextStatus = statusMap[requestedStatus] || requestedStatus.toLowerCase().replace(/[ -]+/g, "_");

      // Operations: only the teams whose access allows it may change an order or cancel one (Customer Experience; the Super Admin).
      if (profile.role === "operations") {
        const allowedToChange = nextStatus === "cancelled" ? (canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active }) || canProcessCancellations({ role: profile.role, team: profile.staff_team, active: profile.staff_active })) : canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active });
        if (!allowedToChange) return NextResponse.json({ error: "Your team can view orders but not change them." }, { status: 403 });
      }
      if ((profile.role === "operations" || profile.role === "admin") && orderId) {
        const before = await admin.from("orders").select("status,order_number").eq("id", orderId).maybeSingle();
        await admin.from("audit_logs").insert({
          actor_id: profile.id, actor_role: profile.role, action: nextStatus === "cancelled" ? "order_cancelled_by_staff" : "order_status_changed_by_staff",
          entity_type: "order", entity_id: orderId, before_data: { status: before.data?.status ?? null, order_number: before.data?.order_number ?? null }, after_data: { status: nextStatus },
        }).then(() => undefined, () => undefined);
      }

      if (nextStatus === "cancelled") {
        const { data: order } = await admin.from("orders").select("id,vendor_id,customer_id,order_number,fulfilment_mode,scheduled_date,status,payments(id,status,provider)").eq("id", orderId).maybeSingle();
        if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
        if (profile.role === "customer" && order.customer_id !== profile.id) {
          return NextResponse.json({ error: "Not authorised." }, { status: 403 });
        }
        if (profile.role === "vendor" && order.vendor_id !== profile.vendor_id) {
          return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
        }
        // Customers and vendors may only cancel an unpaid order (or, for the customer, close a missed delivery): see lib/order-cancel-rules.ts.
        {
          const pays = Array.isArray(order.payments) ? order.payments : [];
          const allowed = canCancelOrder({
            role: profile.role,
            status: String(order.status || ""),
            paid: pays.some((p: { status?: string }) => ["paid", "captured", "success", "refunded"].includes(String(p.status || "").toLowerCase())),
            foodDrop: pays.some((p: { provider?: string }) => p.provider === "food_drop_pickup"),
            scheduledDate: order.scheduled_date ? String(order.scheduled_date) : null,
            today: new Date().toISOString().slice(0, 10),
          });
          if (!allowed) {
            return NextResponse.json({ error: "Only an unpaid order can be cancelled here. For a paid order, ask Operations for a cancellation review." }, { status: 409 });
          }
        }
        await admin.from("orders").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", orderId);
        await admin.from("payments").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("order_id", orderId).eq("status", "pending");
        await admin.from("communication_outbox").update({ status: "cancelled" }).eq("recipient_id", order.customer_id).eq("template_key", "payment_reminder").contains("payload", { orderId: order.id }).eq("status", "queued");
        return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
      }

      if (!(["vendor", "operations", "admin"] as Role[]).includes(profile.role)) return NextResponse.json({ error: "Not authorised." }, { status: 403 });
      const allowedStatuses = new Set([
        "awarded",
        "confirmed",
        "preparing",
        "ready",
        "out_for_delivery",
        "ready_for_pickup",
        "completed",
        "delivered",
      ]);
      if (!allowedStatuses.has(nextStatus)) {
        return NextResponse.json({ error: "Cancellation and unsupported order statuses are disabled." }, { status: 400 });
      }
      const { data: order } = await admin.from("orders").select("id,vendor_id,customer_id,order_number,fulfilment_mode,scheduled_date,status,payments(id,status,provider)").eq("id", orderId).maybeSingle();
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (profile.role === "vendor" && order.vendor_id !== profile.vendor_id) return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
      const pmts = Array.isArray(order.payments) ? order.payments : [];
      const isPaid = pmts.some((p: { status?: string }) => ["paid", "captured", "success"].includes(String(p.status || "").toLowerCase()));
      const isFoodDrop = pmts.some((p: { provider?: string }) => p.provider === "food_drop_pickup");
      if (profile.role === "vendor" && !isPaid && !isFoodDrop) {
        return NextResponse.json({ error: "Cannot accept an order before payment is confirmed." }, { status: 403 });
      }
      if (order.fulfilment_mode === "third_party_delivery" && (nextStatus === "completed" || nextStatus === "delivered")) {
        return NextResponse.json({ error: "Third-party orders can only be marked delivered after the handover code is verified." }, { status: 409 });
      }
      if (!isFoodDrop && (nextStatus === "completed" || nextStatus === "delivered")) {
        if (profile.role === "vendor") {
          return NextResponse.json({
            error: "Orders can only be completed by verifying the customer's verification code.",
          }, { status: 409 });
        }
        if (profile.role === "operations" || profile.role === "admin") {
          return NextResponse.json({
            error: "Operations must use the override action with a mandatory reason to complete orders without a code.",
          }, { status: 409 });
        }
      }
      const deliveryStatuses = new Set(["preparing", "ready", "out_for_delivery", "ready_for_pickup", "completed", "delivered"]);
      if (deliveryStatuses.has(nextStatus) && order.scheduled_date && isFutureDate(order.scheduled_date)) {
        return NextResponse.json({ error: `This order is scheduled for ${order.scheduled_date}. Delivery actions are only allowed on or after the delivery date.` }, { status: 400 });
      }
      const updated = await admin.from("orders").update({ status: nextStatus, updated_at: new Date().toISOString() }).eq("id", orderId);
      if (updated.error) throw updated.error;

      let notifBody = `${order.order_number} is now ${String(body.status || "updated").toLowerCase()}.`;
      if (nextStatus === "ready_for_pickup") {
        notifBody = `${order.order_number} is ready for pickup. Show your pickup code at the store.`;
      } else if (nextStatus === "out_for_delivery") {
        notifBody = `${order.order_number} is out for delivery. Share your delivery code with the partner upon arrival.`;
      }

      await admin.from("notifications").insert({ recipient_id: order.customer_id, kind: "order", title: `Order ${String(body.status || "updated").toLowerCase()}`, body: notifBody, entity_type: "order", entity_id: orderId });
      return NextResponse.json({ ok: true });
    }

    if (action === "get_order_verification_code") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const { data: order, error: orderErr } = await admin
        .from("orders")
        .select("id,order_number,customer_id,fulfilment_mode,status,verification_code_hash,verification_code_encrypted,verification_locked_at")
        .eq("id", orderId)
        .eq("customer_id", profile.id)
        .maybeSingle();

      if (orderErr || !order) return NextResponse.json({ error: "Order not found." }, { status: 404 });

      const visible = isCodeVisibleToCustomer(order.status, order.fulfilment_mode);
      if (!visible) {
        return NextResponse.json({
          ok: true,
          visible: false,
          message: "Verification code is only visible during active pickup or delivery stages.",
        });
      }

      const secret = orderCodeSecret();
      let encryptedCode = order.verification_code_encrypted;

      // Handle legacy orders in progress that didn't have a code generated at payment time
      if (!encryptedCode && secret) {
        try {
          const freshCode = generateOrderVerificationCode();
          const freshHash = hashOrderVerificationCode(order.id, freshCode, secret);
          encryptedCode = encryptOrderVerificationCode(order.id, freshCode, secret);
          await admin.from("orders").update({
            verification_code_hash: freshHash,
            verification_code_encrypted: encryptedCode,
            verification_attempts: 0,
            updated_at: new Date().toISOString(),
          }).eq("id", order.id);
        } catch (e) {
          console.error("Failed to generate fallback code for legacy order:", e);
        }
      }

      const decrypted = encryptedCode ? decryptOrderVerificationCode(order.id, encryptedCode, secret) : null;
      if (!decrypted) {
        return NextResponse.json({
          error: "Verification code could not be retrieved securely.",
        }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        visible: true,
        code: decrypted,
        label: getCustomerCodeLabel(order.fulfilment_mode),
        status: order.status,
      });
    }

    if (action === "verify_order_verification_code" || action === "verify_pickup_code" || action === "verify_delivery_code") {
      if (!(["vendor", "operations", "admin"] as Role[]).includes(profile.role)) {
        return NextResponse.json({ error: "Authorised vendor or operations access required." }, { status: 403 });
      }
      const orderId = String(body.orderId || "");
      const rawCode = String(body.code || "").trim();
      if (!/^\d{6}$/.test(rawCode)) {
        return NextResponse.json({ error: "Enter the 6-digit verification code." }, { status: 400 });
      }

      const secret = orderCodeSecret();
      if (!secret) return NextResponse.json({ error: "Order verification is not set up on this server." }, { status: 503 });
      const codeHash = hashOrderVerificationCode(orderId, rawCode, secret);

      // Who may try a code is decided here, before anything is counted: a store only for its own orders, and Operations only with write access
      // to Orders. (The database function counts wrong tries and locks the order, so it must never be reachable by anyone else.)
      const target = await admin.from("orders").select("id,vendor_id,fulfilment_mode,status").eq("id", orderId).maybeSingle();
      if (target.error || !target.data) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (profile.role === "vendor" && target.data.vendor_id !== profile.vendor_id) return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
      if (profile.role === "operations" && !canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active })) return NextResponse.json({ error: "Your team can look at orders but not change them." }, { status: 403 });
      if (target.data.status === "order_completed") return NextResponse.json({ error: "This order has already been completed." }, { status: 409 });

      // Try stored procedure first if migration was run
      try {
        const rpcRes = await admin.rpc("verify_order_verification_code", {
          p_order_id: orderId,
          p_code_hash: codeHash,
          p_actor_role: profile.role,
        });
        if (!rpcRes.error && rpcRes.data) {
          const data = rpcRes.data as { ok?: boolean; error?: string; remaining_attempts?: number; status?: string };
          if (data.ok) {
            const status = target.data.fulfilment_mode === "self_pickup" ? "order_completed" : data.status;
            return NextResponse.json({ ok: true, status });
          }
          if (data.error === "attempt_limit") {
            return NextResponse.json({ error: "Verification is locked after 5 failed attempts. Please contact Operations support.", locked: true, remainingAttempts: 0 }, { status: 429 });
          }
          if (data.error === "invalid_code") {
            return NextResponse.json({ error: `The code is incorrect. ${data.remaining_attempts ?? 0} attempt(s) remain.`, remainingAttempts: data.remaining_attempts ?? 0 }, { status: 400 });
          }
          if (data.error === "already_completed") {
            return NextResponse.json({ error: "This order has already been completed." }, { status: 409 });
          }
          if (data.error === "cancelled") {
            return NextResponse.json({ error: "This order was cancelled." }, { status: 409 });
          }
          if (data.error === "not_found") {
            return NextResponse.json({ error: "Order not found." }, { status: 404 });
          }
          if (data.error === "unauthorized") {
            return NextResponse.json({ error: "Not authorised to verify this order." }, { status: 403 });
          }
        }
      } catch {
        // Fallback to pure TS/Node verification
      }

      // JS fallback implementation
      const { data: order, error: fetchErr } = await admin
        .from("orders")
        .select("id,order_number,vendor_id,customer_id,fulfilment_mode,status,verification_code_hash,verification_attempts,verification_locked_at")
        .eq("id", orderId)
        .maybeSingle();

      if (fetchErr || !order) return NextResponse.json({ error: "Order not found." }, { status: 404 });

      if (profile.role === "vendor" && order.vendor_id !== profile.vendor_id) {
        return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
      }

      const st = String(order.status || "").toLowerCase();
      if (st === "completed" || st === "order_completed" || st === "delivered") {
        return NextResponse.json({ error: "This order has already been completed." }, { status: 409 });
      }
      if (st === "cancelled") {
        return NextResponse.json({ error: "This order was cancelled." }, { status: 409 });
      }

      const currentAttempts = Number(order.verification_attempts || 0);
      if (currentAttempts >= 5 || order.verification_locked_at) {
        return NextResponse.json({ error: "Verification is locked after 5 failed attempts. Please contact Operations support.", locked: true, remainingAttempts: 0 }, { status: 429 });
      }

      const isMatch = verifyOrderVerificationCode(orderId, rawCode, order.verification_code_hash, secret);
      if (isMatch) {
        const isPickup = String(order.fulfilment_mode || "").toLowerCase().includes("pickup");
        const nextStatus = isPickup ? "completed" : "delivered";
        const verifiedAt = new Date().toISOString();

        await admin.from("orders").update({
          status: nextStatus,
          verified_at: verifiedAt,
          verification_attempts: 0,
          updated_at: verifiedAt,
        }).eq("id", orderId);

        // Notify customer
        await admin.from("notifications").insert({
          recipient_id: order.customer_id,
          kind: "order",
          title: isPickup ? "Order Picked Up" : "Order Delivered",
          body: `Order ${order.order_number} has been verified and marked ${nextStatus}.`,
          entity_type: "order",
          entity_id: orderId,
        });

        return NextResponse.json({ ok: true, status: isPickup ? "order_completed" : nextStatus, verifiedAt });
      } else {
        const nextAttempts = currentAttempts + 1;
        const isLocked = nextAttempts >= 5;
        const updatePayload: Record<string, unknown> = {
          verification_attempts: nextAttempts,
          updated_at: new Date().toISOString(),
        };
        if (isLocked) {
          updatePayload.verification_locked_at = new Date().toISOString();
        }
        await admin.from("orders").update(updatePayload).eq("id", orderId);

        if (isLocked) {
          const { data: ops } = await admin.from("profiles").select("id").in("role", ["operations", "admin"]);
          if (ops?.length) {
            await admin.from("notifications").insert(
              ops.map((p) => ({
                recipient_id: p.id,
                kind: "security_alert",
                title: "Order Verification Locked",
                body: `Order ${order.order_number} locked after 5 failed code attempts. Requires Operations review.`,
                entity_type: "order",
                entity_id: orderId,
              }))
            );
          }
          return NextResponse.json({
            error: "Verification is locked after 5 failed attempts. Please contact Operations support.",
            locked: true,
            remainingAttempts: 0,
          }, { status: 429 });
        }

        return NextResponse.json({
          error: `The code is incorrect. ${5 - nextAttempts} attempt(s) remain.`,
          remainingAttempts: 5 - nextAttempts,
        }, { status: 400 });
      }
    }

    if (action === "operations_override_order_completion") {
      if (!(["operations", "admin"] as Role[]).includes(profile.role)) {
        return NextResponse.json({ error: "Only Operations or Admin can override order completion." }, { status: 403 });
      }
      if (profile.role === "operations" && !canUpdateOrders({ role: profile.role, team: profile.staff_team, active: profile.staff_active })) return NextResponse.json({ error: "Your team can look at orders but not change them." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const reason = String(body.reason || "").trim();
      if (!reason || reason.length < 3) {
        return NextResponse.json({ error: "A valid reason (at least 3 characters) is required to override order completion." }, { status: 400 });
      }

      const { data: order, error: orderErr } = await admin
        .from("orders")
        .select("id,order_number,customer_id,fulfilment_mode,status")
        .eq("id", orderId)
        .maybeSingle();

      if (orderErr || !order) return NextResponse.json({ error: "Order not found." }, { status: 404 });

      if (order.fulfilment_mode === "third_party_delivery") {
        return NextResponse.json({ error: "Third-party handovers must be completed with the customer's handover code." }, { status: 409 });
      }
      const isPickup = order.fulfilment_mode === "self_pickup";
      const nextStatus = isPickup ? "order_completed" : "delivered";
      const now = new Date().toISOString();

      const updatePayload: Record<string, unknown> = {
        status: nextStatus,
        verified_at: now,
        completed_via_override: true,
        override_reason: reason,
        override_by: profile.id,
        updated_at: now,
      };

      let updRes = await admin.from("orders").update(updatePayload).eq("id", orderId);
      if (updRes.error && /override|verified_at/i.test(updRes.error.message || "")) {
        delete updatePayload.completed_via_override;
        delete updatePayload.override_reason;
        delete updatePayload.override_by;
        delete updatePayload.verified_at;
        updRes = await admin.from("orders").update(updatePayload).eq("id", orderId);
      }
      if (updRes.error) throw updRes.error;

      // The reason is mandatory and must be on record: who completed which order without a code, and why.
      const auditWrite = await admin.from("audit_logs").insert({
        actor_id: profile.id,
        actor_role: profile.role,
        action: "operations_override_completion",
        entity_type: "orders",
        entity_id: orderId,
        before_data: { status: order.status },
        after_data: { status: nextStatus, reason, order_number: order.order_number, fulfilment_mode: order.fulfilment_mode, completed_via_override: true },
      });
      if (auditWrite.error) console.error("Could not write the override audit entry:", auditWrite.error.message);

      await admin.from("notifications").insert({
        recipient_id: order.customer_id,
        kind: "order",
        title: isPickup ? "Order Completed (Support Override)" : "Order Delivered (Support Override)",
        body: `Order ${order.order_number} has been completed by Operations support. Reason: ${reason}`,
        entity_type: "order",
        entity_id: orderId,
      });

      return NextResponse.json({ ok: true, status: nextStatus, completedViaOverride: true });
    }

    if (action === "reschedule_order") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const { data: order } = await admin.from("orders").select("id,schedule_id,customer_id,vendor_id,order_number").eq("id", orderId).eq("customer_id", profile.id).maybeSingle();
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      const newDate = String(body.date || "");
      const newSlot = String(body.slot || "");
      if (!isFutureDate(newDate) || !withinOrderWindow(newDate)) return NextResponse.json({ error: `Choose a date from tomorrow up to ${ORDER_WINDOW_DAYS} days ahead.` }, { status: 400 });
      const nowIso = new Date().toISOString();
      const updated = await admin.from("orders").update({ scheduled_date: newDate, scheduled_slot: newSlot, updated_at: nowIso }).eq("id", orderId);
      if (updated.error) throw updated.error;

      try {
        await admin.from("order_sla_alerts").update({ status: "superseded", updated_at: nowIso }).eq("order_id", orderId).eq("status", "open");
      } catch { /* ignore if sla table not migrated */ }

      if (order.schedule_id) {
        const { data: schedOrders } = await admin
          .from("orders")
          .select("scheduled_date,status")
          .eq("schedule_id", order.schedule_id)
          .order("scheduled_date", { ascending: true });
        const today = todayInIndia();
        const nextUpcoming = (schedOrders || []).find(
          (row) => !["cancelled", "completed", "order_completed", "delivered"].includes(String(row.status || "")) && String(row.scheduled_date || "") >= today,
        );
        const { data: schedRow } = await admin.from("product_schedules").select("recurrence").eq("id", order.schedule_id).maybeSingle();
        await admin.from("product_schedules").update({
          ...(schedRow?.recurrence === "once" ? { start_date: newDate } : {}),
          scheduled_slot: newSlot,
          next_delivery_at: nextUpcoming?.scheduled_date ? String(nextUpcoming.scheduled_date) : newDate,
          updated_at: nowIso,
        }).eq("id", order.schedule_id);
      }

      const { data: vendor } = await admin.from("vendors").select("owner_id").eq("id", order.vendor_id).maybeSingle();
      if (vendor?.owner_id) await admin.from("notifications").insert({ recipient_id: vendor.owner_id, kind: "order", title: "Customer rescheduled order", body: `${order.order_number} moved to ${newDate} · ${newSlot}.`, entity_type: "order", entity_id: orderId });
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "reschedule_schedule") {
      if (profile.role !== "customer") return NextResponse.json({ error: "Customer access required." }, { status: 403 });
      const scheduleId = String(body.scheduleId || "").trim();
      if (!scheduleId) return NextResponse.json({ error: "Schedule ID required." }, { status: 400 });
      const startDate = String(body.startDate || "").trim();
      if (!isFutureDate(startDate) || !withinOrderWindow(startDate)) {
        return NextResponse.json({ error: `Choose a date from tomorrow up to ${ORDER_WINDOW_DAYS} days ahead.` }, { status: 400 });
      }
      const requestedRecurrence = recurrence(String(body.recurrence || "once"));
      const weekdayNumbers: number[] = Array.isArray(body.weekdays)
        ? body.weekdays.map((d) => weekdayMap[String(d)]).filter((n) => Number.isInteger(n))
        : [];
      if (requestedRecurrence === "custom" && !weekdayNumbers.length) {
        return NextResponse.json({ error: "Choose at least one delivery day." }, { status: 400 });
      }

      const { data: schedule, error: schedErr } = await admin
        .from("product_schedules")
        .select("id,customer_id,vendor_id,start_date,end_date,recurrence,weekdays,scheduled_slot,fulfilment_mode,status,whatsapp_reminder_enabled")
        .eq("id", scheduleId)
        .eq("customer_id", profile.id)
        .maybeSingle();
      if (schedErr) throw schedErr;
      if (!schedule) return NextResponse.json({ error: "Schedule not found." }, { status: 404 });
      if (["closed", "cancelled"].includes(String(schedule.status || "").toLowerCase())) {
        return NextResponse.json({ error: "Closed or cancelled schedules cannot be rescheduled." }, { status: 409 });
      }
      if (schedule.fulfilment_mode === "third_party_delivery" && requestedRecurrence !== "once") {
        return NextResponse.json({ error: "Third-party delivery is available for one-time plans only." }, { status: 400 });
      }

      const newSlot = String(body.slot || schedule.scheduled_slot || "06:00–07:00 AM").trim();
      let newDates = scheduleDates({
        start_date: startDate,
        end_date: schedule.end_date ? String(schedule.end_date) : null,
        recurrence: requestedRecurrence,
        weekdays: weekdayNumbers,
      });
      if (!newDates.length) {
        return NextResponse.json({ error: "This schedule has no delivery dates. Adjust the start date or repeat pattern." }, { status: 400 });
      }

      const nowIso = new Date().toISOString();
      const today = todayInIndia();

      const { data: existingOrders, error: ordersErr } = await admin
        .from("orders")
        .select("id,order_number,scheduled_date,scheduled_slot,status")
        .eq("schedule_id", scheduleId)
        .eq("customer_id", profile.id)
        .order("scheduled_date", { ascending: true })
        .order("created_at", { ascending: true });
      if (ordersErr) throw ordersErr;

      const reschedulableOrders = (existingOrders || []).filter((ord) => {
        const st = String(ord.status || "").toLowerCase();
        if (["completed", "order_completed", "delivered", "cancelled"].includes(st)) return false;
        return String(ord.scheduled_date || "") >= today || (existingOrders || []).length === 1;
      });

      if (reschedulableOrders.length > newDates.length && requestedRecurrence !== "once") {
        newDates = scheduleDates({
          start_date: startDate,
          end_date: addDays(startDate, Math.min(365, reschedulableOrders.length * 7)),
          recurrence: requestedRecurrence,
          weekdays: weekdayNumbers,
        });
      }

      for (let i = 0; i < reschedulableOrders.length; i += 1) {
        const ord = reschedulableOrders[i];
        const targetDate = requestedRecurrence === "once"
          ? startDate
          : (newDates[i] || newDates[newDates.length - 1] || startDate);
        const ordUpdate = await admin
          .from("orders")
          .update({ scheduled_date: targetDate, scheduled_slot: newSlot, updated_at: nowIso })
          .eq("id", ord.id);
        if (ordUpdate.error) throw ordUpdate.error;
      }

      const nextDeliveryDate = reschedulableOrders.length > 0
        ? (requestedRecurrence === "once" ? startDate : (newDates[0] || startDate))
        : (newDates[0] || startDate);

      const schedUpdate = await admin
        .from("product_schedules")
        .update({
          start_date: startDate,
          recurrence: requestedRecurrence,
          weekdays: weekdayNumbers,
          scheduled_slot: newSlot,
          next_delivery_at: nextDeliveryDate,
          updated_at: nowIso,
        })
        .eq("id", scheduleId);
      if (schedUpdate.error) throw schedUpdate.error;

      const rescheduledIds = reschedulableOrders.map((o) => String(o.id));
      if (rescheduledIds.length > 0) {
        try {
          await admin.from("order_sla_alerts").update({ status: "superseded", updated_at: nowIso }).in("order_id", rescheduledIds).eq("status", "open");
        } catch { /* ignore if sla table not migrated */ }
        try {
          await admin.from("communication_outbox").update({ status: "cancelled" }).eq("recipient_id", profile.id).eq("template_key", "delivery_reminder").eq("status", "queued");
        } catch { /* ignore if outbox not migrated */ }
      }

      const { data: vendor } = await admin.from("vendors").select("owner_id").eq("id", schedule.vendor_id).maybeSingle();
      if (vendor?.owner_id) {
        await admin.from("notifications").insert({
          recipient_id: vendor.owner_id,
          kind: "order",
          title: "Customer rescheduled schedule",
          body: `Schedule updated to start ${nextDeliveryDate} (${requestedRecurrence}) · ${newSlot}.`,
          entity_type: "schedule",
          entity_id: scheduleId,
        });
      }

      return NextResponse.json({
        ok: true,
        scheduleId,
        nextDeliveryDate,
        snapshot: await commerceSnapshot(ctx),
      });
    }

    if (action === "pause_schedule") {
      const scheduleId = String(body.scheduleId || "");
      if (!scheduleId) return NextResponse.json({ error: "Schedule ID required." }, { status: 400 });
      const result = await pauseScheduleServer(admin, scheduleId, {
        id: profile.id,
        email: profile.email || "user@sheplates.internal",
        role: profile.role,
      });
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
      return NextResponse.json({ ok: true, scheduleId, status: "paused", pausedAt: result.pausedAt, resumeBy: result.resumeBy, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "resume_schedule") {
      const scheduleId = String(body.scheduleId || "");
      if (!scheduleId) return NextResponse.json({ error: "Schedule ID required." }, { status: 400 });
      const adminReason = body.reason ? String(body.reason) : undefined;
      const result = await resumeScheduleServer(admin, scheduleId, {
        id: profile.id,
        email: profile.email || "user@sheplates.internal",
        role: profile.role,
      }, adminReason);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
      return NextResponse.json({ ok: true, scheduleId, status: "active", nextDeliveryDate: result.nextDeliveryDate, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "close_schedule") {
      const scheduleId = String(body.scheduleId || "");
      if (!scheduleId) return NextResponse.json({ error: "Schedule ID required." }, { status: 400 });
      const reason = String(body.reason || "Closed by user request");
      const result = await closeScheduleServer(admin, scheduleId, {
        id: profile.id,
        email: profile.email || "user@sheplates.internal",
        role: profile.role,
      }, reason);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
      return NextResponse.json({ ok: true, scheduleId, status: "closed", snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "reopen_schedule") {
      if (!(["operations", "admin"] as Role[]).includes(profile.role)) {
        return NextResponse.json({ error: "Only operations and admins can reopen a closed schedule." }, { status: 403 });
      }
      const scheduleId = String(body.scheduleId || "");
      const reason = String(body.reason || "").trim();
      if (!scheduleId || !reason) {
        return NextResponse.json({ error: "Schedule ID and reason are required to reopen a closed schedule." }, { status: 400 });
      }
      const result = await resumeScheduleServer(admin, scheduleId, {
        id: profile.id,
        email: profile.email || "user@sheplates.internal",
        role: profile.role,
      }, reason);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status || 400 });
      return NextResponse.json({ ok: true, scheduleId, status: "active", nextDeliveryDate: result.nextDeliveryDate, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "save_staff") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const staffId = body.staffId ? String(body.staffId) : "";
      if (!staffId) {
        const { data: vendorRow } = await admin.from("vendors").select("plan_id,vendor_plans(code)").eq("id", profile.vendor_id).maybeSingle();
        const planCode = extractPlanCode(vendorRow?.vendor_plans) || "crave";
        const { count: currentStaffCount } = await admin.from("vendor_delivery_staff").select("id", { count: "exact", head: true }).eq("vendor_id", profile.vendor_id);
        const planCheck = canAddDeliveryStaff(planCode || "crave", currentStaffCount ?? 0);
        if (!planCheck.allowed) return NextResponse.json({ error: planCheck.message }, { status: 403 });
      }
      const row = { vendor_id: profile.vendor_id, full_name: String(body.name || "").trim(), phone: String(body.phone || "").trim(), active: body.active !== false, updated_at: new Date().toISOString() };
      if (!row.full_name || !row.phone) return NextResponse.json({ error: "Name and phone are required." }, { status: 400 });
      const staffProblem = nameProblem(row.full_name, "Staff name", LIMITS.person) || phoneProblem(row.phone);
      if (staffProblem) return NextResponse.json({ error: staffProblem }, { status: 400 });
      const result = staffId ? await admin.from("vendor_delivery_staff").update(row).eq("id", staffId).eq("vendor_id", profile.vendor_id).select("id").single() : await admin.from("vendor_delivery_staff").insert(row).select("id").single();
      if (result.error) throw result.error;
      return NextResponse.json({ ok: true, id: result.data.id });
    }

    if (action === "delete_staff") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const staffId = String(body.staffId || "");
      await admin.from("delivery_assignments").delete().eq("delivery_staff_id", staffId).eq("vendor_id", profile.vendor_id);
      const deleted = await admin.from("vendor_delivery_staff").delete().eq("id", staffId).eq("vendor_id", profile.vendor_id);
      if (deleted.error) throw deleted.error;
      return NextResponse.json({ ok: true });
    }

    if (action === "assign_staff") {
      if (!(["vendor", "operations", "admin"] as Role[]).includes(profile.role)) return NextResponse.json({ error: "Not authorised." }, { status: 403 });
      const orderId = String(body.orderId || "");
      const staffId = String(body.staffId || "");
      const { data: order } = await admin.from("orders").select("id,vendor_id,customer_id,fulfilment_mode").eq("id", orderId).maybeSingle();
      if (!order) return NextResponse.json({ error: "Order not found." }, { status: 404 });
      if (profile.role === "vendor" && order.vendor_id !== profile.vendor_id) return NextResponse.json({ error: "This order belongs to another store." }, { status: 403 });
      if (staffId && order.fulfilment_mode !== "vendor_delivery") return NextResponse.json({ error: "A delivery person can only be assigned to orders the store delivers itself, not to pick-ups or courier hand-overs." }, { status: 400 });
      await admin.from("delivery_assignments").delete().eq("order_id", orderId);
      if (staffId) {
        const { data: staff } = await admin.from("vendor_delivery_staff").select("id,vendor_id,full_name").eq("id", staffId).eq("vendor_id", order.vendor_id).maybeSingle();
        if (!staff) return NextResponse.json({ error: "Delivery person not found for this store." }, { status: 400 });
        const inserted = await admin.from("delivery_assignments").insert({ order_id: orderId, vendor_id: order.vendor_id, delivery_staff_id: staffId, assigned_by: profile.id });
        if (inserted.error) throw inserted.error;
        await admin.from("notifications").insert({ recipient_id: order.customer_id, kind: "delivery", title: "Delivery person assigned", body: `${staff.full_name} has been assigned to your order.`, entity_type: "order", entity_id: orderId });
      }
      return NextResponse.json({ ok: true });
    }

    if (action === "resubmit_verification" || action === "save_verification") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const isResubmit = action === "resubmit_verification" || body.resubmit === true;
      const documentNumber = String(body.documentNumber || "").trim();
      const expiryDate = body.expiryDate ? String(body.expiryDate).trim() : null;
      const fileName = body.fileName ? String(body.fileName).trim() : null;
      const storagePath = body.storagePath ? String(body.storagePath).trim() : null;

      if (expiryDate) {
        const today = new Date().toISOString().slice(0, 10);
        if (expiryDate < today) {
          return NextResponse.json({ error: "Expiry date cannot be in the past." }, { status: 400 });
        }
      }

      const { data: existingDocs } = await admin
        .from("vendor_documents")
        .select("id,document_number,storage_path,file_name,expiry_date")
        .eq("vendor_id", profile.vendor_id)
        .in("document_type", ["food_certificate", "fssai"])
        .order("created_at", { ascending: false })
        .limit(1);

      const existing = existingDocs?.[0];
      const docPath = storagePath || existing?.storage_path || "pending-upload";
      const docFileName = fileName || existing?.file_name || "fssai-certificate.pdf";

      if (storagePath && existing && storagePath !== existing.storage_path) {
        // New file uploaded: insert a fresh version row to retain old document in history
        const insertPayload: Record<string, unknown> = {
          vendor_id: profile.vendor_id,
          document_type: "food_certificate",
          document_number: documentNumber,
          storage_path: docPath,
          file_name: docFileName,
          expiry_date: expiryDate,
          verification_status: isResubmit ? "submitted" : "draft",
          created_at: new Date().toISOString(),
        };
        const insRes = await admin.from("vendor_documents").insert(insertPayload);
        if (insRes.error && /file_name/i.test(insRes.error.message)) {
          delete insertPayload.file_name;
          const retryRes = await admin.from("vendor_documents").insert(insertPayload);
          if (retryRes.error) throw retryRes.error;
        } else if (insRes.error) {
          throw insRes.error;
        }
      } else if (existing?.id) {
        // Update the current document
        const updatePayload: Record<string, unknown> = {
          document_number: documentNumber,
          expiry_date: expiryDate,
        };
        if (docPath && docPath !== "pending-upload") updatePayload.storage_path = docPath;
        if (docFileName) updatePayload.file_name = docFileName;
        if (isResubmit) updatePayload.verification_status = "submitted";

        const updRes = await admin.from("vendor_documents").update(updatePayload).eq("id", existing.id);
        if (updRes.error && /file_name/i.test(updRes.error.message)) {
          delete updatePayload.file_name;
          const retryRes = await admin.from("vendor_documents").update(updatePayload).eq("id", existing.id);
          if (retryRes.error) throw retryRes.error;
        } else if (updRes.error) {
          throw updRes.error;
        }
      } else {
        // First time adding document
        const insertPayload: Record<string, unknown> = {
          vendor_id: profile.vendor_id,
          document_type: "food_certificate",
          document_number: documentNumber,
          storage_path: docPath,
          file_name: docFileName,
          expiry_date: expiryDate,
          verification_status: isResubmit ? "submitted" : "draft",
          created_at: new Date().toISOString(),
        };
        const insRes = await admin.from("vendor_documents").insert(insertPayload);
        if (insRes.error && /file_name/i.test(insRes.error.message)) {
          delete insertPayload.file_name;
          const retryRes = await admin.from("vendor_documents").insert(insertPayload);
          if (retryRes.error) throw retryRes.error;
        } else if (insRes.error) {
          throw insRes.error;
        }
      }

      // Update vendors row: fssai_number, expiry_date, and status if resubmitting
      const vendorUpdate: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
        fssai_number: documentNumber,
        expiry_date: expiryDate,
      };
      if (isResubmit) {
        vendorUpdate.verification_status = "submitted";
        vendorUpdate.operational_status = "inactive";
        vendorUpdate.marketplace_visible = false;
      }
      const vUpdateRes = await admin.from("vendors").update(vendorUpdate).eq("id", profile.vendor_id);
      if (vUpdateRes.error && /fssai_number|expiry_date/i.test(vUpdateRes.error.message)) {
        delete vendorUpdate.fssai_number;
        delete vendorUpdate.expiry_date;
        await admin.from("vendors").update(vendorUpdate).eq("id", profile.vendor_id);
      }

      if (isResubmit) {
        const { data: vRecord } = await admin.from("vendors").select("name").eq("id", profile.vendor_id).maybeSingle();
        const vendorName = vRecord?.name || profile.full_name || "A vendor";
        const { data: ops } = await admin.from("profiles").select("id").in("role", ["operations", "admin"]);
        if (ops?.length) {
          await admin.from("notifications").insert(
            ops.map((p) => ({
              recipient_id: p.id,
              kind: "verification",
              title: "Vendor resubmitted verification",
              body: `${vendorName} updated certification details for review.`,
              entity_type: "vendor",
              entity_id: profile.vendor_id,
            }))
          );
        }
      }

      return NextResponse.json({ ok: true, fssaiNumber: documentNumber, expiryDate, fileName: docFileName, storagePath: docPath });
    }

    if (action === "vendor_markups") {
      // The vendor sees what Sheplates added on top of each of their own items, so the catalogue shows the price customers pay.
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const items = await admin.from("vendor_menu_items").select("id").eq("vendor_id", profile.vendor_id);
      if (items.error) throw items.error;
      const ids = (items.data || []).map((row) => row.id as string);
      const markups: Record<string, number> = {};
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = await admin.from("vendor_item_markups").select("menu_item_id,markup_percent").in("menu_item_id", ids.slice(i, i + 100));
        if (chunk.error) throw chunk.error;
        for (const row of chunk.data || []) markups[String(row.menu_item_id)] = Number(row.markup_percent || 0);
      }
      return NextResponse.json({ markups });
    }

    if (action === "save_outlet_certificate") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const outletId = String(body.outletId || "");
      const certificateNumber = String(body.certificateNumber || "").trim();
      const certificateExpiry = String(body.certificateExpiry || "").trim();
      const certificateProblem = outletCertificationProblem(certificateNumber, certificateExpiry, todayInIndia());
      if (certificateProblem) return NextResponse.json({ error: certificateProblem }, { status: 400 });
      if (!outletId) return NextResponse.json({ error: "Outlet is required." }, { status: 400 });
      const result = await admin.from("vendor_outlets").update({ certificate_number: certificateNumber, certificate_expiry: certificateExpiry, updated_at: new Date().toISOString() }).eq("id", outletId).eq("vendor_id", profile.vendor_id).select("id").maybeSingle();
      if (result.error) throw result.error;
      if (!result.data) return NextResponse.json({ error: "Outlet not found." }, { status: 404 });
      return NextResponse.json({ ok: true });
    }

    if (action === "create_vendor_outlet") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const name = String(body.name || "").trim();
      const address = String(body.address || "").trim();
      const latitude = Number(body.latitude);
      const longitude = Number(body.longitude);
      const radiusKm = Number(body.radiusKm);
      const certificateNumber = String(body.certificateNumber || "").trim();
      const certificateExpiry = String(body.certificateExpiry || "").trim();
      if (!name) return NextResponse.json({ error: "Outlet name is required." }, { status: 400 });
      if (!address) return NextResponse.json({ error: "Outlet address is required." }, { status: 400 });
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return NextResponse.json({ error: "Find the outlet address on the map before submitting it." }, { status: 400 });
      }
      if (!Number.isFinite(radiusKm) || radiusKm < 0.5 || radiusKm > 100) {
        return NextResponse.json({ error: "Service radius must be between 0.5 and 100 km." }, { status: 400 });
      }
      const certificateProblem = outletCertificationProblem(certificateNumber, certificateExpiry, todayInIndia());
      if (certificateProblem) return NextResponse.json({ error: certificateProblem }, { status: 400 });
      const result = await admin.from("vendor_outlets").insert({
        vendor_id: profile.vendor_id,
        name,
        address,
        latitude,
        longitude,
        service_radius_km: radiusKm,
        certificate_number: certificateNumber,
        certificate_expiry: certificateExpiry,
        active: false,
        open_today: false,
      }).select("id,vendor_id,name,address,latitude,longitude,service_radius_km,open_today,active,certificate_number,certificate_expiry,certificate_storage_path").single();
      if (result.error) throw result.error;
      const submitted = await admin.from("audit_logs").insert({ actor_id: profile.id, actor_role: profile.role, action: "vendor_outlet_submitted", entity_type: "vendor_outlets", entity_id: result.data.id, before_data: null, after_data: { name, address, vendor_id: profile.vendor_id } });
      if (submitted.error) console.error("Could not write the outlet audit entry:", submitted.error.message);
      const opsProfiles = await admin.from("profiles").select("id").in("role", ["operations", "admin"]).limit(10);
      if (opsProfiles.data?.length) {
        await admin.from("notifications").insert(
          opsProfiles.data.map((ops) => ({
            recipient_id: ops.id,
            kind: "pos_outlet_submitted",
            title: "New POS outlet awaiting approval",
            body: `${name} (${address}) was submitted for verification.`,
            entity_type: "vendor",
            entity_id: profile.vendor_id,
          }))
        );
      }
      return NextResponse.json({ outlet: result.data });
    }

    if (action === "review_vendor_outlet") {
      if (profile.role !== "operations" && profile.role !== "admin") {
        return NextResponse.json({ error: "Operations access required." }, { status: 403 });
      }
      const denied = await staffGuard(ctx.caller, { module: "vendor_verification", need: "write" });
      if (denied) return denied;
      const outletId = String(body.outletId || "");
      if (!outletId) return NextResponse.json({ error: "Outlet is required." }, { status: 400 });
      const outlet = await admin.from("vendor_outlets")
        .select("id,vendor_id,certificate_number,certificate_expiry")
        .eq("id", outletId)
        .maybeSingle();
      if (outlet.error) throw outlet.error;
      if (!outlet.data) return NextResponse.json({ error: "Outlet not found." }, { status: 404 });
      const certificateProblem = outletCertificationProblem(
        String(outlet.data.certificate_number || ""),
        String(outlet.data.certificate_expiry || ""),
        todayInIndia(),
      );
      if (certificateProblem) return NextResponse.json({ error: certificateProblem }, { status: 409 });
      const result = await admin.from("vendor_outlets")
        .update({ active: true, open_today: true, updated_at: new Date().toISOString() })
        .eq("id", outletId)
        .select("id,vendor_id,name,address,latitude,longitude,service_radius_km,open_today,active,certificate_number,certificate_expiry,certificate_storage_path")
        .single();
      if (result.error) throw result.error;
      const approved = await admin.from("audit_logs").insert({ actor_id: profile.id, actor_role: profile.role, action: "vendor_outlet_approved", entity_type: "vendor_outlets", entity_id: outletId, before_data: { active: false }, after_data: { active: true, vendor_id: outlet.data.vendor_id } });
      if (approved.error) console.error("Could not write the outlet audit entry:", approved.error.message);
      return NextResponse.json({ outlet: result.data });
    }

    if (action === "request_category_change") {
      if (profile.role !== "vendor" || !profile.vendor_id) {
        return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      }
      const requestedCategory = String(body.requestedCategory || "").trim();
      if (!requestedCategory) {
        return NextResponse.json({ error: "Requested business category is required." }, { status: 400 });
      }
      if (requestedCategory.length > 60) {
        return NextResponse.json({ error: "Business category must be 60 characters or fewer." }, { status: 400 });
      }
      const { data: vendorRow, error: vendorErr } = await admin
        .from("vendors")
        .select("id,name,category")
        .eq("id", profile.vendor_id)
        .maybeSingle();
      if (vendorErr) throw vendorErr;
      if (!vendorRow) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
      if (requestedCategory === vendorRow.category) {
        return NextResponse.json({ error: "That is already your business category." }, { status: 400 });
      }

      const nowIso = new Date().toISOString();
      // The shop stays open under its current category; vendors.category changes only when Operations or Admin approves.

      // Mark any previous pending category change request as superseded
      await admin
        .from("vendor_documents")
        .update({ verification_status: "rejected" })
        .eq("vendor_id", profile.vendor_id)
        .eq("document_type", "category_change_request")
        .eq("verification_status", "submitted");

      const docRes = await admin.from("vendor_documents").insert({
        vendor_id: profile.vendor_id,
        document_type: "category_change_request",
        document_number: requestedCategory,
        storage_path: "category-change",
        verification_status: "submitted",
        metadata: {
          previousCategory: vendorRow.category,
          requestedCategory,
          requestedBy: ctx.user.id,
          requestedAt: nowIso,
        },
        created_at: nowIso,
      });
      if (docRes.error) throw docRes.error;

      const opsAndAdmin = await admin.from("profiles").select("id").in("role", ["operations", "admin"]).limit(20);
      if (opsAndAdmin.data?.length) {
        await admin.from("notifications").insert(
          opsAndAdmin.data.map((recipient) => ({
            recipient_id: recipient.id,
            kind: "category_change_request",
            title: "Business category change pending approval",
            body: `${vendorRow.name} requested to change category from ${vendorRow.category} to ${requestedCategory}. The shop stays open under the current category until approved.`,
            entity_type: "vendor",
            entity_id: profile.vendor_id,
          }))
        );
      }
      return NextResponse.json({ ok: true, pendingCategory: requestedCategory });
    }

    if (action === "decide_category_change") {
      if (profile.role !== "operations" && profile.role !== "admin") {
        return NextResponse.json({ error: "Operations or Admin access required." }, { status: 403 });
      }
      const denied = await staffGuard(ctx.caller, { module: "vendor_verification", need: "write" });
      if (denied) return denied;
      const vendorId = String(body.vendorId || "");
      const approved = Boolean(body.approved);
      if (!vendorId) return NextResponse.json({ error: "Vendor is required." }, { status: 400 });

      const { data: reqDoc, error: reqErr } = await admin
        .from("vendor_documents")
        .select("id,document_number,metadata")
        .eq("vendor_id", vendorId)
        .eq("document_type", "category_change_request")
        .eq("verification_status", "submitted")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (reqErr) throw reqErr;

      const requestedCategory = String(reqDoc?.document_number || body.requestedCategory || "").trim();
      if (!requestedCategory && approved) {
        return NextResponse.json({ error: "No pending category change found." }, { status: 404 });
      }

      const nowIso = new Date().toISOString();
      const { data: vendorRow } = await admin.from("vendors").select("id,owner_id,name,verification_status").eq("id", vendorId).maybeSingle();

      if (!vendorRow) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
      if (!reqDoc) return NextResponse.json({ error: "No pending category change found." }, { status: 404 });

      // Only the category changes; if switched to Food Brand, enforce no self pickup & Crown default.
      if (approved) {
        const becomingFoodBrand = isCityWideBrandsVendor(requestedCategory);
        let crownPlanId: string | null = null;
        if (becomingFoodBrand) {
          const crownRes = await admin.from("vendor_plans").select("id").eq("code", "crown").maybeSingle();
          crownPlanId = crownRes.data?.id ? String(crownRes.data.id) : null;
        }
        const upd = await admin.from("vendors").update({
          category: requestedCategory,
          ...(becomingFoodBrand ? { vendor_type: "Food Brands", pickup_enabled: false, delivery_enabled: true, service_area: "chennai" } : {}),
          ...(crownPlanId ? { plan_id: crownPlanId } : {}),
          updated_at: nowIso,
        }).eq("id", vendorId);
        if (upd.error) throw upd.error;
      }

      if (reqDoc?.id) {
        await admin
          .from("vendor_documents")
          .update({ verification_status: approved ? "verified" : "rejected" })
          .eq("id", reqDoc.id);
      }

      if (vendorRow?.owner_id) {
        await admin.from("notifications").insert({
          recipient_id: vendorRow.owner_id,
          kind: "category_change_decision",
          title: approved ? "Business category change approved" : "Business category change rejected",
          body: approved
            ? `Your business category is now ${requestedCategory}.`
            : `Your request to change business category to ${requestedCategory || "the new category"} was not approved.`,
          entity_type: "vendor",
          entity_id: vendorId,
        });
      }
      return NextResponse.json({ ok: true, approved, category: approved ? requestedCategory : undefined });
    }

    if (action === "upload_campaign_poster") {
      if (profile.role !== "admin") return NextResponse.json({ error: "Admin access required." }, { status: 403 });
      const poster = parseCampaignPoster(body.poster);
      if (!poster) return NextResponse.json({ error: "Upload a JPG, PNG or WebP poster up to 2 MB." }, { status: 400 });
      const path = `admin/${crypto.randomUUID()}.${poster.extension}`;
      await storeCampaignPoster(admin.storage, path, poster);
      return NextResponse.json({ path });
    }

    if (action === "submit_campaign_request") {
      if (profile.role !== "vendor" || !profile.vendor_id) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      const clip = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
      if (body.channel !== undefined && body.channel !== CAMPAIGN_CHANNEL) {
        return NextResponse.json({ error: "Campaigns only support Homepage Banner." }, { status: 400 });
      }
      const campaignName = clip(body.campaignName, 120);
      const offer = clip(body.offer, 300);
      if (!campaignName) return NextResponse.json({ error: "Campaign name is required." }, { status: 400 });
      if (!offer) return NextResponse.json({ error: "Offer or promotion details are required." }, { status: 400 });
      const { data: vendorRow, error: vendorErr } = await admin.from("vendors").select("id,name").eq("id", profile.vendor_id).maybeSingle();
      if (vendorErr) throw vendorErr;
      if (!vendorRow) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
      // a handful of open requests is plenty; this also stops a loop from flooding the Super Admin
      const open = await admin.from("campaign_requests").select("id", { count: "exact", head: true }).eq("vendor_id", vendorRow.id).eq("status", "pending");
      if (open.error && ["PGRST205", "42P01", "42703"].includes(open.error.code)) {
        return NextResponse.json({ error: "Campaign requests are unavailable until Admin completes the campaign database setup." }, { status: 503 });
      }
      if (open.error) throw open.error;
      if ((open.count || 0) >= 5) return NextResponse.json({ error: "You already have 5 campaign requests waiting for review. Please wait for Admin to review them." }, { status: 429 });
      const poster = parseCampaignPoster(body.poster);
      if (!poster) return NextResponse.json({ error: "Upload a JPG, PNG or WebP poster up to 2 MB." }, { status: 400 });
      const path = `requests/${ctx.user.id}/${crypto.randomUUID()}.${poster.extension}`;
      const bucket = await storeCampaignPoster(admin.storage, path, poster);
      const inserted = await admin.from("campaign_requests").insert({
        poster_path: path,
        vendor_id: vendorRow.id,
        vendor_name: vendorRow.name || "",
        contact_email: ctx.user.email || null,
        campaign_name: campaignName,
        offer,
        audience: clip(body.audience, 200) || "All local customers",
        channel: CAMPAIGN_CHANNEL,
        notes: clip(body.notes, 1000) || null,
        created_by: ctx.user.id,
      }).select("*").single();
      if (inserted.error) {
        await bucket.remove([path]);
        throw inserted.error;
      }
      const admins = await admin.from("profiles").select("id").eq("role", "admin").limit(20);
      if (admins.data?.length) {
        const sent = await admin.from("notifications").insert(admins.data.map((recipient) => ({
          recipient_id: recipient.id,
          kind: "campaign_request",
          title: "New vendor campaign request",
          body: `${vendorRow.name} requested campaign "${campaignName}" (${offer}). Review in Homepage & campaigns.`,
          entity_type: "campaign_request",
          entity_id: inserted.data.id,
        })));
        if (sent.error) console.error("Could not notify admins about a campaign request:", sent.error.message);
      }
      return NextResponse.json({ request: inserted.data });
    }

    if (action === "decide_campaign_request") {
      if (profile.role !== "admin") return NextResponse.json({ error: "Admin access required." }, { status: 403 });
      const requestId = String(body.requestId || "");
      const approved = Boolean(body.approved);
      if (!requestId) return NextResponse.json({ error: "Campaign request is required." }, { status: 400 });
      const updated = await admin.from("campaign_requests")
        .update({ status: approved ? "approved" : "rejected", admin_note: String(body.adminNote || "").trim().slice(0, 500) || null, reviewed_by: ctx.user.id, reviewed_at: new Date().toISOString() })
        .eq("id", requestId)
        .eq("status", "pending")
        .select("*")
        .maybeSingle();
      if (updated.error) throw updated.error;
      if (!updated.data) return NextResponse.json({ error: "This campaign request was already reviewed or no longer exists." }, { status: 409 });
      const { data: vendorRow } = await admin.from("vendors").select("owner_id").eq("id", updated.data.vendor_id).maybeSingle();
      if (vendorRow?.owner_id) {
        const sent = await admin.from("notifications").insert({
          recipient_id: vendorRow.owner_id,
          kind: "campaign_decision",
          title: approved ? "Campaign request approved" : "Campaign request declined",
          body: approved
            ? `Super Admin approved "${updated.data.campaign_name}" and is setting up the campaign.`
            : `Super Admin declined your campaign request "${updated.data.campaign_name}".`,
          entity_type: "campaign_request",
          entity_id: updated.data.id,
        });
        if (sent.error) console.error("Could not notify the vendor about a campaign decision:", sent.error.message);
      }
      const logged = await admin.from("audit_logs").insert({ actor_id: profile.id, actor_role: profile.role, action: approved ? "campaign_request_approved" : "campaign_request_rejected", entity_type: "campaign_requests", entity_id: updated.data.id, before_data: { status: "pending" }, after_data: { status: updated.data.status } });
      if (logged.error) console.error("Could not write the campaign request audit entry:", logged.error.message);
      return NextResponse.json({ request: updated.data });
    }

    if (action === "save_delivery_slot") {
      let targetVendorId = profile.vendor_id;
      if (!targetVendorId && profile.role === "vendor") {
        if (body.vendorId) {
          const { data: v } = await admin.from("vendors").select("id").eq("id", String(body.vendorId)).eq("owner_id", ctx.user.id).maybeSingle();
          if (v) targetVendorId = v.id;
        }
        if (!targetVendorId) {
          const { data: v } = await admin.from("vendors").select("id").eq("owner_id", ctx.user.id).maybeSingle();
          if (v) targetVendorId = v.id;
        }
      } else if (profile.role === "operations" || profile.role === "admin") {
        targetVendorId = String(body.vendorId || "");
      }
      if (!targetVendorId) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      profile.vendor_id = targetVendorId;
      const slotName = String(body.slotName || "").trim();
      if (!slotName) return NextResponse.json({ error: "Slot name is required." }, { status: 400 });
      if (slotName.length > 80) return NextResponse.json({ error: "Slot name cannot exceed 80 characters." }, { status: 400 });

      const startTime = String(body.startTime || "").trim().slice(0, 5);
      const endTime = String(body.endTime || "").trim().slice(0, 5);
      if (!startTime) return NextResponse.json({ error: "Start time is required." }, { status: 400 });
      if (!endTime) return NextResponse.json({ error: "End time is required." }, { status: 400 });

      if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
        return NextResponse.json({ error: "End time must be later than start time." }, { status: 400 });
      }
      if (isSlotPeriodMismatched(slotName, timeToMinutes(startTime))) {
        return NextResponse.json({
          error: `Slot name "${slotName}" does not match ${startTime}. Use "${deriveSlotPeriodName(timeToMinutes(startTime))}" or a custom label.`,
        }, { status: 400 });
      }

      const slotId = body.slotId ? String(body.slotId) : "";
      const isActive = body.isActive !== false;

      // Duplicate name check
      const { data: existingSlots } = await admin.from("vendor_delivery_slots")
        .select("id,slot_name,start_time,end_time,is_active")
        .eq("vendor_id", targetVendorId);

      const allSlots = existingSlots || [];
      if (!slotId) {
        const { data: vendorRow } = await admin.from("vendors").select("plan_id,vendor_plans(code)").eq("id", targetVendorId).maybeSingle();
        const planCode = extractPlanCode(vendorRow?.vendor_plans) || "crave";
        const planCheck = canAddDeliverySlot(planCode, allSlots.length);
        if (!planCheck.allowed) return NextResponse.json({ error: planCheck.message }, { status: 403 });
      }
      const duplicateName = allSlots.find(
        (s) => s.id !== slotId && String(s.slot_name).trim().toLowerCase() === slotName.toLowerCase()
      );
      if (duplicateName) {
        return NextResponse.json({ error: `A delivery slot named "${duplicateName.slot_name}" already exists for your store.` }, { status: 400 });
      }

      // Overlap check for active slots
      if (isActive) {
        const conflicting = allSlots.find(
          (s) => s.id !== slotId && s.is_active && slotsOverlap(startTime, endTime, String(s.start_time), String(s.end_time))
        );
        if (conflicting) {
          return NextResponse.json({
            error: `This time window overlaps with active slot "${conflicting.slot_name}" (${String(conflicting.start_time).slice(0, 5)} - ${String(conflicting.end_time).slice(0, 5)}). Edit or switch off that slot first.`,
          }, { status: 400 });
        }
      }

      const row = {
        vendor_id: targetVendorId,
        slot_name: slotName,
        start_time: startTime,
        end_time: endTime,
        is_active: isActive,
        updated_at: new Date().toISOString(),
      };

      const result = slotId
        ? await admin.from("vendor_delivery_slots").update(row).eq("id", slotId).eq("vendor_id", targetVendorId).select("id").single()
        : await admin.from("vendor_delivery_slots").insert(row).select("id").single();

      if (result.error) throw result.error;
      return NextResponse.json({ ok: true, id: result.data.id, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "delete_delivery_slot") {
      let targetVendorId = profile.vendor_id;
      const slotId = String(body.slotId || "");
      if (!slotId) return NextResponse.json({ error: "Slot ID required." }, { status: 400 });
      if (!targetVendorId) {
        const { data: slot } = await admin.from("vendor_delivery_slots").select("vendor_id").eq("id", slotId).maybeSingle();
        if (slot) {
          if (profile.role === "operations" || profile.role === "admin") {
            targetVendorId = slot.vendor_id;
          } else {
            const { data: v } = await admin.from("vendors").select("id").eq("id", slot.vendor_id).eq("owner_id", ctx.user.id).maybeSingle();
            if (v) targetVendorId = v.id;
          }
        }
      }
      if (!targetVendorId) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      profile.vendor_id = targetVendorId;
      const deleted = await admin.from("vendor_delivery_slots").delete().eq("id", slotId).eq("vendor_id", targetVendorId);
      if (deleted.error) throw deleted.error;
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "toggle_delivery_slot") {
      let targetVendorId = profile.vendor_id;
      const slotId = String(body.slotId || "");
      if (!slotId) return NextResponse.json({ error: "Slot ID required." }, { status: 400 });
      if (!targetVendorId) {
        const { data: slot } = await admin.from("vendor_delivery_slots").select("vendor_id").eq("id", slotId).maybeSingle();
        if (slot) {
          if (profile.role === "operations" || profile.role === "admin") {
            targetVendorId = slot.vendor_id;
          } else {
            const { data: v } = await admin.from("vendors").select("id").eq("id", slot.vendor_id).eq("owner_id", ctx.user.id).maybeSingle();
            if (v) targetVendorId = v.id;
          }
        }
      }
      if (!targetVendorId) return NextResponse.json({ error: "Vendor access required." }, { status: 403 });
      profile.vendor_id = targetVendorId;
      const active = Boolean(body.active);

      if (active) {
        const { data: targetSlot } = await admin.from("vendor_delivery_slots").select("*").eq("id", slotId).eq("vendor_id", targetVendorId).maybeSingle();
        if (!targetSlot) return NextResponse.json({ error: "Slot not found." }, { status: 404 });
        const { data: otherSlots } = await admin.from("vendor_delivery_slots").select("*").eq("vendor_id", targetVendorId).eq("is_active", true).neq("id", slotId);
        const conflicting = (otherSlots || []).find((s) => slotsOverlap(String(targetSlot.start_time), String(targetSlot.end_time), String(s.start_time), String(s.end_time)));
        if (conflicting) {
          return NextResponse.json({
            error: `Cannot activate: overlaps with active slot "${conflicting.slot_name}" (${String(conflicting.start_time).slice(0, 5)} - ${String(conflicting.end_time).slice(0, 5)}). Edit or switch off that slot first.`,
          }, { status: 400 });
        }
      }

      const updated = await admin.from("vendor_delivery_slots").update({ is_active: active, updated_at: new Date().toISOString() }).eq("id", slotId).eq("vendor_id", targetVendorId);
      if (updated.error) throw updated.error;
      return NextResponse.json({ ok: true, snapshot: await commerceSnapshot(ctx) });
    }

    if (action === "validate_sku") {
      const category = String(body.category || "");
      const group = String(body.group || "");
      const packSize = String(body.packSize || "");
      const validation = validateSkuSelection(category, group, packSize);
      if (!validation.valid) {
        return NextResponse.json({ ok: false, error: validation.error }, { status: 400 });
      }
      return NextResponse.json({ ok: true, sku: validation.sku });
    }

    return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
  } catch (error) {
    const { message } = errorDetails(error);
    return NextResponse.json({ error: message || "The request could not be completed." }, { status: 500 });
  }
}
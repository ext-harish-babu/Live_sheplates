/**
 * Shared rules, labels, and validation helpers for Vendor Store Hold / Release control.
 * Store Hold is independent of Vendor verification, subscription payment, activation,
 * and regular daily open/close toggles.
 */

export const STORE_HOLD_REASONS = [
  { code: "emergency", label: "Emergency situation" },
  { code: "onboarding_sop", label: "Onboarding and SOP verification" },
  { code: "catalogue_review", label: "Catalogue and content review" },
  { code: "first_order_readiness", label: "First-order readiness checks" },
] as const;

export type StoreHoldReasonCode = (typeof STORE_HOLD_REASONS)[number]["code"];

export const STORE_HOLD_CHECKLIST_ITEMS = [
  { key: "catalogue_pricing", label: "Product Catalogue and pricing" },
  { key: "images_descriptions", label: "Product images and descriptions" },
  { key: "delivery_coverage", label: "Delivery information and service coverage" },
  { key: "food_shorts", label: "Food Shorts" },
  { key: "food_drops", label: "Food Drops" },
  { key: "store_info", label: "Customer-facing store information" },
] as const;

export type StoreHoldChecklistKey = (typeof STORE_HOLD_CHECKLIST_ITEMS)[number]["key"];
export type StoreHoldChecklist = Partial<Record<StoreHoldChecklistKey, boolean>>;

export type StoreHoldLogEntry = {
  id: string;
  vendorId: string;
  action: "hold" | "release" | "checklist_updated";
  reason?: string | null;
  remarks: string;
  checklist?: StoreHoldChecklist;
  actorId?: string | null;
  actorName: string;
  actorRole: string;
  previousOpenToday?: boolean | null;
  createdAt: string;
};

export const STORE_HOLD_STATUS_LABEL = "On Hold by Sheplates";
export const STORE_HOLD_CUSTOMER_ERROR =
  "This store is currently On Hold by Sheplates and is temporarily unavailable for new orders.";
export const STORE_HOLD_VENDOR_ERROR =
  "Your store is On Hold by Sheplates. Only authorized Operations or Super Admin staff can release the hold before you can reopen.";

export function isValidStoreHoldReason(value: unknown): value is StoreHoldReasonCode {
  return STORE_HOLD_REASONS.some((r) => r.code === String(value || "").trim());
}

export function formatStoreHoldReason(code?: string | null): string {
  const found = STORE_HOLD_REASONS.find((r) => r.code === String(code || "").trim());
  return found ? found.label : String(code || "Operational hold");
}

export function normalizeStoreHoldChecklist(raw: unknown): Record<StoreHoldChecklistKey, boolean> {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    catalogue_pricing: src.catalogue_pricing === true,
    images_descriptions: src.images_descriptions === true,
    delivery_coverage: src.delivery_coverage === true,
    food_shorts: src.food_shorts === true,
    food_drops: src.food_drops === true,
    store_info: src.store_info === true,
  };
}

export function countCompletedStoreHoldChecks(raw: unknown): number {
  const normalized = normalizeStoreHoldChecklist(raw);
  return STORE_HOLD_CHECKLIST_ITEMS.filter((item) => normalized[item.key]).length;
}

export function missingStoreHoldChecklistItems(raw: unknown): string[] {
  const normalized = normalizeStoreHoldChecklist(raw);
  return STORE_HOLD_CHECKLIST_ITEMS
    .filter((item) => !normalized[item.key])
    .map((item) => item.label);
}

export function isStoreHoldChecklistComplete(raw: unknown): boolean {
  return missingStoreHoldChecklistItems(raw).length === 0;
}

export function validateStoreHoldRequest(input: {
  reason?: unknown;
  remarks?: unknown;
}): { ok: true; reason: StoreHoldReasonCode; remarks: string } | { ok: false; error: string } {
  const reasonRaw = String(input.reason || "").trim();
  if (!isValidStoreHoldReason(reasonRaw)) {
    return { ok: false, error: "Select a valid reason for placing the store on hold." };
  }
  const remarks = String(input.remarks || "").trim();
  if (remarks.length < 3) {
    return { ok: false, error: "Enter mandatory remarks (at least 3 characters) before placing the store on hold." };
  }
  return { ok: true, reason: reasonRaw, remarks };
}

export function validateStoreReleaseRequest(input: {
  remarks?: unknown;
  checklist?: unknown;
}):
  | { ok: true; remarks: string; checklist: Record<StoreHoldChecklistKey, boolean> }
  | { ok: false; error: string; missingItems?: string[] } {
  const missing = missingStoreHoldChecklistItems(input.checklist);
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Complete all Vendor Readiness Checklist items before releasing the store (${missing.join(", ")}).`,
      missingItems: missing,
    };
  }
  const remarks = String(input.remarks || "").trim();
  if (remarks.length < 3) {
    return { ok: false, error: "Enter mandatory remarks (at least 3 characters) before releasing the store." };
  }
  return {
    ok: true,
    remarks,
    checklist: normalizeStoreHoldChecklist(input.checklist),
  };
}

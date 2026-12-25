/**
 * Shared client + universal helpers for resumable Customer and Vendor onboarding drafts.
 * Works across both Live Supabase mode (synced to DB) and Local/Demo mode (localStorage).
 */

import type { BillingCycle, PlanCode } from "./plans.ts";
import type { ComplianceFields, OptionalComplianceKey } from "./vendor-compliance.ts";
import type { GstSupplyType } from "./vendor-onboarding-config.ts";

const CUSTOMER_DRAFT_PREFIX = "sheplates.customer_onboarding_draft.v1";
const VENDOR_DRAFT_PREFIX = "sheplates.vendor_onboarding_draft.v1";

export type CustomerOnboardingDraft = {
  step: number;
  address: string;
  coords: { lat?: number; lng?: number };
  household: number;
  diet: string;
  allergies: string[];
  goals: string[];
  dislikes: string;
  privateAccount: boolean;
  termsAccepted: boolean;
  updatedAt: string;
};

export type VendorOnboardingDraftForm = {
  legalBusinessName: string;
  businessName: string;
  vendorType: string;
  businessEntity: string;
  ownerName: string;
  ownerEmail: string;
  category: string;
  registeredAddress: string;
  sameAsRegisteredAddress: boolean;
  address: string;
  premisesOwnership: string;
  lat?: number;
  lng?: number;
  radius: number;
  fixedDeliveryCharge: string;
  delivery: boolean;
  pickup: boolean;
  fssai: string;
  expiry: string;
  fssaiLicenceType: string;
  fssaiBusinessName: string;
  fssaiPremisesAddress: string;
  fssaiFoodActivity: string;
  ownerRole: string;
  phone: string;
  whatsappNumber: string;
  whatsappSameAsPhone: boolean;
  repContactSameAsBusiness: boolean;
  repMobile: string;
  repEmail: string;
  bio: string;
};

export type VendorOnboardingDraftSnapshot = {
  step: number;
  phase: "details" | "plan_and_pay";
  form: VendorOnboardingDraftForm;
  otherCategory: string;
  gstRegistered: boolean;
  gstSupplyType: GstSupplyType;
  gstUnregisteredDeclaration: boolean;
  gstEnrolmentEligible: boolean;
  gstEnrolmentNumber: string;
  addressFssaiConfirmed: boolean;
  phoneVerified: boolean;
  termsOk: boolean;
  selectedPlanCode?: PlanCode | null;
  selectedBillingCycle?: BillingCycle;
  docFields?: Partial<ComplianceFields>;
  attachedFileNames?: Partial<Record<"food_certificate" | OptionalComplianceKey, string>>;
  updatedAt: string;
};

function cleanScopeId(userIdOrEmail?: string | null): string {
  const clean = String(userIdOrEmail || "").trim().toLowerCase();
  return clean || "anonymous";
}

export function getCustomerOnboardingDraftKey(userIdOrEmail?: string | null): string {
  return `${CUSTOMER_DRAFT_PREFIX}:${cleanScopeId(userIdOrEmail)}`;
}

export function getVendorOnboardingDraftKey(userIdOrEmail?: string | null): string {
  return `${VENDOR_DRAFT_PREFIX}:${cleanScopeId(userIdOrEmail)}`;
}

function safeStorageGet(key: string): string | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

export function loadLocalCustomerOnboardingDraft(
  userIdOrEmail?: string | null,
): CustomerOnboardingDraft | null {
  const raw = safeStorageGet(getCustomerOnboardingDraftKey(userIdOrEmail));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CustomerOnboardingDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      step: Math.max(1, Math.min(3, Number(parsed.step || 1))),
      address: typeof parsed.address === "string" ? parsed.address : "",
      coords:
        parsed.coords && typeof parsed.coords === "object"
          ? {
              lat: Number.isFinite(Number(parsed.coords.lat)) ? Number(parsed.coords.lat) : undefined,
              lng: Number.isFinite(Number(parsed.coords.lng)) ? Number(parsed.coords.lng) : undefined,
            }
          : {},
      household: Number.isFinite(Number(parsed.household)) ? Math.max(1, Math.min(20, Number(parsed.household))) : 2,
      diet: typeof parsed.diet === "string" && parsed.diet ? parsed.diet : "No preference",
      allergies: Array.isArray(parsed.allergies) ? parsed.allergies.map(String) : [],
      goals: Array.isArray(parsed.goals) ? parsed.goals.map(String) : [],
      dislikes: typeof parsed.dislikes === "string" ? parsed.dislikes : "",
      privateAccount: Boolean(parsed.privateAccount),
      termsAccepted: Boolean(parsed.termsAccepted),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalCustomerOnboardingDraft(
  userIdOrEmail: string | null | undefined,
  draft: Omit<CustomerOnboardingDraft, "updatedAt"> & { updatedAt?: string },
): CustomerOnboardingDraft {
  const next: CustomerOnboardingDraft = {
    ...draft,
    step: Math.max(1, Math.min(3, Number(draft.step || 1))),
    updatedAt: draft.updatedAt || new Date().toISOString(),
  };
  safeStorageSet(getCustomerOnboardingDraftKey(userIdOrEmail), JSON.stringify(next));
  return next;
}

export function clearLocalCustomerOnboardingDraft(userIdOrEmail?: string | null): void {
  safeStorageRemove(getCustomerOnboardingDraftKey(userIdOrEmail));
}

export function mergeCustomerDraftSources(input: {
  localDraft: CustomerOnboardingDraft | null;
  remotePreference?: {
    address?: string;
    latitude?: number;
    longitude?: number;
    householdSize?: number;
    diet?: string;
    allergies?: string[];
    goals?: string[];
    dislikes?: string;
    privateAccount?: boolean;
    onboardingComplete?: boolean;
  } | null;
}): CustomerOnboardingDraft | null {
  const { localDraft, remotePreference } = input;
  const hasRemote =
    remotePreference &&
    !remotePreference.onboardingComplete &&
    Boolean(
      (remotePreference.address && remotePreference.address.trim()) ||
        Number.isFinite(Number(remotePreference.latitude)) ||
        (remotePreference.diet && remotePreference.diet !== "No preference") ||
        (remotePreference.allergies && remotePreference.allergies.length > 0) ||
        (remotePreference.goals && remotePreference.goals.length > 0) ||
        (remotePreference.dislikes && remotePreference.dislikes.trim()),
    );

  if (!localDraft && !hasRemote) return null;
  if (localDraft && !hasRemote) return localDraft;
  if (!localDraft && hasRemote && remotePreference) {
    return {
      step: 1,
      address: remotePreference.address || "",
      coords:
        Number.isFinite(Number(remotePreference.latitude)) && Number.isFinite(Number(remotePreference.longitude))
          ? { lat: Number(remotePreference.latitude), lng: Number(remotePreference.longitude) }
          : {},
      household: Number.isFinite(Number(remotePreference.householdSize))
        ? Math.max(1, Math.min(20, Number(remotePreference.householdSize)))
        : 2,
      diet: remotePreference.diet || "No preference",
      allergies: Array.isArray(remotePreference.allergies) ? remotePreference.allergies : [],
      goals: Array.isArray(remotePreference.goals) ? remotePreference.goals : [],
      dislikes: remotePreference.dislikes || "",
      privateAccount: Boolean(remotePreference.privateAccount),
      termsAccepted: false,
      updatedAt: new Date().toISOString(),
    };
  }

  // Merge non-empty values favoring localDraft when present
  const l = localDraft!;
  const r = remotePreference!;
  return {
    step: l.step,
    address: l.address || r.address || "",
    coords:
      Number.isFinite(l.coords.lat) && Number.isFinite(l.coords.lng)
        ? l.coords
        : Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude))
          ? { lat: Number(r.latitude), lng: Number(r.longitude) }
          : {},
    household: l.household || r.householdSize || 2,
    diet: l.diet && l.diet !== "No preference" ? l.diet : r.diet || "No preference",
    allergies: l.allergies.length > 0 ? l.allergies : r.allergies || [],
    goals: l.goals.length > 0 ? l.goals : r.goals || [],
    dislikes: l.dislikes || r.dislikes || "",
    privateAccount: l.privateAccount ?? Boolean(r.privateAccount),
    termsAccepted: l.termsAccepted,
    updatedAt: l.updatedAt,
  };
}

export function loadLocalVendorOnboardingDraft(
  userIdOrEmail?: string | null,
): VendorOnboardingDraftSnapshot | null {
  const raw = safeStorageGet(getVendorOnboardingDraftKey(userIdOrEmail));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<VendorOnboardingDraftSnapshot>;
    if (!parsed || typeof parsed !== "object" || !parsed.form) return null;
    return {
      step: Math.max(1, Math.min(4, Number(parsed.step || 1))),
      phase: parsed.phase === "plan_and_pay" ? "plan_and_pay" : "details",
      form: parsed.form,
      otherCategory: typeof parsed.otherCategory === "string" ? parsed.otherCategory : "",
      gstRegistered: Boolean(parsed.gstRegistered),
      gstSupplyType: (parsed.gstSupplyType || "restaurant_services") as GstSupplyType,
      gstUnregisteredDeclaration: Boolean(parsed.gstUnregisteredDeclaration),
      gstEnrolmentEligible: Boolean(parsed.gstEnrolmentEligible),
      gstEnrolmentNumber: typeof parsed.gstEnrolmentNumber === "string" ? parsed.gstEnrolmentNumber : "",
      addressFssaiConfirmed: Boolean(parsed.addressFssaiConfirmed),
      phoneVerified: Boolean(parsed.phoneVerified),
      termsOk: Boolean(parsed.termsOk),
      selectedPlanCode: parsed.selectedPlanCode || null,
      selectedBillingCycle: parsed.selectedBillingCycle || "monthly",
      docFields: parsed.docFields && typeof parsed.docFields === "object" ? parsed.docFields : undefined,
      attachedFileNames:
        parsed.attachedFileNames && typeof parsed.attachedFileNames === "object"
          ? parsed.attachedFileNames
          : undefined,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalVendorOnboardingDraft(
  userIdOrEmail: string | null | undefined,
  draft: Omit<VendorOnboardingDraftSnapshot, "updatedAt"> & { updatedAt?: string },
): VendorOnboardingDraftSnapshot {
  const next: VendorOnboardingDraftSnapshot = {
    ...draft,
    step: Math.max(1, Math.min(4, Number(draft.step || 1))),
    updatedAt: draft.updatedAt || new Date().toISOString(),
  };
  safeStorageSet(getVendorOnboardingDraftKey(userIdOrEmail), JSON.stringify(next));
  return next;
}

export function clearLocalVendorOnboardingDraft(userIdOrEmail?: string | null): void {
  safeStorageRemove(getVendorOnboardingDraftKey(userIdOrEmail));
}

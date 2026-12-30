import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePlanCode, type PlanCode } from "./plans.ts";
import { maskNumber, type OptionalComplianceKey, type VendorComplianceDocType } from "./vendor-compliance.ts";
import { vendorTypeToMarketplaceCategory } from "./vendor-onboarding-config.ts";

export const ACTIVE_P0_UPGRADE_INVITE_STATUSES = [
  "sent",
  "claim_pending",
  "onboarding_in_progress",
] as const;

export type P0UpgradeReusableDoc = {
  sourceDocumentId: string;
  documentType: VendorComplianceDocType;
  documentNumber?: string | null;
  maskedNumber?: string | null;
  fileName: string;
  expiryDate?: string | null;
  documentStatus: string;
  verificationStatus: string;
  metadata?: Record<string, unknown> | null;
};

export type P0UpgradePrefill = {
  businessName: string;
  vendorType: string;
  category: string;
  ownerName: string;
  ownerEmail: string;
  phone: string;
  whatsappNumber: string;
  whatsappSameAsPhone: boolean;
  address: string;
  registeredAddress: string;
  latitude?: number;
  longitude?: number;
  radiusKm: number;
  bio: string;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  businessImageUrl?: string | null;
  productImageUrl?: string | null;
};

export type P0UpgradeOnboardingContext = {
  invitationId: string;
  invitationStatus: string;
  p0VendorId: string;
  targetPlanCode: PlanCode;
  targetPlanName: string;
  invitedEmail: string;
  expiresAt: string;
  prefill: P0UpgradePrefill;
  reusableDocs: P0UpgradeReusableDoc[];
};

const SUPPORTED_REUSABLE_DOC_TYPES = new Set<string>([
  "food_certificate",
  "pan",
  "government_id",
  "address_proof",
  "bank_details",
  "business_details",
  "premises_supporting_proof",
  "entity_proof",
  "entity_incorporation",
  "entity_moa",
  "entity_aoa",
  "rep_authorisation",
  "product_information",
]);

export function isActiveP0UpgradeInvitationStatus(status?: string | null): boolean {
  return ACTIVE_P0_UPGRADE_INVITE_STATUSES.includes(
    String(status || "") as (typeof ACTIVE_P0_UPGRADE_INVITE_STATUSES)[number],
  );
}

/**
 * Maps a Taster Connect listing category (e.g. "Home food", "Bakery", "Groceries")
 * onto the canonical Vendor Onboarding Vendor Type option.
 */
export function inferVendorTypeFromP0Category(category?: string | null): string {
  const c = String(category || "").trim().toLowerCase();
  if (!c) return "Home Chef";
  if (c.includes("home chef") || c.includes("home food") || c.includes("home meal")) return "Home Chef";
  if (c.includes("bak")) return "Home Baker";
  if (c.includes("vegetable") || c.includes("fresh fruits")) return "Vegetable Shop";
  if (c.includes("fruit")) return "Fruit Shop";
  if (c.includes("meat") || c.includes("fish") || c.includes("poultry")) return "Meat Shop";
  if (c.includes("rice") || c.includes("staple")) return "Rice Shop";
  if (c.includes("egg")) return "Egg Shop";
  if (c.includes("snack") || c.includes("sweet")) return "Snacks & Sweets";
  if (c.includes("premium") || c.includes("artisan")) return "Premium & Artisanal";
  if (c.includes("spice") || c.includes("papad")) return "Spices & Papads";
  if (c.includes("food brand") || c.includes("city wide")) return "Food Brands";
  return "Other";
}

function stripCountryCode91(phone?: string | null): string {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 10) return digits;
  return raw;
}

export function buildP0UpgradePrefill(vendorRow: Record<string, unknown>, invitedEmail: string): P0UpgradePrefill {
  const rawCategory = String(vendorRow.category || "").trim();
  const vendorType = inferVendorTypeFromP0Category(rawCategory);
  const mappedCategory = vendorType === "Other" && rawCategory
    ? rawCategory
    : vendorTypeToMarketplaceCategory(vendorType);

  const phoneClean = stripCountryCode91(
    (vendorRow.p0_contact_phone as string | null) || (vendorRow.whatsapp_number as string | null) || "",
  );
  const waClean = stripCountryCode91(
    (vendorRow.whatsapp_number as string | null) || phoneClean,
  );
  const fullAddress = String(vendorRow.address || vendorRow.locality || "").trim();

  return {
    businessName: String(vendorRow.name || "").trim(),
    vendorType,
    category: mappedCategory,
    ownerName: String(vendorRow.p0_contact_name || "").trim(),
    ownerEmail: String(vendorRow.p0_business_email || invitedEmail || "").trim().toLowerCase(),
    phone: phoneClean,
    whatsappNumber: waClean || phoneClean,
    whatsappSameAsPhone: !waClean || waClean === phoneClean,
    address: fullAddress,
    registeredAddress: fullAddress,
    latitude: vendorRow.latitude != null && Number.isFinite(Number(vendorRow.latitude))
      ? Number(vendorRow.latitude)
      : undefined,
    longitude: vendorRow.longitude != null && Number.isFinite(Number(vendorRow.longitude))
      ? Number(vendorRow.longitude)
      : undefined,
    radiusKm: vendorRow.service_radius_km != null && Number.isFinite(Number(vendorRow.service_radius_km))
      ? Number(vendorRow.service_radius_km)
      : 5,
    bio: String(vendorRow.description || "").trim(),
    logoUrl: (vendorRow.logo_url as string | null) || null,
    bannerUrl: (vendorRow.banner_url as string | null) || null,
    businessImageUrl: (vendorRow.business_image_url as string | null) || null,
    productImageUrl: (vendorRow.product_image_url as string | null) || null,
  };
}

export function extractReusableVerifiedP0Docs(
  docs: Array<Record<string, unknown>>,
  todayIso = new Date().toISOString().slice(0, 10),
): P0UpgradeReusableDoc[] {
  const latestByType = new Map<string, Record<string, unknown>>();
  const sorted = [...docs].sort((a, b) => {
    const tA = new Date(String(a.created_at || 0)).getTime();
    const tB = new Date(String(b.created_at || 0)).getTime();
    return tB - tA;
  });
  for (const row of sorted) {
    const dt = String(row.document_type || "");
    if (!SUPPORTED_REUSABLE_DOC_TYPES.has(dt) || latestByType.has(dt)) continue;
    latestByType.set(dt, row);
  }

  const out: P0UpgradeReusableDoc[] = [];
  for (const [docType, row] of latestByType.entries()) {
    const storagePath = String(row.storage_path || "").trim();
    if (!storagePath || storagePath === "pending-upload") continue;
    const docStatus = String(row.document_status || "");
    const verStatus = String(row.verification_status || "");
    const isVerified = docStatus === "verified" || (!docStatus && verStatus === "verified");
    if (!isVerified) continue;

    const expiryDate = row.expiry_date ? String(row.expiry_date) : null;
    if (docType === "food_certificate") {
      if (!row.document_number || !expiryDate || expiryDate < todayIso) continue;
    }

    const docNumber = row.document_number ? String(row.document_number) : null;
    out.push({
      sourceDocumentId: String(row.id),
      documentType: docType as VendorComplianceDocType,
      documentNumber: docNumber,
      maskedNumber: docNumber ? maskNumber(docNumber) : null,
      fileName: String(row.file_name || storagePath.split("/").pop() || `${docType}.pdf`),
      expiryDate,
      documentStatus: docStatus || "verified",
      verificationStatus: verStatus || "verified",
      metadata: (row.metadata as Record<string, unknown> | null) || null,
    });
  }
  return out;
}

export function reusableDocsToMap(
  reusableDocs?: P0UpgradeReusableDoc[] | null,
): Partial<Record<"food_certificate" | OptionalComplianceKey, P0UpgradeReusableDoc>> {
  const out: Partial<Record<"food_certificate" | OptionalComplianceKey, P0UpgradeReusableDoc>> = {};
  for (const doc of reusableDocs || []) {
    out[doc.documentType as "food_certificate" | OptionalComplianceKey] = doc;
  }
  return out;
}

export function buildReusedDocumentsPayload(input: {
  effectiveReusedDocs: Partial<Record<"food_certificate" | OptionalComplianceKey, P0UpgradeReusableDoc>>;
  hasUploadedCert: boolean;
  uploadedDocFiles: Partial<Record<OptionalComplianceKey, File | null>>;
  fssaiNumber: string;
  expiryDate: string;
  gstRegistered: boolean;
  activeDocKeys: OptionalComplianceKey[];
  getEntry: (key: OptionalComplianceKey) => { documentNumber?: string; metadata?: Record<string, unknown> };
}) {
  const payload: Array<{
    documentType: string;
    sourceDocumentId: string;
    documentNumber?: string | null;
    expiryDate?: string | null;
    metadata?: Record<string, unknown>;
  }> = [];
  const fssaiReused = input.effectiveReusedDocs.food_certificate;
  if (!input.hasUploadedCert && fssaiReused) {
    payload.push({
      documentType: "food_certificate",
      sourceDocumentId: fssaiReused.sourceDocumentId,
      documentNumber: input.fssaiNumber || fssaiReused.documentNumber || null,
      expiryDate: input.expiryDate || fssaiReused.expiryDate || null,
    });
  }
  for (const key of input.activeDocKeys) {
    const reused = input.effectiveReusedDocs[key];
    if (!input.uploadedDocFiles[key] && reused) {
      const entry = input.getEntry(key);
      payload.push({
        documentType: key,
        sourceDocumentId: reused.sourceDocumentId,
        documentNumber: entry.documentNumber ?? reused.documentNumber ?? null,
        metadata: entry.metadata,
      });
    }
  }
  const gstReused = input.effectiveReusedDocs.business_details;
  if (input.gstRegistered && !input.uploadedDocFiles.business_details && gstReused) {
    const entry = input.getEntry("business_details");
    payload.push({
      documentType: "business_details",
      sourceDocumentId: gstReused.sourceDocumentId,
      documentNumber: entry.documentNumber ?? gstReused.documentNumber ?? null,
      metadata: entry.metadata,
    });
  }
  return payload;
}

export async function loadActiveP0UpgradeContextForUser(
  admin: SupabaseClient,
  userId: string,
  userEmail?: string | null,
  explicitInvitationId?: string | null,
): Promise<P0UpgradeOnboardingContext | null> {
  const nowIso = new Date().toISOString();
  const normalizedEmail = String(userEmail || "").trim().toLowerCase();

  let invQuery = admin
    .from("p0_upgrade_invitations")
    .select("id,vendor_id,invited_email,plan_id,provider_user_id,status,expires_at,target_vendor_id,vendor_plans(code,name)")
    .in("status", [...ACTIVE_P0_UPGRADE_INVITE_STATUSES])
    .gt("expires_at", nowIso);

  if (explicitInvitationId) {
    invQuery = invQuery.eq("id", explicitInvitationId);
  } else {
    invQuery = invQuery.eq("provider_user_id", userId);
  }

  const { data: invRows, error: invErr } = await invQuery
    .order("created_at", { ascending: false })
    .limit(5);

  if (invErr || !invRows?.length) return null;

  const invitation = invRows.find((row) => {
    const providerMatch = !row.provider_user_id || String(row.provider_user_id) === userId;
    const emailMatch = !normalizedEmail || String(row.invited_email || "").toLowerCase() === normalizedEmail;
    return providerMatch && emailMatch && !row.target_vendor_id;
  });
  if (!invitation) return null;

  const { data: p0Vendor } = await admin
    .from("vendors")
    .select(
      "id,name,category,description,locality,address,latitude,longitude,service_radius_km,p0_contact_name,p0_contact_phone,p0_business_email,p0_fssai_required,p0_cancelled_at,p0_upgraded_to_vendor_id,vendor_kind,verification_status,operational_status,marketplace_visible,whatsapp_number,logo_url,banner_url,business_image_url,product_image_url",
    )
    .eq("id", String(invitation.vendor_id))
    .maybeSingle();

  if (
    !p0Vendor ||
    p0Vendor.vendor_kind !== "p0_connect" ||
    p0Vendor.p0_cancelled_at ||
    p0Vendor.p0_upgraded_to_vendor_id ||
    p0Vendor.verification_status !== "verified" ||
    p0Vendor.operational_status !== "active" ||
    !p0Vendor.marketplace_visible
  ) {
    return null;
  }

  const { data: docs } = await admin
    .from("vendor_documents")
    .select("id,document_type,document_number,file_name,expiry_date,document_status,verification_status,storage_path,metadata,created_at")
    .eq("vendor_id", String(p0Vendor.id))
    .order("created_at", { ascending: false });

  const planEmbed = Array.isArray(invitation.vendor_plans)
    ? invitation.vendor_plans[0]
    : invitation.vendor_plans;
  const targetPlanCode = normalizePlanCode(String((planEmbed as { code?: string } | undefined)?.code || "crave"));
  const targetPlanName = String((planEmbed as { name?: string } | undefined)?.name || targetPlanCode.toUpperCase());

  return {
    invitationId: String(invitation.id),
    invitationStatus: String(invitation.status),
    p0VendorId: String(p0Vendor.id),
    targetPlanCode,
    targetPlanName,
    invitedEmail: String(invitation.invited_email),
    expiresAt: String(invitation.expires_at),
    prefill: buildP0UpgradePrefill(p0Vendor as unknown as Record<string, unknown>, String(invitation.invited_email)),
    reusableDocs: extractReusableVerifiedP0Docs((docs || []) as Array<Record<string, unknown>>),
  };
}

import { NextResponse } from "next/server";
import { staffGuard } from "@/lib/staff-guard";
import { FIRST_PASSWORD_REQUIRED_ERROR, mustChangePassword } from "@/lib/password-rules";
import { createClient } from "@supabase/supabase-js";
import {
  allowedBusinessEntitiesForVendorType,
  requiresAdminSpecialReview,
  vendorTypeToMarketplaceCategory,
} from "@/lib/vendor-onboarding-config";
import { normalizeBillingCycle, normalizePlanCode } from "@/lib/plans";
import {
  EMPTY_COMPLIANCE_FIELDS,
  GSTIN_PATTERN,
  emailFieldProblem,
  getComplianceDocProblems,
  maskAadhaarForStorage,
  phoneFieldProblem,
  shouldShowAddressProofRef,
  validateGstPanConsistency,
} from "@/lib/vendor-compliance";
import { validateStorageDocumentWithAi } from "@/lib/document-validation-server";
import {
  isCityWideBrandsVendor,
  validateFixedDeliveryCharge,
} from "@/lib/city-wide-brands";
import { loadActiveP0UpgradeContextForUser } from "@/lib/p0-upgrade-onboarding";

export const CURRENT_VENDOR_TERMS_VERSION = "1.0";
export const VENDOR_TERMS_DOCUMENT_REF = "/docs/sheplates-vendor-terms-v1.0.pdf";

function getClients(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!url || !anon || !service || !token) return null;

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return { caller, admin, token };
}

export async function POST(request: Request) {
  const c = getClients(request);
  if (!c) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }

  const { data: authData } = await c.caller.auth.getUser(c.token);
  if (!authData.user) {
    return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  }
  if (mustChangePassword(authData.user)) {
    return NextResponse.json({ error: FIRST_PASSWORD_REQUIRED_ERROR }, { status: 403 });
  }

  const { data: profile } = await c.caller
    .from("profiles")
    .select("id,full_name,role,vendor_id")
    .eq("id", authData.user.id)
    .maybeSingle();

  if (!profile || !["vendor", "operations", "admin"].includes(profile.role)) {
    return NextResponse.json({ error: "Vendor or authorized staff access is required." }, { status: 403 });
  }

  if (profile.role !== "vendor") { const denied = await staffGuard(c.caller, { module: "vendor_onboarding", need: "write" }); if (denied) return denied; }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const action = String(body.action || "submit_onboarding");

  // Action: Accept updated terms for an existing vendor
  if (action === "accept_terms") {
    const vendorId = String(body.vendorId || profile.vendor_id || "");
    const termsVersion = String(body.termsVersion || CURRENT_VENDOR_TERMS_VERSION).trim();
    if (!vendorId) return NextResponse.json({ error: "Vendor ID is required." }, { status: 400 });

    const { data: vendor } = await c.admin
      .from("vendors")
      .select("id,owner_id")
      .eq("id", vendorId)
      .maybeSingle();

    if (!vendor) return NextResponse.json({ error: "Vendor not found." }, { status: 404 });
    if (profile.role === "vendor" && vendor.owner_id !== authData.user.id) {
      return NextResponse.json({ error: "Not authorized to accept terms for another vendor." }, { status: 403 });
    }

    const acceptedAt = new Date().toISOString();
    const docRef = String(body.documentReference || VENDOR_TERMS_DOCUMENT_REF);

    const updateRes = await c.admin
      .from("vendors")
      .update({
        terms_accepted: true,
        terms_version: termsVersion,
        terms_accepted_at: acceptedAt,
        terms_document_reference: docRef,
        updated_at: acceptedAt,
      })
      .eq("id", vendorId);

    if (updateRes.error) throw updateRes.error;

    // Log in history table
    await c.admin.from("vendor_terms_acceptances").insert({
      vendor_id: vendorId,
      user_id: authData.user.id,
      terms_version: termsVersion,
      terms_accepted: true,
      terms_accepted_at: acceptedAt,
      terms_document_reference: docRef,
    });

    return NextResponse.json({
      ok: true,
      vendorId,
      termsVersion,
      termsAccepted: true,
      termsAcceptedAt: acceptedAt,
    });
  }

  // Action: Submit vendor onboarding application
  if (action === "submit_onboarding") {
    // 1. Strict backend Terms & Conditions enforcement
    const termsAccepted = body.termsAccepted === true;
    if (!termsAccepted) {
      return NextResponse.json(
        { error: "You must review and agree to the Sheplates Vendor Partnership Agreement before submitting onboarding." },
        { status: 400 }
      );
    }

    const termsVersion = String(body.termsVersion || CURRENT_VENDOR_TERMS_VERSION).trim();
    const termsDocRef = String(body.termsDocumentReference || VENDOR_TERMS_DOCUMENT_REF);
    const serverTimestamp = new Date().toISOString();

    const businessName = String(body.businessName || body.tradeName || "").trim();
    const legalBusinessName = String(body.legalBusinessName || businessName).trim();
    const tradeName = String(body.tradeName || businessName).trim();
    const vendorType = body.vendorType ? String(body.vendorType).trim() : null;
    const businessEntity = body.businessEntity ? String(body.businessEntity).trim() : null;
    const category = String(body.category || (vendorType ? vendorTypeToMarketplaceCategory(vendorType) : "")).trim();
    const isCityWideBrand = isCityWideBrandsVendor(vendorType) || isCityWideBrandsVendor(category);
    let fixedDeliveryCharge: number | null = null;
    if (isCityWideBrand) {
      const chargeCheck = validateFixedDeliveryCharge(body.fixedDeliveryCharge);
      if (!chargeCheck.ok) {
        return NextResponse.json({ error: chargeCheck.error }, { status: 400 });
      }
      fixedDeliveryCharge = chargeCheck.value;
    }
    const serviceArea = isCityWideBrand ? "chennai" : null;
    if (isCityWideBrand && body.delivery === false) {
      return NextResponse.json({ error: "Vendor delivery must be enabled for Food Brand vendors." }, { status: 400 });
    }
    const address = String(body.principalAddress || body.address || body.locality || "").trim();
    const registeredAddress = String(body.registeredAddress || address).trim();
    const sameAsRegisteredAddress = body.sameAsRegisteredAddress === true;
    const premisesOwnership = body.premisesOwnership ? String(body.premisesOwnership).trim() : null;
    const fssaiNumber = String(body.fssaiNumber || "").trim();
    const expiryDate = String(body.expiryDate || "").trim();
    const certificateStoragePath = String(body.certificateStoragePath || "").trim();
    const requestedPlanCode = body.selectedPlanCode ? normalizePlanCode(String(body.selectedPlanCode)) : null;
    if (isCityWideBrand && requestedPlanCode && requestedPlanCode !== "crown") {
      return NextResponse.json({ error: "Food Brand vendors must be on the Crown plan." }, { status: 400 });
    }
    const selectedPlanCode = isCityWideBrand ? "crown" : requestedPlanCode;

    if (vendorType && businessEntity) {
      const allowed = allowedBusinessEntitiesForVendorType(vendorType);
      if (!allowed.includes(businessEntity as (typeof allowed)[number])) {
        return NextResponse.json(
          { error: `Business Entity "${businessEntity}" is not permitted for Vendor Type "${vendorType}".` },
          { status: 400 }
        );
      }
    }

    const gstRegistered = body.gstRegistered === true;
    const gstin = String(body.gstin || "").trim().toUpperCase();
    const gstSupplyType = ["goods", "restaurant_services", "mixed"].includes(String(body.gstSupplyType || ""))
      ? String(body.gstSupplyType)
      : null;
    const gstEnrolmentEligible = gstSupplyType === "restaurant_services" ? false : body.gstEnrolmentEligible === true;
    const gstEnrolmentNumber = gstEnrolmentEligible ? String(body.gstEnrolmentNumber || "").trim().toUpperCase() : "";
    const gstUnregisteredDeclaration = body.gstUnregisteredDeclaration === true;
    const businessEmailRaw = body.ownerEmail ? String(body.ownerEmail).trim().toLowerCase() : "";
    const repMobileRaw = body.repMobile ? String(body.repMobile).trim() : "";
    const repEmailRaw = body.repEmail ? String(body.repEmail).trim().toLowerCase() : "";

    if (businessEmailRaw) {
      const emailErr = emailFieldProblem(businessEmailRaw, "business email", true);
      if (emailErr) return NextResponse.json({ error: emailErr }, { status: 400 });
    }
    if (repMobileRaw) {
      const repPhoneErr = phoneFieldProblem(repMobileRaw, "representative mobile number", false);
      if (repPhoneErr) return NextResponse.json({ error: repPhoneErr }, { status: 400 });
    }
    if (repEmailRaw) {
      const repEmailErr = emailFieldProblem(repEmailRaw, "representative email", false);
      if (repEmailErr) return NextResponse.json({ error: repEmailErr }, { status: 400 });
    }

    // Optional list of additional compliance documents & verified Taster reusable docs
    const rawDocuments = Array.isArray(body.documents) ? (body.documents as Array<Record<string, unknown>>) : [];
    const rawReusedDocs = Array.isArray(body.reusedDocuments)
      ? (body.reusedDocuments as Array<Record<string, unknown>>)
      : [];
    const explicitP0InviteId = body.p0UpgradeInvitationId ? String(body.p0UpgradeInvitationId).trim() : undefined;
    const targetUserId = profile.role === "vendor" ? authData.user.id : String(body.userId || authData.user.id);
    const p0UpgradeContext = profile.role === "vendor"
      ? await loadActiveP0UpgradeContextForUser(c.admin, targetUserId, authData.user.email || null, explicitP0InviteId).catch(() => null)
      : null;

    const uploadedDocTypeSet = new Set(
      rawDocuments
        .filter((d) => String(d.storagePath || "") && String(d.storagePath || "") !== "pending-upload")
        .map((d) => String(d.documentType || "")),
    );
    if (certificateStoragePath && certificateStoragePath !== "pending-upload") {
      uploadedDocTypeSet.add("food_certificate");
    }

    const verifiedReusedDocsByType = new Map<string, { sourceDoc: Record<string, unknown>; clientMeta: Record<string, unknown>; clientNumber?: string | null; clientExpiry?: string | null }>();
    if (rawReusedDocs.length > 0) {
      if (!p0UpgradeContext) {
        return NextResponse.json({ error: "No active Taster upgrade invitation found to reuse verified documents." }, { status: 400 });
      }
      const sourceIds = rawReusedDocs.map((r) => String(r.sourceDocumentId || "").trim()).filter(Boolean);
      const { data: p0SourceDocs, error: p0SourceErr } = sourceIds.length
        ? await c.admin
            .from("vendor_documents")
            .select("id,vendor_id,document_type,document_number,storage_path,file_name,file_size,mime_type,expiry_date,document_status,verification_status,reviewed_by,reviewed_at,metadata")
            .eq("vendor_id", p0UpgradeContext.p0VendorId)
            .in("id", sourceIds)
        : { data: [], error: null };
      if (p0SourceErr) throw p0SourceErr;
      const byId = new Map((p0SourceDocs || []).map((row) => [String(row.id), row as unknown as Record<string, unknown>]));
      const todayIso = serverTimestamp.slice(0, 10);

      for (const item of rawReusedDocs) {
        const dt = String(item.documentType || "").trim();
        const sid = String(item.sourceDocumentId || "").trim();
        if (!dt || !sid || uploadedDocTypeSet.has(dt)) continue;
        const src = byId.get(sid);
        if (!src || String(src.document_type) !== dt || !src.storage_path || String(src.storage_path) === "pending-upload") {
          return NextResponse.json({ error: `Reused document (${dt}) could not be verified against your Taster profile.` }, { status: 400 });
        }
        const st = String(src.document_status || "");
        const vs = String(src.verification_status || "");
        if (st !== "verified" && !(st === "" && vs === "verified")) {
          return NextResponse.json({ error: `Document (${dt}) is not verified on your Taster profile and must be uploaded fresh.` }, { status: 400 });
        }
        if (dt === "food_certificate" && (!src.expiry_date || String(src.expiry_date) < todayIso)) {
          return NextResponse.json({ error: "Your previously verified FSSAI certificate has expired. Upload a current PDF." }, { status: 400 });
        }
        verifiedReusedDocsByType.set(dt, {
          sourceDoc: src,
          clientMeta: (item.metadata as Record<string, unknown>) || {},
          clientNumber: item.documentNumber != null ? String(item.documentNumber) : null,
          clientExpiry: item.expiryDate != null ? String(item.expiryDate) : null,
        });
      }
    }

    const supplierPanDoc = rawDocuments.find((d) => String(d.documentType) === "pan");
    const reusedPan = verifiedReusedDocsByType.get("pan")?.sourceDoc;
    const supplierPanVal = String(supplierPanDoc?.documentNumber || reusedPan?.document_number || "").trim().toUpperCase();

    if (gstRegistered && body.vendorType) {
      const consistency = validateGstPanConsistency({
        gstRegistered: true,
        gstin,
        panNumber: supplierPanVal || undefined,
        legalBusinessName,
        businessEntity: businessEntity || undefined,
      });
      if (consistency.errors.length) {
        return NextResponse.json({ error: consistency.errors[0] }, { status: 400 });
      }
      const hasGstCert = rawDocuments.some((d) => String(d.documentType) === "business_details") || verifiedReusedDocsByType.has("business_details");
      if (!hasGstCert) {
        return NextResponse.json({ error: "GST Registration Certificate PDF is mandatory for GST-registered vendors." }, { status: 400 });
      }
    } else if (!gstRegistered && body.vendorType && body.gstUnregisteredDeclaration !== undefined && !gstUnregisteredDeclaration) {
      return NextResponse.json({ error: "Please confirm the GST unregistered-status declaration." }, { status: 400 });
    }

    // Enforce PDF-only validation for all submitted documents (empty/test PDFs are accepted)
    for (const doc of rawDocuments) {
      const fileName = String(doc.fileName || "").toLowerCase();
      const storagePath = String(doc.storagePath || "").toLowerCase();
      const mimeType = String(doc.mimeType || "").toLowerCase();

      const isPdf =
        mimeType === "application/pdf" ||
        fileName.endsWith(".pdf") ||
        storagePath.endsWith(".pdf") ||
        !storagePath; // allow placeholder if not uploaded yet

      if (!isPdf) {
        return NextResponse.json(
          { error: `Document "${doc.fileName || doc.documentType}" must be in PDF format (.pdf) only.` },
          { status: 400 }
        );
      }

      if (String(doc.documentType) === "address_proof") {
        const meta = (doc.metadata as Record<string, unknown>) || {};
        const proofType = typeof meta.proofType === "string" ? meta.proofType : EMPTY_COMPLIANCE_FIELDS.addressProofType;
        if ((proofType === "Gas Bill" && premisesOwnership !== "Owned") ||
            (proofType === "Rental Agreement" && premisesOwnership !== "Rented / Leased")) {
          return NextResponse.json({ error: "Select an address proof matching your premises ownership." }, { status: 400 });
        }
        if (shouldShowAddressProofRef(premisesOwnership || undefined, proofType)) {
          const docNum = doc.documentNumber ? String(doc.documentNumber) : "";
          const addrProblems = getComplianceDocProblems(
            "address_proof",
            { ...EMPTY_COMPLIANCE_FIELDS, addressProofType: proofType, addressProofRef: docNum },
            true,
            { premisesOwnership: premisesOwnership || undefined }
          );
          if (addrProblems.length) {
            return NextResponse.json({ error: addrProblems[0] }, { status: 400 });
          }
        }
      }
    }

    if (body.vendorType && (rawDocuments.length > 0 || verifiedReusedDocsByType.size > 0) && premisesOwnership === "Rented / Leased") {
      const hasRentAgreement = rawDocuments.some((d) => String(d.documentType) === "address_proof") || verifiedReusedDocsByType.has("address_proof");
      const hasSupportingProof = rawDocuments.some((d) => String(d.documentType) === "premises_supporting_proof") || verifiedReusedDocsByType.has("premises_supporting_proof");
      if (!hasRentAgreement) {
        return NextResponse.json({ error: "Rent / Lease Agreement PDF is mandatory for rented or leased premises." }, { status: 400 });
      }
      if (!hasSupportingProof) {
        return NextResponse.json({ error: "Supporting Premises Ownership Proof PDF is mandatory for rented or leased premises." }, { status: 400 });
      }
    }

    if (!certificateStoragePath && !verifiedReusedDocsByType.has("food_certificate")) {
      return NextResponse.json({ error: "Food Safety Certificate (FSSAI) PDF is required." }, { status: 400 });
    }

    if (!businessName || !category || !address || !fssaiNumber || !expiryDate) {
      return NextResponse.json({ error: "All business and certification fields are required." }, { status: 400 });
    }

    // A stored file must live in the owner's own folder, so an application can never point at somebody else's upload.
    for (const doc of rawDocuments) {
      const path = String(doc.storagePath || "");
      if (path && !path.startsWith(`${targetUserId}/`)) {
        return NextResponse.json({ error: `Document "${doc.fileName || doc.documentType}" is not stored in the owner's folder.` }, { status: 400 });
      }
    }
    if (certificateStoragePath && !certificateStoragePath.startsWith(`${targetUserId}/`)) {
      return NextResponse.json({ error: "The certificate is not stored in the owner's folder." }, { status: 400 });
    }

    // A vendor who sends the application twice (a double click, or a retry after a slow answer) must not end up with two
    // stores: the second request returns the application that is already in. A rejected application can be sent again.
    if (profile.role === "vendor") {
      const existing = await c.admin
        .from("vendors")
        .select("id,verification_status,terms_version,terms_accepted_at")
        .eq("owner_id", targetUserId)
        .eq("vendor_kind", "subscription")
        .neq("verification_status", "rejected")
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (existing.data) {
        return NextResponse.json(
          {
            ok: true,
            vendorId: existing.data.id as string,
            alreadySubmitted: true,
            termsAccepted: true,
            termsVersion: (existing.data.terms_version as string | null) ?? termsVersion,
            termsAcceptedAt: (existing.data.terms_accepted_at as string | null) ?? serverTimestamp,
          },
          { status: 200 }
        );
      }
    }

    const validationByKey = new Map<string, { status: string; statusLabel: string; detectedLabel: string; evaluatedAt: string }>();
    const vendorOwnerName = body.ownerName ? String(body.ownerName).trim() : null;
    const baseExpectedDetails = {
      businessName: businessName || null,
      legalBusinessName: legalBusinessName || null,
      tradeName: tradeName || null,
      ownerName: vendorOwnerName,
      representativeName: vendorOwnerName,
      fssaiNumber: fssaiNumber || null,
      fssaiBusinessName: body.fssaiBusinessName ? String(body.fssaiBusinessName).trim() : null,
      fssaiPremisesAddress: body.fssaiPremisesAddress ? String(body.fssaiPremisesAddress).trim() : null,
      panNumber: supplierPanVal || null,
      gstin: gstin || null,
      address: address || null,
      premisesOwnerName: body.premisesOwnerName ? String(body.premisesOwnerName).trim() : null,
      expiryDate: expiryDate || null,
    };

    if (certificateStoragePath && certificateStoragePath !== "pending-upload") {
      const fssaiCheck = await validateStorageDocumentWithAi({
        admin: c.admin,
        bucket: "vendor-certificates",
        storagePath: certificateStoragePath,
        expectedType: "food_certificate",
        expectedSubType: body.fssaiLicenceType ? String(body.fssaiLicenceType) : null,
        expectedDetails: {
          ...baseExpectedDetails,
          documentNumber: fssaiNumber || null,
        },
      });
      if (fssaiCheck.status === "invalid_document") {
        return NextResponse.json({ error: fssaiCheck.reason, validation: fssaiCheck, invalidDocumentType: "food_certificate" }, { status: 422 });
      }
      validationByKey.set(certificateStoragePath, {
        status: fssaiCheck.status,
        statusLabel: fssaiCheck.statusLabel,
        detectedLabel: fssaiCheck.detectedLabel,
        evaluatedAt: serverTimestamp,
      });
    }

    for (const doc of rawDocuments) {
      const docType = String(doc.documentType || "document");
      const sp = String(doc.storagePath || "");
      if (!sp || sp === "pending-upload") continue;
      const meta = (doc.metadata as Record<string, unknown>) || {};
      const expectedSubType = String(meta.idType || meta.proofType || meta.regType || "") || null;
      const docNumber = doc.documentNumber ? String(doc.documentNumber).trim() : null;
      const check = await validateStorageDocumentWithAi({
        admin: c.admin,
        bucket: "vendor-certificates",
        storagePath: sp,
        expectedType: docType,
        expectedSubType,
        expectedDetails: {
          ...baseExpectedDetails,
          documentNumber: docNumber,
          panNumber: docType === "pan" ? (docNumber || baseExpectedDetails.panNumber) : baseExpectedDetails.panNumber,
          gstin: docType === "business_details" || docType === "gst_certificate" ? (docNumber || baseExpectedDetails.gstin) : baseExpectedDetails.gstin,
          bankName: meta.bankName ? String(meta.bankName) : null,
          bankAccountNumber: meta.accountNumber ? String(meta.accountNumber) : (docType === "bank_details" ? docNumber : null),
          bankIfsc: meta.ifsc ? String(meta.ifsc) : null,
          premisesOwnerName: meta.premisesOwnerName ? String(meta.premisesOwnerName) : baseExpectedDetails.premisesOwnerName,
        },
        fileName: doc.fileName ? String(doc.fileName) : null,
      });
      if (check.status === "invalid_document") {
        return NextResponse.json({ error: check.reason, validation: check, invalidDocumentType: docType }, { status: 422 });
      }
      validationByKey.set(sp, {
        status: check.status,
        statusLabel: check.statusLabel,
        detectedLabel: check.detectedLabel,
        evaluatedAt: serverTimestamp,
      });
    }

    const adminReviewNeeded = requiresAdminSpecialReview(vendorType, premisesOwnership);
    let planId: string | null = null;
    if (selectedPlanCode) {
      const planRow = await c.admin.from("vendor_plans").select("id").eq("code", selectedPlanCode).maybeSingle();
      planId = planRow.data?.id ? String(planRow.data.id) : null;
    }

    // 2. Insert vendor record with verified terms acceptance & server-generated timestamp
    const resolvedLogoUrl = body.logoUrl ? String(body.logoUrl) : body.logo_url ? String(body.logo_url) : (p0UpgradeContext?.prefill.logoUrl || null);
    const resolvedBannerUrl = body.bannerUrl ? String(body.bannerUrl) : body.banner_url ? String(body.banner_url) : (p0UpgradeContext?.prefill.bannerUrl || null);
    const resolvedBusinessImageUrl = p0UpgradeContext?.prefill.businessImageUrl || null;
    const resolvedProductImageUrl = p0UpgradeContext?.prefill.productImageUrl || null;
    const baseVendorPayload: Record<string, unknown> = {
      owner_id: targetUserId,
      name: tradeName || businessName,
      category,
      locality: address,
      address,
      latitude: body.latitude != null ? Number(body.latitude) : null,
      longitude: body.longitude != null ? Number(body.longitude) : null,
      service_radius_km: body.radiusKm != null ? Number(body.radiusKm) : 5,
      delivery_enabled: isCityWideBrand ? true : body.delivery !== false,
      pickup_enabled: isCityWideBrand ? false : body.pickup !== false,
      store_open_today: false,
      verification_status: "submitted",
      operational_status: "inactive",
      marketplace_visible: false,
      terms_accepted: true,
      terms_version: termsVersion,
      terms_accepted_at: serverTimestamp,
      terms_document_reference: termsDocRef,
      ...(planId ? { plan_id: planId } : {}),
      ...(resolvedLogoUrl ? { logo_url: resolvedLogoUrl } : {}),
      ...(resolvedBannerUrl ? { banner_url: resolvedBannerUrl } : {}),
      ...(resolvedBusinessImageUrl ? { business_image_url: resolvedBusinessImageUrl } : {}),
      ...(resolvedProductImageUrl ? { product_image_url: resolvedProductImageUrl } : {}),
      ...(body.bio ? { description: String(body.bio) } : body.description ? { description: String(body.description) } : {}),
      ...(body.operatingHours ? { operating_hours: body.operatingHours } : {}),
    };
    const billingCycle = normalizeBillingCycle(body.billingCycle ? String(body.billingCycle) : null);
    const enhancedVendorPayload: Record<string, unknown> = {
      ...baseVendorPayload,
      legal_business_name: legalBusinessName,
      trade_name: tradeName,
      vendor_type: vendorType,
      business_entity: businessEntity,
      gst_registered: gstRegistered,
      admin_review_required: adminReviewNeeded,
      admin_review_status: adminReviewNeeded ? "pending" : "not_required",
      onboarding_status: "submitted_for_verification",
      billing_cycle: billingCycle,
      ...(p0UpgradeContext ? {
        upgraded_from_p0_vendor_id: p0UpgradeContext.p0VendorId,
        p0_upgrade_invitation_id: p0UpgradeContext.invitationId,
      } : {}),
      ...(fixedDeliveryCharge !== null ? { fixed_delivery_charge: fixedDeliveryCharge } : {}),
      ...(serviceArea ? { service_area: serviceArea } : {}),
    };

    let vendorInsert = await c.admin.from("vendors").insert(enhancedVendorPayload).select("id").single();
    if (vendorInsert.error && /legal_business_name|trade_name|vendor_type|business_entity|gst_registered|admin_review|fixed_delivery_charge|service_area|billing_cycle|upgraded_from_p0_vendor_id|p0_upgrade_invitation_id|business_image_url|product_image_url/i.test(vendorInsert.error.message || "")) {
      const strippedBase = { ...baseVendorPayload };
      if (/business_image_url|product_image_url/i.test(vendorInsert.error.message || "")) {
        delete strippedBase.business_image_url;
        delete strippedBase.product_image_url;
      }
      vendorInsert = await c.admin.from("vendors").insert(strippedBase).select("id").single();
    }

    if (vendorInsert.error || !vendorInsert.data) {
      return NextResponse.json(
        { error: vendorInsert.error?.message || "Failed to create vendor record." },
        { status: 500 }
      );
    }

    const vendorId = vendorInsert.data.id as string;

    // 2b. Persist private onboarding compliance profile (never exposed to customers)
    const baseComplianceProfile: Record<string, unknown> = {
      vendor_id: vendorId,
      legal_business_name: legalBusinessName,
      trade_name: tradeName,
      vendor_type: vendorType,
      business_entity: businessEntity,
      authorised_rep_name: body.ownerName ? String(body.ownerName).trim() : null,
      authorised_rep_designation: body.ownerRole ? String(body.ownerRole).trim() : null,
      business_email: businessEmailRaw || authData.user.email || null,
      contact_phone: body.phone ? String(body.phone).trim() : null,
      phone_verified: body.phoneVerified === true,
      whatsapp_number: body.whatsappNumber ? String(body.whatsappNumber).trim() : null,
      whatsapp_same_as_phone: body.whatsappSameAsPhone === true,
      registered_address: registeredAddress,
      principal_address: address,
      same_as_registered_address: sameAsRegisteredAddress,
      premises_ownership: premisesOwnership,
      premises_owner_name: body.premisesOwnerName ? String(body.premisesOwnerName).trim() : null,
      premises_owner_relation: body.premisesOwnerRelation ? String(body.premisesOwnerRelation).trim() : null,
      gst_registered: gstRegistered,
      gstin: gstRegistered ? gstin : null,
      gst_enrolment_eligible: !gstRegistered && gstEnrolmentEligible,
      gst_enrolment_number: !gstRegistered && gstEnrolmentEligible && gstEnrolmentNumber ? gstEnrolmentNumber : null,
      gst_unregistered_declaration: !gstRegistered && gstUnregisteredDeclaration,
      fssai_licence_type: body.fssaiLicenceType ? String(body.fssaiLicenceType).trim() : null,
      fssai_business_name: body.fssaiBusinessName ? String(body.fssaiBusinessName).trim() : null,
      fssai_premises_address: body.fssaiPremisesAddress ? String(body.fssaiPremisesAddress).trim() : null,
      fssai_food_activity: body.fssaiFoodActivity ? String(body.fssaiFoodActivity).trim() : null,
      rep_kyc_type: body.repKycType ? String(body.repKycType).trim() : null,
      admin_review_required: adminReviewNeeded,
      admin_review_status: adminReviewNeeded ? "pending" : "not_required",
      updated_at: serverTimestamp,
    };
    const extendedComplianceProfile: Record<string, unknown> = {
      ...baseComplianceProfile,
      authorised_rep_mobile: repMobileRaw || null,
      authorised_rep_email: repEmailRaw || null,
      gst_supply_type: gstSupplyType,
      address_fssai_confirmed: body.addressFssaiConfirmed === true,
      retention_policy_version: "1.0",
      ...(fixedDeliveryCharge !== null ? { fixed_delivery_charge: fixedDeliveryCharge } : {}),
      ...(serviceArea ? { service_area: serviceArea } : {}),
    };
    const cpUpsert = await c.admin
      .from("vendor_compliance_profiles")
      .upsert(extendedComplianceProfile, { onConflict: "vendor_id" });
    if (cpUpsert.error && /authorised_rep_mobile|gst_supply_type|address_fssai_confirmed|retention_policy_version|fixed_delivery_charge|service_area/i.test(cpUpsert.error.message || "")) {
      await c.admin
        .from("vendor_compliance_profiles")
        .upsert(baseComplianceProfile, { onConflict: "vendor_id" })
        .then(() => null, () => null);
    }

    // 3. Insert compliance documents with explicit document_status = 'uploaded'
    let fssaiInserted = false;
    for (const doc of rawDocuments) {
      const docType = String(doc.documentType || "document");
      if (docType === "food_certificate") fssaiInserted = true;
      const meta = (doc.metadata as Record<string, unknown>) || {};
      const isAadhaarDoc = meta.idType === "Aadhaar Card" || meta.proofType === "Aadhaar Card" || meta.maskedAadhaar === true;
      const hideAddressRef = docType === "address_proof" && !shouldShowAddressProofRef(premisesOwnership || undefined, typeof meta.proofType === "string" ? meta.proofType : undefined);
      const rawDocNum = hideAddressRef ? null : (doc.documentNumber ? String(doc.documentNumber).trim() : null);
      const safeDocNum = rawDocNum && isAadhaarDoc ? maskAadhaarForStorage(rawDocNum) : rawDocNum;
      const sp = String(doc.storagePath || "pending-upload");
      const aiVal = validationByKey.get(sp);
      const docPayload: Record<string, unknown> = {
        vendor_id: vendorId,
        document_type: docType,
        document_number: safeDocNum,
        storage_path: sp,
        file_name: doc.fileName ? String(doc.fileName) : null,
        file_size: typeof doc.fileSize === "number" ? doc.fileSize : null,
        mime_type: "application/pdf",
        expiry_date: doc.expiryDate ? String(doc.expiryDate) : null,
        verification_status: "submitted",
        document_status: "uploaded",
        metadata: {
          ...(isAadhaarDoc ? { ...meta, maskedAadhaar: true } : meta),
          ...(aiVal ? { ai_validation: aiVal } : {}),
        },
      };
      const ins = await c.admin.from("vendor_documents").insert(docPayload);
      if (ins.error && /document_status/i.test(ins.error.message || "")) {
        delete docPayload.document_status;
        await c.admin.from("vendor_documents").insert(docPayload);
      }
    }

    // Insert FSSAI document if not already inserted from documents array
    if (!fssaiInserted && fssaiNumber) {
      const reusedFssai = verifiedReusedDocsByType.get("food_certificate")?.sourceDoc;
      const effectiveCertPath = certificateStoragePath || String(reusedFssai?.storage_path || "pending-upload");
      const isReusedCert = !certificateStoragePath && Boolean(reusedFssai?.storage_path);
      const fssaiPayload: Record<string, unknown> = {
        vendor_id: vendorId,
        document_type: "food_certificate",
        document_number: fssaiNumber,
        storage_path: effectiveCertPath,
        file_name: certificateStoragePath ? (certificateStoragePath.split("/").pop() || "fssai-certificate.pdf") : (reusedFssai?.file_name || "fssai-certificate.pdf"),
        file_size: reusedFssai?.file_size ?? null,
        mime_type: "application/pdf",
        expiry_date: expiryDate,
        verification_status: isReusedCert ? "verified" : "submitted",
        document_status: isReusedCert ? "verified" : "uploaded",
        ...(isReusedCert ? {
          review_remark: "Carried forward from verified Taster profile",
          reviewed_by: reusedFssai?.reviewed_by || null,
          reviewed_at: reusedFssai?.reviewed_at || serverTimestamp,
        } : {}),
        metadata: {
          licenceType: body.fssaiLicenceType ? String(body.fssaiLicenceType).trim() : null,
          businessName: body.fssaiBusinessName ? String(body.fssaiBusinessName).trim() : null,
          premisesAddress: body.fssaiPremisesAddress ? String(body.fssaiPremisesAddress).trim() : null,
          foodActivity: body.fssaiFoodActivity ? String(body.fssaiFoodActivity).trim() : null,
          ...(isReusedCert && p0UpgradeContext ? {
            reused_from_p0_document_id: reusedFssai?.id,
            reused_from_p0_vendor_id: p0UpgradeContext.p0VendorId,
          } : {}),
          ...(validationByKey.get(certificateStoragePath) ? { ai_validation: validationByKey.get(certificateStoragePath) } : {}),
        },
      };
      const ins = await c.admin.from("vendor_documents").insert(fssaiPayload);
      if (ins.error && /document_status|review_remark|reviewed_by|reviewed_at/i.test(ins.error.message || "")) {
        delete fssaiPayload.document_status;
        delete fssaiPayload.review_remark;
        delete fssaiPayload.reviewed_by;
        delete fssaiPayload.reviewed_at;
        await c.admin.from("vendor_documents").insert(fssaiPayload);
      }
    }

    // 3b. Carry forward remaining verified Taster documents that were not re-uploaded fresh
    for (const [docType, reused] of verifiedReusedDocsByType.entries()) {
      if (docType === "food_certificate" || uploadedDocTypeSet.has(docType)) continue;
      const src = reused.sourceDoc;
      const mergedMeta: Record<string, unknown> = {
        ...((src.metadata as Record<string, unknown>) || {}),
        ...(reused.clientMeta || {}),
        reused_from_p0_document_id: src.id,
        reused_from_p0_vendor_id: p0UpgradeContext?.p0VendorId,
      };
      const isAadhaarDoc = mergedMeta.idType === "Aadhaar Card" || mergedMeta.proofType === "Aadhaar Card" || mergedMeta.maskedAadhaar === true;
      const rawNum = reused.clientNumber != null && reused.clientNumber.trim() ? reused.clientNumber.trim() : (src.document_number ? String(src.document_number) : null);
      const safeDocNum = rawNum && isAadhaarDoc ? maskAadhaarForStorage(rawNum) : rawNum;
      const reusedPayload: Record<string, unknown> = {
        vendor_id: vendorId,
        document_type: docType,
        document_number: safeDocNum,
        storage_path: String(src.storage_path),
        file_name: src.file_name ? String(src.file_name) : null,
        file_size: typeof src.file_size === "number" ? src.file_size : null,
        mime_type: String(src.mime_type || "application/pdf"),
        expiry_date: reused.clientExpiry || (src.expiry_date ? String(src.expiry_date) : null),
        verification_status: "verified",
        document_status: "verified",
        review_remark: "Carried forward from verified Taster profile",
        reviewed_by: src.reviewed_by || null,
        reviewed_at: src.reviewed_at || serverTimestamp,
        metadata: isAadhaarDoc ? { ...mergedMeta, maskedAadhaar: true } : mergedMeta,
      };
      const ins = await c.admin.from("vendor_documents").insert(reusedPayload);
      if (ins.error && /document_status|review_remark|reviewed_by|reviewed_at/i.test(ins.error.message || "")) {
        delete reusedPayload.document_status;
        delete reusedPayload.review_remark;
        delete reusedPayload.reviewed_by;
        delete reusedPayload.reviewed_at;
        await c.admin.from("vendor_documents").insert(reusedPayload);
      }
    }

    // 4. Link profile, draft, upgrade invitation & agreement records to the newly created subscription vendor
    await Promise.all([
      c.admin.from("profiles").update({ vendor_id: vendorId }).eq("id", targetUserId),
      c.admin.from("vendor_onboarding_drafts").update({ vendor_id: vendorId, onboarding_status: "submitted_for_verification", updated_at: serverTimestamp }).eq("user_id", targetUserId).then(() => null, () => null),
      c.admin.from("vendor_agreement_records").update({ vendor_id: vendorId }).eq("user_id", targetUserId).is("vendor_id", null).then(() => null, () => null),
      ...(p0UpgradeContext ? [
        c.admin
          .from("p0_upgrade_invitations")
          .update({
            status: "onboarding_submitted",
            target_vendor_id: vendorId,
            updated_at: serverTimestamp,
          })
          .eq("id", p0UpgradeContext.invitationId)
          .then(() => null, () => null),
      ] : []),
    ]);

    // 5. Explicitly log terms acceptance in history table + notify Operations
    await c.admin.from("vendor_terms_acceptances").insert({
      vendor_id: vendorId,
      user_id: targetUserId,
      terms_version: termsVersion,
      terms_accepted: true,
      terms_accepted_at: serverTimestamp,
      terms_document_reference: termsDocRef,
    });

    const { data: opsStaff } = await c.admin.from("profiles").select("id,role").in("role", ["operations", "admin"]);
    if (opsStaff?.length) {
      await c.admin.from("notifications").insert(
        opsStaff.map((staff) => ({
          recipient_id: staff.id,
          kind: "vendor_onboarding",
          title: p0UpgradeContext
            ? "Taster upgrade onboarding submitted"
            : adminReviewNeeded
              ? "New vendor onboarding (Admin review required)"
              : "New vendor application submitted",
          body: p0UpgradeContext
            ? `${tradeName || businessName} (${p0UpgradeContext.targetPlanName} upgrade) submitted full onboarding compliance documents for verification. Existing Taster listing stays live until activation.`
            : `${tradeName || businessName}${vendorType ? ` (${vendorType}${businessEntity ? ` · ${businessEntity}` : ""})` : ""} submitted onboarding documents for verification.`,
          entity_type: "vendor",
          entity_id: vendorId,
        }))
      ).then(() => null, () => null);
    }

    return NextResponse.json(
      {
        ok: true,
        vendorId,
        termsAccepted: true,
        termsVersion,
        termsAcceptedAt: serverTimestamp,
      },
      { status: 201 }
    );
  }

  return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
}


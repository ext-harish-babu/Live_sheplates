/**
 * Shared types, document specifications, binary signature checks, and client API helpers
 * for AI-powered vendor document validation across Onboarding, Verification, Profile Updates,
 * Agreement Upload, and P0 Connect Vendors.
 */

export type DocumentValidationStatus =
  | "validating"
  | "accepted"
  | "invalid_document"
  | "manual_verification_required";

export type DocumentValidationSpec = {
  canonicalType: string;
  label: string;
  expectedSignals: string;
  acceptedExamples: string[];
  allowImages?: boolean;
};

export type ExpectedVendorDocumentDetails = {
  businessName?: string | null;
  legalBusinessName?: string | null;
  tradeName?: string | null;
  ownerName?: string | null;
  representativeName?: string | null;
  fssaiNumber?: string | null;
  fssaiBusinessName?: string | null;
  fssaiPremisesAddress?: string | null;
  panNumber?: string | null;
  gstin?: string | null;
  documentNumber?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankIfsc?: string | null;
  address?: string | null;
  premisesOwnerName?: string | null;
  expiryDate?: string | null;
};

export function sanitizeExpectedDocumentDetails(
  raw: unknown,
): ExpectedVendorDocumentDetails | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const clean = (key: keyof ExpectedVendorDocumentDetails, maxLen = 200): string | undefined => {
    const val = src[key];
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim().replace(/\s+/g, " ").slice(0, maxLen);
    return trimmed ? trimmed : undefined;
  };
  const out: ExpectedVendorDocumentDetails = {
    businessName: clean("businessName", 160),
    legalBusinessName: clean("legalBusinessName", 160),
    tradeName: clean("tradeName", 160),
    ownerName: clean("ownerName", 120),
    representativeName: clean("representativeName", 120),
    fssaiNumber: clean("fssaiNumber", 30),
    fssaiBusinessName: clean("fssaiBusinessName", 160),
    fssaiPremisesAddress: clean("fssaiPremisesAddress", 320),
    panNumber: clean("panNumber", 20),
    gstin: clean("gstin", 25),
    documentNumber: clean("documentNumber", 50),
    bankName: clean("bankName", 120),
    bankAccountNumber: clean("bankAccountNumber", 32),
    bankIfsc: clean("bankIfsc", 20),
    address: clean("address", 320),
    premisesOwnerName: clean("premisesOwnerName", 140),
    expiryDate: clean("expiryDate", 20),
  };
  const filtered = Object.fromEntries(
    Object.entries(out).filter(([, v]) => Boolean(v)),
  ) as ExpectedVendorDocumentDetails;
  return Object.keys(filtered).length > 0 ? filtered : null;
}

export type DocumentValidationResult = {
  status: DocumentValidationStatus;
  statusLabel: "Validating" | "Accepted" | "Invalid Document" | "Manual Verification Required";
  expectedType: string;
  expectedLabel: string;
  detectedType: string;
  detectedLabel: string;
  confidence: number;
  isReadable: boolean;
  matchesExpected: boolean;
  canProceed: boolean;
  aiEvaluated: boolean;
  detailsVerified?: boolean;
  mismatchedFields?: string[];
  reason: string;
  advisoryNote: string;
};

export const DOCUMENT_VALIDATION_STATUS_LABELS: Record<
  DocumentValidationStatus,
  DocumentValidationResult["statusLabel"]
> = {
  validating: "Validating",
  accepted: "Accepted",
  invalid_document: "Invalid Document",
  manual_verification_required: "Manual Verification Required",
};

export const MAX_DOCUMENT_VALIDATION_BYTES = 15 * 1024 * 1024;

/**
 * Resolve the expected AI classification rules for any uploaded document key + sub-type.
 */
export function resolveDocumentValidationSpec(
  expectedType: string,
  expectedSubType?: string | null,
): DocumentValidationSpec {
  const key = expectedType.trim().toLowerCase();
  const sub = String(expectedSubType || "").trim();

  if (key === "pan" || key === "pan_card") {
    return {
      canonicalType: "pan_card",
      label: "PAN Card",
      expectedSignals: "Income Tax Department Permanent Account Number (PAN) card with 10-character alphanumeric PAN format, holder name, and official PAN card layout (personal or business/entity PAN).",
      acceptedExamples: ["Income Tax PAN Card", "e-PAN PDF"],
    };
  }

  if (key === "government_id" || key === "aadhaar") {
    if (/pan/i.test(sub)) {
      return {
        canonicalType: "pan_card",
        label: "Authorised Representative PAN Card",
        expectedSignals: "Individual Permanent Account Number (PAN) card of the authorised representative issued by Income Tax Department of India.",
        acceptedExamples: ["Personal PAN Card", "e-PAN PDF"],
      };
    }
    if (/aadhaar/i.test(sub) || key === "aadhaar") {
      return {
        canonicalType: "aadhaar_card",
        label: "Aadhaar Card / Government ID",
        expectedSignals: "UIDAI Aadhaar card (masked or regular e-Aadhaar) or valid Indian Government photo ID.",
        acceptedExamples: ["Masked Aadhaar PDF", "e-Aadhaar"],
      };
    }
    return {
      canonicalType: "government_id",
      label: sub ? `Government ID (${sub})` : "Aadhaar Card / Government ID",
      expectedSignals: "Official government-issued photo identification document such as Aadhaar Card, Passport, Voter ID (EPIC), Driving License, or Personal PAN Card showing holder identity.",
      acceptedExamples: ["Passport", "Voter ID", "Driving License", "Personal PAN Card", "Masked Aadhaar Card"],
    };
  }

  if (key === "food_certificate" || key === "fssai") {
    return {
      canonicalType: "fssai_certificate",
      label: "FSSAI Certificate",
      expectedSignals: "Food Safety and Standards Authority of India (FSSAI / FoSCoS) Registration Certificate or Licence (Form B / Form C / Registration Certificate) with 14-digit FSSAI number, FBO name, premises address, and validity.",
      acceptedExamples: ["FSSAI Registration Certificate", "FSSAI State/Central/E-Commerce Licence"],
    };
  }

  if (key === "gst_certificate" || (key === "business_details" && (!sub || /gst/i.test(sub)))) {
    return {
      canonicalType: "gst_certificate",
      label: "GST Registration Certificate",
      expectedSignals: "Goods and Services Tax (GST) Registration Certificate (Form GST REG-06) showing 15-character GSTIN, Legal Name, Trade Name, and Principal Place of Business.",
      acceptedExamples: ["Form GST REG-06", "GST Registration Certificate"],
    };
  }

  if (key === "bank_details" || key === "bank_proof") {
    return {
      canonicalType: "bank_proof",
      label: "Bank Proof",
      expectedSignals: "Official bank account proof such as a cancelled cheque leaf, bank passbook front page, or bank account statement showing account holder/business name, IFSC, and bank details.",
      acceptedExamples: ["Cancelled Cheque", "Bank Passbook", "Bank Statement"],
    };
  }

  if (key === "rent_lease_agreement" || (/rent|lease|occupancy|shared|co-working/i.test(sub) && (key === "address_proof" || key === "premises_supporting_proof"))) {
    return {
      canonicalType: "rent_lease_agreement",
      label: sub || "Rent / Lease Agreement",
      expectedSignals: "Executed Rent Agreement, Lease Agreement, or Premises Occupancy/Co-working Agreement between landlord/licensor and tenant/vendor specifying the premises address and signatures.",
      acceptedExamples: ["Rent Agreement", "Rental Agreement", "Commercial Lease Agreement", "Occupancy Agreement"],
    };
  }

  if (key === "address_proof" || key === "premises_supporting_proof") {
    if (/gst/i.test(sub)) {
      return resolveDocumentValidationSpec("gst_certificate", sub);
    }
    if (/aadhaar/i.test(sub)) {
      return resolveDocumentValidationSpec("government_id", sub);
    }
    if (sub === "Gas Bill") {
      return {
        canonicalType: "address_proof",
        label: "Address Proof (Gas Bill)",
        expectedSignals: "Gas supplier bill showing the consumer or account number and the gas supply address.",
        acceptedExamples: ["Gas Bill", "Piped Natural Gas Bill"],
      };
    }
    return {
      canonicalType: "address_proof",
      label: sub ? `Address Proof (${sub})` : "Address Proof",
      expectedSignals: "Official address or premises occupancy document such as Electricity Bill, Water Bill, Property Tax Receipt, Rent/Lease Agreement, GST Certificate, Owner Consent Letter, or Masked Aadhaar showing premises address.",
      acceptedExamples: ["Electricity Bill", "Water Bill", "Property Tax Receipt", "Rent / Lease Agreement", "GST Certificate", "Owner Consent Letter"],
    };
  }

  if (key === "udyam_certificate" || (key === "entity_proof" && /udyam|msme/i.test(sub))) {
    return {
      canonicalType: "udyam_certificate",
      label: "Udyam Registration Certificate",
      expectedSignals: "Ministry of MSME Udyam Registration Certificate showing UDYAM registration number, enterprise name, major activity, and classification.",
      acceptedExamples: ["Udyam Registration Certificate"],
    };
  }

  if (key === "partnership_deed" || (key === "entity_proof" && /partnership/i.test(sub))) {
    return {
      canonicalType: "partnership_deed",
      label: sub || "Partnership Deed",
      expectedSignals: "Executed Partnership Deed or Registrar of Firms Registration Certificate naming partners, firm name, and business terms.",
      acceptedExamples: ["Partnership Deed", "Firm Registration Certificate"],
    };
  }

  if (key === "entity_proof" || key === "business_details") {
    return {
      canonicalType: "entity_proof",
      label: sub || "Business / Entity Registration Certificate",
      expectedSignals: "Official business identity/registration document such as Udyam Certificate, Shop & Establishment Registration, Trade Licence, Partnership Deed, GST Registration Certificate, or Firm Registration Certificate.",
      acceptedExamples: ["Udyam Certificate", "Shop & Establishment Certificate", "Trade Licence", "Partnership Deed", "GST Certificate"],
    };
  }

  if (key === "llp_agreement" || (key === "entity_incorporation" && /llp agreement/i.test(sub))) {
    return {
      canonicalType: "llp_agreement",
      label: "LLP Agreement",
      expectedSignals: "Executed Limited Liability Partnership (LLP) Agreement stamped/signed by designated partners or Form 3 LLP incorporation filing.",
      acceptedExamples: ["LLP Agreement"],
    };
  }

  if (key === "certificate_of_incorporation" || key === "entity_incorporation") {
    return {
      canonicalType: "certificate_of_incorporation",
      label: sub || "Certificate of Incorporation",
      expectedSignals: "Ministry of Corporate Affairs (MCA / ROC) Certificate of Incorporation showing CIN/LLPIN, company/LLP name, and date of incorporation (or LLP Agreement if selected).",
      acceptedExamples: ["MCA Certificate of Incorporation", "LLP Certificate of Incorporation", "LLP Agreement"],
    };
  }

  if (key === "entity_moa") {
    return {
      canonicalType: "moa",
      label: "Memorandum of Association (MOA)",
      expectedSignals: "Company Memorandum of Association (MOA / SPICe+ e-MOA INC-33) listing company name, registered office state, objects clause, and subscribers.",
      acceptedExamples: ["MOA", "e-MOA (Form INC-33)"],
    };
  }

  if (key === "entity_aoa") {
    return {
      canonicalType: "aoa",
      label: "Articles of Association (AOA)",
      expectedSignals: "Company Articles of Association (AOA / SPICe+ e-AOA INC-34) listing governance articles, director powers, and subscribers.",
      acceptedExamples: ["AOA", "e-AOA (Form INC-34)"],
    };
  }

  if (key === "rep_authorisation") {
    return {
      canonicalType: "authorisation_document",
      label: "Authorisation Documents",
      expectedSignals: "Board Resolution, Partner Consent Letter, or Power of Attorney authorising the representative to sign and operate the business account.",
      acceptedExamples: ["Board Resolution", "Partner Authorisation Letter", "Signatory Consent"],
    };
  }

  if (key === "vendor_partnership_agreement" || key === "partnership_agreement" || key === "vendor_agreement") {
    return {
      canonicalType: "vendor_partnership_agreement",
      label: "Vendor Partnership Agreement",
      expectedSignals: "Signed Sheplates Vendor Partnership Agreement (or commercial vendor agreement pages bearing signatures, business name, and agreement clauses).",
      acceptedExamples: ["Signed Vendor Partnership Agreement PDF", "Scanned/Photographed Signed Agreement"],
      allowImages: true,
    };
  }

  return {
    canonicalType: "compliance_document",
    label: sub || "Compliance Document",
    expectedSignals: "Readable official compliance or identity document.",
    acceptedExamples: ["Official Compliance PDF"],
  };
}

/** Verify PDF header bytes (%PDF-) inside the first 1 KB and ensure non-trivial payload. */
export function hasValidPdfSignature(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 16) return false;
  const headerSlice = bytes.subarray(0, Math.min(bytes.length, 1024));
  const text = new TextDecoder("latin1").decode(headerSlice);
  return text.includes("%PDF-");
}

/** Verify PNG / JPEG / WebP binary magic header bytes. */
export function hasValidImageSignature(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** Client-side call to /api/document-validate for immediate AI validation feedback. */
export async function requestDocumentValidation(input: {
  file: File;
  expectedType: string;
  expectedSubType?: string | null;
  expectedDetails?: ExpectedVendorDocumentDetails | null;
  accessToken?: string | null;
}): Promise<DocumentValidationResult> {
  const spec = resolveDocumentValidationSpec(input.expectedType, input.expectedSubType);

  if (input.file.size <= 0 || /^blank[._-]/i.test(input.file.name)) {
    return {
      status: "invalid_document",
      statusLabel: "Invalid Document",
      expectedType: spec.canonicalType,
      expectedLabel: spec.label,
      detectedType: "empty_or_blank",
      detectedLabel: "Empty / Blank File",
      confidence: 1,
      isReadable: false,
      matchesExpected: false,
      canProceed: false,
      aiEvaluated: false,
      reason: `The uploaded file "${input.file.name}" is empty or blank. Please upload a valid ${spec.label}.`,
      advisoryNote: "AI validation only pre-screens uploaded files and does not replace Operations review.",
    };
  }

  let token = input.accessToken ?? null;
  if (!token && typeof window !== "undefined") {
    try {
      const { getAccessToken } = await import("@/lib/supabase");
      token = await getAccessToken();
    } catch {
      token = null;
    }
  }

  // If no auth token (e.g. demo/unauthenticated browser preview), perform local binary verification gracefully.
  if (!token) {
    const bytes = new Uint8Array(await input.file.slice(0, 1024).arrayBuffer());
    const looksLikePdf = input.file.type === "application/pdf" || input.file.name.toLowerCase().endsWith(".pdf");
    const validBinary = looksLikePdf
      ? hasValidPdfSignature(bytes)
      : spec.allowImages
        ? Boolean(hasValidImageSignature(bytes))
        : false;

    if (!validBinary) {
      return {
        status: "invalid_document",
        statusLabel: "Invalid Document",
        expectedType: spec.canonicalType,
        expectedLabel: spec.label,
        detectedType: "corrupted_or_unsupported",
        detectedLabel: "Unreadable or Unsupported Format",
        confidence: 1,
        isReadable: false,
        matchesExpected: false,
        canProceed: false,
        aiEvaluated: false,
        reason: `The file "${input.file.name}" appears corrupted or does not match the required ${spec.allowImages ? "PDF/image" : "PDF"} format for ${spec.label}.`,
        advisoryNote: "AI validation only pre-screens uploaded files and does not replace Operations review.",
      };
    }

    return {
      status: "manual_verification_required",
      statusLabel: "Manual Verification Required",
      expectedType: spec.canonicalType,
      expectedLabel: spec.label,
      detectedType: "pending_manual_review",
      detectedLabel: spec.label,
      confidence: 0,
      isReadable: true,
      matchesExpected: true,
      canProceed: true,
      aiEvaluated: false,
      reason: `${spec.label} binary format verified. Marked for Manual Verification Required by Operations.`,
      advisoryNote: "Operations performs final verification and approval.",
    };
  }

  const form = new FormData();
  form.append("file", input.file);
  form.append("expectedType", input.expectedType);
  if (input.expectedSubType) form.append("expectedSubType", input.expectedSubType);
  const sanitizedDetails = sanitizeExpectedDocumentDetails(input.expectedDetails);
  if (sanitizedDetails) form.append("expectedDetails", JSON.stringify(sanitizedDetails));

  const response = await fetch("/api/document-validate", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });

  const payload = (await response.json().catch(() => ({}))) as {
    validation?: DocumentValidationResult;
    error?: string;
  };

  if (payload.validation) return payload.validation;
  if (!response.ok) {
    return {
      status: response.status === 400 || response.status === 413 || response.status === 422 ? "invalid_document" : "manual_verification_required",
      statusLabel: response.status === 400 || response.status === 413 || response.status === 422 ? "Invalid Document" : "Manual Verification Required",
      expectedType: spec.canonicalType,
      expectedLabel: spec.label,
      detectedType: "validation_fallback",
      detectedLabel: "Check Required",
      confidence: 0,
      isReadable: response.status !== 400 && response.status !== 422,
      matchesExpected: response.status !== 400 && response.status !== 422,
      canProceed: response.status !== 400 && response.status !== 413 && response.status !== 422,
      aiEvaluated: false,
      reason: payload.error || `Could not complete automated check for ${spec.label}; flagged for Manual Verification Required.`,
      advisoryNote: "Operations performs final verification and approval.",
    };
  }

  return {
    status: "manual_verification_required",
    statusLabel: "Manual Verification Required",
    expectedType: spec.canonicalType,
    expectedLabel: spec.label,
    detectedType: "unconfirmed",
    detectedLabel: spec.label,
    confidence: 0,
    isReadable: true,
    matchesExpected: true,
    canProceed: true,
    aiEvaluated: false,
    reason: `Automated classification was inconclusive for ${spec.label}. Flagged for Manual Verification Required.`,
    advisoryNote: "Operations performs final verification and approval.",
  };
}

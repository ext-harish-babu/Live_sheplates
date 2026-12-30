/**
 * Vendor onboarding compliance documents: which documents exist, what each one asks for, and the checks that run
 * before anything is uploaded. Pure (no network, no React), so the rules are easy to test.
 *
 * Required to submit: the Food Safety Certificate (FSSAI), the PAN card, a Government ID proof, an Address proof and the Bank details.
 * The catalogue is optional. The GST certificate is asked separately ("Are you GST-registered?") and is stored as business_details.
 * Every document must be a PDF. The numbers a vendor types (PAN, bank account, registration) are stored with the
 * document in vendor_documents, which only the vendor and Operations/Super Admin can read, never on the public vendor row.
 */

export type VendorComplianceDocType =
  | "food_certificate"
  | "pan"
  | "government_id"
  | "address_proof"
  | "premises_supporting_proof"
  | "bank_details"
  | "business_details"
  | "entity_proof"
  | "entity_incorporation"
  | "entity_moa"
  | "entity_aoa"
  | "rep_authorisation"
  | "product_information";
export type OptionalComplianceKey = Exclude<VendorComplianceDocType, "food_certificate">;

export type VendorComplianceDocument = {
  id?: string;
  documentType: VendorComplianceDocType;
  title: string;
  documentNumber?: string;
  fileName?: string;
  fileSize?: number;
  storagePath?: string;
  expiryDate?: string;
  verificationStatus?: string;
  documentStatus?: "uploaded" | "under_review" | "verified" | "rejected";
  reviewRemark?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  accessRevokedAt?: string;
  accessRestricted?: boolean;
  metadata?: Record<string, unknown>;
  isHistory?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export const VENDOR_TERMS_VERSION = "1.0";
export const VENDOR_TERMS_PDF = "/api/docs/sheplates-vendor-terms-v1.0.pdf"; // served inline (a PDF opens in the tab)
export const VENDOR_TERMS_EFFECTIVE = "7 October 2026";
export const MAX_COMPLIANCE_PDF_BYTES = 15 * 1024 * 1024;

export const GOV_ID_TYPES = ["Passport", "Voter ID", "Driving License", "PAN Card (Personal KYC)", "Aadhaar Card"] as const;
export const OWNED_ADDRESS_PROOF_TYPES = ["Electricity Bill", "Water Bill", "Gas Bill", "Property Tax Receipt", "Local Government Premises Record", "GST Registration Certificate"] as const;
export const RENTED_ADDRESS_PROOF_TYPES = ["Rental Agreement", "Lease Agreement"] as const;
export const SHARED_ADDRESS_PROOF_TYPES = ["Occupancy Agreement", "Shared Premises Agreement", "Co-working Membership Agreement"] as const;
export const ADDRESS_PROOF_TYPES = ["Electricity Bill", "Water Bill", "Rent Agreement", "Property Tax Receipt", "Occupancy Agreement", "GST Registration Certificate", "Aadhaar Card"] as const;

export function addressProofChoices(ownership: string | undefined, gstRegistered: boolean): readonly string[] {
  if (ownership === "Rented / Leased") return RENTED_ADDRESS_PROOF_TYPES;
  const choices: readonly string[] = ownership === "Other / Third-party or Shared Premises" ? SHARED_ADDRESS_PROOF_TYPES
    : ownership === "Owned" ? OWNED_ADDRESS_PROOF_TYPES : ADDRESS_PROOF_TYPES;
  return gstRegistered && !choices.includes("GST Registration Certificate")
    ? [...choices, "GST Registration Certificate"] : choices;
}

export const RENTED_SUPPORTING_PROOF_TYPES = ["Electricity Bill", "Water Bill", "Property Tax Receipt", "GST Registration Certificate", "Owner / Landlord Premises Proof"] as const;
export const SHARED_SUPPORTING_PROOF_TYPES = ["Owner / Operator Consent Letter", "Electricity Bill", "Water Bill", "Property Tax Receipt", "GST Registration Certificate"] as const;
export const BUSINESS_REG_TYPES = ["GSTIN Certificate", "Udyam / MSME Registration", "Shop & Establishment Act", "Trade License", "Partnership Deed / Incorporation"] as const;
export const SOLE_PROP_ENTITY_PROOF_TYPES = ["Udyam Registration Certificate", "Shop & Establishment Registration", "Trade Licence", "GST Registration Certificate"] as const;
export const PARTNERSHIP_ENTITY_PROOF_TYPES = ["Partnership Deed", "Firm Registration Certificate"] as const;
export const LLP_ENTITY_PROOF_TYPES = ["Certificate of Incorporation", "LLP Agreement"] as const;

export function getSupportingPremisesProofChoices(ownership?: string, gstRegistered = false): string[] {
  const base = ownership === "Other / Third-party or Shared Premises"
    ? [...SHARED_SUPPORTING_PROOF_TYPES]
    : [...RENTED_SUPPORTING_PROOF_TYPES];
  return gstRegistered ? base : base.filter((t) => t !== "GST Registration Certificate");
}

export const CONFIDENTIAL_DOCUMENT_RETENTION_POLICY = {
  version: "1.0",
  summary: "PAN, Government ID (masked Aadhaar only), and Bank proof are stored privately under role-based RLS access, masked in standard admin views, retained strictly for statutory KYC/tax windows (5 years KYC / 8 years tax & payout), and eligible for purge/redaction upon expiry or rejected-application deletion.",
  rules: [
    { category: "tax_statutory", docs: ["Supplier PAN", "GST Certificate"], retentionYears: 8, basis: "Income Tax / GST Act statutory audit retention" },
    { category: "bank_payout", docs: ["Bank Cancelled Cheque / Passbook"], retentionYears: 8, basis: "Settlement reconciliation & payment audit compliance" },
    { category: "kyc_identity", docs: ["Authorised Representative KYC / Masked Aadhaar / Authority Letter"], retentionYears: 5, basis: "PMLA / KYC & UIDAI data-minimisation policy" },
    { category: "general_compliance", docs: ["Address Proof", "Entity / Premises Records"], retentionYears: 5, basis: "Operational compliance & store verification" },
  ],
} as const;

export type ComplianceFields = {
  panNumber: string;
  govIdType: string; govIdNumber: string;
  addressProofType: string; addressProofRef: string;
  premisesSupportingType?: string; premisesSupportingRef?: string;
  premisesOwnerName?: string; premisesOwnerRelation?: string;
  bankName: string; bankAccountNumber: string; bankIfsc: string;
  businessRegType: string; businessRegNumber: string;
  entityProofType?: string; entityProofRef?: string;
  incorporationNumber?: string;
  repAuthRef?: string;
  productInfoTitle: string;
};

export const EMPTY_COMPLIANCE_FIELDS: ComplianceFields = {
  panNumber: "", govIdType: GOV_ID_TYPES[0], govIdNumber: "", addressProofType: ADDRESS_PROOF_TYPES[0], addressProofRef: "",
  premisesSupportingType: "Electricity Bill", premisesSupportingRef: "", premisesOwnerName: "", premisesOwnerRelation: "",
  bankName: "", bankAccountNumber: "", bankIfsc: "", businessRegType: BUSINESS_REG_TYPES[0], businessRegNumber: "",
  entityProofType: SOLE_PROP_ENTITY_PROOF_TYPES[0], entityProofRef: "", incorporationNumber: "", repAuthRef: "", productInfoTitle: "",
};

/** Documents a vendor must attach before the application can be sent (the FSSAI certificate has its own fields). */
export const REQUIRED_COMPLIANCE_KEYS: OptionalComplianceKey[] = ["pan", "government_id", "address_proof", "bank_details"];
export function isRequiredCompliance(key: OptionalComplianceKey, context?: ComplianceRequirementContext): boolean {
  return getRequiredComplianceKeys(context).includes(key);
}

export type ComplianceDocSpec = {
  key: OptionalComplianceKey;
  order: number;
  title: string;
  short: string;
  hint: string;
  inputId: string;
  uploadLabel: string;
  required?: boolean;
};

export type ComplianceRequirementContext = {
  businessEntity?: string;
  gstRegistered?: boolean;
  premisesOwnership?: string;
  repDesignation?: string;
  useGstCertForSoleProp?: boolean;
};

export function getPanDocTitle(businessEntity?: string): { title: string; hint: string } {
  switch (businessEntity) {
    case "Sole Proprietorship":
      return { title: "Proprietor Individual PAN Card", hint: "There is no separate proprietorship PAN; upload the proprietor's individual PAN card." };
    case "Partnership Firm":
      return { title: "Partnership Firm PAN Card", hint: "Upload the PAN card issued to the partnership firm (not an individual partner's PAN)." };
    case "LLP":
      return { title: "LLP Entity PAN Card", hint: "Upload the LLP's entity PAN card, not a designated partner's personal PAN." };
    case "Private Limited Company":
      return { title: "Company Entity PAN Card", hint: "Upload the Private Limited Company's entity PAN card." };
    case "One Person Company (OPC)":
      return { title: "OPC Entity PAN Card", hint: "Upload the One Person Company's entity PAN card." };
    default:
      return { title: "Individual PAN Card", hint: "Permanent Account Number card of the individual supplier." };
  }
}

export function getComplianceDocSpecs(context?: ComplianceRequirementContext): ComplianceDocSpec[] {
  const entity = context?.businessEntity;
  const ownership = context?.premisesOwnership;
  const designation = context?.repDesignation;
  const panMeta = getPanDocTitle(entity);

  const addressHint = ownership === "Rented / Leased"
    ? "Upload the Rent / Lease Agreement for your Principal Operating Address."
    : ownership === "Other / Third-party or Shared Premises"
      ? "Upload your occupancy / shared-premises agreement or consent document (subject to Admin review)."
      : "Current utility bill (electricity/water/gas), property tax receipt, or local-govt premises record.";

  const specs: ComplianceDocSpec[] = [
    { key: "pan", order: 1, title: panMeta.title, short: "Supplier PAN", hint: panMeta.hint, inputId: "pan-file-input", uploadLabel: "Upload PAN PDF", required: true },
    { key: "government_id", order: 2, title: "Authorised Representative Identity Proof", short: "Rep KYC ID", hint: "Personal government photo ID of the authorised representative (kept separate from supplier PAN).", inputId: "govid-file-input", uploadLabel: "Upload Rep ID PDF", required: true },
    { key: "address_proof", order: 3, title: ownership === "Rented / Leased" ? "Rent / Lease Agreement (Operating Address)" : ownership === "Other / Third-party or Shared Premises" ? "Occupancy / Shared Premises Agreement" : "Operating Address Proof", short: "Address Proof", hint: addressHint, inputId: "addressproof-file-input", uploadLabel: "Upload address proof PDF", required: true },
  ];

  if (ownership === "Rented / Leased") {
    specs.push({
      key: "premises_supporting_proof",
      order: 4,
      title: "Supporting Premises Ownership Proof",
      short: "Owner Utility Proof",
      hint: "Owner's electricity bill, water bill or property tax receipt for the rented/leased operating premises.",
      inputId: "premises-supporting-file-input",
      uploadLabel: "Upload supporting proof PDF",
      required: true,
    });
  } else if (ownership === "Other / Third-party or Shared Premises") {
    specs.push({
      key: "premises_supporting_proof",
      order: 4,
      title: "Owner Consent & Supporting Address Proof",
      short: "Consent & Proof",
      hint: "Owner/operator consent letter plus supporting premises address proof (subject to Admin review).",
      inputId: "premises-supporting-file-input",
      uploadLabel: "Upload consent & proof PDF",
      required: true,
    });
  }

  specs.push({
    key: "bank_details",
    order: 5,
    title: "Bank Details (Cheque / Passbook)",
    short: "Bank Details",
    hint: "Bank account and cancelled cheque or passbook, used for payouts.",
    inputId: "bank-file-input",
    uploadLabel: "Upload bank proof PDF",
    required: true,
  });

  if (entity === "Sole Proprietorship") {
    specs.push({
      key: "entity_proof",
      order: 6,
      title: "Business Identity Proof (Sole Proprietorship)",
      short: "Business Proof",
      hint: "Udyam Registration Certificate, Shop & Establishment Registration, Trade Licence or GST Certificate linking proprietor to trade name. Note: Udyam is supporting business evidence only and does not substitute for FSSAI or other statutory licences.",
      inputId: "entity-proof-file-input",
      uploadLabel: "Upload business proof PDF",
      required: !(context?.gstRegistered && context?.useGstCertForSoleProp),
    });
  } else if (entity === "Partnership Firm") {
    specs.push({
      key: "entity_proof",
      order: 6,
      title: "Partnership Deed or Firm Registration Certificate",
      short: "Partnership Proof",
      hint: "Upload Partnership Deed or Firm Registration Certificate (if registered).",
      inputId: "entity-proof-file-input",
      uploadLabel: "Upload partnership doc PDF",
      required: true,
    });
  } else if (entity === "LLP") {
    specs.push({
      key: "entity_proof",
      order: 6,
      title: "LLP Certificate of Incorporation or LLP Agreement",
      short: "LLP Document",
      hint: "Upload Certificate of Incorporation or LLP Agreement.",
      inputId: "entity-proof-file-input",
      uploadLabel: "Upload LLP doc PDF",
      required: true,
    });
  } else if (entity === "Private Limited Company" || entity === "One Person Company (OPC)") {
    specs.push(
      {
        key: "entity_incorporation",
        order: 6,
        title: "Certificate of Incorporation",
        short: "Incorporation",
        hint: `Primary incorporation proof for ${entity}.`,
        inputId: "entity-incorp-file-input",
        uploadLabel: "Upload Incorporation PDF",
        required: true,
      },
      {
        key: "entity_moa",
        order: 7,
        title: "Memorandum of Association (MOA)",
        short: "MOA",
        hint: "Constitutional document specifying business objects.",
        inputId: "entity-moa-file-input",
        uploadLabel: "Upload MOA PDF",
        required: true,
      },
      {
        key: "entity_aoa",
        order: 8,
        title: "Articles of Association (AOA)",
        short: "AOA",
        hint: "Internal governance rules of the company.",
        inputId: "entity-aoa-file-input",
        uploadLabel: "Upload AOA PDF",
        required: true,
      },
    );
  }

  if (["Partnership Firm", "LLP", "Private Limited Company", "One Person Company (OPC)"].includes(entity || "")) {
    const authRequired = ["Authorised Signatory", "Designated Representative"].includes(designation || "");
    specs.push({
      key: "rep_authorisation",
      order: 9,
      title: "Authorised Representative Authority Letter / Resolution",
      short: "Authority Letter",
      hint: authRequired
        ? "Board resolution, partner consent or authorisation letter empowering the signatory."
        : "Optional unless signing as an Authorised Signatory rather than Proprietor/Director/Partner.",
      inputId: "rep-auth-file-input",
      uploadLabel: "Upload authority PDF",
      required: authRequired,
    });
  }

  return specs;
}

export function getRequiredComplianceKeys(context?: ComplianceRequirementContext): OptionalComplianceKey[] {
  if (!context) return [...REQUIRED_COMPLIANCE_KEYS];
  return getComplianceDocSpecs(context).filter((s) => s.required !== false).map((s) => s.key);
}

/** Static default list without the legacy Product Info tab. */
export const COMPLIANCE_DOCS: Array<{ key: OptionalComplianceKey; order: number; title: string; short: string; hint: string; inputId: string; uploadLabel: string }> =
  getComplianceDocSpecs();

export function isPdfFile(file: Pick<File, "name" | "type">): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

/** Check if a PDF buffer has no pages or no printable content. Empty PDFs are accepted across all modules. */
export async function isPdfBlankOrEmpty(_data: ArrayBuffer | Uint8Array | Buffer): Promise<boolean> {
  return false;
}

/** The message to show when a file cannot be used, or null when it is fine. Empty PDFs are accepted across all modules. */
export function pdfProblem(file: Pick<File, "name" | "type" | "size">, label: string): string | null {
  if (!isPdfFile(file)) return `"${file.name}" is not a PDF. ${label} must be in PDF format (.pdf) only.`;
  if (file.size > MAX_COMPLIANCE_PDF_BYTES) return `"${file.name}" is larger than 15 MB.`;
  return null;
}

/** Async validation that inspects file metadata. Empty PDFs are accepted across all modules. */
export async function validatePdfDocument(file: File, label: string): Promise<string | null> {
  return pdfProblem(file, label);
}

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const BANK_ACCOUNT_PATTERN = /^\d{9,18}$/;
export const FSSAI_PATTERN = /^\d{14}$/;

/** Exactly 10 digits, first digit must be 6–9 (Indian mobile numbers). Numbers starting with 0-5 are invalid in India. */
export const INDIAN_MOBILE_PATTERN = /^[6-9]\d{9}$/;

/**
 * Normalize a raw phone/WhatsApp string into exactly 10 digits.
 * - Strips spaces, dashes, dots.
 * - Strips +91 / 0091 / leading 91 prefix when total is 12 digits.
 * Returns the 10-digit string, or null if it cannot be normalised.
 */
export function normalizeIndianMobile(raw: string): string | null {
  let s = raw.trim().replace(/[\s\-\.]/g, "");
  if (s.startsWith("+91")) s = s.slice(3);
  else if (s.startsWith("0091")) s = s.slice(4);
  else if (/^91\d{10}$/.test(s)) s = s.slice(2);
  return /^\d{10}$/.test(s) ? s : null;
}

/**
 * Returns an error message string when a phone/WhatsApp field value is invalid,
 * or null when it is acceptable.
 * Enforces:
 * - No alphabets or letters (digits only)
 * - Must be 10 digits (Indian mobile standard)
 * - Must NOT start with 5 (in India, mobile numbers start with 6, 7, 8, or 9)
 * @param raw   - value as typed/pasted by the user
 * @param label - "contact phone number" | "WhatsApp number" etc.
 * @param required - when false an empty value is accepted
 */
export function phoneFieldProblem(raw: string, label = "mobile number", required = true): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return required ? `Enter a 10-digit ${label}.` : null;

  // Reject any letters / alphabets immediately
  if (/[a-zA-Z]/.test(trimmed)) {
    return `${label.charAt(0).toUpperCase() + label.slice(1)} cannot contain letters or alphabets. Enter digits only.`;
  }

  const withoutCountryCode = trimmed.replace(/^(\+91|0091|91)/, "").replace(/[\s\-\.]/g, "");
  if (/[^\d]/.test(withoutCountryCode)) {
    return `${label.charAt(0).toUpperCase() + label.slice(1)} must contain digits only — no letters or symbols.`;
  }

  const digits = normalizeIndianMobile(trimmed);
  if (digits === null) {
    return `Enter a valid 10-digit ${label} (got ${withoutCountryCode.length} digit${withoutCountryCode.length === 1 ? "" : "s"}).`;
  }

  if (digits.startsWith("5")) {
    return `${label.charAt(0).toUpperCase() + label.slice(1)} cannot start with 5. In India, phone numbers must start with 6, 7, 8 or 9.`;
  }

  if (!INDIAN_MOBILE_PATTERN.test(digits)) {
    return `${label.charAt(0).toUpperCase() + label.slice(1)} must start with 6, 7, 8 or 9.`;
  }

  return null;
}

/** Format checks for the FSSAI licence number. */
export function fssaiFieldProblem(fssai: string, required = false): string | null {
  const value = fssai.trim();
  if (!value) {
    return required ? "FSSAI licence number is required." : null;
  }
  if (!/^\d+$/.test(value)) {
    return "FSSAI licence number must contain digits only.";
  }
  if (value.length !== 14) {
    return "FSSAI licence number must be 14 digits.";
  }
  return null;
}

export function certificationExpiryProblem(expiryDate: string, today: string): string | null {
  const value = expiryDate.trim();
  if (!value) return "Certification expiry date is required.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Enter a valid certification expiry date.";
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return "Enter a valid certification expiry date.";
  }
  if (value <= today) return "Certification expiry date must be a future date.";
  return null;
}

export function outletCertificationProblem(certificateNumber: string, expiryDate: string, today: string): string | null {
  return fssaiFieldProblem(certificateNumber, true) || certificationExpiryProblem(expiryDate, today);
}

export const BUSINESS_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function emailFieldProblem(raw: string, label = "business email", required = true): string | null {
  const value = raw.trim();
  if (!value) return required ? `Enter a valid ${label}.` : null;
  if (!BUSINESS_EMAIL_PATTERN.test(value)) return `Enter a valid ${label} address (e.g. name@business.com).`;
  return null;
}

export function maskAadhaarForStorage(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12) return `XXXX-XXXX-${digits.slice(-4)}`;
  return maskNumber(raw);
}

export type GstPanConsistencyResult = { errors: string[]; warnings: string[] };

/** Phase 2: Validate GSTIN, Legal Business Name, GST Status, and Supplier PAN constitution consistency. */
export function validateGstPanConsistency(input: {
  gstRegistered: boolean;
  gstin?: string;
  panNumber?: string;
  legalBusinessName?: string;
  businessEntity?: string;
}): GstPanConsistencyResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const gstin = (input.gstin || "").trim().toUpperCase();
  const pan = (input.panNumber || "").trim().toUpperCase();
  const entity = input.businessEntity || "";

  if (input.gstRegistered) {
    if (!GSTIN_PATTERN.test(gstin)) {
      errors.push("Enter a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5).");
    } else if (PAN_PATTERN.test(pan)) {
      const gstinEmbeddedPan = gstin.slice(2, 12);
      if (gstinEmbeddedPan !== pan) {
        errors.push(`Supplier PAN (${pan}) does not match the PAN embedded in your GSTIN (${gstinEmbeddedPan}).`);
      }
    }
    if ((input.legalBusinessName || "").trim().length < 2) {
      errors.push("Legal Business Name is required for GST-registered verification.");
    }
  }

  if (PAN_PATTERN.test(pan)) {
    const fourth = pan[3];
    if ((entity === "Individual" || entity === "Sole Proprietorship") && fourth !== "P") {
      warnings.push(`Individual / Sole Proprietorship supplier PAN usually has 'P' as its 4th character (found '${fourth}'). Ensure you uploaded the proprietor's personal PAN.`);
    } else if (entity === "Partnership Firm" && fourth !== "F") {
      warnings.push(`Partnership Firm PAN usually has 'F' as its 4th character (found '${fourth}'). Ensure this is the firm PAN, not a partner's personal PAN.`);
    } else if (entity === "LLP" && fourth !== "F" && fourth !== "E") {
      warnings.push(`LLP entity PAN usually has 'F' as its 4th character (found '${fourth}'). Ensure this is the LLP's entity PAN, not a partner's personal PAN.`);
    } else if ((entity === "Private Limited Company" || entity === "One Person Company (OPC)") && fourth !== "C") {
      warnings.push(`${entity} PAN must have 'C' as its 4th character (found '${fourth}'). Ensure this is the company's entity PAN, not a director's personal PAN.`);
    }
  }

  return { errors, warnings };
}

/** Validates FSSAI 14-digit number against FoSCoS Basic vs State/Central/E-Commerce licence classification. */
export function fssaiClassificationAdvisory(fssaiNumber: string, licenceType?: string): string | null {
  const clean = fssaiNumber.trim();
  if (!FSSAI_PATTERN.test(clean) || !licenceType) return null;
  if (licenceType === "Basic Registration" && clean.startsWith("1")) {
    return "Note: 14-digit FSSAI numbers starting with '1' normally correspond to State/Central/E-Commerce licences under FoSCoS, whereas Basic Registration typically starts with '2'. Verify your selection.";
  }
  if (licenceType !== "Basic Registration" && clean.startsWith("2")) {
    return `Note: 14-digit FSSAI numbers starting with '2' normally correspond to Basic Registration under FoSCoS rather than ${licenceType}. Verify your applicable FSSAI class.`;
  }
  return null;
}

export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const AADHAAR_PATTERN = /^\d{12}$/;

/** Format and required-field checks for an individual compliance document. */
export function shouldShowAddressProofRef(premisesOwnership?: string, _addressProofType?: string): boolean {
  return premisesOwnership !== "Rented / Leased";
}

export function getComplianceDocProblems(
  key: OptionalComplianceKey,
  fields: ComplianceFields,
  hasFile = false,
  context?: ComplianceRequirementContext,
): string[] {
  const problems: string[] = [];

  switch (key) {
    case "pan": {
      const pan = fields.panNumber.trim().toUpperCase();
      if (hasFile && !pan) {
        problems.push("Please enter your 10-character PAN number for the attached document.");
      } else if (pan && !PAN_PATTERN.test(pan)) {
        problems.push("PAN must be 10 characters like ABCDE1234F.");
      }
      break;
    }
    case "government_id": {
      const raw = fields.govIdNumber.trim();
      const clean = raw.replace(/\s+/g, "");
      const type = fields.govIdType;
      if (hasFile && !clean) {
        problems.push(`Please enter your ${type} number for the attached document.`);
      } else if (clean) {
        if (type === "Aadhaar Card" && !AADHAAR_PATTERN.test(clean)) {
          problems.push("Aadhaar number must be exactly 12 digits.");
        } else if (type === "PAN Card (Personal KYC)" && !PAN_PATTERN.test(clean.toUpperCase())) {
          problems.push("Representative PAN must be 10 characters like ABCDE1234F.");
        } else if (type === "Passport" && !/^[A-Za-z][0-9]{7}$/i.test(clean)) {
          problems.push("Passport number must be 8 characters (1 letter followed by 7 digits).");
        } else if (type === "Voter ID" && (clean.length < 6 || clean.length > 16 || /[^A-Za-z0-9/-]/.test(clean))) {
          problems.push("Enter a valid Voter ID (EPIC) number.");
        } else if (type === "Driving License" && (clean.length < 10 || clean.length > 20 || /[^A-Za-z0-9/-]/.test(clean))) {
          problems.push("Enter a valid Driving Licence number.");
        }
      }
      break;
    }
    case "address_proof": {
      if (!shouldShowAddressProofRef(context?.premisesOwnership, fields.addressProofType)) {
        break;
      }
      const ref = fields.addressProofRef.trim();
      const clean = ref.replace(/\s+/g, "");
      const type = fields.addressProofType;
      if (hasFile && !clean) {
        problems.push(
          type === "Aadhaar Card"
            ? "Please enter your 12-digit Aadhaar number for the attached document."
            : `Please enter the reference / consumer number for ${type}.`
        );
      } else if (clean) {
        if (type === "Aadhaar Card") {
          if (!AADHAAR_PATTERN.test(clean)) {
            problems.push("Aadhaar number must be exactly 12 digits.");
          }
        } else if (type === "Electricity Bill" || type === "Gas Bill") {
          if (clean.length < 5 || clean.length > 25 || /[^A-Za-z0-9/-]/.test(clean)) {
            problems.push(`Enter a valid consumer / CA number for ${type} (5 to 25 characters).`);
          }
        } else if (type === "Water Bill") {
          if (clean.length < 4 || clean.length > 25 || /[^A-Za-z0-9/-]/.test(clean)) {
            problems.push("Enter a valid connection / consumer number for Water Bill (4 to 25 characters).");
          }
        } else if (type === "Rent Agreement") {
          if (clean.length < 3 || clean.length > 30 || /[^A-Za-z0-9/._-]/.test(clean)) {
            problems.push("Enter a valid Rent Agreement reference or registration number (3 to 30 characters).");
          }
        } else if (type === "Property Tax Receipt") {
          if (clean.length < 4 || clean.length > 30 || /[^A-Za-z0-9/._-]/.test(clean)) {
            problems.push("Enter a valid Property Tax assessment or receipt number (4 to 30 characters).");
          }
        } else if (clean.length < 2 || clean.length > 35 || /[^A-Za-z0-9\s/._-]/.test(ref)) {
          problems.push("Enter a valid document reference / consumer number (2 to 35 characters).");
        }
      }
      break;
    }
    case "bank_details": {
      const bankName = fields.bankName.trim();
      const account = fields.bankAccountNumber.replace(/\s+/g, "");
      const ifsc = fields.bankIfsc.trim().toUpperCase();

      if (hasFile && (!account || !ifsc)) {
        problems.push("Enter both the bank account number and the IFSC code for the attached bank proof.");
      }
      if (bankName && (bankName.length < 2 || /[^A-Za-z0-9\s.,&'-]/.test(bankName) || /^\d+$/.test(bankName))) {
        problems.push("Enter a valid bank name (e.g. HDFC Bank, SBI).");
      }
      if (account && !BANK_ACCOUNT_PATTERN.test(account)) {
        problems.push("Bank account number must be 9 to 18 digits.");
      }
      if (ifsc && !IFSC_PATTERN.test(ifsc)) {
        problems.push("IFSC must be 11 characters like HDFC0001234.");
      }
      if ((account && !ifsc) || (!account && ifsc)) {
        problems.push("Enter both the bank account number and the IFSC code.");
      }
      break;
    }
    case "business_details": {
      const reg = fields.businessRegNumber.trim().toUpperCase();
      const type = fields.businessRegType;
      if (hasFile && !reg) {
        problems.push(`Please enter the registration number / GSTIN for ${type}.`);
      } else if (reg) {
        if (type === "GSTIN Certificate" && !GSTIN_PATTERN.test(reg)) {
          problems.push("GSTIN must be 15 characters like 22AAAAA0000A1Z5.");
        } else if (reg.length < 4 || reg.length > 35 || /[^A-Za-z0-9/-]/.test(reg)) {
          problems.push("Enter a valid business registration number.");
        }
      }
      break;
    }
    case "premises_supporting_proof": {
      const ref = (fields.premisesSupportingRef || "").trim();
      if (hasFile && ref && ref.length < 2) {
        problems.push("Enter a valid supporting document reference.");
      }
      break;
    }
    case "entity_proof": {
      const ref = (fields.entityProofRef || "").trim();
      if (hasFile && !ref) {
        problems.push(`Enter the reference or registration number for ${fields.entityProofType || "entity proof"}.`);
      } else if (ref && ref.length < 3) {
        problems.push("Entity registration reference must be at least 3 characters.");
      }
      break;
    }
    case "entity_incorporation": {
      const cin = (fields.incorporationNumber || "").trim();
      if (hasFile && !cin) {
        problems.push("Enter the CIN / Certificate of Incorporation number.");
      }
      break;
    }
    case "entity_moa":
    case "entity_aoa":
    case "rep_authorisation":
      break;
    case "product_information": {
      const title = fields.productInfoTitle.trim();
      if (hasFile && !title) {
        problems.push("Enter the catalogue or menu title for the attached file.");
      } else if (title && title.length < 2) {
        problems.push("Catalogue / menu title must be at least 2 characters.");
      }
      break;
    }
  }

  return problems;
}

/** Format checks for whatever the vendor typed. Empty values are fine because these fields are optional unless a file is attached. */
export function complianceFieldProblems(
  fields: ComplianceFields,
  files?: Partial<Record<OptionalComplianceKey, File | null>>,
  context?: ComplianceRequirementContext,
): string[] {
  const problems: string[] = [];
  for (const doc of getComplianceDocSpecs(context)) {
    const hasFile = Boolean(files?.[doc.key]);
    problems.push(...getComplianceDocProblems(doc.key, fields, hasFile, context));
  }
  // the GST certificate (business_details) sits under the GST question, not in the list above
  if (files?.business_details || fields.businessRegNumber.trim()) problems.push(...getComplianceDocProblems("business_details", fields, Boolean(files?.business_details)));
  return problems;
}

export type RequiredComplianceProblem = { key: OptionalComplianceKey; message: string; inputId: string };

/**
 * What is still missing from the required documents. The first entry is the one to show. Every check here is a "must be filled" check;
 * the format checks (PAN, IFSC, account number) stay in complianceFieldProblems.
 */
export function requiredComplianceProblems(
  files: Partial<Record<OptionalComplianceKey, { name: string; size: number; type: string } | null | undefined>>,
  fields: ComplianceFields,
  context?: ComplianceRequirementContext,
  reusedKeys?: Partial<Record<OptionalComplianceKey, boolean>>,
): RequiredComplianceProblem[] {
  const out: RequiredComplianceProblem[] = [];
  const add = (key: OptionalComplianceKey, message: string, inputId: string) => out.push({ key, message, inputId });
  const requiredKeys = getRequiredComplianceKeys(context);
  const hasDoc = (k: OptionalComplianceKey) => Boolean(files[k] || reusedKeys?.[k]);

  if (requiredKeys.includes("pan")) {
    if (!fields.panNumber.trim()) add("pan", "Enter your PAN number.", "pan-number-input");
    if (!hasDoc("pan")) add("pan", "Attach your PAN card (PDF).", "pan-file-input");
  }
  if (requiredKeys.includes("government_id")) {
    if (!fields.govIdNumber.trim()) add("government_id", "Enter the number on the representative's Government ID proof.", "govid-number-input");
    if (!hasDoc("government_id")) add("government_id", "Attach the representative's Government ID proof (PDF).", "govid-file-input");
  }
  if (requiredKeys.includes("address_proof")) {
    if (!hasDoc("address_proof")) add("address_proof", "Attach your Operating Address proof (PDF).", "addressproof-file-input");
  }
  if (requiredKeys.includes("premises_supporting_proof")) {
    if (!hasDoc("premises_supporting_proof")) add("premises_supporting_proof", "Attach supporting premises proof / consent (PDF).", "premises-supporting-file-input");
  }
  if (requiredKeys.includes("bank_details")) {
    if (!fields.bankName.trim()) add("bank_details", "Enter your bank name.", "bank-name-input");
    if (!fields.bankAccountNumber.trim()) add("bank_details", "Enter your bank account number.", "bank-account-input");
    if (!fields.bankIfsc.trim()) add("bank_details", "Enter your bank IFSC code.", "bank-ifsc-input");
    if (!hasDoc("bank_details")) add("bank_details", "Attach your bank proof, a cancelled cheque or passbook (PDF).", "bank-file-input");
  }
  if (requiredKeys.includes("entity_proof")) {
    if (!(fields.entityProofRef || "").trim()) add("entity_proof", `Enter the registration number for ${fields.entityProofType || "business proof"}.`, "entity-proof-ref-input");
    if (!hasDoc("entity_proof")) add("entity_proof", `Attach ${fields.entityProofType || "business entity proof"} (PDF).`, "entity-proof-file-input");
  }
  if (requiredKeys.includes("entity_incorporation")) {
    if (!(fields.incorporationNumber || "").trim()) add("entity_incorporation", "Enter your CIN / Certificate of Incorporation number.", "entity-incorp-number-input");
    if (!hasDoc("entity_incorporation")) add("entity_incorporation", "Attach Certificate of Incorporation (PDF).", "entity-incorp-file-input");
  }
  if (requiredKeys.includes("entity_moa") && !hasDoc("entity_moa")) {
    add("entity_moa", "Attach Memorandum of Association (MOA) (PDF).", "entity-moa-file-input");
  }
  if (requiredKeys.includes("entity_aoa") && !hasDoc("entity_aoa")) {
    add("entity_aoa", "Attach Articles of Association (AOA) (PDF).", "entity-aoa-file-input");
  }
  if (requiredKeys.includes("rep_authorisation") && !hasDoc("rep_authorisation")) {
    add("rep_authorisation", "Attach Authorised Representative authority letter / resolution (PDF).", "rep-auth-file-input");
  }
  return out;
}

/** What is stored as the document's number and extra details, per document. Returns nothing the vendor did not type. */
export function documentEntry(
  key: OptionalComplianceKey,
  fields: ComplianceFields,
  context?: ComplianceRequirementContext,
): { documentNumber?: string; metadata?: Record<string, unknown>; title: string } {
  const clean = (value: string) => value.trim() || undefined;
  switch (key) {
    case "pan": return { title: "PAN Card", documentNumber: clean(fields.panNumber.toUpperCase()) };
    case "government_id": {
      const isAadhaar = fields.govIdType === "Aadhaar Card";
      const storedNum = isAadhaar && fields.govIdNumber.trim()
        ? maskAadhaarForStorage(fields.govIdNumber)
        : clean(fields.govIdNumber);
      return {
        title: `Government ID (${fields.govIdType})`,
        documentNumber: storedNum,
        metadata: { idType: fields.govIdType, ...(isAadhaar ? { maskedAadhaar: true } : {}) },
      };
    }
    case "address_proof": {
      const showRef = shouldShowAddressProofRef(context?.premisesOwnership, fields.addressProofType);
      const effectiveType = context?.premisesOwnership === "Rented / Leased"
        && !(RENTED_ADDRESS_PROOF_TYPES as readonly string[]).includes(fields.addressProofType)
        && fields.addressProofType !== "Rent Agreement" // Preserve existing uploads.
        && fields.addressProofType !== "GST Registration Certificate"
        ? RENTED_ADDRESS_PROOF_TYPES[0]
        : fields.addressProofType;
      const isAadhaar = showRef && effectiveType === "Aadhaar Card";
      const storedNum = !showRef
        ? undefined
        : isAadhaar && fields.addressProofRef.trim()
          ? maskAadhaarForStorage(fields.addressProofRef)
          : clean(fields.addressProofRef);
      return {
        title: `Address Proof (${effectiveType})`,
        documentNumber: storedNum,
        metadata: {
          proofType: effectiveType,
          nameOnDoc: clean(fields.premisesOwnerName || "") ?? null,
          relationToVendor: clean(fields.premisesOwnerRelation || "") ?? null,
          ...(isAadhaar ? { maskedAadhaar: true } : {}),
        },
      };
    }
    case "premises_supporting_proof": return { title: `Supporting Premises Proof (${fields.premisesSupportingType || "Supporting Proof"})`, documentNumber: clean(fields.premisesSupportingRef || ""), metadata: { proofType: fields.premisesSupportingType || "Supporting Proof", ownerName: clean(fields.premisesOwnerName || "") ?? null, ownerRelation: clean(fields.premisesOwnerRelation || "") ?? null } };
    case "bank_details": {
      const account = fields.bankAccountNumber.replace(/\s+/g, "");
      return {
        title: "Bank Details (Cheque / Passbook)",
        documentNumber: account ? `A/C ${account} · ${fields.bankIfsc.trim().toUpperCase()}` : undefined,
        metadata: { bankName: clean(fields.bankName) ?? null, ifsc: clean(fields.bankIfsc.toUpperCase()) ?? null },
      };
    }
    case "business_details": return { title: `Business Details (${fields.businessRegType})`, documentNumber: clean(fields.businessRegNumber), metadata: { regType: fields.businessRegType } };
    case "entity_proof": return { title: fields.entityProofType || "Business Entity Proof", documentNumber: clean(fields.entityProofRef || ""), metadata: { proofType: fields.entityProofType || "Business Entity Proof" } };
    case "entity_incorporation": return { title: "Certificate of Incorporation", documentNumber: clean(fields.incorporationNumber || ""), metadata: { docKind: "CIN" } };
    case "entity_moa": return { title: "Memorandum of Association (MOA)" };
    case "entity_aoa": return { title: "Articles of Association (AOA)" };
    case "rep_authorisation": return { title: "Representative Authorisation Letter", documentNumber: clean(fields.repAuthRef || "") };
    case "product_information": return { title: "Product Information / Catalogue", documentNumber: clean(fields.productInfoTitle) };
  }
}

/** A title for a stored document, for lists that only have its type and number. */
export function documentTitle(type: string, metadata?: Record<string, unknown>): string {
  const detail = (key: string) => (typeof metadata?.[key] === "string" ? ` (${metadata[key] as string})` : "");
  switch (type) {
    case "food_certificate": return "Food Safety Certificate (FSSAI)";
    case "pan": return "PAN Card";
    case "government_id": return `Government ID${detail("idType")}`;
    case "address_proof": return `Address Proof${detail("proofType")}`;
    case "premises_supporting_proof": return `Supporting Premises Proof${detail("proofType")}`;
    case "bank_details": return "Bank Details (Cheque / Passbook)";
    case "business_details": return `Business Details${detail("regType")}`;
    case "entity_proof": return `Business Entity Proof${detail("proofType")}`;
    case "entity_incorporation": return "Certificate of Incorporation";
    case "entity_moa": return "Memorandum of Association (MOA)";
    case "entity_aoa": return "Articles of Association (AOA)";
    case "rep_authorisation": return "Representative Authorisation Letter";
    case "product_information": return "Product Information / Catalogue";
    default: return type.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  }
}

/** Hides all but the last four characters, for places that only need to recognise a number. */
export function maskNumber(value: string | undefined): string {
  if (!value) return "";
  const text = value.trim();
  return text.length <= 4 ? text : `${"•".repeat(Math.min(8, text.length - 4))}${text.slice(-4)}`;
}

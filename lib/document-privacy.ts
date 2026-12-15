export const RESTRICTED_VERIFIED_DOC_MESSAGE =
  "This document has been verified. Further access is restricted for privacy and security purposes.";

export const HISTORY_RESTRICTED_DOC_MESSAGE =
  "This older document version is restricted. Operations can only inspect the newly submitted version during verification.";

export type DocumentPrivacyRole = "operations" | "admin" | "vendor" | string;
export type EffectiveDocStatus = "uploaded" | "under_review" | "verified" | "rejected";

export function effectiveDocStatus(doc: {
  document_status?: string | null;
  documentStatus?: string | null;
  verification_status?: string | null;
  verificationStatus?: string | null;
}): EffectiveDocStatus {
  const raw = String(doc.documentStatus ?? doc.document_status ?? "").toLowerCase();
  if (raw === "verified" || raw === "rejected" || raw === "under_review" || raw === "uploaded") {
    return raw;
  }
  const legacy = String(doc.verificationStatus ?? doc.verification_status ?? "").toLowerCase();
  if (legacy === "verified") return "verified";
  if (legacy === "rejected") return "rejected";
  if (legacy === "under_review") return "under_review";
  return "uploaded";
}

export type DocumentAccessDecision =
  | { allowed: true }
  | { allowed: false; code: "DOCUMENT_VERIFIED_RESTRICTED" | "DOCUMENT_HISTORY_RESTRICTED" | "UNAUTHORIZED"; reason: string };

/**
 * Role-based privacy gate for vendor compliance documents:
 * - Super Admin ("admin"): can inspect active and retained historical versions before and after verification.
 * - Vendor ("vendor"): can inspect their own documents.
 * - Operations ("operations"): can inspect ONLY unverified active documents during verification;
 *   verified documents and superseded history versions are restricted once marked verified or replaced.
 */
export function canRoleInspectVendorDocument(input: {
  role: DocumentPrivacyRole;
  documentStatus?: string | null;
  verificationStatus?: string | null;
  isHistory?: boolean;
  accessRevokedAt?: string | null;
}): DocumentAccessDecision {
  if (input.role === "admin" || input.role === "vendor") {
    return { allowed: true };
  }
  if (input.role === "operations") {
    if (input.isHistory) {
      return {
        allowed: false,
        code: "DOCUMENT_HISTORY_RESTRICTED",
        reason: HISTORY_RESTRICTED_DOC_MESSAGE,
      };
    }
    const status = effectiveDocStatus(input);
    if (status === "verified" || Boolean(input.accessRevokedAt)) {
      return {
        allowed: false,
        code: "DOCUMENT_VERIFIED_RESTRICTED",
        reason: RESTRICTED_VERIFIED_DOC_MESSAGE,
      };
    }
    return { allowed: true };
  }
  return {
    allowed: false,
    code: "UNAUTHORIZED",
    reason: "You are not authorized to inspect this document.",
  };
}

/**
 * Role-based privacy gate for Vendor Partnership Agreements (online e-signed or manual uploads):
 * - Super Admin and Vendor owner can inspect before and after acceptance.
 * - Operations can inspect ONLY pending/unaccepted hand-signed uploads during review;
 *   accepted uploads and online-signed agreements are verified and restricted for Operations.
 */
export function canRoleInspectAgreement(input: {
  role: DocumentPrivacyRole;
  kind: "signed" | "upload" | "record";
  uploadStatus?: string | null;
  agreementSignedOrAccepted?: boolean;
  accessRevokedAt?: string | null;
}): DocumentAccessDecision {
  if (input.role === "admin" || input.role === "vendor") {
    return { allowed: true };
  }
  if (input.role === "operations") {
    if (input.kind === "signed") {
      return {
        allowed: false,
        code: "DOCUMENT_VERIFIED_RESTRICTED",
        reason: RESTRICTED_VERIFIED_DOC_MESSAGE,
      };
    }
    if (input.kind === "record") {
      if (input.agreementSignedOrAccepted || Boolean(input.accessRevokedAt)) {
        return {
          allowed: false,
          code: "DOCUMENT_VERIFIED_RESTRICTED",
          reason: RESTRICTED_VERIFIED_DOC_MESSAGE,
        };
      }
      return { allowed: true };
    }
    if (
      input.uploadStatus === "accepted" ||
      input.agreementSignedOrAccepted ||
      Boolean(input.accessRevokedAt)
    ) {
      return {
        allowed: false,
        code: "DOCUMENT_VERIFIED_RESTRICTED",
        reason: RESTRICTED_VERIFIED_DOC_MESSAGE,
      };
    }
    return { allowed: true };
  }
  return {
    allowed: false,
    code: "UNAUTHORIZED",
    reason: "You are not authorized to inspect signed agreements.",
  };
}

/**
 * Strips direct storage paths and sensitive numbers from serialized document rows returned to Operations
 * once a document has been verified or replaced by a newer submission.
 */
export function sanitizeDocumentRowForRole<T extends Record<string, unknown>>(
  row: T,
  role: DocumentPrivacyRole,
  options?: { isHistory?: boolean },
): T & { access_restricted?: boolean } {
  if (role !== "operations") return row;
  const decision = canRoleInspectVendorDocument({
    role,
    documentStatus: (row.document_status ?? row.documentStatus) as string | null | undefined,
    verificationStatus: (row.verification_status ?? row.verificationStatus) as string | null | undefined,
    accessRevokedAt: (row.access_revoked_at ?? row.accessRevokedAt) as string | null | undefined,
    isHistory: options?.isHistory,
  });
  if (decision.allowed) return row;

  const cleaned: Record<string, unknown> = { ...row, access_restricted: true };
  delete cleaned.storage_path;
  delete cleaned.storagePath;
  delete cleaned.document_number;
  delete cleaned.documentNumber;
  delete cleaned.masked_number;
  return cleaned as T & { access_restricted?: boolean };
}

"use client";

import { TwoTone } from "@/components/two-tone";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/error-message";
import { getAccessToken, normalizeWhatsAppNumber, uploadLiveCertificate } from "@/lib/supabase";
import { emailFieldProblem, fssaiFieldProblem, phoneFieldProblem, normalizeIndianMobile } from "@/lib/vendor-compliance";
import { requestDocumentValidation } from "@/lib/document-validation";
import { DocumentValidationBadge, type DocumentValidationEntry } from "@/components/document-validation-badge";
import { formatPaymentLinkExpiryIst, isPaymentLinkExpired } from "@/lib/payment-link-expiry";
import { P0VendorLocationPicker } from "@/components/p0-vendor-location-picker";
import { ComplianceDocumentList } from "@/components/vendor-compliance";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { VendorComplianceDocument } from "@/lib/vendor-compliance";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const VENDOR_ONBOARDING_CATEGORIES = [
  "Milk & dairy",
  "Home food",
  "Caterer",
  "Meat & fish",
  "Vegetables",
  "Groceries",
  "Eggs",
  "Bakery",
  "Snacks",
  "Rice & staples",
  "Other",
] as const;

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** One document upload. The file row wraps on a narrow screen, so a long file name never runs into the buttons next to it. */
function UploadField({ label, kind, file, error, onPick, onClear, inputRef, validation }: {
  label: string; kind: "pdf" | "image"; file: File | null; error: string; onPick: (file: File) => void; onClear: () => void; inputRef?: React.RefObject<HTMLInputElement | null>; validation?: DocumentValidationEntry | null;
}) {
  const accept = kind === "pdf" ? "application/pdf,.pdf" : "image/png,image/jpeg,image/webp";
  const [localError, setLocalError] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const own = useRef<HTMLInputElement>(null);
  const ref = inputRef || own;

  useEffect(() => {
    if (kind !== "image" || !file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, kind]);

  function choose(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    if (!picked) return;
    const problem = picked.size <= 0 ? "The selected file is empty (0 bytes)."
      : kind === "pdf" && picked.type !== "application/pdf" ? "Only PDF files are accepted."
      : kind === "image" && !["image/png", "image/jpeg", "image/webp"].includes(picked.type) ? "Choose a PNG, JPG or WebP image."
      : picked.size > MAX_UPLOAD_BYTES ? "The file must be under 10 MB." : "";
    setLocalError(problem);
    if (!problem) onPick(picked);
    event.target.value = "";
  }
  const shown = error || localError;
  return <div className="flex h-full w-full min-w-0 flex-col gap-1.5 text-xs font-bold">
    <span className="truncate leading-5 text-[#202923]" title={label}>{label}</span>
    {file ? <div className="w-full min-w-0 flex-1 space-y-1.5"><div className="flex h-full w-full min-w-0 flex-col justify-between gap-2.5 overflow-hidden rounded-[12px] border border-[#2F8F5B]/45 bg-[#EFF8F3] p-3">
      <div className="flex min-w-0 items-center gap-2.5">
        {kind === "image" && previewUrl ? (
          <img src={previewUrl} alt={`${label} preview`} className="size-10 shrink-0 rounded-lg border border-[#2F8F5B]/30 bg-white object-cover" />
        ) : (
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#174C3C] text-[11px] font-bold text-white">✓</span>
        )}
        <div className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-[#174C3C]" title={file.name}>{file.name}</span>
          <span className="block font-mono text-[10px] font-medium text-[#5C6B63]">{(file.size / 1024).toFixed(0)} KB</span>
        </div>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2 border-t border-[#2F8F5B]/20 pt-2">
        <label className="cursor-pointer whitespace-nowrap rounded-lg border border-[#CDBF9F] bg-white px-2.5 py-1 text-[11px] font-bold text-[#202923] transition hover:border-[#174C3C] hover:bg-[#F7FAF8]">Replace<input ref={ref} type="file" accept={accept} className="sr-only" onChange={choose} /></label>
        <button type="button" aria-label={`Remove ${label}`} onClick={() => { setLocalError(""); onClear(); }} className="whitespace-nowrap rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-bold text-red-600 transition hover:bg-red-50">Remove</button>
      </div>
    </div><DocumentValidationBadge entry={validation} compact /></div>
    : <div className="w-full min-w-0 flex-1 space-y-1.5"><label className={`flex min-h-[52px] w-full min-w-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-[12px] border border-dashed px-3.5 py-3 transition ${validation?.status === "invalid_document" ? "border-rose-300 bg-rose-50/40" : validation?.status === "validating" ? "border-sky-300 bg-sky-50/40" : "border-[#CDBF9F] bg-white hover:border-[#174C3C]"}`}>
      <span className="shrink-0 text-sm text-[#69756E]">↑</span>
      <span className="min-w-0 flex-1 truncate font-normal text-[#5C6B63]">
        {validation?.status === "validating"
          ? `Validating ${label}…`
          : validation?.status === "invalid_document"
            ? `Rejected · Re-upload ${label}`
            : `${kind === "pdf" ? "PDF only" : "PNG, JPG or WebP"} · max 10 MB`}
      </span>
      <input ref={ref} type="file" accept={accept} disabled={validation?.status === "validating"} className="sr-only" onChange={choose} />
    </label><DocumentValidationBadge entry={validation} compact /></div>}
    {shown && <p role="alert" className="text-xs font-semibold text-red-600">{shown}</p>}
  </div>;
}

type Permission = "can_create" | "can_review" | "can_cancel" | "can_reactivate" | "can_upgrade" | "can_upload";
type Permissions = Record<Permission, boolean>;

type P0PaymentStatus = "awaiting_payment" | "payment_link_sent" | "paid" | "failed";

type P0Vendor = {
  id: string;
  name: string;
  category: string;
  description: string | null;
  locality: string;
  address: string | null;
  latitude: number;
  longitude: number;
  service_radius_km: number;
  p0_contact_name: string;
  p0_contact_phone: string;
  p0_business_email?: string | null;
  p0_fssai_required: boolean;
  p0_cancelled_at: string | null;
  p0_upgraded_to_vendor_id?: string | null;
  verification_status: string;
  operational_status: string;
  marketplace_visible: boolean;
  connect_enabled: boolean;
  p0_payment_status?: P0PaymentStatus;
  p0_payment_plan_code?: string | null;
  p0_payment_link_id?: string | null;
  p0_payment_link_url?: string | null;
  p0_payment_reference?: string | null;
  p0_payment_id?: string | null;
  p0_payment_amount_inr?: number | null;
  p0_payment_sent_at?: string | null;
  p0_payment_expires_at?: string | null;
  p0_payment_link_status?: string | null;
  p0_paid_at?: string | null;
  p0_payment_failure_reason?: string | null;
  p0_activated_at?: string | null;
  whatsapp_number: string;
  logo_url: string | null;
  banner_url: string | null;
  business_image_url?: string | null;
  product_image_url?: string | null;
};

type P0ImageKind = "shop" | "cover" | "business" | "product";

const PAYMENT_STATUS_META: Record<P0PaymentStatus, { label: string; className: string }> = {
  awaiting_payment: { label: "Awaiting Payment", className: "bg-[#FFF4CF] text-[#795900]" },
  payment_link_sent: { label: "Payment Link Sent", className: "bg-[var(--s-edf3fd,#EAEAEA)] text-[#285fba]" },
  paid: { label: "Paid", className: "bg-[var(--s-eaf5ec,#EAEAEA)] text-[var(--s-21683b,#174C3C)]" },
  failed: { label: "Payment Failed", className: "bg-[var(--s-fdecef,#EAEAEA)] text-[#b42332]" },
};

const P0_IMAGE_FIELDS: Array<{
  kind: P0ImageKind;
  title: string;
  fieldKey: "logo_url" | "banner_url" | "business_image_url" | "product_image_url";
  emptyText: string;
}> = [
  { kind: "shop", title: "Shop image", fieldKey: "logo_url", emptyText: "No shop image uploaded" },
  { kind: "cover", title: "Cover image", fieldKey: "banner_url", emptyText: "No cover image uploaded" },
  { kind: "business", title: "Business image", fieldKey: "business_image_url", emptyText: "No business image uploaded" },
  { kind: "product", title: "Product image", fieldKey: "product_image_url", emptyText: "No product image uploaded" },
];

type VendorDocument = {
  id: string;
  vendor_id: string;
  document_type: string;
  document_number: string | null;
  file_name?: string | null;
  expiry_date: string | null;
  verification_status: string;
  document_status?: string | null;
  review_remark?: string | null;
  reviewed_at?: string | null;
  access_revoked_at?: string | null;
  access_restricted?: boolean;
  metadata?: Record<string, unknown> | null;
  storage_path?: string;
  created_at?: string;
};

const TASTER_DOC_TITLE: Record<string, string> = {
  food_certificate: "Food Safety Certificate (FSSAI)",
  government_id: "Government ID (Owner Proof)",
  bank_details: "Bank Details (Cheque / Passbook)",
  address_proof: "Address Proof",
};

function toTasterComplianceDocs(docs: VendorDocument[]): VendorComplianceDocument[] {
  const seenTypes = new Set<string>();
  return docs.map((d) => {
    const isHistory = seenTypes.has(d.document_type);
    seenTypes.add(d.document_type);
    const effectiveStatus = (
      d.document_status ||
      (d.verification_status === "verified"
        ? "verified"
        : d.verification_status === "rejected"
          ? "rejected"
          : d.verification_status === "under_review"
            ? "under_review"
            : "uploaded")
    ) as VendorComplianceDocument["documentStatus"];
    return {
      id: d.id,
      documentType: d.document_type as VendorComplianceDocument["documentType"],
      title: TASTER_DOC_TITLE[d.document_type] || d.document_type.replace(/_/g, " "),
      documentNumber: d.document_number ?? undefined,
      fileName: d.file_name || d.storage_path?.split("/").pop() || "document.pdf",
      expiryDate: d.expiry_date ?? undefined,
      storagePath: d.storage_path,
      verificationStatus: d.verification_status,
      documentStatus: effectiveStatus,
      reviewRemark: d.review_remark ?? undefined,
      reviewedAt: d.reviewed_at ?? undefined,
      accessRevokedAt: d.access_revoked_at ?? undefined,
      accessRestricted: d.access_restricted === true,
      metadata: d.metadata ?? undefined,
      isHistory,
    };
  });
}

type UpgradeInvitation = {
  id: string;
  vendor_id: string;
  invited_email: string;
  status: string;
  expires_at: string;
  target_vendor_id?: string | null;
};

type OperationsUser = { id: string; full_name: string; permissions: Permissions };
type P0Response = {
  vendors?: P0Vendor[];
  documents?: VendorDocument[];
  invitations?: UpgradeInvitation[];
  permissions?: Permissions;
  teamCanWrite?: boolean;
  teamWriteMessage?: string | null;
  operationsUsers?: OperationsUser[];
  error?: string;
};

const EMPTY_PERMISSIONS: Permissions = {
  can_create: false,
  can_review: false,
  can_cancel: false,
  can_reactivate: false,
  can_upgrade: false,
  can_upload: false,
};
const PERMISSION_LABELS: Array<{ key: Permission; label: string }> = [
  { key: "can_create", label: "Create" },
  { key: "can_review", label: "Review" },
  { key: "can_cancel", label: "Cancel" },
  { key: "can_reactivate", label: "Reactivate" },
  { key: "can_upgrade", label: "Upgrade" },
  { key: "can_upload", label: "Upload certificates" },
];

const inputClass = "mt-1 block w-full min-w-0 font-normal rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-[var(--s-202923,#174C3C)]";

async function p0Request<T>(action: string, body?: Record<string, unknown> | FormData, method = "POST"): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in again before managing Taster vendors.");
  const isFormData = body instanceof FormData;
  const response = await fetch("/api/p0/vendors", {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "POST" && !isFormData ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: isFormData ? body : JSON.stringify({ action, ...body }) } : {}),
  });
  const rawText = await response.text();
  let result: (T & { error?: string }) | null = null;
  if (rawText) {
    try {
      result = JSON.parse(rawText) as T & { error?: string };
    } catch {
      result = null;
    }
  }
  if (!response.ok) {
    const fallback = response.status === 413
      ? "Uploaded files exceed the server limit. Keep each image under 10 MB."
      : response.status === 403
        ? "Your account or Operations team is not authorized to create/edit Taster vendors."
        : rawText || response.statusText || `Taster vendor request failed (HTTP ${response.status}).`;
    const err = new Error(result?.error || fallback) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  return (result || {}) as T;
}

export function P0VendorManagement({ role }: { role: "operations" | "admin" }) {
  const isAdmin = role === "admin";
  const [vendors, setVendors] = useState<P0Vendor[]>([]);
  const [documents, setDocuments] = useState<VendorDocument[]>([]);
  const [invitations, setInvitations] = useState<UpgradeInvitation[]>([]);
  const [permissions, setPermissions] = useState<Permissions>(EMPTY_PERMISSIONS);
  const [teamCanWrite, setTeamCanWrite] = useState(true);
  const [teamWriteMessage, setTeamWriteMessage] = useState<string | null>(null);
  const [operationsUsers, setOperationsUsers] = useState<OperationsUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState({
    name: "", category: "", description: "", locality: "", address: "",
    latitude: "", longitude: "", radius: "5", contactName: "", contactPhone: "",
    businessEmail: "", whatsappNumber: "", durationHours: "7", fssaiRequired: true,
    fssaiNumber: "", expiryDate: "",
  });
  const [certificate, setCertificate] = useState<File | null>(null);
  const [otherCategory, setOtherCategory] = useState("");
  const [shopImage, setShopImage] = useState<File | null>(null);
  const [coverImage, setCoverImage] = useState<File | null>(null);
  const [businessImage, setBusinessImage] = useState<File | null>(null);
  const [productImage, setProductImage] = useState<File | null>(null);
  // A Connect vendor has no login, so Operations keeps the owner's ID, bank and address proof on the record.
  const [proofs, setProofs] = useState<{ government_id: File | null; address_proof: File | null }>({ government_id: null, address_proof: null });
  const [proofError, setProofError] = useState("");
  const shopImageInput = useRef<HTMLInputElement>(null);
  const coverImageInput = useRef<HTMLInputElement>(null);
  const businessImageInput = useRef<HTMLInputElement>(null);
  const productImageInput = useRef<HTMLInputElement>(null);
  const certInputRef = useRef<HTMLInputElement>(null);
  // Per-field inline validation errors (kept even after submit so the user sees what to fix)
  const [emailError, setEmailError] = useState("");
  const [phoneError, setPhoneError] = useState("");
  const [waError, setWaError] = useState("");
  const [fssaiError, setFssaiError] = useState("");
  const [expiryError, setExpiryError] = useState("");
  const [certError, setCertError] = useState("");
  const [shopImageError, setShopImageError] = useState("");
  const [coverImageError, setCoverImageError] = useState("");
  const [businessImageError, setBusinessImageError] = useState("");
  const [productImageError, setProductImageError] = useState("");
  const [emailDrafts, setEmailDrafts] = useState<Record<string, string>>({});
  const [editingEmailId, setEditingEmailId] = useState<string | null>(null);
  const [paymentPlanDrafts, setPaymentPlanDrafts] = useState<Record<string, string>>({});
  const [lastPaymentLinkByVendor, setLastPaymentLinkByVendor] = useState<Record<string, { landingUrl: string; paymentLinkUrl: string; emailMessage: string }>>({});
  const [upgrade, setUpgrade] = useState<Record<string, { email: string; planCode: string }>>({});
  const [certificateInputs, setCertificateInputs] = useState<Record<string, { number: string; expiry: string; file: File | null }>>({});
  const [certCardValidations, setCertCardValidations] = useState<Record<string, DocumentValidationEntry>>({});
  const [ownerDocUploading, setOwnerDocUploading] = useState<string | null>(null);
  const [docRejectTarget, setDocRejectTarget] = useState<VendorComplianceDocument | null>(null);
  const [docRejectRemark, setDocRejectRemark] = useState("");
  const [docValidations, setDocValidations] = useState<Record<string, DocumentValidationEntry>>({});
  const [permissionDrafts, setPermissionDrafts] = useState<Record<string, Permissions>>({});
  const [claimLink, setClaimLink] = useState("");
  const [p0Tab, setP0Tab] = useState<"All" | "Pending approval" | "Verified · Payment" | "Live" | "Upgraded" | "Cancelled">("All");

  const reload = useCallback(async () => {
    setError("");
    try {
      const result = await p0Request<P0Response>("", undefined, "GET");
      setVendors(result.vendors || []);
      setDocuments(result.documents || []);
      setInvitations(result.invitations || []);
      setPermissions(result.permissions || EMPTY_PERMISSIONS);
      setTeamCanWrite(result.teamCanWrite !== false);
      setTeamWriteMessage(result.teamWriteMessage || null);
      setOperationsUsers(result.operationsUsers || []);
      setPermissionDrafts(Object.fromEntries((result.operationsUsers || []).map((user) => [user.id, user.permissions])));
    } catch (caught) {
      setError(errorMessage(caught, "Taster vendor records could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void reload(); }, 0);
    return () => window.clearTimeout(timer);
  }, [reload]);

  const documentsByVendor = useMemo(() => {
    const map = new Map<string, VendorDocument[]>();
    for (const document of documents) {
      const list = map.get(document.vendor_id) || [];
      list.push(document);
      map.set(document.vendor_id, list);
    }
    return map;
  }, [documents]);

  const latestInvitations = useMemo(() => {
    const map = new Map<string, UpgradeInvitation>();
    for (const invitation of invitations) if (!map.has(invitation.vendor_id)) map.set(invitation.vendor_id, invitation);
    return map;
  }, [invitations]);

  function updateForm<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function validateP0Doc(key: string, expectedType: string, file: File | null, onAccepted?: (validFile: File | null) => void) {
    if (!file) {
      setDocValidations((prev) => { const next = { ...prev }; delete next[key]; return next; });
      onAccepted?.(null);
      return;
    }
    onAccepted?.(null);
    setDocValidations((prev) => ({ ...prev, [key]: { status: "validating" } }));
    const res = await requestDocumentValidation({
      file,
      expectedType,
      expectedDetails: {
        businessName: form.name || null,
        legalBusinessName: form.name || null,
        ownerName: form.contactName || null,
        representativeName: form.contactName || null,
        fssaiNumber: expectedType === "food_certificate" ? (form.fssaiNumber || null) : null,
        documentNumber: expectedType === "food_certificate" ? (form.fssaiNumber || null) : null,
        address: form.address || form.locality || null,
        expiryDate: expectedType === "food_certificate" ? (form.expiryDate || null) : null,
      },
    });
    if (res.status === "invalid_document") {
      const reason = /re-?upload|upload again/i.test(res.reason)
        ? res.reason
        : `${res.reason} Please re-upload a valid ${res.expectedLabel}.`;
      setDocValidations((prev) => ({ ...prev, [key]: { status: "invalid_document", result: { ...res, reason } } }));
      onAccepted?.(null);
      toast.error(reason);
      return;
    }
    setDocValidations((prev) => ({ ...prev, [key]: { status: res.status, result: res } }));
    onAccepted?.(file);
    if (res.status === "manual_verification_required") {
      toast.info(`${res.expectedLabel}: flagged for Manual Verification Required.`);
    }
  }

  async function createVendor(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!permissions.can_create && !isAdmin) return setError("Your account is not authorized to create Taster vendors.");

    // --- client-side field validation (values are kept on error) ---
    const emailProblem = emailFieldProblem(form.businessEmail, "business email address", true);
    const phoneProblem = phoneFieldProblem(form.contactPhone, "contact phone number");
    const waProblem = phoneFieldProblem(form.whatsappNumber, "WhatsApp number");
    const fssaiProblem = fssaiFieldProblem(form.fssaiNumber, true);
    const today = new Date().toISOString().slice(0, 10);
    const expiredProblem = !form.expiryDate
      ? "Enter the FSSAI certificate expiry date."
      : form.expiryDate < today
        ? "This certificate has expired. Use a date that is today or later."
        : null;
    const certMissing = !certificate ? "Upload the FSSAI certificate PDF to continue." : null;

    setEmailError(emailProblem ?? "");
    setPhoneError(phoneProblem ?? "");
    setWaError(waProblem ?? "");
    setFssaiError(fssaiProblem ?? "");
    setExpiryError(expiredProblem ?? "");
    if (certMissing) setCertError(certMissing);
    const proofMissing = !proofs.government_id || !proofs.address_proof
      ? `Upload the owner's ${[!proofs.government_id && "ID proof", !proofs.address_proof && "address proof"].filter(Boolean).join(" and ")} to continue.` : "";
    setProofError(proofMissing);

    if (emailProblem || phoneProblem || waProblem || fssaiProblem || expiredProblem || certMissing || proofMissing) return;

    const activeDocKeys = [
      ...(certificate ? ["food_certificate"] : []),
      ...(proofs.government_id ? ["government_id"] : []),
      ...(proofs.address_proof ? ["address_proof"] : []),
    ];
    for (const k of activeDocKeys) {
      const v = docValidations[k];
      if (v?.status === "validating") {
        const msg = "Please wait for AI document validation to complete before creating the vendor.";
        setError(msg);
        toast.info(msg);
        return;
      }
      if (v?.status === "invalid_document") {
        const msg = v.result?.reason || "Replace the invalid document before creating the Taster vendor.";
        setError(msg);
        toast.error(msg);
        return;
      }
    }

    // Certificate file type / size checks
    if (certificate) {
      if (certificate.type !== "application/pdf") {
        setCertError("Only PDF files are accepted for FSSAI certificates.");
        return;
      }
      if (certificate.size > 10 * 1024 * 1024) {
        setCertError("FSSAI certificate must be under 10 MB.");
        return;
      }
    }
    const imageChecks = [
      { file: shopImage, setErr: setShopImageError },
      { file: coverImage, setErr: setCoverImageError },
      { file: businessImage, setErr: setBusinessImageError },
      { file: productImage, setErr: setProductImageError },
    ];
    for (const check of imageChecks) {
      if (!check.file) continue;
      if (!["image/png", "image/jpeg", "image/webp"].includes(check.file.type)) {
        check.setErr("Choose a PNG, JPG or WebP image.");
        return;
      }
      if (check.file.size > MAX_UPLOAD_BYTES) {
        check.setErr("Image must be under 10 MB.");
        return;
      }
    }

    // Build canonical WhatsApp +91XXXXXXXXXX
    const rawWaDigits = normalizeIndianMobile(form.whatsappNumber)!;
    const whatsappNumber = `+91${rawWaDigits}`;
    const contactPhone = normalizeIndianMobile(form.contactPhone)!;

    if (!isAdmin && !permissions.can_upload) {
      const msg = "Your Operations account also needs certificate-upload permission to create a Taster vendor with the mandatory FSSAI certificate.";
      setError(msg);
      toast.error(msg);
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
    let createdVendorId: string | null = null;
    try {
      const buildCreateForm = (includeImages: boolean) => {
        const payload = new FormData();
        payload.append("action", "create");
        payload.append("name", form.name);
        payload.append("category", effectiveCategory);
        payload.append("description", form.description);
        payload.append("locality", form.locality);
        payload.append("address", form.address);
        payload.append("latitude", String(latNum));
        payload.append("longitude", String(lngNum));
        payload.append("serviceRadiusKm", String(Number(form.radius)));
        payload.append("contactName", form.contactName);
        payload.append("contactPhone", contactPhone);
        payload.append("businessEmail", form.businessEmail.trim().toLowerCase());
        payload.append("whatsappNumber", whatsappNumber);
        payload.append("durationHours", form.durationHours);
        payload.append("fssaiRequired", "true");
        if (includeImages) {
          if (shopImage) payload.append("shopImage", shopImage);
          if (coverImage) payload.append("coverImage", coverImage);
          if (businessImage) payload.append("businessImage", businessImage);
          if (productImage) payload.append("productImage", productImage);
        }
        return payload;
      };
      const effectiveCategory = form.category === "Other" ? otherCategory.trim() : form.category.trim();
      if (!effectiveCategory) {
        const msg = "Please select or enter a business category.";
        setError(msg);
        toast.error(msg);
        return;
      }
      // The pin decides which customers see the shop. It may be left blank, and is then found from the address.
      let latNum = form.latitude.trim() === "" ? NaN : Number(form.latitude);
      let lngNum = form.longitude.trim() === "" ? NaN : Number(form.longitude);
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
        const query = [form.address.trim(), form.locality.trim()].filter(Boolean).join(", ");
        const place = query ? await fetch(`/api/geocode?q=${encodeURIComponent(query)}`).then(async (res) => res.ok ? await res.json() as { latitude?: number; longitude?: number } : null).catch(() => null) : null;
        latNum = Number(place?.latitude);
        lngNum = Number(place?.longitude);
      }
      if (!Number.isFinite(latNum) || !Number.isFinite(lngNum) || (latNum === 0 && lngNum === 0)) {
        const msg = "We could not find this address on the map. Pin the shop on the map, or enter its latitude and longitude.";
        setError(msg);
        toast.error(msg);
        return;
      }

      const request = new FormData();
      request.append("action", "create");
      request.append("name", form.name);
      request.append("category", effectiveCategory);
      request.append("description", form.description);
      request.append("locality", form.locality);
      request.append("address", form.address);
      request.append("latitude", String(latNum));
      request.append("longitude", String(lngNum));
      request.append("serviceRadiusKm", String(Number(form.radius)));
      request.append("contactName", form.contactName);
      request.append("contactPhone", contactPhone);
      request.append("businessEmail", form.businessEmail.trim().toLowerCase());
      request.append("whatsappNumber", whatsappNumber);
      request.append("durationHours", form.durationHours);
      request.append("fssaiRequired", "true");
      if (shopImage) request.append("shopImage", shopImage);
      if (coverImage) request.append("coverImage", coverImage);
      if (businessImage) request.append("businessImage", businessImage);
      if (productImage) request.append("productImage", productImage);

      let result: { vendorId: string };
      try {
        result = await p0Request<{ vendorId: string }>("create", request);
      } catch (createErr) {
        const errStatus = (createErr as { status?: number })?.status;
        const hasAnyImage = Boolean(shopImage || coverImage || businessImage || productImage);
        if (errStatus === 413 && hasAnyImage) {
          // Retry creation without images, then upload each image individually to avoid combined payload 413 caps.
          result = await p0Request<{ vendorId: string }>("create", buildCreateForm(false));
          const individualImages: Array<[string, File | null]> = [
            ["shopImage", shopImage],
            ["coverImage", coverImage],
            ["businessImage", businessImage],
            ["productImage", productImage],
          ];
          for (const [fieldKey, file] of individualImages) {
            if (!file) continue;
            const imgForm = new FormData();
            imgForm.append("action", "update_images");
            imgForm.append("vendorId", result.vendorId);
            imgForm.append(fieldKey, file);
            await p0Request("update_images", imgForm);
          }
        } else {
          throw createErr;
        }
      }
      createdVendorId = result.vendorId;
      if (certificate) {
        await uploadLiveCertificate({
          vendorId: result.vendorId,
          file: certificate,
          documentNumber: form.fssaiNumber,
          expiryDate: form.expiryDate,
        });
      }
      for (const documentType of ["government_id", "address_proof"] as const) {
        const proof = proofs[documentType];
        if (proof) await uploadLiveCertificate({ vendorId: result.vendorId, file: proof, documentType });
      }
      const successMsg = "Taster vendor saved as pending, inactive and hidden until verification, payment and activation.";
      setNotice(successMsg);
      toast.success(successMsg);
      setProofs({ government_id: null, address_proof: null }); setProofError("");
      setCertificate(null);
      setShopImage(null);
      setCoverImage(null);
      setBusinessImage(null);
      setProductImage(null);
      if (shopImageInput.current) shopImageInput.current.value = "";
      if (coverImageInput.current) coverImageInput.current.value = "";
      if (businessImageInput.current) businessImageInput.current.value = "";
      if (productImageInput.current) productImageInput.current.value = "";
      if (certInputRef.current) certInputRef.current.value = "";
      setOtherCategory("");
      setEmailError(""); setPhoneError(""); setWaError(""); setFssaiError(""); setExpiryError(""); setCertError("");
      setDocValidations({});
      setShopImageError(""); setCoverImageError(""); setBusinessImageError(""); setProductImageError("");
      setForm({
        name: "", category: "", description: "", locality: "", address: "",
        latitude: "", longitude: "", radius: "5", contactName: "", contactPhone: "",
        businessEmail: "", whatsappNumber: "", durationHours: "7", fssaiRequired: true, fssaiNumber: "", expiryDate: "",
      });
      await reload();
    } catch (caught) {
      const rawMessage = errorMessage(caught, "Taster vendor could not be created.");
      const message = createdVendorId
        ? `Taster vendor ${createdVendorId} was created, but a follow-up step failed: ${rawMessage}. Do not create it again; use its listing below to retry.`
        : rawMessage;
      setError(message);
      toast.error(message);
      await reload();
    } finally {
      setBusy(false);
    }
  }
  async function review(vendorId: string, decision: "verified" | "rejected") {
    const question = decision === "verified"
      ? "Verify and approve this Taster vendor? The vendor will remain inactive and hidden until payment is confirmed and you click Activate Vendor."
      : "Reject this Taster vendor application?";
    if (!window.confirm(question)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("review", { vendorId, decision });
      const msg = decision === "verified"
        ? "Taster vendor verified. Send the payment link to collect the fee before activating."
        : "Taster vendor rejected.";
      setNotice(msg);
      toast.success(msg);
      await reload();
    } catch (caught) {
      const message = errorMessage(caught, "Taster vendor review could not be saved.");
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function resolveTasterDocumentUrl(doc: VendorComplianceDocument): Promise<string> {
    if (!doc.id) throw new Error("Document ID missing.");
    const token = await getAccessToken();
    if (!token) throw new Error("Sign in again before inspecting documents.");
    const res = await fetch(`/api/p0/vendors?inspectDocumentId=${encodeURIComponent(doc.id)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !json.url) throw new Error(json.error || "Could not load document preview.");
    return json.url;
  }

  async function handleTasterDocReview(
    doc: VendorComplianceDocument,
    status: "uploaded" | "under_review" | "verified" | "rejected",
    remark?: string,
  ) {
    if (!doc.id) return;
    if (status === "rejected" && (!remark || remark.trim().length < 3)) {
      setDocRejectTarget(doc);
      setDocRejectRemark("");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("review_document", { documentId: doc.id, status, remark });
      const msg = `${doc.title} marked ${status.replace("_", " ")}.`;
      setNotice(msg);
      toast.success(msg);
      await reload();
    } catch (caught) {
      const msg = errorMessage(caught, "Document review could not be saved.");
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function uploadMandatoryOwnerDoc(vendorId: string, docType: "government_id" | "address_proof", file: File) {
    if (file.size <= 0) return toast.error("The selected file is empty (0 bytes).");
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return toast.error("Only PDF files are accepted for compliance documents.");
    }
    if (file.size > 15 * 1024 * 1024) return toast.error("Document must be under 15 MB.");
    const key = `${vendorId}:${docType}`;
    setOwnerDocUploading(key);
    setError("");
    try {
      const vendorRecord = vendors.find((v) => v.id === vendorId);
      const aiRes = await requestDocumentValidation({
        file,
        expectedType: docType,
        expectedDetails: vendorRecord ? {
          businessName: vendorRecord.name || null,
          legalBusinessName: vendorRecord.name || null,
          ownerName: vendorRecord.p0_contact_name || null,
          representativeName: vendorRecord.p0_contact_name || null,
          address: vendorRecord.locality || null,
        } : null,
      });
      if (aiRes.status === "invalid_document") {
        toast.error(aiRes.reason || `Please re-upload a valid ${TASTER_DOC_TITLE[docType]}.`);
        return;
      }
      await uploadLiveCertificate({ vendorId, file, documentType: docType });
      const msg = `${TASTER_DOC_TITLE[docType]} uploaded and queued for inspection.`;
      setNotice(msg);
      toast.success(msg);
      await reload();
    } catch (caught) {
      const msg = errorMessage(caught, "Document upload failed.");
      setError(msg);
      toast.error(msg);
    } finally {
      setOwnerDocUploading(null);
    }
  }

  async function saveBusinessEmail(vendor: P0Vendor) {
    const nextEmail = (emailDrafts[vendor.id] ?? vendor.p0_business_email ?? "").trim().toLowerCase();
    const problem = emailFieldProblem(nextEmail, "business email address", true);
    if (problem) return setError(problem);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("update_email", { vendorId: vendor.id, email: nextEmail });
      setEditingEmailId(null);
      setNotice(`Business email updated to ${nextEmail}.`);
      toast.success("Business email updated.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Business email could not be updated."));
    } finally {
      setBusy(false);
    }
  }

  async function sendPaymentLink(vendor: P0Vendor) {
    const planCode = paymentPlanDrafts[vendor.id] || vendor.p0_payment_plan_code || "taster";
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await p0Request<{
        paymentLinkUrl: string;
        landingUrl: string;
        paymentReference: string;
        amountInr: number;
        emailSent: boolean;
        emailMessage: string;
      }>("send_payment_link", { vendorId: vendor.id, planCode });
      setLastPaymentLinkByVendor((current) => ({
        ...current,
        [vendor.id]: {
          landingUrl: result.landingUrl,
          paymentLinkUrl: result.paymentLinkUrl,
          emailMessage: result.emailMessage,
        },
      }));
      const msg = result.emailSent
        ? `Payment link (₹${result.amountInr.toFixed(2)}) created and emailed via Supabase Auth to ${vendor.p0_business_email}.`
        : `Payment link (₹${result.amountInr.toFixed(2)}) created (${result.paymentReference}). Email note: ${result.emailMessage}`;
      setNotice(msg);
      toast.success(result.emailSent ? "Payment link sent via Supabase Auth." : "Payment link generated.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Payment link could not be created."));
    } finally {
      setBusy(false);
    }
  }

  async function syncPaymentStatus(vendorId: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await p0Request<{ paymentStatus: string }>("sync_payment_status", { vendorId });
      const msg = res.paymentStatus === "paid"
        ? "Payment confirmed! You can now click Activate Vendor."
        : `Payment status checked: ${res.paymentStatus.replace(/_/g, " ")}.`;
      setNotice(msg);
      toast.success(msg);
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Could not refresh payment status."));
    } finally {
      setBusy(false);
    }
  }

  async function activateVendor(vendor: P0Vendor) {
    if (!window.confirm(`Activate ${vendor.name} on the Customer Marketplace now?`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("activate", { vendorId: vendor.id });
      const msg = `${vendor.name} is now active and visible on Customer Marketplace.`;
      setNotice(msg);
      toast.success(msg);
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Taster vendor could not be activated."));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(vendor: P0Vendor) {
    if (!window.confirm(`Cancel ${vendor.name}? This hides the vendor and revokes any pending upgrade invitation. The vendor record and analytics are retained.`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("cancel", { vendorId: vendor.id });
      setNotice("Taster vendor deactivated and hidden. Existing data and analytics were retained.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Taster vendor could not be cancelled."));
    } finally {
      setBusy(false);
    }
  }

  async function reactivate(vendor: P0Vendor) {
    if (!window.confirm(`Reactivate ${vendor.name}? Any old invitation remains revoked; a new invitation must be sent separately.`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("reactivate", { vendorId: vendor.id });
      setNotice("Taster vendor reactivated. A prior upgrade invitation was not restored.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Taster vendor could not be reactivated."));
    } finally {
      setBusy(false);
    }
  }

  async function startUpgrade(vendor: P0Vendor) {
    const details = upgrade[vendor.id] || { email: "", planCode: "crave" };
    if (!details.email.trim()) return setError("Enter the vendor account email for the upgrade.");
    setBusy(true);
    setError("");
    setNotice("");
    setClaimLink("");
    try {
      const result = await p0Request<{ status: string; invitationId: string; claimUrl?: string; emailSent?: boolean; emailMessage?: string; message?: string }>("upgrade", {
        vendorId: vendor.id,
        email: details.email,
        planCode: details.planCode,
      });
      if (result.claimUrl) {
        setClaimLink(result.claimUrl);
      }
      if (result.status === "claim_pending" && result.claimUrl) {
        setNotice(result.message || "Upgrade onboarding email sent. The vendor must sign in with that account (not Admin) and complete onboarding.");
      } else {
        setNotice(result.message || (result.emailSent === false
          ? `Invitation created, but email delivery failed (${result.emailMessage || "unknown error"}). Share the link below.`
          : "Invitation sent. The vendor must sign in with the invited email and complete full Vendor Onboarding."));
      }
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Upgrade invitation could not be sent."));
    } finally {
      setBusy(false);
    }
  }

  async function uploadCertificate(vendorId: string) {
    const value = certificateInputs[vendorId];
    if (!value?.file || !value.number.trim() || !value.expiry) return setError("Enter the certificate number, expiry and file.");
    if (value.file.size <= 0 || /^blank[._-]/i.test(value.file.name)) return setError("The selected certificate file is empty (0 bytes). Please upload a valid document.");
    const vCheck = certCardValidations[vendorId];
    if (vCheck?.status === "validating") return setError("Please wait for AI document validation to complete.");
    if (vCheck?.status === "invalid_document") {
      const msg = vCheck.result?.reason || "Replace the invalid FSSAI certificate before uploading.";
      setError(msg);
      toast.error(msg);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await uploadLiveCertificate({
        vendorId,
        file: value.file,
        documentNumber: value.number,
        expiryDate: value.expiry,
      });
      setNotice("Certificate uploaded for Taster vendor review.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Certificate upload failed."));
    } finally {
      setBusy(false);
    }
  }

  async function savePermissions(profileId: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await p0Request("permissions", { profileId, permissions: permissionDrafts[profileId] || EMPTY_PERMISSIONS });
      setNotice("Taster Vendor permissions updated and audited.");
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Taster Vendor permissions could not be updated."));
    } finally {
      setBusy(false);
    }
  }

  async function updateVendorImage(vendorId: string, kind: P0ImageKind, file: File | null, clear = false) {
    if (file) {
      if (file.size <= 0) return setError("The selected file is empty (0 bytes).");
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return setError("Choose a PNG, JPG or WebP image.");
      if (file.size > MAX_UPLOAD_BYTES) return setError("The file must be under 10 MB.");
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const formData = new FormData();
      formData.append("action", "update_images");
      formData.append("vendorId", vendorId);
      const paramMap: Record<P0ImageKind, { uploadKey: string; clearKey: string; label: string }> = {
        shop: { uploadKey: "shopImage", clearKey: "clearShopImage", label: "Shop image" },
        cover: { uploadKey: "coverImage", clearKey: "clearCoverImage", label: "Cover image" },
        business: { uploadKey: "businessImage", clearKey: "clearBusinessImage", label: "Business image" },
        product: { uploadKey: "productImage", clearKey: "clearProductImage", label: "Product image" },
      };
      const target = paramMap[kind];
      if (clear) formData.append(target.clearKey, "true");
      else if (file) formData.append(target.uploadKey, file);

      await p0Request("update_images", formData);
      const message = clear ? `${target.label} removed.` : `${target.label} updated.`;
      setNotice(message);
      toast.success(message);
      await reload();
    } catch (caught) {
      setError(errorMessage(caught, "Vendor image could not be updated."));
    } finally {
      setBusy(false);
    }
  }

  const hasPermission = (permission: Permission) => isAdmin || permissions[permission];

  const livePlanless = vendors.filter((v) => v.verification_status === "verified" && v.operational_status === "active" && !v.p0_cancelled_at && !v.p0_upgraded_to_vendor_id);
  const awaitingPaymentOrActivation = vendors.filter((v) => v.verification_status === "verified" && v.operational_status !== "active" && !v.p0_cancelled_at && !v.p0_upgraded_to_vendor_id);
  const waiting = vendors.filter((v) => ["submitted", "under_review", "changes_required"].includes(v.verification_status) && !v.p0_cancelled_at && !v.p0_upgraded_to_vendor_id);
  const upgradedList = vendors.filter((v) => Boolean(v.p0_upgraded_to_vendor_id));
  const cancelledList = vendors.filter((v) => Boolean(v.p0_cancelled_at) && !v.p0_upgraded_to_vendor_id);
  const pendingInvites = invitations.filter((i) => ["pending", "sent", "claim_pending", "onboarding_in_progress", "onboarding_submitted"].includes(i.status));
  const tabs = [
    ["All", vendors],
    ["Pending approval", waiting],
    ["Verified · Payment", awaitingPaymentOrActivation],
    ["Live", livePlanless],
    ["Upgraded", upgradedList],
    ["Cancelled", cancelledList],
  ] as const;
  const shownVendors = (tabs.find(([name]) => name === p0Tab) || tabs[0])[1];
  return <div className="space-y-5">
    <header>
      <h1 className="sp-title"><TwoTone text="Taster Vendors" /></h1>
      <p className="mt-1 text-sm text-[var(--s-565b50,#69756E)]">{isAdmin ? "Decide which Operations team members can create, inspect documents, approve, cancel and upgrade Taster Vendors." : "Directory listings you manage for Taster Vendors who connect with customers on WhatsApp. They have no login."} Taster Vendors is independent of the Crave, Thrive and Crown ordering plans.</p>
    </header>
    <div className="grid gap-4 sm:grid-cols-3"><div className="surface-card rounded-3xl p-5"><div className="text-[13px] text-[var(--s-565b50,#69756E)]">Taster vendors live</div><div className="mt-1 text-[28px] font-bold">{livePlanless.length}</div></div><div className="surface-card rounded-3xl p-5"><div className="text-[13px] text-[var(--s-565b50,#69756E)]">Waiting for approval</div><div className="mt-1 text-[28px] font-bold">{waiting.length}</div></div><div className="surface-card rounded-3xl p-5"><div className="text-[13px] text-[var(--s-565b50,#69756E)]">Upgrade invitations</div><div className="mt-1 text-[28px] font-bold">{pendingInvites.length}</div></div></div>

    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p>}
    {claimLink && <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900"><b>Authenticated ownership confirmation link</b><div className="mt-2 break-all">{claimLink}</div><button type="button" className="mt-2 font-black underline" onClick={() => void navigator.clipboard.writeText(claimLink)}>Copy claim link</button></div>}

    {isAdmin && <section className="surface-card rounded-3xl p-5">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">Operations permissions</h2><span className="text-xs text-[var(--s-565b50,#69756E)]">Every change is recorded in the audit log</span></div>
      <p className="mt-3 rounded-2xl bg-[var(--s-edf3fd,#EAEAEA)] p-3 text-xs font-medium text-[#285fba]">An Operations team member can never approve a Taster vendor they created themselves; it needs a different team member with the Review right. The Super Admin can approve any Taster vendor, and the audit log records when it was their own. Operations users have no Taster permissions until you assign them.</p>
      <div className="mt-4 space-y-4">
        {operationsUsers.map((user) => <div key={user.id} className="rounded-[18px] bg-[var(--s-f3ebda,#EAEAEA)] p-4">
          <div className="font-semibold">{user.full_name || "Operations user"}</div>
          <div className="mt-3 flex flex-wrap gap-3">
            {PERMISSION_LABELS.map(({ key, label }) => <label key={key} className="flex items-center gap-1.5 text-xs font-semibold">
              <input type="checkbox" checked={permissionDrafts[user.id]?.[key] || false} onChange={(event) => setPermissionDrafts((current) => ({
                ...current,
                [user.id]: { ...(current[user.id] || EMPTY_PERMISSIONS), [key]: event.target.checked },
              }))} />
              {label}
            </label>)}
          </div>
          <button type="button" onClick={() => void savePermissions(user.id)} disabled={busy} className="mt-3 rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">Save permissions</button>
        </div>)}
      </div>
    </section>}

    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
    <section className="space-y-3 xl:order-1">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Taster vendor status">{tabs.map(([name, list]) => <button key={name} type="button" role="tab" aria-selected={p0Tab === name} onClick={() => setP0Tab(name)} className={`h-10 rounded-full px-4 text-sm font-semibold ${p0Tab === name ? "bg-[var(--s-202923,#174C3C)] text-white" : "bg-white text-[var(--s-33362f,#202923)]"}`}>{name} · {list.length}</button>)}</div>
      {loading ? <p role="status" className="text-sm text-stone-500">Loading Taster vendor records…</p>
        : shownVendors.length === 0 ? <p className="rounded-2xl border border-dashed border-stone-300 p-6 text-sm text-stone-500">No Taster vendors have been created.</p>
          : shownVendors.map((vendor) => {
            const vendorDocs = documentsByVendor.get(vendor.id) || [];
            const complianceDocs = toTasterComplianceDocs(vendorDocs);
            const activeDocs = complianceDocs.filter((d) => !d.isHistory);
            const fssaiDoc = activeDocs.find((d) => d.documentType === "food_certificate");
            const invitation = latestInvitations.get(vendor.id);
            const todayIso = new Date().toISOString().slice(0, 10);
            const certificateValid = Boolean(fssaiDoc?.documentNumber && fssaiDoc.expiryDate && fssaiDoc.expiryDate >= todayIso);
            const mandatoryTypes = [
              "government_id",
              "address_proof",
              ...(vendor.p0_fssai_required ? ["food_certificate"] : []),
            ] as const;
            const verifiedMandatoryCount = mandatoryTypes.filter((docType) => {
              const doc = activeDocs.find((d) => d.documentType === docType);
              if (!doc || !doc.storagePath || doc.documentStatus !== "verified") return false;
              if (docType === "food_certificate" && (!doc.documentNumber || !doc.expiryDate || doc.expiryDate < todayIso)) return false;
              return true;
            }).length;
            const allMandatoryDocsVerified = verifiedMandatoryCount === mandatoryTypes.length;
            const missingOrRejectedOwnerTypes = (["government_id", "address_proof"] as const).filter((docType) => {
              const doc = activeDocs.find((d) => d.documentType === docType);
              return !doc || doc.documentStatus === "rejected";
            });
            const cancelled = Boolean(vendor.p0_cancelled_at);
            const isUpgradedToSubscription = Boolean(vendor.p0_upgraded_to_vendor_id);
            const approvalPending = !isUpgradedToSubscription && ["submitted", "under_review", "changes_required"].includes(vendor.verification_status);
            const upgradeValue = upgrade[vendor.id] || { email: "", planCode: "crave" };
            const certificateValue = certificateInputs[vendor.id] || { number: "", expiry: "", file: null };
            const paymentStatus: P0PaymentStatus = vendor.p0_payment_status || "awaiting_payment";
            const paymentBadge = PAYMENT_STATUS_META[paymentStatus] || PAYMENT_STATUS_META.awaiting_payment;
            const paymentReadyForActivation = vendor.verification_status === "verified" && paymentStatus === "paid";
            const emailEditing = editingEmailId === vendor.id;
            const draftedEmail = emailDrafts[vendor.id] ?? vendor.p0_business_email ?? "";
            const recentLink = lastPaymentLinkByVendor[vendor.id];
            const selectedPayPlan = paymentPlanDrafts[vendor.id] || vendor.p0_payment_plan_code || "taster";
            return <article key={vendor.id} className="surface-card rounded-3xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-lg font-semibold">{vendor.name}</h3>
                  <p className="text-xs text-stone-500">{vendor.category} · {vendor.locality} · {vendor.service_radius_km} km</p>
                  <p className="mt-1 text-xs text-stone-500">ID {vendor.id} · {vendor.latitude}, {vendor.longitude}</p>
                  <p className="mt-1 text-xs text-stone-500">Contact: {vendor.p0_contact_name} · {vendor.p0_contact_phone} · WhatsApp {vendor.whatsapp_number}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-600">
                    <span>Business email: <b>{vendor.p0_business_email || "Not set"}</b></span>
                    {!cancelled && (hasPermission("can_create") || hasPermission("can_review")) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (emailEditing) {
                            setEditingEmailId(null);
                          } else {
                            setEmailDrafts((c) => ({ ...c, [vendor.id]: vendor.p0_business_email || "" }));
                            setEditingEmailId(vendor.id);
                          }
                        }}
                        className="font-bold text-[var(--s-a33f27,#174C3C)] underline"
                      >
                        {emailEditing ? "Cancel" : "Edit email"}
                      </button>
                    )}
                  </div>
                  {emailEditing && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input
                        type="email"
                        aria-label={`Business email for ${vendor.name}`}
                        value={draftedEmail}
                        onChange={(event) => setEmailDrafts((c) => ({ ...c, [vendor.id]: event.target.value }))}
                        placeholder="business@example.com"
                        className="min-w-[220px] flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void saveBusinessEmail(vendor)}
                        className="rounded-lg bg-[var(--s-cc3a1e,#174C3C)] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                      >
                        Save email
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-3 py-1 text-xs font-semibold ${cancelled ? "bg-[var(--s-fdecef,#EAEAEA)] text-[#b42332]" : isUpgradedToSubscription ? "bg-indigo-100 text-indigo-800" : vendor.verification_status === "verified" ? "bg-[var(--s-eaf5ec,#EAEAEA)] text-[var(--s-21683b,#174C3C)]" : "bg-[#FFF4CF] text-[#795900]"}`}>{cancelled ? "Cancelled" : isUpgradedToSubscription ? "Upgraded · Subscription Active" : `${vendor.verification_status} · ${vendor.operational_status}`}</span>
                  {!cancelled && !isUpgradedToSubscription && (
                    <span className={`rounded-full px-3 py-1 text-xs font-semibold ${paymentBadge.className}`}>
                      {paymentBadge.label}
                    </span>
                  )}
                </div>
              </div>
              {vendor.p0_fssai_required && <p className={`mt-3 text-xs font-semibold ${certificateValid ? "text-[var(--s-21683b,#174C3C)]" : "text-[#795900]"}`}>
                FSSAI {certificateValid ? `on file · expires ${fssaiDoc?.expiryDate}` : "required · certificate not current"}
              </p>}
              {invitation && <p className="mt-2 text-xs text-stone-600">Upgrade invite: {invitation.invited_email} · {invitation.status === "onboarding_in_progress" ? "Vendor completing full onboarding" : invitation.status === "onboarding_submitted" ? "Full onboarding submitted – awaiting Operations verification & activation" : invitation.status === "completed" ? "Upgraded to subscription plan" : invitation.status} · expires {new Date(invitation.expires_at).toLocaleDateString()}</p>}

              <div className="mt-4 space-y-2.5 rounded-2xl border border-stone-200 bg-[#FBF7EE] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-[#1E1F1A]">
                    Document Verification Checklist
                  </span>
                  <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${allMandatoryDocsVerified ? "bg-[#eaf5ec] text-[#21683b]" : "bg-[#FFF4CF] text-[#795900]"}`}>
                    Mandatory: {verifiedMandatoryCount} of {mandatoryTypes.length} verified
                  </span>
                </div>
                <ComplianceDocumentList
                  vendor={{
                    id: vendor.id,
                    documents: complianceDocs,
                    fssaiNumber: fssaiDoc?.documentNumber,
                    expiryDate: fssaiDoc?.expiryDate,
                    certificateName: fssaiDoc?.fileName,
                  }}
                  vendorId={vendor.id}
                  viewerRole={role}
                  verifiedCountByStatus
                  maskSensitive
                  resolveDocumentUrl={resolveTasterDocumentUrl}
                  onReviewDoc={hasPermission("can_review") && !cancelled ? (doc, status) => void handleTasterDocReview(doc, status) : undefined}
                />
                {!cancelled && hasPermission("can_upload") && missingOrRejectedOwnerTypes.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-[#FFF4CF]/70 p-2.5 text-xs">
                    <p className="font-bold text-[#795900]">
                      Upload missing or rejected owner documents (PDF):
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {missingOrRejectedOwnerTypes.map((docType) => {
                        const uploadKey = `${vendor.id}:${docType}`;
                        const isUploadingThis = ownerDocUploading === uploadKey;
                        return (
                          <label
                            key={docType}
                            className="cursor-pointer rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#1E1F1A] hover:bg-amber-50"
                          >
                            {isUploadingThis ? `Uploading ${TASTER_DOC_TITLE[docType]}…` : `Upload ${TASTER_DOC_TITLE[docType]}`}
                            <input
                              type="file"
                              accept=".pdf,application/pdf"
                              disabled={Boolean(ownerDocUploading) || busy}
                              className="sr-only"
                              onChange={(event) => {
                                const picked = event.target.files?.[0] || null;
                                event.target.value = "";
                                if (picked) void uploadMandatoryOwnerDoc(vendor.id, docType, picked);
                              }}
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {P0_IMAGE_FIELDS.map(({ kind, title, fieldKey, emptyText }) => {
                  const imageUrl = vendor[fieldKey] || null;
                  return (
                    <div key={kind} className="rounded-2xl border border-stone-200 bg-[var(--s-f3ebda,#EAEAEA)] p-3">
                      <div className="flex items-center justify-between gap-2 text-xs font-bold text-[var(--s-1e1f1a,#202923)]">
                        <span>{title}</span>
                        {!cancelled && (hasPermission("can_create") || hasPermission("can_review")) && (
                          <div className="flex items-center gap-1.5">
                            <label className="cursor-pointer rounded-lg border border-stone-300 bg-white px-2 py-1 text-[11px] font-bold text-stone-700 hover:bg-stone-50">
                              {imageUrl ? "Replace" : "Upload"}
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                disabled={busy}
                                className="sr-only"
                                onChange={(event) => {
                                  const picked = event.target.files?.[0] || null;
                                  event.target.value = "";
                                  if (picked) void updateVendorImage(vendor.id, kind, picked);
                                }}
                              />
                            </label>
                            {imageUrl && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void updateVendorImage(vendor.id, kind, null, true)}
                                className="rounded-lg border border-red-200 bg-white px-2 py-1 text-[11px] font-bold text-red-600 hover:bg-red-50 disabled:opacity-50"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      {imageUrl ? (
                        <img src={imageUrl} alt={`${vendor.name} ${title.toLowerCase()}`} className="mt-2 h-24 w-full rounded-xl border border-stone-200 bg-white object-cover" />
                      ) : (
                        <p className="mt-2 text-[11px] text-stone-500">{emptyText}</p>
                      )}
                    </div>
                  );
                })}
              </div>

              {vendor.p0_fssai_required && (!certificateValid || fssaiDoc?.documentStatus === "rejected") && hasPermission("can_upload") && !cancelled && <div className="mt-4 space-y-2 rounded-xl bg-[#FFF4CF] p-3">
                <div className="grid gap-2 sm:grid-cols-4">
                  <input aria-label="FSSAI number" placeholder="FSSAI number" value={certificateValue.number} onChange={(event) => setCertificateInputs((current) => ({ ...current, [vendor.id]: { ...certificateValue, number: event.target.value } }))} className="rounded-lg border border-amber-200 px-3 py-2 text-xs" />
                  <input aria-label="Certificate expiry" type="date" value={certificateValue.expiry} onChange={(event) => setCertificateInputs((current) => ({ ...current, [vendor.id]: { ...certificateValue, expiry: event.target.value } }))} className="rounded-lg border border-amber-200 px-3 py-2 text-xs" />
                  <input aria-label="Certificate file" type="file" accept=".pdf,application/pdf" onChange={(event) => {
                    const f = event.target.files?.[0] || null;
                    if (!f) return;
                    if (f.size <= 0 || /^blank[._-]/i.test(f.name)) {
                      setError(`"${f.name}" is empty (0 bytes). Please re-upload a valid document.`);
                      event.target.value = "";
                      return;
                    }
                    event.target.value = "";
                    setCertificateInputs((current) => ({ ...current, [vendor.id]: { ...certificateValue, file: null } }));
                    setCertCardValidations((c) => ({ ...c, [vendor.id]: { status: "validating" } }));
                    void requestDocumentValidation({
                      file: f,
                      expectedType: "food_certificate",
                      expectedDetails: {
                        businessName: vendor.name || null,
                        legalBusinessName: vendor.name || null,
                        ownerName: vendor.p0_contact_name || null,
                        representativeName: vendor.p0_contact_name || null,
                        fssaiNumber: certificateValue.number || null,
                        documentNumber: certificateValue.number || null,
                        address: vendor.locality || null,
                        expiryDate: certificateValue.expiry || null,
                      },
                    }).then((res) => {
                      if (res.status === "invalid_document") {
                        const reason = /re-?upload|upload again/i.test(res.reason)
                          ? res.reason
                          : `${res.reason} Please re-upload a valid FSSAI certificate.`;
                        setCertCardValidations((c) => ({ ...c, [vendor.id]: { status: "invalid_document", result: { ...res, reason } } }));
                        setCertificateInputs((current) => ({ ...current, [vendor.id]: { ...certificateValue, file: null } }));
                        toast.error(reason);
                        return;
                      }
                      setCertCardValidations((c) => ({ ...c, [vendor.id]: { status: res.status, result: res } }));
                      setCertificateInputs((current) => ({ ...current, [vendor.id]: { ...certificateValue, file: f } }));
                    });
                  }} className="min-w-0 rounded-lg border border-amber-200 px-3 py-2 text-xs" />
                  <button type="button" onClick={() => void uploadCertificate(vendor.id)} disabled={busy || certCardValidations[vendor.id]?.status === "validating" || certCardValidations[vendor.id]?.status === "invalid_document"} className="rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">Upload certificate</button>
                </div>
                <DocumentValidationBadge entry={certCardValidations[vendor.id]} compact />
              </div>}

              {!cancelled && !isUpgradedToSubscription && vendor.verification_status === "verified" && vendor.operational_status !== "active" && (
                <div className="mt-4 space-y-2.5 rounded-2xl border border-stone-200 bg-[var(--s-fbf7ed,#EAEAEA)] p-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-[var(--s-1e1f1a,#202923)]">
                      Payment &amp; Activation Workflow
                    </div>
                    {vendor.p0_payment_amount_inr && (
                      <span className="font-semibold text-stone-600">
                        Fee: ₹{Number(vendor.p0_payment_amount_inr).toFixed(2)} {vendor.p0_payment_reference ? `· Ref ${vendor.p0_payment_reference}` : ""}
                      </span>
                    )}
                  </div>
                  {vendor.p0_payment_failure_reason && paymentStatus === "failed" && (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 font-semibold text-red-700">
                      Failure reason: {vendor.p0_payment_failure_reason}
                    </p>
                  )}
                  {(vendor.p0_payment_link_url || recentLink) && paymentStatus !== "paid" && (() => {
                    const linkExpired = isPaymentLinkExpired(vendor.p0_payment_expires_at, vendor.p0_payment_link_status)
                      || (paymentStatus === "failed" && /expired/i.test(String(vendor.p0_payment_failure_reason || "")));
                    const expiresLabel = formatPaymentLinkExpiryIst(vendor.p0_payment_expires_at);
                    return (
                    <div className={`rounded-xl border p-2.5 text-[11px] ${linkExpired ? "border-red-200 bg-red-50 text-red-900" : "border-sky-200 bg-sky-50 text-sky-900"}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">
                          {linkExpired ? `Expired payment link for ${vendor.p0_business_email || "vendor"}` : `Payment link generated for ${vendor.p0_business_email || "vendor"}`}
                        </span>
                        {linkExpired && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold uppercase text-red-800">
                            Expired
                          </span>
                        )}
                      </div>
                      {expiresLabel && (
                        <div className="mt-1">
                          <span className="font-semibold">{linkExpired ? "Expired at: " : "Valid until (48 hrs): "}</span>
                          <b>{expiresLabel}</b>
                        </div>
                      )}
                      {!linkExpired && recentLink?.landingUrl && (
                        <div className="mt-1 break-all">
                          <span className="font-semibold">Vendor Pay Page: </span>{recentLink.landingUrl}
                        </div>
                      )}
                      {!linkExpired && vendor.p0_payment_link_url && (
                        <div className="mt-1 break-all">
                          <span className="font-semibold">Razorpay URL: </span>{vendor.p0_payment_link_url}
                        </div>
                      )}
                      {!linkExpired && (
                        <div className="mt-1.5 flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard.writeText(recentLink?.landingUrl || vendor.p0_payment_link_url || "")}
                            className="font-black underline"
                          >
                            Copy payment link
                          </button>
                        </div>
                      )}
                    </div>
                    );
                  })()}
                  {paymentStatus === "paid" && (
                    <p className="font-semibold text-[var(--s-21683b,#174C3C)]">
                      Payment confirmed{vendor.p0_payment_id ? ` (${vendor.p0_payment_id})` : ""}. Ready for final activation.
                    </p>
                  )}
                  {hasPermission("can_review") && (
                    <div className="flex flex-wrap items-center gap-2">
                      {paymentStatus !== "paid" && (
                        <>
                          <select
                            aria-label={`Taster fee tier for ${vendor.name}`}
                            value={selectedPayPlan}
                            onChange={(event) => setPaymentPlanDrafts((c) => ({ ...c, [vendor.id]: event.target.value }))}
                            className="rounded-lg border border-stone-200 bg-white px-2.5 py-2 text-xs font-semibold"
                          >
                            <option value="taster">Taster · ₹499 + GST</option>
                            <option value="crave">Crave · ₹699 + GST</option>
                            <option value="thrive">Thrive · ₹799 + GST</option>
                            <option value="crown">Crown · ₹999 + GST</option>
                          </select>
                          <button
                            type="button"
                            disabled={busy || !vendor.p0_business_email}
                            onClick={() => void sendPaymentLink(vendor)}
                            className="rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
                          >
                            {paymentStatus === "failed" && /expired/i.test(String(vendor.p0_payment_failure_reason || ""))
                              ? "Generate & Resend Payment Link"
                              : paymentStatus === "payment_link_sent" || paymentStatus === "failed"
                                ? "Resend Payment Link"
                                : "Send Payment Link"}
                          </button>
                        </>
                      )}
                      {paymentStatus === "payment_link_sent" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void syncPaymentStatus(vendor.id)}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                        >
                          Refresh payment status
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || !paymentReadyForActivation}
                        onClick={() => void activateVendor(vendor)}
                        className="rounded-full bg-emerald-700 px-4 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        Activate Vendor
                      </button>
                    </div>
                  )}
                  {!paymentReadyForActivation && (
                    <p className="text-[11px] text-stone-500">
                      Vendor remains hidden from the Customer Marketplace until payment is confirmed and you click Activate Vendor.
                    </p>
                  )}
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                {approvalPending && !cancelled && hasPermission("can_review") && <>
                  <button type="button" onClick={() => void review(vendor.id, "verified")} disabled={busy || !allMandatoryDocsVerified} className="rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-45">Approve</button>
                  <button type="button" onClick={() => void review(vendor.id, "rejected")} disabled={busy} className="rounded-lg border border-red-200 px-3 py-2 text-xs font-black text-red-700 disabled:opacity-50">Reject</button>
                </>}
                {cancelled && hasPermission("can_reactivate") && <button type="button" onClick={() => void reactivate(vendor)} disabled={busy} className="rounded-lg border border-emerald-200 px-3 py-2 text-xs font-black text-emerald-800 disabled:opacity-50">Reactivate</button>}
                {!cancelled && vendor.operational_status === "active" && hasPermission("can_cancel") && <button type="button" onClick={() => void cancel(vendor)} disabled={busy} className="rounded-lg border border-red-200 px-3 py-2 text-xs font-black text-red-700 disabled:opacity-50">Cancel</button>}
              </div>
              {approvalPending && !cancelled && hasPermission("can_review") && !allMandatoryDocsVerified && (
                <p className="mt-2 text-[11px] font-semibold text-[#795900]">
                  Inspect and verify all {mandatoryTypes.length} mandatory compliance documents ({verifiedMandatoryCount} of {mandatoryTypes.length} verified) before approving this Taster vendor.
                </p>
              )}

              {!cancelled && !isUpgradedToSubscription && vendor.operational_status === "active" && hasPermission("can_upgrade") && <div className="mt-4 grid gap-2 border-t border-stone-100 pt-4 sm:grid-cols-[1fr_180px_auto]">
                <input type="email" placeholder="Vendor account email" value={upgradeValue.email} onChange={(event) => setUpgrade((current) => ({ ...current, [vendor.id]: { ...upgradeValue, email: event.target.value } }))} className="rounded-lg border border-stone-200 px-3 py-2 text-sm" />
                <select aria-label="Subscription plan" value={upgradeValue.planCode} onChange={(event) => setUpgrade((current) => ({ ...current, [vendor.id]: { ...upgradeValue, planCode: event.target.value } }))} className="rounded-lg border border-stone-200 px-3 py-2 text-sm">
                  <option value="taster">Taster · ₹499</option><option value="crave">Crave · ₹699</option><option value="thrive">Thrive · ₹799</option><option value="crown">Crown · ₹999</option>
                </select>
                <button type="button" onClick={() => void startUpgrade(vendor)} disabled={busy} className="rounded-lg bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-black text-white disabled:opacity-50">Invite / claim</button>
              </div>}
            </article>;
          })}
    </section>
    {hasPermission("can_create") && <form onSubmit={(event) => void createVendor(event)} className="surface-card h-fit rounded-3xl p-5 xl:order-2">
      <h2 className="text-lg font-semibold">Add a Taster Vendor</h2>
      <p className="mt-1 text-xs text-stone-500">Creates one unowned Taster vendor record; it starts pending, inactive and hidden. Coordinates and WhatsApp are required for later discovery.</p>
      {!teamCanWrite && teamWriteMessage && (
        <p role="alert" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
          {teamWriteMessage}
        </p>
      )}
      <div className="mt-4 grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-1">
        <label className="grid content-start text-xs font-bold">Business name<input required value={form.name} onChange={(event) => updateForm("name", event.target.value)} className={inputClass} /></label>
        <div className="flex flex-col text-xs font-bold">
          <span>Category</span>
          <Select value={form.category} onValueChange={(value) => updateForm("category", value)}>
            <SelectTrigger
              aria-label="Category"
              className="mt-1 h-[42px] w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm font-normal text-stone-900 outline-none focus:border-[var(--s-202923,#174C3C)]"

            >
              <SelectValue placeholder="Select a category" />
            </SelectTrigger>
            <SelectContent>
              {VENDOR_ONBOARDING_CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {cat}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {form.category === "Other" && (
          <label className="col-span-full grid min-w-0 content-start text-xs font-bold">
            Your category
            <input
              required
              value={otherCategory}
              onChange={(event) => setOtherCategory(event.target.value)}
              className={inputClass}
              placeholder="Enter your business category"
            />
          </label>
        )}
        <label className="grid content-start text-xs font-bold">Contact person<input required value={form.contactName} onChange={(event) => updateForm("contactName", event.target.value)} className={inputClass} /></label>
        <div className="grid content-start gap-1 text-xs font-bold">
          <label htmlFor="p0-business-email">Business Email Address <span className="text-red-600">*</span></label>
          <input
            id="p0-business-email"
            required
            type="email"
            value={form.businessEmail}
            onChange={(event) => {
              updateForm("businessEmail", event.target.value);
              if (emailError) setEmailError("");
            }}
            onBlur={() => setEmailError(emailFieldProblem(form.businessEmail, "business email address", true) ?? "")}
            placeholder="owner@business.com"
            className={inputClass}
          />
          <span className="mt-0.5 font-normal text-stone-500">Used to send Razorpay payment link &amp; notifications</span>
          {emailError && <p role="alert" className="text-xs font-semibold text-red-600">{emailError}</p>}
        </div>
        <div className="grid content-start gap-1 text-xs font-bold">
          <label htmlFor="p0-contact-phone">Contact phone</label>
          <input
            id="p0-contact-phone"
            required
            type="tel"
            inputMode="numeric"
            maxLength={10}
            value={form.contactPhone}
            onChange={(event) => {
              const v = event.target.value.replace(/[^\d]/g, "").slice(0, 10);
              updateForm("contactPhone", v);
              if (phoneError) setPhoneError("");
            }}
            onPaste={(event) => {
              event.preventDefault();
              const pasted = event.clipboardData.getData("text");
              const digits = normalizeIndianMobile(pasted) ?? pasted.replace(/[^\d]/g, "").slice(0, 10);
              updateForm("contactPhone", digits);
              if (phoneError) setPhoneError("");
            }}
            onBlur={() => setPhoneError(phoneFieldProblem(form.contactPhone, "contact phone number") ?? "")}
            placeholder="98XXXXXXXX"
            className={inputClass}
          />
          <span className="mt-0.5 font-normal text-stone-500">10 digits · first digit 6–9</span>
          {phoneError && <p role="alert" className="text-xs font-semibold text-red-600">{phoneError}</p>}
        </div>
        <div className="grid content-start gap-1 text-xs font-bold">
          <label htmlFor="p0-whatsapp-number">WhatsApp number</label>
          <input
            id="p0-whatsapp-number"
            required
            type="tel"
            inputMode="numeric"
            maxLength={10}
            value={form.whatsappNumber}
            onChange={(event) => {
              const v = event.target.value.replace(/[^\d]/g, "").slice(0, 10);
              updateForm("whatsappNumber", v);
              if (waError) setWaError("");
            }}
            onPaste={(event) => {
              event.preventDefault();
              const pasted = event.clipboardData.getData("text");
              const digits = normalizeIndianMobile(pasted) ?? pasted.replace(/[^\d]/g, "").slice(0, 10);
              updateForm("whatsappNumber", digits);
              if (waError) setWaError("");
            }}
            onBlur={() => setWaError(phoneFieldProblem(form.whatsappNumber, "WhatsApp number") ?? "")}
            placeholder="98XXXXXXXX"
            className={inputClass}
          />
          <span className="mt-0.5 font-normal text-stone-500">Stored as +91XXXXXXXXXX</span>
          {waError && <p role="alert" className="text-xs font-semibold text-red-600">{waError}</p>}
        </div>
        <label className="grid content-start text-xs font-bold">Locality<input required value={form.locality} onChange={(event) => {
          updateForm("locality", event.target.value);
          updateForm("latitude", "");
          updateForm("longitude", "");
        }} className={inputClass} /></label>
        <div className="col-span-full grid min-w-0 content-start gap-2 text-xs font-bold">
          <label className="grid content-start gap-1">
            Address<textarea value={form.address} onChange={(event) => {
          updateForm("address", event.target.value);
          updateForm("latitude", "");
          updateForm("longitude", "");
        }} className={inputClass} /></label>
        <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const trimmed = form.address.trim();
                if (!trimmed) {
                  toast.error("Please enter an address first.");
                  return;
                }
                if (!form.latitude.trim() || !form.longitude.trim()) {
                  try {
                    const q = [trimmed, form.locality.trim()].filter(Boolean).join(", ");
                    const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
                    const place = (await res.json()) as { latitude?: number; longitude?: number };
                    if (res.ok && Number.isFinite(place.latitude) && Number.isFinite(place.longitude)) {
                      updateForm("latitude", String(place.latitude));
                      updateForm("longitude", String(place.longitude));
                    }
                  } catch {
                    // Coordinates are optional; saving address proceeds even if geocode fails
                  }
                }
                setNotice("Address Saved");
                toast.success("Address Saved");
              }}
              className="inline-flex items-center justify-center rounded-xl bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-black text-white transition hover:bg-[var(--s-a8301a,#174C3C)]"
            >
              Save address
            </button>
          </div>
        </div>
        <P0VendorLocationPicker
          address={form.address}
          locality={form.locality}
          latitude={form.latitude}
          longitude={form.longitude}
          radiusKm={form.radius}
          onSave={(place) => {
            updateForm("address", place.address);
            updateForm("latitude", String(place.latitude));
            updateForm("longitude", String(place.longitude));
            setNotice("Address Saved");
            toast.success("Address Saved");
          }}
        />
        <div className="col-span-full grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 content-start text-xs font-bold">Latitude (optional)<input type="number" step="any" min="-90" max="90" value={form.latitude} onChange={(event) => updateForm("latitude", event.target.value)} placeholder="Optional" className={inputClass} /></label>
          <label className="grid min-w-0 content-start text-xs font-bold">Longitude (optional)<input type="number" step="any" min="-180" max="180" value={form.longitude} onChange={(event) => updateForm("longitude", event.target.value)} placeholder="Optional" className={inputClass} /></label>
        </div>
        <div className="col-span-full grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 content-start text-xs font-bold">Service radius (km)<input required type="number" step="0.5" min="0.5" max="100" value={form.radius} onChange={(event) => updateForm("radius", event.target.value)} className={inputClass} /></label>
          <label className="grid min-w-0 content-start text-xs font-bold">Operating duration (hours/day)<input required type="number" min="1" max="24" value={form.durationHours} onChange={(event) => updateForm("durationHours", event.target.value)} className={inputClass} /></label>
        </div>
        <div className="col-span-full grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-1">
          <UploadField label="Shop image (optional)" kind="image" file={shopImage} error={shopImageError} inputRef={shopImageInput} onPick={(f) => { setShopImage(f); setShopImageError(""); }} onClear={() => { setShopImage(null); setShopImageError(""); if (shopImageInput.current) shopImageInput.current.value = ""; }} />
          <UploadField label="Cover image (optional)" kind="image" file={coverImage} error={coverImageError} inputRef={coverImageInput} onPick={(f) => { setCoverImage(f); setCoverImageError(""); }} onClear={() => { setCoverImage(null); setCoverImageError(""); if (coverImageInput.current) coverImageInput.current.value = ""; }} />
          <UploadField label="Business image (optional)" kind="image" file={businessImage} error={businessImageError} inputRef={businessImageInput} onPick={(f) => { setBusinessImage(f); setBusinessImageError(""); }} onClear={() => { setBusinessImage(null); setBusinessImageError(""); if (businessImageInput.current) businessImageInput.current.value = ""; }} />
          <UploadField label="Product image (optional)" kind="image" file={productImage} error={productImageError} inputRef={productImageInput} onPick={(f) => { setProductImage(f); setProductImageError(""); }} onClear={() => { setProductImage(null); setProductImageError(""); if (productImageInput.current) productImageInput.current.value = ""; }} />
        </div>
        <label className="col-span-full grid min-w-0 content-start text-xs font-bold">Description<textarea value={form.description} onChange={(event) => updateForm("description", event.target.value)} className={inputClass} /></label>
      </div>
      <fieldset className="mt-4 rounded-2xl border border-stone-200 p-4">
        <legend className="px-1 text-sm font-bold">FSSAI certificate <span className="text-red-600">*</span></legend>
        <p className="mb-3 text-xs text-stone-600">Mandatory for every new Taster vendor. Provide the 14-digit licence number, expiry date, and PDF certificate.</p>
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-1">
          <div className="grid min-w-0 content-start gap-1 text-xs font-bold">
            <label htmlFor="p0-fssai-number">FSSAI number</label>
            <input
              id="p0-fssai-number"
              required
              type="text"
              inputMode="numeric"
              maxLength={14}
              value={form.fssaiNumber}
              onChange={(event) => {
                const v = event.target.value.replace(/[^\d]/g, "").slice(0, 14);
                updateForm("fssaiNumber", v);
                if (fssaiError) setFssaiError("");
              }}
              onBlur={() => setFssaiError(fssaiFieldProblem(form.fssaiNumber, true) ?? "")}
              placeholder="14-digit FSSAI licence number"
              className={inputClass}
            />
            <span className="mt-0.5 font-normal text-stone-500">{form.fssaiNumber.length}/14 digits</span>
            {fssaiError && <p role="alert" className="text-xs font-semibold text-red-600">{fssaiError}</p>}
          </div>
          <div className="grid min-w-0 content-start gap-1 text-xs font-bold">
            <label htmlFor="p0-expiry-date">Expiry date</label>
            <input
              id="p0-expiry-date"
              required
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={form.expiryDate}
              onChange={(event) => { updateForm("expiryDate", event.target.value); if (expiryError) setExpiryError(""); }}
              onBlur={() => {
                const today = new Date().toISOString().slice(0, 10);
                setExpiryError(!form.expiryDate ? "Enter the FSSAI certificate expiry date." : form.expiryDate < today ? "This certificate has expired." : "");
              }}
              className={inputClass}
            />
            {expiryError && <p role="alert" className="text-xs font-semibold text-red-600">{expiryError}</p>}
          </div>
          <UploadField label="Certificate file (PDF only)" kind="pdf" file={certificate} error={certError} inputRef={certInputRef} validation={docValidations.food_certificate} onPick={(f) => { setCertError(""); void validateP0Doc("food_certificate", "food_certificate", f, (accepted) => setCertificate(accepted)); }} onClear={() => { setCertError(""); void validateP0Doc("food_certificate", "food_certificate", null, () => setCertificate(null)); if (certInputRef.current) certInputRef.current.value = ""; }} />
        </div>
      </fieldset>
      <fieldset className="mt-4 rounded-2xl border border-stone-200 p-4">
        <legend className="px-1 text-sm font-bold">Owner documents <span className="text-red-600">*</span></legend>
        <p className="mb-3 text-xs text-stone-600">Required for every Taster vendor. They are kept on the vendor record and are not shown to customers.</p>
        <div className="grid min-w-0 items-stretch gap-3 md:grid-cols-2 xl:grid-cols-1">
          <UploadField label="ID proof (PDF)" kind="pdf" file={proofs.government_id} error="" validation={docValidations.government_id} onPick={(f) => { setProofError(""); void validateP0Doc("government_id", "government_id", f, (accepted) => setProofs((c) => ({ ...c, government_id: accepted }))); }} onClear={() => { void validateP0Doc("government_id", "government_id", null, () => setProofs((c) => ({ ...c, government_id: null }))); }} />
          <UploadField label="Address proof (PDF)" kind="pdf" file={proofs.address_proof} error="" validation={docValidations.address_proof} onPick={(f) => { setProofError(""); void validateP0Doc("address_proof", "address_proof", f, (accepted) => setProofs((c) => ({ ...c, address_proof: accepted }))); }} onClear={() => { void validateP0Doc("address_proof", "address_proof", null, () => setProofs((c) => ({ ...c, address_proof: null }))); }} />
        </div>
        {proofError && <p role="alert" className="mt-2 text-xs font-semibold text-red-600">{proofError}</p>}
      </fieldset>
      {(emailError || phoneError || waError || fssaiError || expiryError || certError) && (
        <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">
          Correct the highlighted fields above before creating the vendor.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">
          {error}
        </p>
      )}
      <button
        disabled={busy || !teamCanWrite || Object.values(docValidations).some((v) => v.status === "validating" || v.status === "invalid_document") || Boolean(phoneError || waError || fssaiError || expiryError || certError || emailError)}
        className="mt-4 h-12 w-full rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-5 text-sm font-bold text-white disabled:opacity-50"
      >
        {busy ? "Saving…" : "Create pending Taster vendor"}
      </button>
    </form>}
    </div>

    <Dialog open={Boolean(docRejectTarget)} onOpenChange={(v) => { if (!v) { setDocRejectTarget(null); setDocRejectRemark(""); } }}>
      <DialogContent className="max-w-md rounded-3xl p-6">
        <DialogHeader>
          <DialogTitle className="text-lg font-black">Reject Compliance Document</DialogTitle>
          <DialogDescription className="text-xs text-stone-500">
            Enter clear remarks explaining what {docRejectTarget?.title} requires before this Taster vendor can be approved.
          </DialogDescription>
        </DialogHeader>
        <textarea
          value={docRejectRemark}
          onChange={(event) => setDocRejectRemark(event.target.value)}
          rows={3}
          maxLength={500}
          placeholder="e.g. Uploaded PDF is blurred / signature or address mismatch..."
          className="w-full rounded-xl border border-stone-200 bg-white p-3 text-sm outline-none focus:border-[#202923]"
        />
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => setDocRejectTarget(null)}>Cancel</Button>
          <Button
            type="button"
            disabled={busy || docRejectRemark.trim().length < 3}
            onClick={() => {
              const target = docRejectTarget;
              const remark = docRejectRemark.trim();
              setDocRejectTarget(null);
              if (target) void handleTasterDocReview(target, "rejected", remark);
            }}
            className="bg-[#b42332] text-white"
          >
            Confirm Reject
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

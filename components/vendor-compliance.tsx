"use client";
// Vendor onboarding, step 4: the Food Safety Certificate, six optional compliance documents (PDF only), and the Terms &
// Conditions with a built-in viewer. Also exports the viewer and a PDF preview so the vendor's Verification page can reuse them.
import { useEffect, useState, type ReactNode } from "react";
import { AGREEMENT_DOCUMENTS } from "@/lib/agreements";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Eye, FileText, Lock, ShieldCheck, Trash2, Upload } from "lucide-react";
import { DocumentPreviewModal, type PreviewDocumentInput } from "@/components/document-preview-modal";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { signedVendorDocumentUrl } from "@/lib/supabase";
import {
  RESTRICTED_VERIFIED_DOC_MESSAGE,
  canRoleInspectVendorDocument,
} from "@/lib/document-privacy";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  addressProofChoices, BUSINESS_REG_TYPES, CONFIDENTIAL_DOCUMENT_RETENTION_POLICY, GOV_ID_TYPES, GSTIN_PATTERN,
  LLP_ENTITY_PROOF_TYPES, PARTNERSHIP_ENTITY_PROOF_TYPES,
  SOLE_PROP_ENTITY_PROOF_TYPES,
  VENDOR_TERMS_EFFECTIVE, VENDOR_TERMS_PDF, VENDOR_TERMS_VERSION,
  fssaiClassificationAdvisory, fssaiFieldProblem, getComplianceDocProblems, getComplianceDocSpecs,
  getSupportingPremisesProofChoices, isRequiredCompliance, maskNumber, pdfProblem, shouldShowAddressProofRef,
  validateGstPanConsistency, validatePdfDocument,
  type ComplianceFields, type ComplianceRequirementContext, type OptionalComplianceKey, type VendorComplianceDocument,
} from "@/lib/vendor-compliance";
import { FSSAI_LICENCE_TYPES, GST_SUPPLY_TYPES, type GstSupplyType } from "@/lib/vendor-onboarding-config";
import {
  requestDocumentValidation,
  type DocumentValidationResult,
} from "@/lib/document-validation";
import {
  DocumentValidationBadge,
  type DocumentValidationEntry,
} from "@/components/document-validation-badge";
import type { P0UpgradeReusableDoc } from "@/lib/p0-upgrade-onboarding";

const fieldInput = "h-11 w-full min-w-0 rounded-xl border border-stone-200 bg-white px-3.5 text-sm outline-none focus:border-[var(--s-202923,#174C3C)] focus:ring-2 focus:ring-[var(--s-cc3a1e,#174C3C)]/10";

function Labelled({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return <div className="min-w-0"><label htmlFor={htmlFor} className="mb-1.5 block text-xs font-black uppercase tracking-[.12em] text-stone-500">{label}</label>{children}</div>;
}

/** Shows an uploaded document (PDF or image) in the custom in-app preview modal without browser PDF toolbars or external links. */
export function PdfPreviewDialog({ doc, onClose }: { doc: PreviewDocumentInput; onClose: () => void }) {
  return <DocumentPreviewModal doc={doc} onClose={onClose} />;
}

/** Document viewer dialog for Terms & Conditions or Privacy Policy. `onAccept` adds an "Accept & close" button. */
export function TermsViewerDialog({ open, onClose, onAccept,
  title = "Sheplates Terms & Conditions",
  docUrl = "/docs/sheplates-vendor-terms-v1.0.txt",
  version = VENDOR_TERMS_VERSION,
  effectiveDate = VENDOR_TERMS_EFFECTIVE,
}: { open: boolean; onClose: () => void; onAccept?: () => void;
  title?: string;
  docUrl?: string;
  version?: string;
  effectiveDate?: string;
}) {
    const [termsText, setTermsText] = useState("");

  useEffect(() => {
    if (!open) return;

    let active = true;

    fetch(docUrl)
      .then((response) => {
        if (!response.ok) throw new Error("Failed to load document");
        return response.text();
      })
      .then((text) => {
        if (active) setTermsText(text);
      })
      .catch(() => {
        if (active) toast.error(`Could not load ${title}`);
      });

    return () => {
      active = false;
    };
  }, [open, docUrl, title]);
  return <Dialog open={open} onOpenChange={(value) => { if (!value) onClose(); }}>
    <DialogContent data-testid="terms-viewer" className="max-h-[94vh] w-[95vw] max-w-4xl overflow-hidden rounded-[28px] p-0 sm:max-w-4xl">
      <div className="flex h-[85vh] flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-stone-200 bg-white px-5 py-4 pr-14">
          <div className="flex min-w-0 items-center gap-3"><div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]"><FileText className="size-5" /></div>
            <div className="min-w-0"><DialogTitle className="text-lg font-black text-[var(--s-1e1f1a,#202923)]">{title}</DialogTitle><DialogDescription className="text-xs text-stone-500">Version {version} · Effective Date: {effectiveDate}</DialogDescription></div></div>
        </div>
<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white px-5 py-5 sm:px-8">
  <h2 className="mb-2 text-xl font-black text-[var(--s-a33f27,#174C3C)]">
    {title}
  </h2>

  <p className="mb-5 text-xs text-stone-500">
    Version {version} · Effective Date: {effectiveDate}
  </p>

  <div className="whitespace-pre-wrap break-words text-sm leading-7 text-[var(--s-33362f,#202923)]">
    {termsText || `Loading ${title}...`}
        </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-white px-5 py-3">
          <div className="flex gap-2"><Button type="button" variant="outline" size="sm" onClick={onClose} className="rounded-xl font-bold">Close</Button>
            {onAccept && <Button type="button" size="sm" onClick={onAccept} className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] font-bold text-white hover:bg-[var(--s-a8301a,#174C3C)]"><Check className="size-4" />Accept &amp; close</Button>}</div>
        </div>
        </div>
    </DialogContent>
  </Dialog>;
}

/** In-app viewer for the Sheplates Privacy Policy. */
export function PrivacyPolicyDialog({ open, onClose, onAccept }: { open: boolean; onClose: () => void; onAccept?: () => void }) {
  return (
    <TermsViewerDialog
      open={open}
      onClose={onClose}
      onAccept={onAccept}
      title="Sheplates Privacy Policy"
      docUrl="/docs/sheplates-privacy-policy-v1.0.txt"
    />
  );
}

type UploadProps = {
  inputId: string;
  label: string;
  file: File | null;
  setFile: (file: File | null) => void;
  uploadLabel: string;
  onPreview: (file: File, title: string) => void;
  previewTitle: string;
  validation?: DocumentValidationEntry | null;
  onValidateFile?: (file: File | null) => Promise<DocumentValidationResult | null>;
  reusedDoc?: P0UpgradeReusableDoc | null;
};

function PdfUpload({ inputId, label, file, setFile, uploadLabel, onPreview, previewTitle, validation, onValidateFile, reusedDoc }: UploadProps) {
  async function choose(next: File | null) {
    if (!next) return;
    const problem = await validatePdfDocument(next, label);
    if (problem) return void toast.error(problem);
    if (onValidateFile) {
      // Do not store or display the file as uploaded until AI validation accepts or flags it for manual review.
      setFile(null);
      const res = await onValidateFile(next);
      if (res?.status === "invalid_document") {
        return;
      }
    }
    setFile(next);
    toast.success(`${label} uploaded in PDF format`);
  }
  const isInvalid = validation?.status === "invalid_document";
  const isValidating = validation?.status === "validating";
  if (file) return <div className="space-y-1.5">
    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] p-3">
      <div className="flex min-w-0 items-center gap-2"><span className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-[10px] font-black text-red-700">PDF</span><span className="truncate text-xs font-bold text-[var(--s-1e1f1a,#202923)]">{file.name}</span><span className="shrink-0 font-mono text-[10px] text-stone-500">({(file.size / 1024).toFixed(1)} KB)</span></div>
      <div className="flex shrink-0 items-center gap-1">
        <label htmlFor={`${inputId}-replace`} className="cursor-pointer rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-bold text-stone-700 hover:bg-stone-50">
          Replace
          <input id={`${inputId}-replace`} type="file" accept=".pdf,application/pdf" className="sr-only" onChange={(event) => { void choose(event.target.files?.[0] || null); event.target.value = ""; }} />
        </label>
        <button type="button" aria-label={`Preview ${file.name}`} onClick={() => onPreview(file, previewTitle)} className="grid size-8 place-items-center rounded-lg text-stone-600 hover:bg-white"><Eye className="size-4" /></button>
        <button type="button" aria-label={`Remove ${file.name}`} onClick={() => { setFile(null); void onValidateFile?.(null); }} className="grid size-8 place-items-center rounded-lg text-red-600 hover:bg-white"><Trash2 className="size-4" /></button>
      </div>
    </div>
    <DocumentValidationBadge entry={validation} />
  </div>;
  if (reusedDoc && !isInvalid && !isValidating) return <div className="space-y-1.5">
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50/70 p-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-black text-emerald-800">VERIFIED</span>
        <span className="truncate text-xs font-bold text-emerald-950">{reusedDoc.fileName}</span>
        <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-emerald-800">From Taster profile</span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <label htmlFor={`${inputId}-reused-replace`} className="cursor-pointer rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100">
          Replace PDF
          <input id={`${inputId}-reused-replace`} type="file" accept=".pdf,application/pdf" className="sr-only" onChange={(event) => { void choose(event.target.files?.[0] || null); event.target.value = ""; }} />
        </label>
      </div>
    </div>
  </div>;
  return <div className="space-y-1.5">
    <label htmlFor={inputId} className={`grid min-h-20 cursor-pointer place-items-center rounded-xl border border-dashed p-3 text-center transition ${isInvalid ? "border-rose-300 bg-rose-50/40 hover:border-rose-400" : isValidating ? "border-sky-300 bg-sky-50/40" : "border-stone-300 bg-white hover:border-[var(--s-202923,#174C3C)]"}`}>
      <input id={inputId} type="file" accept=".pdf,application/pdf" disabled={isValidating} className="sr-only" onChange={(event) => { void choose(event.target.files?.[0] || null); event.target.value = ""; }} />
      <span className="flex items-center gap-1.5 text-xs font-bold text-stone-700">
        <Upload className="size-3.5 text-stone-400" />
        {isValidating ? `Validating ${label}…` : isInvalid ? `Upload rejected · Re-upload ${label}` : uploadLabel}
      </span>
    </label>
    <DocumentValidationBadge entry={validation} />
  </div>;
}

export type ComplianceStepProps = {
  fssai: string; setFssai: (value: string) => void;
  expiry: string; setExpiry: (value: string) => void; minExpiry: string;
  certificate: File | null; setCertificate: (file: File | null) => void;
  fssaiLicenceType?: string; setFssaiLicenceType?: (value: string) => void;
  fssaiBusinessName?: string; setFssaiBusinessName?: (value: string) => void;
  fssaiPremisesAddress?: string; setFssaiPremisesAddress?: (value: string) => void;
  fssaiFoodActivity?: string; setFssaiFoodActivity?: (value: string) => void;
  gstRegistered?: boolean; setGstRegistered?: (value: boolean) => void;
  gstSupplyType?: GstSupplyType; setGstSupplyType?: (value: GstSupplyType) => void;
  gstUnregisteredDeclaration?: boolean; setGstUnregisteredDeclaration?: (value: boolean) => void;
  gstEnrolmentEligible?: boolean; setGstEnrolmentEligible?: (value: boolean) => void;
  gstEnrolmentNumber?: string; setGstEnrolmentNumber?: (value: string) => void;
  businessEntity?: string;
  businessName?: string;
  tradeName?: string;
  ownerName?: string;
  legalBusinessName?: string;
  principalAddress?: string;
  addressFssaiConfirmed?: boolean; setAddressFssaiConfirmed?: (value: boolean) => void;
  premisesOwnership?: string;
  repDesignation?: string;
  fields: ComplianceFields; setField: <K extends keyof ComplianceFields>(key: K, value: ComplianceFields[K]) => void;
  files: Partial<Record<OptionalComplianceKey, File | null>>; setFile: (key: OptionalComplianceKey, file: File | null) => void;
  fssaiError?: string;
  expiryError?: string;
  certificateError?: string;
  fssaiInputRef?: React.Ref<HTMLInputElement>;
  expiryInputRef?: React.Ref<HTMLInputElement>;
  /** Open this document (used when a required one is missing). `at` changes each time so the same document can be asked for again. */
  openDoc?: { key: OptionalComplianceKey; at: number } | null;
  docProblem?: { key: OptionalComplianceKey; message: string } | null;
  validationStates?: Record<string, DocumentValidationEntry>;
  onValidationChange?: (key: string, entry: DocumentValidationEntry | null) => void;
  reusedDocuments?: Partial<Record<"food_certificate" | OptionalComplianceKey, P0UpgradeReusableDoc>>;
    };

export function ComplianceStep(p: ComplianceStepProps) {
  const [preview, setPreview] = useState<{ title: string; fileName: string; url: string } | null>(null);
  const [activeDocKey, setActiveDocKey] = useState<OptionalComplianceKey>("pan");
  useEffect(() => { if (p.openDoc) setActiveDocKey(p.openDoc.key); }, [p.openDoc]);
  const [localGstRegistered, setLocalGstRegistered] = useState(() => Boolean(p.files.business_details && p.fields.businessRegType === "GSTIN Certificate"));
  const gstRegistered = p.gstRegistered ?? localGstRegistered;
  const setGstRegistered = p.setGstRegistered ?? setLocalGstRegistered;
  const [localUnregDecl, setLocalUnregDecl] = useState(false);
  const gstUnregisteredDeclaration = p.gstUnregisteredDeclaration ?? localUnregDecl;
  const setGstUnregisteredDeclaration = p.setGstUnregisteredDeclaration ?? setLocalUnregDecl;
  const [localEcoEligible, setLocalEcoEligible] = useState(false);
  const gstEnrolmentEligible = p.gstEnrolmentEligible ?? localEcoEligible;
  const setGstEnrolmentEligible = p.setGstEnrolmentEligible ?? setLocalEcoEligible;
  const [localEcoNumber, setLocalEcoNumber] = useState("");
  const gstEnrolmentNumber = p.gstEnrolmentNumber ?? localEcoNumber;
  const setGstEnrolmentNumber = p.setGstEnrolmentNumber ?? setLocalEcoNumber;
  const [localSupplyType, setLocalSupplyType] = useState<GstSupplyType>("goods");
  const gstSupplyType = p.gstSupplyType ?? localSupplyType;
  const setGstSupplyType = p.setGstSupplyType ?? setLocalSupplyType;
  const [localValidations, setLocalValidations] = useState<Record<string, DocumentValidationEntry>>({});
  const validationStates = p.validationStates ?? localValidations;
  const updateValidation = (key: string, entry: DocumentValidationEntry | null) => {
    if (p.onValidationChange) {
      p.onValidationChange(key, entry);
      return;
    }
    setLocalValidations((prev) => {
      if (!entry) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: entry };
    });
  };

  function subTypeForDocKey(key: string): string | null {
    if (key === "food_certificate") return p.fssaiLicenceType || null;
    if (key === "government_id") return p.fields.govIdType || null;
    if (key === "address_proof") return effectiveAddressProofType;
    if (key === "premises_supporting_proof") return p.fields.premisesSupportingType || null;
    if (key === "business_details") return p.fields.businessRegType || "GSTIN Certificate";
    if (key === "entity_proof") return p.fields.entityProofType || null;
    if (key === "entity_incorporation") {
      return p.businessEntity === "LLP" ? "LLP Agreement" : "Certificate of Incorporation";
    }
    return null;
  }

  function expectedDetailsForDocKey(key: string) {
    const base = {
      businessName: p.businessName || null,
      tradeName: p.tradeName || p.businessName || null,
      legalBusinessName: p.legalBusinessName || p.businessName || null,
      ownerName: p.ownerName || null,
      representativeName: p.ownerName || null,
      address: p.principalAddress || null,
    };
    if (key === "food_certificate") {
      return {
        ...base,
        fssaiNumber: p.fssai || null,
        fssaiBusinessName: p.fssaiBusinessName || null,
        fssaiPremisesAddress: p.fssaiPremisesAddress || null,
        documentNumber: p.fssai || null,
        expiryDate: p.expiry || null,
      };
    }
    if (key === "pan") {
      return { ...base, panNumber: p.fields.panNumber || null, documentNumber: p.fields.panNumber || null };
    }
    if (key === "business_details") {
      return { ...base, gstin: p.fields.businessRegNumber || null, documentNumber: p.fields.businessRegNumber || null };
    }
    if (key === "government_id") {
      return { ...base, documentNumber: p.fields.govIdNumber || null };
    }
    if (key === "bank_details") {
      return {
        ...base,
        bankName: p.fields.bankName || null,
        bankAccountNumber: p.fields.bankAccountNumber || null,
        bankIfsc: p.fields.bankIfsc || null,
        documentNumber: p.fields.bankAccountNumber || null,
      };
    }
    if (key === "address_proof") {
      return {
        ...base,
        documentNumber: p.fields.addressProofRef || null,
        premisesOwnerName: p.fields.premisesOwnerName || null,
        fssaiPremisesAddress: p.fssaiPremisesAddress || null,
      };
    }
    if (key === "premises_supporting_proof") {
      return { ...base, documentNumber: p.fields.premisesSupportingRef || null };
    }
    if (key === "entity_proof") {
      return { ...base, documentNumber: p.fields.entityProofRef || null };
    }
    if (key === "entity_incorporation") {
      return { ...base, documentNumber: p.fields.incorporationNumber || null };
    }
    if (key === "rep_authorisation") {
      return { ...base, documentNumber: p.fields.repAuthRef || null };
    }
    return base;
  }

  async function runAiValidation(key: string, file: File | null, title: string): Promise<DocumentValidationResult | null> {
    if (!file) {
      updateValidation(key, null);
      return null;
    }
    updateValidation(key, { status: "validating" });
    try {
      const res: DocumentValidationResult = await requestDocumentValidation({
        file,
        expectedType: key,
        expectedSubType: subTypeForDocKey(key),
        expectedDetails: expectedDetailsForDocKey(key),
      });
      if (res.status === "invalid_document") {
        const reasonWithPrompt = /re-?upload|upload again/i.test(res.reason)
          ? res.reason
          : `${res.reason} Please re-upload a valid ${title}.`;
        const updated = { ...res, reason: reasonWithPrompt };
        updateValidation(key, { status: "invalid_document", result: updated });
        toast.error(reasonWithPrompt);
        return updated;
      }
      updateValidation(key, { status: res.status, result: res });
      if (res.status === "manual_verification_required") {
        toast.info(`${title}: flagged for Manual Verification Required.`);
      }
      return res;
    } catch {
      updateValidation(key, { status: "manual_verification_required" });
      return null;
    }
  }

  const gstPanCheck = validateGstPanConsistency({
    gstRegistered,
    gstin: p.fields.businessRegNumber,
    panNumber: p.fields.panNumber,
    legalBusinessName: p.legalBusinessName || p.fssaiBusinessName,
    businessEntity: p.businessEntity,
  });
  const fssaiAdvisory = fssaiClassificationAdvisory(p.fssai, p.fssaiLicenceType);
  const supportingChoices = getSupportingPremisesProofChoices(p.premisesOwnership, gstRegistered);

  const useGstForSoleProp = p.businessEntity === "Sole Proprietorship" && gstRegistered && p.fields.entityProofType === "GST Registration Certificate" && Boolean(p.files.business_details);
  const complianceContext: ComplianceRequirementContext = {
    businessEntity: p.businessEntity,
    gstRegistered,
    premisesOwnership: p.premisesOwnership,
    repDesignation: p.repDesignation,
    useGstCertForSoleProp: useGstForSoleProp,
  };
  const docSpecs = getComplianceDocSpecs(complianceContext);
  useEffect(() => {
    if (!docSpecs.some((d) => d.key === activeDocKey)) {
      setActiveDocKey(docSpecs[0]?.key || "pan");
    }
  }, [docSpecs, activeDocKey]);

  useEffect(() => () => { if (preview?.url.startsWith("blob:")) URL.revokeObjectURL(preview.url); }, [preview]);
  const openPreview = (file: File, title: string) => setPreview({ title, fileName: file.name, url: URL.createObjectURL(file) });
  const requiredDocs = docSpecs.filter((doc) => isRequiredCompliance(doc.key, complianceContext));
  const uploaded = requiredDocs.filter((doc) => Boolean(p.files[doc.key] || p.reusedDocuments?.[doc.key])).length;

  const select = (id: string, value: string, options: readonly string[], onChange: (value: string) => void) => <select id={id} value={value} onChange={(event) => onChange(event.target.value)} className={fieldInput}>{options.map((option) => <option key={option} value={option}>{option}</option>)}</select>;
  const text = (id: string, value: string, onChange: (value: string) => void, placeholder: string, extra?: { maxLength?: number; inputMode?: "numeric" | "text"; ref?: React.Ref<HTMLInputElement> }) => <input id={id} ref={extra?.ref} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} maxLength={extra?.maxLength} inputMode={extra?.inputMode} className={fieldInput} />;

  const getDocProblems = (key: OptionalComplianceKey) =>
    getComplianceDocProblems(key, p.fields, Boolean(p.files[key] || p.reusedDocuments?.[key]), complianceContext);

  const docProblems = getDocProblems(activeDocKey);
  const err = (message?: string | null) => message ? <p role="alert" data-testid="field-error" className="mt-1 text-xs font-semibold text-[#b42332]">{message}</p> : null;

  function focusFirstDocError(key: OptionalComplianceKey) {
    setTimeout(() => {
      let el: HTMLElement | null = null;
      switch (key) {
        case "pan":
          el = document.getElementById("pan-number-input");
          break;
        case "government_id":
          el = document.getElementById("govid-number-input");
          break;
        case "address_proof":
          el = document.getElementById("addressproof-ref-input");
          break;
        case "bank_details": {
          const probs = getDocProblems("bank_details");
          if (probs.some((m) => m.includes("bank name"))) {
            el = document.getElementById("bank-name-input");
          } else if (probs.some((m) => m.includes("Bank account"))) {
            el = document.getElementById("bank-account-input");
          } else {
            el = document.getElementById("bank-ifsc-input");
}
          break;
}
        case "business_details":
          el = document.getElementById("business-reg-input");
          break;
        case "entity_proof":
          el = document.getElementById("entity-proof-ref-input");
          break;
        case "entity_incorporation":
          el = document.getElementById("entity-incorp-number-input");
          break;
        case "product_information":
          el = document.getElementById("productinfo-title-input");
          break;
}
      el?.focus();
    }, 50);
}

  function handleSelectDoc(targetKey: OptionalComplianceKey) {
    if (targetKey === activeDocKey) return;
    const currentProblems = getDocProblems(activeDocKey);
    if (currentProblems.length > 0) {
      toast.error(`Please correct the field errors before moving to next document: ${currentProblems[0]}`);
      focusFirstDocError(activeDocKey);
      return;
}
    setActiveDocKey(targetKey);
}

  const addressTypeChoices = addressProofChoices(p.premisesOwnership, gstRegistered);
  const effectiveAddressProofType = addressTypeChoices.includes(p.fields.addressProofType)
    ? p.fields.addressProofType : addressTypeChoices[0];
  const showAddressProofRef = shouldShowAddressProofRef(p.premisesOwnership, effectiveAddressProofType);

  const entityProofChoices = p.businessEntity === "Partnership Firm"
    ? PARTNERSHIP_ENTITY_PROOF_TYPES
    : p.businessEntity === "LLP"
      ? LLP_ENTITY_PROOF_TYPES
      : SOLE_PROP_ENTITY_PROOF_TYPES;

  const body: Record<OptionalComplianceKey, ReactNode> = {
    pan: (
      <Labelled label={p.businessEntity ? `${p.businessEntity} · Supplier PAN Number` : "PAN Number"} htmlFor="pan-number-input">
        {text("pan-number-input", p.fields.panNumber, (v) => p.setField("panNumber", v.toUpperCase()), "ABCDE1234F", { maxLength: 10 })}
        <p className="mt-1 text-[11px] text-stone-500">Supplier PAN for business/tax constitution (kept separate from representative personal KYC).</p>
        {err(docProblems.find((m) => m.includes("PAN")))}
        {gstPanCheck.errors.filter((m) => m.includes("PAN")).map((m) => (
          <p key={m} role="alert" className="mt-1 text-xs font-semibold text-[#b42332]">{m}</p>
        ))}
        {gstPanCheck.warnings.map((m) => (
          <p key={m} className="mt-1 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">{m}</p>
        ))}
      </Labelled>
    ),
    government_id: (
      <div className="space-y-2.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled label="Authorised Representative ID Type" htmlFor="govid-type-input">
            {select("govid-type-input", p.fields.govIdType, GOV_ID_TYPES, (v) => p.setField("govIdType", v))}
          </Labelled>
          <Labelled label="ID Number" htmlFor="govid-number-input">
            {text("govid-number-input", p.fields.govIdNumber, (v) => p.setField("govIdNumber", v), p.fields.govIdType === "PAN Card (Personal KYC)" ? "ABCDE1234F" : p.fields.govIdType === "Aadhaar Card" ? "12-digit number (stored masked)" : "Enter ID number")}
            {err(docProblems.find((m) => m.includes("Aadhaar") || m.includes("PAN") || m.includes("Passport") || m.includes("Voter") || m.includes("Driving") || m.includes("number for the attached")))}
          </Labelled>
        </div>
        {p.fields.govIdType === "Aadhaar Card" && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
            <b>Aadhaar Privacy Notice:</b> Aadhaar is optional — you may use Passport, Voter ID, Driving License, or personal PAN instead. If uploading Aadhaar, upload a <b>Masked Aadhaar</b> PDF (first 8 digits hidden); only the last 4 digits are retained.
          </p>
        )}
      </div>
    ),
    address_proof: (
      <div className="space-y-3">
        {p.principalAddress && (
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs text-stone-700 space-y-1">
            <div><span className="font-bold text-stone-500 uppercase tracking-wide">Principal Operating Address:</span> <b>{p.principalAddress}</b></div>
            {p.fssaiPremisesAddress?.trim() && (
              <div><span className="font-bold text-stone-500 uppercase tracking-wide">FSSAI Registered Premises:</span> <b>{p.fssaiPremisesAddress.trim()}</b></div>
            )}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled label="Document Type" htmlFor="addressproof-type-input">
            {select("addressproof-type-input", effectiveAddressProofType, addressTypeChoices, (v) => {
              p.setField("addressProofType", v);
              if (v !== effectiveAddressProofType) {
                p.setField("addressProofRef", "");
                p.setFile("address_proof", null);
                updateValidation("address_proof", null);
              }
            })}
          </Labelled>
          {showAddressProofRef && (
            <Labelled
              label={
                effectiveAddressProofType === "Aadhaar Card"
                  ? "Aadhaar Number (stored masked)"
                  : effectiveAddressProofType === "Electricity Bill" || effectiveAddressProofType === "Gas Bill"
                  ? "Consumer / CA Number"
                  : effectiveAddressProofType === "Water Bill"
                  ? "Connection / Consumer Number"
                  : effectiveAddressProofType === "GST Registration Certificate"
                  ? "GSTIN on Certificate"
                  : /Rent|Lease/i.test(effectiveAddressProofType)
                  ? "Agreement / Registration Ref"
                  : effectiveAddressProofType === "Property Tax Receipt"
                  ? "Assessment / Receipt Number"
                  : "Bill / Doc Ref"
              }
              htmlFor="addressproof-ref-input"
            >
              {text(
                "addressproof-ref-input",
                p.fields.addressProofRef,
                (v) => {
                  if (effectiveAddressProofType === "Aadhaar Card") {
                    p.setField("addressProofRef", v.replace(/[^\d ]/g, ""));
                  } else {
                    p.setField("addressProofRef", v);
                  }
                },
                effectiveAddressProofType === "Aadhaar Card"
                  ? "12-digit Aadhaar number"
                  : "Enter document reference / consumer #",
                effectiveAddressProofType === "Aadhaar Card"
                  ? { maxLength: 14, inputMode: "numeric" }
                  : { maxLength: 35 }
              )}
              {err(docProblems[0])}
            </Labelled>
          )}
          <Labelled label="Name appearing on address document (if different)" htmlFor="premises-owner-name">
            {text("premises-owner-name", p.fields.premisesOwnerName || "", (v) => p.setField("premisesOwnerName", v), "Owner / landlord / entity name on document")}
          </Labelled>
          <Labelled label="Relationship to vendor / entity (if different)" htmlFor="premises-owner-relation">
            {text("premises-owner-relation", p.fields.premisesOwnerRelation || "", (v) => p.setField("premisesOwnerRelation", v), "e.g. Self / Spouse / Landlord / Director")}
          </Labelled>
        </div>
        {p.fields.addressProofType === "Aadhaar Card" && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900">
            <b>Aadhaar Privacy Notice:</b> Upload a <b>Masked Aadhaar</b> copy only. Raw Aadhaar digits are masked automatically before storage.
          </p>
        )}
        {p.setAddressFssaiConfirmed && (
          <label className="flex items-start gap-2 rounded-xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fbf8ef,#EAEAEA)] p-2.5 text-xs text-stone-700 cursor-pointer">
            <input
              id="address-fssai-confirm-checkbox"
              type="checkbox"
              checked={Boolean(p.addressFssaiConfirmed)}
              onChange={(e) => p.setAddressFssaiConfirmed?.(e.target.checked)}
              className="mt-0.5 size-4 rounded accent-[var(--s-202923,#174C3C)]"
            />
            <span>I confirm this address proof corresponds to the actual <b>Principal Operating Address</b> and matches applicable FSSAI / GST records.</span>
          </label>
        )}
      </div>
    ),
    premises_supporting_proof: (
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Supporting Proof Type" htmlFor="premises-supporting-type">
          {select("premises-supporting-type", supportingChoices.includes(p.fields.premisesSupportingType || "") ? (p.fields.premisesSupportingType || supportingChoices[0]) : supportingChoices[0], supportingChoices, (v) => p.setField("premisesSupportingType", v))}
        </Labelled>
        <Labelled label="Reference / Owner Name" htmlFor="premises-supporting-ref">
          {text("premises-supporting-ref", p.fields.premisesSupportingRef || "", (v) => p.setField("premisesSupportingRef", v), "Consumer #, GSTIN or Owner name")}
        </Labelled>
      </div>
    ),
    bank_details: (
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Bank Name" htmlFor="bank-name-input">
          {text("bank-name-input", p.fields.bankName, (v) => p.setField("bankName", v), "e.g. HDFC Bank")}
          {err(docProblems.find((m) => m.includes("bank name")))}
        </Labelled>
        <Labelled label="Account Number" htmlFor="bank-account-input">
          {text("bank-account-input", p.fields.bankAccountNumber, (v) => p.setField("bankAccountNumber", v.replace(/[^\d ]/g, "")), "Bank Account Number", { inputMode: "numeric", maxLength: 22 })}
          {err(docProblems.find((m) => m.includes("Bank account") || m.includes("both the bank account")))}
        </Labelled>
        <div className="sm:col-span-2">
          <Labelled label="IFSC Code" htmlFor="bank-ifsc-input">
            {text("bank-ifsc-input", p.fields.bankIfsc, (v) => p.setField("bankIfsc", v.toUpperCase()), "e.g. HDFC0001234", { maxLength: 11 })}
            {err(docProblems.find((m) => m.includes("IFSC") || m.includes("both the bank account")))}
          </Labelled>
        </div>
      </div>
    ),
    business_details: (
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Registration Type" htmlFor="business-type-input">
          {select("business-type-input", p.fields.businessRegType, BUSINESS_REG_TYPES, (v) => p.setField("businessRegType", v))}
        </Labelled>
        <Labelled label="Reg Number / GSTIN" htmlFor="business-reg-input">
          {text("business-reg-input", p.fields.businessRegNumber, (v) => p.setField("businessRegNumber", v.toUpperCase()), "Registration Number")}
          {err(docProblems.find((m) => m.includes("GSTIN") || m.includes("business registration") || m.includes("registration number")))}
        </Labelled>
      </div>
    ),
    entity_proof: (
      <div className="space-y-2.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Labelled label="Entity Document Type" htmlFor="entity-proof-type-input">
            {select("entity-proof-type-input", (entityProofChoices as readonly string[]).includes(p.fields.entityProofType || "") ? (p.fields.entityProofType || entityProofChoices[0]) : entityProofChoices[0], entityProofChoices, (v) => p.setField("entityProofType", v))}
          </Labelled>
          <Labelled label="Registration / Reference Number" htmlFor="entity-proof-ref-input">
            {text("entity-proof-ref-input", p.fields.entityProofRef || "", (v) => p.setField("entityProofRef", v.toUpperCase()), "e.g. UDYAM-TN-00-0000001 or Reg No.")}
            {err(docProblems[0])}
          </Labelled>
        </div>
        {p.businessEntity === "Sole Proprietorship" && (
          <p className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-600">
            <b>Licence Clarification:</b> Udyam Registration is supporting business identity evidence only and does not substitute for FSSAI, Shop &amp; Establishment, Trade Licence, GST, or other statutory licences.
          </p>
        )}
      </div>
    ),
    entity_incorporation: (
      <Labelled label="CIN / Certificate of Incorporation Number" htmlFor="entity-incorp-number-input">
        {text("entity-incorp-number-input", p.fields.incorporationNumber || "", (v) => p.setField("incorporationNumber", v.toUpperCase()), "e.g. U12345TN2024PTC000001")}
        {err(docProblems[0])}
      </Labelled>
    ),
    entity_moa: (
      <p className="text-xs text-stone-600">Attach the signed Memorandum of Association (MOA) PDF below.</p>
    ),
    entity_aoa: (
      <p className="text-xs text-stone-600">Attach the signed Articles of Association (AOA) PDF below.</p>
    ),
    rep_authorisation: (
      <Labelled label="Board Resolution / Authorisation Reference (optional)" htmlFor="rep-auth-ref">
        {text("rep-auth-ref", p.fields.repAuthRef || "", (v) => p.setField("repAuthRef", v), "Resolution date or ref number")}
      </Labelled>
    ),
    product_information: (
      <Labelled label="Catalogue / Menu Name" htmlFor="productinfo-title-input">
        {text("productinfo-title-input", p.fields.productInfoTitle, (v) => p.setField("productInfoTitle", v), "e.g. Signature Meals & Daily Specials Menu")}
        {err(docProblems.find((m) => m.includes("catalogue") || m.includes("menu")))}
      </Labelled>
    ),
  };

  return <div className="mt-7 space-y-6">
    <div className="flex items-start gap-3 rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] p-4 text-xs font-semibold text-[var(--s-1e1f1a,#202923)]">
      <div className="grid size-8 shrink-0 place-items-center rounded-xl bg-white text-[var(--s-a33f27,#174C3C)]"><FileText className="size-4" /></div>
      <div><p className="font-bold">Strict Document Format Requirement: PDF Only</p><p className="font-normal text-[var(--s-565b50,#69756E)]">All onboarding certificates and proofs must be uploaded as a PDF (.pdf). Save scanned images or photos as a PDF first. Documents are private: only you and Sheplates Operations can open them.</p></div>
        </div>

    <section aria-label="Food Safety Certificate" className="rounded-3xl border border-stone-200 bg-white p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-3">
        <div className="flex items-center gap-2"><div className="grid size-8 place-items-center rounded-lg bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)]"><ShieldCheck className="size-4" /></div><div><h3 className="text-sm font-black text-[var(--s-1e1f1a,#202923)]">Food Safety Certificate (FSSAI)</h3><p className="text-xs text-stone-500">Government food hygiene and licence certificate</p></div></div>
        <div className="flex items-center gap-1.5"><span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-black text-red-700">Required</span><span className="rounded-full bg-stone-200 px-2 py-0.5 text-[10px] font-bold text-stone-700">PDF only</span></div>
        </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Labelled label="Food certificate / FSSAI number" htmlFor="fssai-number-input">
          {text("fssai-number-input", p.fssai, p.setFssai, "14-digit FSSAI Licence Number", { maxLength: 14, inputMode: "numeric", ref: p.fssaiInputRef })}
          {err(p.fssaiError || fssaiFieldProblem(p.fssai))}
        </Labelled>
        <Labelled label="Expiry date" htmlFor="fssai-expiry-input">
          <input id="fssai-expiry-input" ref={p.expiryInputRef} type="date" min={p.minExpiry} value={p.expiry} onChange={(event) => p.setExpiry(event.target.value)} className={fieldInput} />
          {err(p.expiryError)}
        </Labelled>
        {p.setFssaiLicenceType && (
          <Labelled label="Registration / Licence Type (FSSAI / FoSCoS)" htmlFor="fssai-licence-type-input">
            {select("fssai-licence-type-input", p.fssaiLicenceType || FSSAI_LICENCE_TYPES[0], FSSAI_LICENCE_TYPES, p.setFssaiLicenceType)}
            <p className="mt-1 text-[11px] text-stone-500">Verify Basic, State, Central, or E-commerce FBO class under FoSCoS rules.</p>
          </Labelled>
        )}
        {p.setFssaiFoodActivity && (
          <Labelled label="Food Business Activity" htmlFor="fssai-food-activity-input">
            {text("fssai-food-activity-input", p.fssaiFoodActivity || "", p.setFssaiFoodActivity, "e.g. Home Kitchen / Prepared Meals / Bakery / Retail Food")}
          </Labelled>
        )}
        {p.setFssaiBusinessName && (
          <Labelled label="FSSAI Registered Business Name" htmlFor="fssai-business-name-input">
            {text("fssai-business-name-input", p.fssaiBusinessName || "", p.setFssaiBusinessName, "Exact name printed on FSSAI certificate")}
          </Labelled>
        )}
        {p.setFssaiPremisesAddress && (
          <Labelled label="FSSAI Registered Premises Address" htmlFor="fssai-premises-address-input">
            {text("fssai-premises-address-input", p.fssaiPremisesAddress || "", p.setFssaiPremisesAddress, "Exact address printed on FSSAI certificate")}
          </Labelled>
        )}
        {fssaiAdvisory && (
          <div className="md:col-span-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
            {fssaiAdvisory}
          </div>
        )}
        <div className="md:col-span-2">
          <PdfUpload
            inputId="fssai-file-input"
            label="Food Safety Certificate"
            file={p.certificate}
            setFile={p.setCertificate}
            uploadLabel="Upload FSSAI certificate PDF"
            onPreview={openPreview}
            previewTitle="Food Safety Certificate (FSSAI)"
            validation={validationStates.food_certificate}
            onValidateFile={(nextFile) => runAiValidation("food_certificate", nextFile, "Food Safety Certificate (FSSAI)")}
            reusedDoc={p.reusedDocuments?.food_certificate}
          />
          {err(p.certificateError)}
        </div>
        <div className="md:col-span-2 space-y-3 border-t border-stone-200 pt-4">
          <Labelled label="Actual Supply Classification (for GST applicability)" htmlFor="gst-supply-type-select">
            <select
              id="gst-supply-type-select"
              value={gstSupplyType}
              onChange={(e) => {
                const next = e.target.value as GstSupplyType;
                setGstSupplyType(next);
                if (next === "restaurant_services") {
                  setGstEnrolmentEligible(false);
                  setGstEnrolmentNumber("");
                }
              }}
              className={fieldInput}
            >
              {GST_SUPPLY_TYPES.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-stone-500">Classified based on your actual supply (packaged goods vs restaurant/prepared food services), independent of display category.</p>
          </Labelled>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-black uppercase tracking-[.12em] text-stone-600">Are you GST-registered?</p>
              <p className="text-xs text-stone-500">
                {gstRegistered
                  ? "GSTIN and GST Registration Certificate are mandatory, along with your supplier PAN."
                  : "GSTIN is not required. Complete the unregistered declaration and supplier PAN below."}
              </p>
            </div>
            <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1" role="group" aria-label="Are you GST-registered?">
              <button
                type="button"
                aria-pressed={gstRegistered}
                onClick={() => {
                  setGstRegistered(true);
                  p.setField("businessRegType", "GSTIN Certificate");
                }}
                className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${gstRegistered ? "bg-[var(--s-202923,#174C3C)] text-white shadow-xs" : "text-stone-600 hover:text-stone-900"}`}
              >
                Yes
              </button>
              <button
                type="button"
                aria-pressed={!gstRegistered}
                onClick={() => {
                  setGstRegistered(false);
                  if (p.fields.businessRegType === "GSTIN Certificate") {
                    p.setField("businessRegNumber", "");
                    p.setFile("business_details", null);
                  }
                }}
                className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${!gstRegistered ? "bg-[var(--s-202923,#174C3C)] text-white shadow-xs" : "text-stone-600 hover:text-stone-900"}`}
              >
                No
              </button>
            </div>
          </div>
          {gstRegistered ? (
            <div className="space-y-3 rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fbf8ef,#EAEAEA)] p-4">
              <Labelled label="GSTIN Number *" htmlFor="gst-number-input">
                {text("gst-number-input", p.fields.businessRegNumber, (v) => { p.setField("businessRegType", "GSTIN Certificate"); p.setField("businessRegNumber", v.toUpperCase()); }, "15-character GSTIN (e.g. 29ABCDE1234F1Z5)", { maxLength: 15 })}
                {err(p.fields.businessRegNumber.trim() && !GSTIN_PATTERN.test(p.fields.businessRegNumber.trim()) ? "Enter a valid 15-character GSTIN (for example 29ABCDE1234F1Z5)." : p.files.business_details && !p.fields.businessRegNumber.trim() ? "Enter the 15-character GSTIN for the attached GST certificate." : null)}
                {gstPanCheck.errors.filter((m) => m.includes("GSTIN") || m.includes("PAN")).map((m) => (
                  <p key={m} role="alert" className="mt-1 text-xs font-semibold text-[#b42332]">{m}</p>
                ))}
              </Labelled>
              <div>
                <PdfUpload
                  inputId="gst-certificate-file-input"
                  label="GST Certificate"
                  file={p.files.business_details || null}
                  setFile={(next) => {
                    p.setField("businessRegType", "GSTIN Certificate");
                    p.setFile("business_details", next);
                  }}
                  uploadLabel="Upload GST certificate PDF"
                  onPreview={openPreview}
                  previewTitle="GST Certificate"
                  validation={validationStates.business_details}
                  onValidateFile={(nextFile) => runAiValidation("business_details", nextFile, "GST Certificate")}
                  reusedDoc={p.reusedDocuments?.business_details}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50 p-4">
              <label className="flex items-start gap-2.5 text-xs font-semibold text-stone-700 cursor-pointer">
                <input
                  id="gst-unregistered-declaration"
                  type="checkbox"
                  checked={gstUnregisteredDeclaration}
                  onChange={(e) => setGstUnregisteredDeclaration(e.target.checked)}
                  className="mt-0.5 size-4 rounded accent-[var(--s-202923,#174C3C)]"
                />
                <span>
                  <b>Unregistered-status declaration:</b> I confirm that this business is not currently registered under GST and does not require mandatory GSTIN registration for the supplied items.
                </span>
              </label>
              {gstSupplyType === "restaurant_services" ? (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 border-t pt-2">
                  Special ECO goods enrolment does not apply to restaurant / prepared food services (Section 9(5) food-service rules apply). Proceed with Supplier PAN and the unregistered declaration above.
                </p>
              ) : (
                <label className="flex items-start gap-2.5 text-xs text-stone-600 cursor-pointer border-t border-stone-200 pt-2.5">
                  <input
                    id="gst-enrolment-eligible-checkbox"
                    type="checkbox"
                    checked={gstEnrolmentEligible}
                    onChange={(e) => {
                      setGstEnrolmentEligible(e.target.checked);
                      if (!e.target.checked) setGstEnrolmentNumber("");
                    }}
                    className="mt-0.5 size-4 rounded accent-[var(--s-202923,#174C3C)]"
                  />
                  <span>
                    I am an eligible unregistered supplier of <b>goods</b> through an E-Commerce Operator (special ECO goods enrolment route; not applicable for restaurant services).
                  </span>
                </label>
              )}
              {gstEnrolmentEligible && gstSupplyType !== "restaurant_services" && (
                <Labelled label="GST Enrolment Number (Special ECO Goods Route)" htmlFor="gst-enrolment-number-input">
                  {text("gst-enrolment-number-input", gstEnrolmentNumber, (v) => setGstEnrolmentNumber(v.toUpperCase()), "Enter ECO GST Enrolment ID", { maxLength: 20 })}
                </Labelled>
              )}
            </div>
          )}
        </div>
        </div>
      <details className="rounded-2xl border border-stone-200 bg-stone-50/80 p-3 text-xs text-stone-600">
        <summary className="cursor-pointer font-bold text-stone-700">Confidential Document Security, Masking &amp; Retention Policy (v{CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.version})</summary>
        <p className="mt-2 leading-relaxed">{CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.summary}</p>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.rules.map((r) => (
            <li key={r.category}><b>{r.docs.join(", ")}:</b> retained {r.retentionYears} years ({r.basis}).</li>
          ))}
        </ul>
      </details>
    </section>

    <section aria-label="Other compliance documents" className="rounded-3xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 border-b border-stone-100 pb-3">
        <div>
          <h3 className="text-sm font-black text-[var(--s-1e1f1a,#202923)]">
            Entity, KYC, address and bank documents
          </h3>
          <p className="mt-0.5 text-xs text-stone-500">
            Required documents adapt dynamically to {p.businessEntity || "your entity type"} and {p.premisesOwnership || "premises ownership"}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-[var(--s-fcf1c8,#EAEAEA)] px-3 py-1 text-xs font-bold text-[var(--s-a33f27,#174C3C)]">
            {uploaded} of {requiredDocs.length} required attached
          </span>
        </div>
        </div>

      <div className="space-y-4 rounded-2xl bg-[var(--s-fbf8ef,#EAEAEA)] p-4 border border-stone-200/80">
        <div className="flex flex-col gap-3">
          <div className="min-w-0">
            <label htmlFor="compliance-doc-select" className="mb-1 block text-xs font-black uppercase tracking-[.12em] text-stone-600">
              Select Document to Fill &amp; Upload
            </label>
            <div className="relative">
              <select
                id="compliance-doc-select"
                aria-label="Select document to upload"
                value={activeDocKey}
                onChange={(e) => handleSelectDoc(e.target.value as OptionalComplianceKey)}
                className="h-11 w-full rounded-xl border border-stone-300 bg-white px-3.5 pr-8 text-sm font-bold text-[var(--s-1e1f1a,#202923)] outline-none transition focus:border-[var(--s-202923,#174C3C)] focus:ring-2 focus:ring-[var(--s-cc3a1e,#174C3C)]/10"
              >
                {docSpecs.map((doc) => {
                  const hasFile = Boolean(p.files[doc.key] || p.reusedDocuments?.[doc.key]);
                  const hasDocError = getDocProblems(doc.key).length > 0;
                  return (
                    <option key={doc.key} value={doc.key}>
{doc.order}. {doc.title} {hasFile ? "✓ (Attached)" : isRequiredCompliance(doc.key, complianceContext) ? "— (Required)" : "— (Optional)"} {hasDocError ? "⚠️ (Errors)" : ""}
                    </option>
                  );
                })}
              </select>
        </div>
        </div>

          <div className="flex flex-wrap items-center gap-1.5">
                {docSpecs.map((doc) => {
              const isSelected = activeDocKey === doc.key;
                  const hasFile = Boolean(p.files[doc.key] || p.reusedDocuments?.[doc.key]);
                  const hasDocError = getDocProblems(doc.key).length > 0;
                  return (
                <button
                  key={doc.key}
                  type="button"
                  onClick={() => handleSelectDoc(doc.key)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold transition ${
                    isSelected
                      ? "bg-[var(--s-202923,#174C3C)] text-white shadow-sm"
                      : hasDocError
                      ? "bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100"
                      : hasFile
                      ? "bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)] border border-[var(--s-ebd596,#E8EDE8)]"
                      : "bg-white text-stone-600 border border-stone-200 hover:bg-stone-50"
                  }`}
              >
                  <span>{doc.short}{isRequiredCompliance(doc.key, complianceContext) ? " *" : ""}</span>
                  {hasFile && <Check className="size-3 text-emerald-600" />}
                  {hasDocError && <span className="size-1.5 rounded-full bg-rose-500" />}
                </button>
                  );
                })}
        </div>
        </div>

        <div>
          {docSpecs.map((doc, idx) => {
            const isActive = doc.key === activeDocKey;
            const prevDoc = idx > 0 ? docSpecs[idx - 1] : null;
            const nextDoc = idx < docSpecs.length - 1 ? docSpecs[idx + 1] : null;

                  return (
              <article
                  key={doc.key}
                data-doc={doc.key}
                className={isActive ? "min-w-0 space-y-4 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm" : "hidden"}
              >
                <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--s-cc3a1e,#174C3C)] text-xs font-black text-white">
                      {doc.order}
          </span>
                    <div className="min-w-0">
        <div className="flex items-center gap-2">
                        <h4 className="text-base font-black text-[var(--s-1e1f1a,#202923)]">{doc.title}</h4>
                        {(p.files[doc.key] || p.reusedDocuments?.[doc.key]) && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            <Check className="size-3" /> {p.files[doc.key] ? "Attached" : "Verified (Taster)"}
          </span>
                        )}
        </div>
                      <p className="text-xs text-stone-500 mt-0.5">{doc.hint}</p>
        </div>
        </div>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {isRequiredCompliance(doc.key, complianceContext) && <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-black text-red-700">Required</span>}
                    <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[10px] font-bold text-stone-700">PDF only</span>
          </span>
        </div>

                {body[doc.key]}
                {p.docProblem?.key === doc.key && err(p.docProblem.message)}

                <div className="pt-1">
                  <PdfUpload
                    inputId={doc.inputId}
                    label={doc.title}
                    file={p.files[doc.key] ?? null}
                    setFile={(file) => p.setFile(doc.key, file)}
                    uploadLabel={doc.uploadLabel}
                    onPreview={openPreview}
                    previewTitle={doc.title}
                    validation={validationStates[doc.key]}
                    onValidateFile={(nextFile) => runAiValidation(doc.key, nextFile, doc.title)}
                    reusedDoc={p.reusedDocuments?.[doc.key]}
                  />
        </div>

                <div className="flex items-center justify-between border-t border-stone-100 pt-3 text-xs">
                  {prevDoc ? (
                <button
                  type="button"
                      onClick={() => handleSelectDoc(prevDoc.key)}
                      className="inline-flex items-center gap-1 font-bold text-stone-600 hover:text-[var(--s-a33f27,#174C3C)]"
              >
                      <ChevronLeft className="size-3.5" /> Previous: {prevDoc.short}
                </button>
                  ) : <span />}
                  {nextDoc && (() => {
                    const currentProblems = getDocProblems(doc.key);
                    const isValid = currentProblems.length === 0;
                  return (
                <button
                  type="button"
                        onClick={() => handleSelectDoc(nextDoc.key)}
                        className={`inline-flex items-center gap-1 font-bold transition ${
                          isValid
                            ? "text-[var(--s-a33f27,#174C3C)] hover:underline cursor-pointer"
                            : "text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200 hover:bg-amber-100 cursor-pointer"
                  }`}
                        title={isValid ? `Move to ${nextDoc.short}` : `Fix errors in ${doc.title} before moving to next document`}
              >
                      Next: {nextDoc.short} <ChevronRight className="size-3.5" />
                </button>
                  );
                  })()}
        </div>
              </article>
                  );
                })}
        </div>
        </div>
      <details className="rounded-2xl border border-stone-200 bg-stone-50/80 p-3 text-xs text-stone-600">
        <summary className="cursor-pointer font-bold text-stone-700">Confidential Document Security, Masking &amp; Retention Policy (v{CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.version})</summary>
        <p className="mt-2 leading-relaxed">{CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.summary}</p>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          {CONFIDENTIAL_DOCUMENT_RETENTION_POLICY.rules.map((r) => (
            <li key={r.category}><b>{r.docs.join(", ")}:</b> retained {r.retentionYears} years ({r.basis}).</li>
          ))}
        </ul>
      </details>
    </section>

    <section aria-label="Partnership Agreement" className="rounded-3xl border border-stone-200 bg-white p-5 sm:p-6">
      <div className="rounded-2xl bg-[var(--s-f8f2e6,#EAEAEA)] p-4 text-sm leading-6 text-[var(--s-33362f,#202923)]" data-testid="agreement-next-step">
        <b>Next: sign your Partnership Agreement.</b> After you submit, you will sign the Vendor Partnership Agreement from your Verification page, either <b>online</b> (two minutes) or by <b>downloading, signing by hand and uploading</b> a scan or photo. Operations approves your store once it is signed.
        <div className="mt-2 flex flex-wrap gap-3 text-xs font-bold text-[var(--s-a33f27,#174C3C)]"><a href={AGREEMENT_DOCUMENTS[0].url} target="_blank" rel="noreferrer" className="underline">Read the Vendor Partnership Agreement</a><a href={AGREEMENT_DOCUMENTS[0].url} download className="underline">Download it</a></div>
        </div>
    </section>

    <PdfPreviewDialog doc={preview} onClose={() => setPreview(null)} />
  </div>;
}

/** Operations / Super Admin: the documents a vendor submitted, each openable as a real PDF (verified docs restricted for Operations). */
export function ComplianceDocumentList({ vendor, checkedKeys, onToggleDoc, selectable = false, onReviewDoc, maskSensitive = false, resolveDocumentUrl, verifiedCountByStatus = false, viewerRole = "operations", vendorId }: {
  vendor: { id?: string; documents?: VendorComplianceDocument[]; certificateName?: string; fssaiNumber?: string; expiryDate?: string };
  checkedKeys?: Set<string>;
  onToggleDoc?: (key: string) => void;
  selectable?: boolean;
  onReviewDoc?: (doc: VendorComplianceDocument, status: "uploaded" | "under_review" | "verified" | "rejected") => void;
  maskSensitive?: boolean;
  resolveDocumentUrl?: (doc: VendorComplianceDocument) => Promise<string>;
  verifiedCountByStatus?: boolean;
  viewerRole?: "operations" | "admin" | "vendor";
  vendorId?: string;
}) {
  const [open, setOpen] = useState<{ title: string; fileName: string; url: string } | null>(null);
  const [busyId, setBusyId] = useState("");
  const effectiveVendorId = vendorId || vendor.id;
  // A vendor saved before documents were listed (or in the demo) still has its certificate details on the vendor row.
  const certificateOnly: VendorComplianceDocument[] = vendor.fssaiNumber || vendor.certificateName
    ? [{ documentType: "food_certificate", title: "Food Safety Certificate (FSSAI)", documentNumber: vendor.fssaiNumber && !/^(verified|submitted)$/i.test(vendor.fssaiNumber) ? vendor.fssaiNumber : undefined, fileName: vendor.certificateName && !/^private/i.test(vendor.certificateName) ? vendor.certificateName : "fssai-certificate.pdf", expiryDate: vendor.expiryDate && vendor.expiryDate !== "—" ? vendor.expiryDate : undefined }]
    : [];
  const docs = vendor.documents?.length ? vendor.documents : certificateOnly;
  const activeDocs = docs.filter((d) => !d.isHistory);
  const historyDocs = docs.filter((d) => d.isHistory);
  async function inspect(doc: VendorComplianceDocument, key: string) {
    const decision = canRoleInspectVendorDocument({
      role: viewerRole,
      documentStatus: doc.documentStatus,
      verificationStatus: doc.verificationStatus,
      isHistory: doc.isHistory,
      accessRevokedAt: doc.accessRevokedAt,
    });
    if (!decision.allowed) {
      toast.error(decision.reason);
      return;
    }
    if (!doc.storagePath && !doc.id) {
      return void setOpen({ title: doc.title, fileName: doc.fileName || "document.pdf", url: "" });
    }
    setBusyId(key);
    try {
      const url = resolveDocumentUrl
        ? await resolveDocumentUrl(doc)
        : await signedVendorDocumentUrl(doc.storagePath || "", 600, { documentId: doc.id, vendorId: effectiveVendorId });
      setOpen({ title: doc.title, fileName: doc.fileName || doc.storagePath?.split("/").pop() || "document.pdf", url });
    }
    catch (error) { toast.error(errorMessage(error, "The document could not be opened")); }
    finally { setBusyId(""); }
  }
  const verifiedDocCount = activeDocs.filter((d, idx) => {
    const key = d.id || `${d.documentType}-${idx}`;
    if (verifiedCountByStatus) {
      return (d.documentStatus || (d.verificationStatus === "verified" ? "verified" : "uploaded")) === "verified";
    }
    return Boolean(checkedKeys?.has(key));
  }).length;
  return <section aria-label="Submitted compliance documents" data-testid="compliance-documents" className="rounded-2xl bg-white p-4">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2"><FileText className="size-4 text-[var(--s-a33f27,#174C3C)]" /><span className="text-xs font-black uppercase tracking-wider text-[var(--s-1e1f1a,#202923)]">Submitted Compliance Documents (PDF) · {activeDocs.length}</span></div>
      {(selectable || verifiedCountByStatus) && activeDocs.length > 0 && (
        <span className="text-xs font-bold text-[var(--s-a33f27,#174C3C)]">
          {verifiedDocCount} of {activeDocs.length} verified
        </span>
      )}
    </div>
    {activeDocs.length ? <div className="grid gap-2 sm:grid-cols-2">{activeDocs.map((doc, index) => {
      const key = doc.id || `${doc.documentType}-${index}`;
      const isChecked = checkedKeys?.has(key) ?? false;
      const docStatus = doc.documentStatus || (doc.verificationStatus === "verified" ? "verified" : doc.verificationStatus === "rejected" ? "rejected" : doc.verificationStatus === "under_review" ? "under_review" : "uploaded");
      const accessDecision = canRoleInspectVendorDocument({
        role: viewerRole,
        documentStatus: docStatus,
        verificationStatus: doc.verificationStatus,
        isHistory: false,
        accessRevokedAt: doc.accessRevokedAt,
      });
      const isPrivacyRestricted = !accessDecision.allowed;
      const statusPill = docStatus === "verified" ? "bg-emerald-100 text-emerald-800" : docStatus === "rejected" ? "bg-rose-100 text-rose-800" : docStatus === "under_review" ? "bg-sky-100 text-sky-800" : "bg-stone-200 text-stone-700";
      const statusText = docStatus === "under_review" ? "Under Review" : docStatus === "verified" ? "Verified" : docStatus === "rejected" ? "Rejected" : "Uploaded";
      const shownNum = !isPrivacyRestricted && doc.documentNumber ? (maskSensitive && ["pan", "government_id", "bank_details"].includes(doc.documentType) ? maskNumber(doc.documentNumber) : doc.documentNumber) : undefined;
      const verifiedDateText = doc.reviewedAt ? new Date(doc.reviewedAt).toLocaleString("en-IN") : undefined;
      return <div key={key} data-testid={`compliance-doc-card-${doc.documentType}`} className={`flex flex-col gap-2 rounded-xl border p-2.5 text-xs transition ${docStatus === "rejected" ? "border-rose-300 bg-rose-50/40" : isChecked || docStatus === "verified" ? "border-[var(--s-202923,#174C3C)] bg-[var(--s-fcf1c8,#EAEAEA)]/50" : "border-stone-200 bg-[var(--s-fbf8ef,#EAEAEA)]"}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            {selectable && (
              <input
                type="checkbox"
                id={`check-doc-${key}`}
                aria-label={`Verify ${doc.title}`}
                checked={isChecked || docStatus === "verified"}
                disabled={isPrivacyRestricted}
                onChange={() => onToggleDoc?.(key)}
                className="mt-0.5 size-4 rounded border-stone-300 text-[var(--s-a33f27,#174C3C)] accent-[var(--s-202923,#174C3C)] cursor-pointer disabled:cursor-not-allowed"
              />
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-red-100 px-1 font-mono text-[10px] font-black text-red-700">PDF</span>
                <label htmlFor={selectable ? `check-doc-${key}` : undefined} className={`truncate font-black text-[var(--s-1e1f1a,#202923)] ${selectable && !isPrivacyRestricted ? "cursor-pointer" : ""}`}>{doc.title}</label>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${statusPill}`}>{statusText}</span>
              </div>
              {shownNum && <div className="mt-0.5 truncate font-mono text-[11px] text-stone-600">{shownNum}</div>}
              {!isPrivacyRestricted && doc.expiryDate && <div className="text-[10px] text-stone-500">Expires {doc.expiryDate}</div>}
              {doc.fileName && <div className="truncate text-[10px] text-stone-500">{doc.fileName}</div>}
              {docStatus === "verified" && verifiedDateText && (
                <div className="mt-0.5 text-[10px] font-semibold text-emerald-800">Verified: {verifiedDateText}</div>
              )}
              {!isPrivacyRestricted && Boolean((doc.metadata as { ai_validation?: { statusLabel?: string } } | undefined)?.ai_validation?.statusLabel) && (
                <div className="mt-1 text-[10px] font-semibold text-stone-600">
                  AI Screen: {String((doc.metadata as { ai_validation?: { statusLabel?: string; detectedLabel?: string } }).ai_validation?.statusLabel)}
                </div>
              )}
              {doc.reviewRemark && (
                <div className={`mt-1 rounded px-2 py-1 text-[10px] font-semibold ${docStatus === "rejected" ? "bg-rose-100/80 text-rose-800" : "bg-stone-100 text-stone-700"}`}>
                  Remarks: {doc.reviewRemark}
                </div>
              )}
            </div>
          </div>
          {isPrivacyRestricted ? (
            <Button type="button" variant="ghost" size="sm" disabled aria-label={`Inspect ${doc.title} restricted`} className="h-8 shrink-0 cursor-not-allowed rounded-lg px-2 text-xs font-bold text-stone-400 opacity-60">
              <Lock className="size-3.5" />Inspect
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" disabled={busyId === key} onClick={() => void inspect(doc, key)} aria-label={`Inspect ${doc.title}`} className="h-8 shrink-0 rounded-lg px-2 text-xs font-bold">
              <Eye className="size-3.5 text-[var(--s-a33f27,#174C3C)]" />{busyId === key ? "Opening…" : "Inspect"}
            </Button>
          )}
        </div>
        {isPrivacyRestricted && (
          <div role="status" className="flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-white/90 px-2.5 py-1.5 text-[10px] font-semibold text-emerald-950">
            <Lock className="mt-0.5 size-3 shrink-0 text-[#A33F27]" />
            <span>{RESTRICTED_VERIFIED_DOC_MESSAGE}</span>
          </div>
        )}
        {onReviewDoc && doc.id && !isPrivacyRestricted && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-stone-200/70 pt-2">
            <button type="button" onClick={() => onReviewDoc(doc, "under_review")} className="rounded-lg bg-white px-2 py-1 text-[10px] font-bold text-sky-700 ring-1 ring-sky-200 hover:bg-sky-50">Under Review</button>
            <button type="button" onClick={() => onReviewDoc(doc, "verified")} className="rounded-lg bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-700">Verify</button>
            <button type="button" onClick={() => onReviewDoc(doc, "rejected")} className="rounded-lg bg-white px-2 py-1 text-[10px] font-bold text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50">Reject</button>
          </div>
        )}
      </div>;
    })}</div> : <p className="text-xs text-stone-500">No documents on record for this vendor{vendor.certificateName ? ` besides the certificate file (${vendor.certificateName})` : ""}.</p>}

    {historyDocs.length > 0 && (
      <div className="mt-3 border-t border-stone-100 pt-3">
        <details className="group">
          <summary className="flex cursor-pointer items-center justify-between text-xs font-bold text-stone-500 hover:text-stone-800">
            <span>Previous Document Versions ({historyDocs.length})</span>
            <span className="text-[10px] text-stone-400 group-open:rotate-180 transition-transform">▼</span>
          </summary>
          <div className="mt-2 space-y-1.5">
            {historyDocs.map((doc, index) => {
              const histKey = doc.id || `hist-${index}`;
              const histDecision = canRoleInspectVendorDocument({
                role: viewerRole,
                documentStatus: doc.documentStatus,
                verificationStatus: doc.verificationStatus,
                isHistory: true,
                accessRevokedAt: doc.accessRevokedAt,
              });
              return (
                <div key={histKey} className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-stone-200 bg-stone-50/60 p-2 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-stone-200 px-1 font-mono text-[9px] font-bold text-stone-600">PREVIOUS</span>
                      <span className="truncate font-semibold text-stone-700">{doc.title}</span>
                    </div>
                    {histDecision.allowed && doc.documentNumber && <div className="mt-0.5 truncate font-mono text-[11px] text-stone-500">No. {doc.documentNumber}</div>}
                    {histDecision.allowed && doc.expiryDate && <div className="text-[10px] text-stone-400">Expires {doc.expiryDate}</div>}
                    {doc.fileName && <div className="truncate text-[10px] text-stone-400">{doc.fileName}</div>}
                    {doc.reviewedAt && <div className="text-[10px] text-stone-500">Reviewed: {new Date(doc.reviewedAt).toLocaleString("en-IN")}</div>}
                    {doc.reviewRemark && <div className="text-[10px] text-stone-500">Remarks: {doc.reviewRemark}</div>}
                  </div>
                  {histDecision.allowed ? (
                    <Button type="button" variant="ghost" size="sm" disabled={busyId === histKey} onClick={() => void inspect(doc, histKey)} className="h-7 shrink-0 rounded-lg px-2 text-[11px]">
                      <Eye className="size-3 text-stone-500 mr-1" />Inspect
                    </Button>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-stone-100 px-2 py-1 text-[10px] font-semibold text-stone-500">
                      <Lock className="size-3" />Restricted
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </details>
      </div>
    )}
    <PdfPreviewDialog doc={open} onClose={() => setOpen(null)} />
  </section>;
}

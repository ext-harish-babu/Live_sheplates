"use client";

import type { DocumentValidationResult, DocumentValidationStatus } from "@/lib/document-validation";
import { AlertTriangle, CheckCircle2, RefreshCcw, ShieldCheck } from "@/components/icons";

export type DocumentValidationEntry = {
  status: DocumentValidationStatus;
  result?: DocumentValidationResult;
};

const STYLES: Record<
  DocumentValidationStatus,
  { badge: string; box: string; label: string }
> = {
  validating: {
    badge: "bg-sky-100 text-sky-800 border-sky-200",
    box: "border-sky-200 bg-sky-50 text-sky-900",
    label: "Validating",
  },
  accepted: {
    badge: "bg-emerald-100 text-emerald-800 border-emerald-200",
    box: "border-emerald-200 bg-emerald-50 text-emerald-900",
    label: "Accepted",
  },
  invalid_document: {
    badge: "bg-rose-100 text-rose-800 border-rose-200",
    box: "border-rose-300 bg-rose-50 text-rose-900",
    label: "Invalid Document",
  },
  manual_verification_required: {
    badge: "bg-amber-100 text-amber-900 border-amber-200",
    box: "border-amber-200 bg-amber-50 text-amber-950",
    label: "Manual Verification Required",
  },
};

export function DocumentValidationBadge({
  entry,
  compact = false,
}: {
  entry?: DocumentValidationEntry | null;
  compact?: boolean;
}) {
  if (!entry) return null;
  const style = STYLES[entry.status];
  const Icon =
    entry.status === "validating"
      ? RefreshCcw
      : entry.status === "accepted"
        ? CheckCircle2
        : entry.status === "invalid_document"
          ? AlertTriangle
          : ShieldCheck;

  return (
    <div
      data-validation-status={entry.status}
      role={entry.status === "invalid_document" ? "alert" : "status"}
      className={`mt-2 rounded-xl border px-3 py-2 text-xs ${style.box}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${style.badge}`}>
          <Icon className={`size-3.5 ${entry.status === "validating" ? "animate-spin" : ""}`} />
          <span>{style.label}</span>
        </span>
        {entry.result?.detectedLabel && entry.status !== "validating" && (
          <span className="text-[11px] font-semibold opacity-80">
            Detected: {entry.result.detectedLabel}
          </span>
        )}
      </div>
      {!compact && entry.status === "validating" && (
        <p className="mt-1 text-[11px]">Analysing document type and readability with AI…</p>
      )}
      {!compact && entry.result?.reason && entry.status !== "validating" && (
        <p className="mt-1 leading-relaxed">{entry.result.reason}</p>
      )}
      {!compact && entry.status === "accepted" && (
        <p className="mt-1 text-[10px] opacity-75">
          AI classification pre-check only. Subject to Operations verification and approval.
        </p>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, ClipboardCheck, History, Lock, Unlock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/error-message";
import { getAccessToken, isLiveSupabaseMode } from "@/lib/supabase";
import {
  STORE_HOLD_CHECKLIST_ITEMS,
  STORE_HOLD_REASONS,
  STORE_HOLD_STATUS_LABEL,
  countCompletedStoreHoldChecks,
  formatStoreHoldReason,
  isStoreHoldChecklistComplete,
  missingStoreHoldChecklistItems,
  normalizeStoreHoldChecklist,
  validateStoreHoldRequest,
  validateStoreReleaseRequest,
  type StoreHoldChecklist,
  type StoreHoldChecklistKey,
  type StoreHoldLogEntry,
  type StoreHoldReasonCode,
} from "@/lib/store-hold";

export type StoreHoldUpdatePayload = {
  storeOnHold: boolean;
  storeHoldReason?: string | null;
  storeHoldRemarks?: string | null;
  storeHoldAt?: string | null;
  storeHoldByName?: string | null;
  storeHoldChecklist: Record<StoreHoldChecklistKey, boolean>;
  storeHoldReleasedAt?: string | null;
  storeHoldReleasedByName?: string | null;
  storeHoldReleaseRemarks?: string | null;
  openToday?: boolean;
};

export function StoreHoldPanel({
  vendorId,
  vendorName,
  initialOnHold,
  initialReason,
  initialRemarks,
  initialHoldAt,
  initialHoldByName,
  initialChecklist,
  initialReleasedAt,
  initialReleasedByName,
  initialReleaseRemarks,
  canWrite = true,
  actorName,
  actorRole,
  onUpdated,
}: {
  vendorId: string;
  vendorName: string;
  initialOnHold?: boolean;
  initialReason?: string | null;
  initialRemarks?: string | null;
  initialHoldAt?: string | null;
  initialHoldByName?: string | null;
  initialChecklist?: StoreHoldChecklist | null;
  initialReleasedAt?: string | null;
  initialReleasedByName?: string | null;
  initialReleaseRemarks?: string | null;
  canWrite?: boolean;
  actorName: string;
  actorRole: string;
  onUpdated: (payload: StoreHoldUpdatePayload, logSummary: string) => void;
}) {
  const [onHold, setOnHold] = useState(Boolean(initialOnHold));
  const [holdReason, setHoldReason] = useState<string | null>(initialReason || null);
  const [holdRemarks, setHoldRemarks] = useState<string | null>(initialRemarks || null);
  const [holdAt, setHoldAt] = useState<string | null>(initialHoldAt || null);
  const [holdByName, setHoldByName] = useState<string | null>(initialHoldByName || null);
  const [releasedAt, setReleasedAt] = useState<string | null>(initialReleasedAt || null);
  const [releasedByName, setReleasedByName] = useState<string | null>(initialReleasedByName || null);
  const [releaseRemarksSaved, setReleaseRemarksSaved] = useState<string | null>(initialReleaseRemarks || null);

  const [checklist, setChecklist] = useState<Record<StoreHoldChecklistKey, boolean>>(() =>
    normalizeStoreHoldChecklist(initialChecklist),
  );
  const [reasonDraft, setReasonDraft] = useState<StoreHoldReasonCode>("onboarding_sop");
  const [remarksDraft, setRemarksDraft] = useState("");
  const [logs, setLogs] = useState<StoreHoldLogEntry[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [busy, setBusy] = useState<"" | "hold" | "release" | "checklist">("");
  const [migrationPending, setMigrationPending] = useState(false);

  const loadHoldState = useCallback(async () => {
    if (!isLiveSupabaseMode() || !vendorId) return;
    setLoadingLogs(true);
    try {
      const token = await getAccessToken();
      if (!token) return;
      const res = await fetch(`/api/operations/store-hold?vendorId=${encodeURIComponent(vendorId)}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json().catch(() => ({}))) as {
        migrationPending?: boolean;
        storeOnHold?: boolean;
        storeHoldReason?: string | null;
        storeHoldRemarks?: string | null;
        storeHoldAt?: string | null;
        storeHoldByName?: string | null;
        checklist?: StoreHoldChecklist;
        storeHoldReleasedAt?: string | null;
        storeHoldReleasedByName?: string | null;
        storeHoldReleaseRemarks?: string | null;
        logs?: StoreHoldLogEntry[];
      };
      if (json.migrationPending) {
        setMigrationPending(true);
        return;
      }
      setMigrationPending(false);
      setOnHold(Boolean(json.storeOnHold));
      setHoldReason(json.storeHoldReason || null);
      setHoldRemarks(json.storeHoldRemarks || null);
      setHoldAt(json.storeHoldAt || null);
      setHoldByName(json.storeHoldByName || null);
      setChecklist(normalizeStoreHoldChecklist(json.checklist));
      setReleasedAt(json.storeHoldReleasedAt || null);
      setReleasedByName(json.storeHoldReleasedByName || null);
      setReleaseRemarksSaved(json.storeHoldReleaseRemarks || null);
      setLogs(Array.isArray(json.logs) ? json.logs : []);
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingLogs(false);
    }
  }, [vendorId]);

  useEffect(() => {
    void loadHoldState();
  }, [loadHoldState]);

  const completedCount = countCompletedStoreHoldChecks(checklist);
  const allChecksDone = isStoreHoldChecklistComplete(checklist);
  const missingItems = missingStoreHoldChecklistItems(checklist);

  async function handleSaveChecklist() {
    setBusy("checklist");
    try {
      if (isLiveSupabaseMode()) {
        const token = await getAccessToken();
        if (!token) throw new Error("Sign in again.");
        const res = await fetch("/api/operations/store-hold", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            action: "save_checklist",
            vendorId,
            checklist,
            remarks: remarksDraft.trim() || "Vendor readiness checklist updated.",
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error || "Could not save checklist progress.");
        await loadHoldState();
      } else {
        setLogs((prev) => [
          {
            id: `local-${Date.now()}`,
            vendorId,
            action: "checklist_updated",
            remarks: remarksDraft.trim() || "Vendor readiness checklist updated.",
            checklist: { ...checklist },
            actorName,
            actorRole,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
      onUpdated(
        { storeOnHold: onHold, storeHoldChecklist: checklist },
        `Updated readiness checklist (${completedCount}/${STORE_HOLD_CHECKLIST_ITEMS.length})`,
      );
      toast.success("Readiness checklist progress saved.");
    } catch (err) {
      toast.error(errorMessage(err, "Could not save checklist."));
    } finally {
      setBusy("");
    }
  }

  async function handlePlaceHold() {
    const check = validateStoreHoldRequest({ reason: reasonDraft, remarks: remarksDraft });
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    setBusy("hold");
    try {
      const nowIso = new Date().toISOString();
      if (isLiveSupabaseMode()) {
        const token = await getAccessToken();
        if (!token) throw new Error("Sign in again.");
        const res = await fetch("/api/operations/store-hold", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            action: "hold",
            vendorId,
            reason: check.reason,
            remarks: check.remarks,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error || "Could not place store on hold.");
        await loadHoldState();
      } else {
        setOnHold(true);
        setHoldReason(check.reason);
        setHoldRemarks(check.remarks);
        setHoldAt(nowIso);
        setHoldByName(actorName);
        setLogs((prev) => [
          {
            id: `local-${Date.now()}`,
            vendorId,
            action: "hold",
            reason: check.reason,
            remarks: check.remarks,
            checklist: { ...checklist },
            actorName,
            actorRole,
            createdAt: nowIso,
          },
          ...prev,
        ]);
      }
      onUpdated(
        {
          storeOnHold: true,
          storeHoldReason: check.reason,
          storeHoldRemarks: check.remarks,
          storeHoldAt: nowIso,
          storeHoldByName: actorName,
          storeHoldChecklist: checklist,
          openToday: false,
        },
        `Placed store On Hold (${formatStoreHoldReason(check.reason)}): ${check.remarks}`,
      );
      setRemarksDraft("");
      toast.success(`${vendorName} placed On Hold by Sheplates.`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not place store on hold."));
    } finally {
      setBusy("");
    }
  }

  async function handleReleaseHold() {
    const check = validateStoreReleaseRequest({ remarks: remarksDraft, checklist });
    if (!check.ok) {
      toast.error(check.error);
      return;
    }
    setBusy("release");
    try {
      const nowIso = new Date().toISOString();
      if (isLiveSupabaseMode()) {
        const token = await getAccessToken();
        if (!token) throw new Error("Sign in again.");
        const res = await fetch("/api/operations/store-hold", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            action: "release",
            vendorId,
            remarks: check.remarks,
            checklist: check.checklist,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error || "Could not release store hold.");
        await loadHoldState();
      } else {
        setOnHold(false);
        setReleasedAt(nowIso);
        setReleasedByName(actorName);
        setReleaseRemarksSaved(check.remarks);
        setLogs((prev) => [
          {
            id: `local-${Date.now()}`,
            vendorId,
            action: "release",
            reason: holdReason,
            remarks: check.remarks,
            checklist: { ...check.checklist },
            actorName,
            actorRole,
            createdAt: nowIso,
          },
          ...prev,
        ]);
      }
      onUpdated(
        {
          storeOnHold: false,
          storeHoldChecklist: check.checklist,
          storeHoldReleasedAt: nowIso,
          storeHoldReleasedByName: actorName,
          storeHoldReleaseRemarks: check.remarks,
        },
        `Released store from Hold: ${check.remarks}`,
      );
      setRemarksDraft("");
      toast.success(`${vendorName} released from Hold. Vendor can now reopen when ready.`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not release store."));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-4 border-t border-stone-200 pt-5" data-testid="store-hold-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {onHold ? (
            <Lock className="size-4 text-[#b42332]" />
          ) : (
            <Unlock className="size-4 text-[var(--s-21683b,#174C3C)]" />
          )}
          <h4 className="text-sm font-black uppercase tracking-wider text-[var(--s-1e1f1a,#202923)]">
            Store Hold / Release Control
          </h4>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${
            onHold
              ? "bg-rose-100 text-rose-800 border border-rose-200"
              : "bg-[var(--s-eaf5ec,#EAEAEA)] text-[var(--s-21683b,#174C3C)]"
          }`}
        >
          {onHold ? STORE_HOLD_STATUS_LABEL : "Not on Hold"}
        </span>
      </div>

      {migrationPending && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs font-medium text-amber-950">
          Database migration pending: run{" "}
          <code className="font-mono font-bold">supabase/migrations/20261225000200_vendor_store_hold.sql</code>{" "}
          in Supabase SQL Editor to activate live Store Hold persistence.
        </div>
      )}

      {onHold ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50/70 p-3.5 text-xs text-rose-950 space-y-1">
          <div className="flex items-center gap-1.5 font-black text-rose-800">
            <AlertTriangle className="size-4 shrink-0" />
            <span>{STORE_HOLD_STATUS_LABEL}</span>
          </div>
          <p><b>Reason:</b> {formatStoreHoldReason(holdReason)}</p>
          {holdRemarks && <p><b>Remarks:</b> {holdRemarks}</p>}
          {(holdByName || holdAt) && (
            <p className="text-[11px] text-rose-800/80">
              Placed on hold{holdByName ? ` by ${holdByName}` : ""}
              {holdAt ? ` on ${new Date(holdAt).toLocaleString("en-IN")}` : ""}. Customers cannot place new orders and the vendor cannot reopen until released.
            </p>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-stone-200 bg-[#FBF7EE] p-3 text-xs text-stone-600">
          Store Hold is independent of verification, subscription payment, activation, and daily open/close controls. Existing orders, payments, and subscriptions are always preserved.
          {releasedAt && (
            <p className="mt-1 text-[11px] text-[var(--s-21683b,#174C3C)]">
              Last released{releasedByName ? ` by ${releasedByName}` : ""} on {new Date(releasedAt).toLocaleString("en-IN")}
              {releaseRemarksSaved ? ` · “${releaseRemarksSaved}”` : ""}.
            </p>
          )}
        </div>
      )}

      {/* Vendor Readiness Checklist */}
      <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-stone-700">
            <ClipboardCheck className="size-4 text-[var(--s-a33f27,#174C3C)]" />
            <span>Vendor Readiness Checklist</span>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              allChecksDone ? "bg-emerald-100 text-emerald-800" : "bg-[#FFF4CF] text-[#795900]"
            }`}
          >
            {completedCount} of {STORE_HOLD_CHECKLIST_ITEMS.length} checked
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {STORE_HOLD_CHECKLIST_ITEMS.map((item) => {
            const checked = Boolean(checklist[item.key]);
            return (
              <label
                key={item.key}
                className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  checked
                    ? "border-[var(--s-202923,#174C3C)] bg-[var(--s-eaf5ec,#EAEAEA)]/60 text-[var(--s-1e1f1a,#202923)]"
                    : "border-stone-200 bg-stone-50/70 text-stone-700 hover:bg-stone-50"
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!canWrite || busy !== ""}
                  onChange={(e) =>
                    setChecklist((prev) => ({
                      ...prev,
                      [item.key]: e.target.checked,
                    }))
                  }
                  className="size-4 shrink-0 rounded accent-[var(--s-202923,#174C3C)]"
                />
                <span className="min-w-0 flex-1">{item.label}</span>
                {checked && <Check className="size-3.5 shrink-0 text-[var(--s-21683b,#174C3C)]" />}
              </label>
            );
          })}
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-stone-500">
              All 6 checks are required before releasing a held store.
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== "" || migrationPending}
              onClick={() => void handleSaveChecklist()}
              className="rounded-xl text-xs font-bold"
            >
              {busy === "checklist" ? "Saving…" : "Save checklist progress"}
            </Button>
          </div>
        )}
      </div>

      {/* Hold / Release Action Form */}
      {canWrite && (
        <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
          {!onHold ? (
            <div className="space-y-1.5">
              <label htmlFor={`hold-reason-${vendorId}`} className="text-xs font-black uppercase tracking-wider text-stone-600">
                Hold Reason *
              </label>
              <select
                id={`hold-reason-${vendorId}`}
                value={reasonDraft}
                onChange={(e) => setReasonDraft(e.target.value as StoreHoldReasonCode)}
                className="h-10 w-full rounded-xl border border-stone-200 bg-white px-3 text-sm font-semibold text-stone-900 outline-none focus:border-[var(--s-202923,#174C3C)]"
              >
                {STORE_HOLD_REASONS.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            !allChecksDone && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
                Complete remaining checklist items before releasing: <b>{missingItems.join(", ")}</b>.
              </p>
            )
          )}

          <div className="space-y-1.5">
            <label htmlFor={`hold-remarks-${vendorId}`} className="text-xs font-black uppercase tracking-wider text-stone-600">
              {onHold ? "Release Remarks *" : "Hold Remarks *"}
            </label>
            <Textarea
              id={`hold-remarks-${vendorId}`}
              value={remarksDraft}
              onChange={(e) => setRemarksDraft(e.target.value)}
              placeholder={
                onHold
                  ? "Describe verification completed and confirmation for releasing the store…"
                  : "Enter the mandatory reason/context for placing this store on hold…"
              }
              className="min-h-20 rounded-xl text-sm"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {!onHold ? (
              <Button
                type="button"
                disabled={busy !== "" || remarksDraft.trim().length < 3 || migrationPending}
                onClick={() => void handlePlaceHold()}
                className="rounded-xl bg-[#b42332] text-white hover:bg-[#931c28] disabled:opacity-45"
              >
                <Lock className="size-4" />
                {busy === "hold" ? "Placing on Hold…" : "Place Store on Hold"}
              </Button>
            ) : (
              <Button
                type="button"
                disabled={busy !== "" || !allChecksDone || remarksDraft.trim().length < 3 || migrationPending}
                onClick={() => void handleReleaseHold()}
                className="rounded-xl bg-[var(--s-cc3a1e,#174C3C)] text-white hover:bg-[var(--s-a8301a,#174C3C)] disabled:opacity-45"
              >
                <CheckCircle2 className="size-4" />
                {busy === "release" ? "Releasing Store…" : "Release Store"}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Audit History */}
      <div className="rounded-2xl border border-stone-200 bg-stone-50/70 p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-stone-600">
            <History className="size-3.5" />
            <span>Store Hold Audit History</span>
          </div>
          {loadingLogs && <span className="text-[11px] text-stone-400">Refreshing…</span>}
        </div>
        {logs.length === 0 ? (
          <p className="text-xs text-stone-500">No store hold or release events recorded yet.</p>
        ) : (
          <ul className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {logs.map((entry) => (
              <li key={entry.id} className="rounded-xl border border-stone-200 bg-white p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                      entry.action === "hold"
                        ? "bg-rose-100 text-rose-800"
                        : entry.action === "release"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-stone-100 text-stone-700"
                    }`}
                  >
                    {entry.action === "hold"
                      ? "Placed On Hold"
                      : entry.action === "release"
                        ? "Released"
                        : "Checklist Updated"}
                  </span>
                  <span className="text-[11px] text-stone-400">
                    {new Date(entry.createdAt).toLocaleString("en-IN")}
                  </span>
                </div>
                <p className="mt-1 text-stone-800">
                  <b>{entry.actorName}</b> ({entry.actorRole})
                  {entry.reason ? ` · ${formatStoreHoldReason(entry.reason)}` : ""}
                </p>
                <p className="mt-0.5 text-stone-600">{entry.remarks}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

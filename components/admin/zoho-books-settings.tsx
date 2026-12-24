"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock3,
  KeyRound,
  RefreshCcw,
  ShieldCheck,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/error-message";
import { getAccessToken } from "@/lib/supabase";

type ZohoSyncMetricsPayload = {
  migrationApplied?: boolean;
  lastSuccessfulSyncAt: string | null;
  pendingCount: number;
  awaitingApprovalCount?: number;
  syncedCount: number;
  failedCount: number;
};

type ZohoOutboxRecordView = {
  id: string;
  sourceTable: string;
  sourceRecordId: string;
  transactionType: string;
  sheplatesInvoiceNumber: string | null;
  sheplatesInvoiceKind: string | null;
  razorpayPaymentId: string | null;
  sheplatesEntityType: string;
  zohoContactId: string | null;
  zohoInvoiceId: string | null;
  zohoPaymentId: string | null;
  grossAmountInr: number;
  platformRevenueInr: number;
  vendorPayableInr: number;
  taxAmountInr: number;
  gstMode: string | null;
  sacHsnCode: string | null;
  syncStatus: string;
  syncMode: string;
  retryCount: number;
  lastError: string | null;
  lastErrorCode: string | null;
  syncedAt: string | null;
  createdAt: string;
};

type ZohoMappingCatalogView = {
  sheplatesType: string;
  sourceTables: string[];
  invoiceFormats: string[];
  zohoModules: string[];
  revenueAndTaxTreatment: string;
  phase2MockSyncEnabled: boolean;
  requiresFounderOrCaApproval: boolean;
  pendingDecisions: string[];
};

type ZohoSyncPayload = {
  ok: boolean;
  syncMetrics?: ZohoSyncMetricsPayload;
  records?: ZohoOutboxRecordView[];
  mappingCatalog?: ZohoMappingCatalogView[];
};

type ZohoStatusPayload = {
  ok: boolean;
  configured: boolean;
  hasClientCredentials: boolean;
  hasOrganizationId: boolean;
  hasRefreshToken: boolean;
  refreshTokenSource: "env" | "local_runtime" | "none";
  organizationId: string;
  redirectUri: string;
  accountsUrl: string;
  apiBaseUrl: string;
  syncEnabled: boolean;
  syncMode?: "mock" | "live";
  syncVendorSubscriptions?: boolean;
  syncP0Activation?: boolean;
  syncCustomerOrders?: boolean;
  syncRefundsAndPayouts?: boolean;
  sendEmailInvoices?: boolean;
  readOnlyScope: string;
  futureBillingScopes: string[];
  missingFields: string[];
  connected: boolean;
  organization: {
    organizationId: string;
    name: string;
    currencyCode: string;
    timeZone: string;
    isDefaultOrg: boolean;
    email?: string;
  } | null;
  checkedAt: string | null;
  tokenCache: {
    hasCachedAccessToken: boolean;
    expiresAt: string | null;
    obtainedAt: string | null;
  };
  error: string | null;
  errorCode: string | null;
  syncMetrics: ZohoSyncMetricsPayload;
};

const EMPTY_METRICS: ZohoSyncMetricsPayload = {
  migrationApplied: false,
  lastSuccessfulSyncAt: null,
  pendingCount: 0,
  awaitingApprovalCount: 0,
  syncedCount: 0,
  failedCount: 0,
};

function statusBadgeCls(syncStatus: string): string {
  if (syncStatus === "synced") return "bg-emerald-50 text-emerald-800 border border-emerald-200";
  if (syncStatus === "failed") return "bg-rose-50 text-rose-800 border border-rose-200";
  if (syncStatus === "awaiting_approval") return "bg-amber-50 text-amber-800 border border-amber-200";
  if (syncStatus === "pending" || syncStatus === "processing") return "bg-sky-50 text-sky-800 border border-sky-200";
  return "bg-stone-100 text-stone-700 border border-stone-200";
}

function formatInr(val: number): string {
  return `₹${Number(val || 0).toFixed(2)}`;
}

/**
 * Super Admin settings section for Zoho Books OAuth & connection status.
 * Strictly server-backed; never receives or displays client secrets, refresh tokens, or access tokens.
 */
export function ZohoBooksSettingsSection() {
  const [status, setStatus] = useState<ZohoStatusPayload | null>(null);
  const [syncRecords, setSyncRecords] = useState<ZohoOutboxRecordView[]>([]);
  const [mappingCatalog, setMappingCatalog] = useState<ZohoMappingCatalogView[]>([]);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [runningMockBatch, setRunningMockBatch] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [showMappings, setShowMappings] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [runtimeOnlyNotice, setRuntimeOnlyNotice] = useState(false);

  const loadSyncQueue = useCallback(async (token: string) => {
    try {
      const res = await fetch("/api/zoho/sync?limit=25", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = (await res.json().catch(() => ({}))) as ZohoSyncPayload;
      if (Array.isArray(json.records)) setSyncRecords(json.records);
      if (Array.isArray(json.mappingCatalog)) setMappingCatalog(json.mappingCatalog);
      if (json.syncMetrics) {
        setStatus((prev) => (prev ? { ...prev, syncMetrics: json.syncMetrics || prev.syncMetrics } : prev));
      }
    } catch {
      // Non-blocking: /api/zoho/status still remains usable
    }
  }, []);

  const fetchStatus = useCallback(async (verify = false) => {
    if (verify) setVerifying(true);
    else setLoading(true);
    setLoadError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setLoadError("Sign in as Super Admin to view Zoho Books connection status.");
        return;
      }
      const res = await fetch(`/api/zoho/status${verify ? "?verify=1" : ""}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as ZohoStatusPayload & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || "Could not load Zoho Books status.");
      }
      setStatus({
        ...json,
        syncMetrics: json.syncMetrics ?? EMPTY_METRICS,
      });
      await loadSyncQueue(token);
      if (verify) {
        if (json.connected && json.organization) {
          toast.success(`Verified Zoho Books organization: ${json.organization.name}`);
        } else if (json.error) {
          toast.error(json.error);
        }
      }
    } catch (err) {
      const msg = errorMessage(err, "Failed to load Zoho Books status.");
      setLoadError(msg);
      if (verify) toast.error(msg);
    } finally {
      setLoading(false);
      setVerifying(false);
    }
  }, [loadSyncQueue]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const oauthState = url.searchParams.get("zoho_oauth");
    if (oauthState === "connected") {
      const orgName = url.searchParams.get("zoho_org");
      const savedMode = url.searchParams.get("zoho_saved");
      if (savedMode === "runtime") {
        setRuntimeOnlyNotice(true);
      }
      toast.success(
        `Zoho Books OAuth connected${orgName ? ` (${orgName})` : ""}${savedMode === "env_local" ? " and saved to .env.local" : " for this session"}.`,
      );
      url.searchParams.delete("zoho_oauth");
      url.searchParams.delete("zoho_org");
      url.searchParams.delete("zoho_saved");
      window.history.replaceState({}, "", url.toString());
      void fetchStatus(true);
      return;
    }
    if (oauthState === "error") {
      const reason = url.searchParams.get("zoho_message") || "Zoho OAuth authorization failed.";
      toast.error(reason);
      url.searchParams.delete("zoho_oauth");
      url.searchParams.delete("zoho_code");
      url.searchParams.delete("zoho_message");
      window.history.replaceState({}, "", url.toString());
    }
    void fetchStatus(false);
  }, [fetchStatus]);

  async function handleConnectOAuth() {
    setAuthorizing(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in as Super Admin first.");
      const res = await fetch("/api/zoho/authorize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const json = (await res.json().catch(() => ({}))) as {
        authorizationUrl?: string;
        error?: string;
      };
      if (!res.ok || !json.authorizationUrl) {
        throw new Error(json.error || "Could not start Zoho OAuth authorization.");
      }
      window.location.assign(json.authorizationUrl);
    } catch (err) {
      toast.error(errorMessage(err, "Could not start Zoho OAuth authorization."));
      setAuthorizing(false);
    }
  }

  async function handleRefreshToken() {
    setRefreshingToken(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in as Super Admin first.");
      const res = await fetch("/api/zoho/refresh", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const json = (await res.json().catch(() => ({}))) as ZohoStatusPayload & { error?: string };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Could not refresh Zoho access token.");
      }
      setStatus((prev) => ({
        ...json,
        syncMetrics: json.syncMetrics ?? prev?.syncMetrics ?? EMPTY_METRICS,
      }));
      toast.success(
        `Access token refreshed & verified (${json.organization?.name || json.organizationId}).`,
      );
    } catch (err) {
      toast.error(errorMessage(err, "Could not refresh Zoho access token."));
    } finally {
      setRefreshingToken(false);
    }
  }

  async function handleRunMockBatch() {
    setRunningMockBatch(true);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in as Super Admin first.");
      const res = await fetch("/api/zoho/sync", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "process_mock", limit: 25 }),
      });
      const json = (await res.json().catch(() => ({}))) as ZohoSyncPayload & {
        result?: { processed: number; synced: number; failed: number; skipped: number; mode: string };
        error?: string;
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Could not process mocked billing outbox.");
      }
      if (Array.isArray(json.records)) setSyncRecords(json.records);
      if (json.syncMetrics) {
        setStatus((prev) => (prev ? { ...prev, syncMetrics: json.syncMetrics || prev.syncMetrics } : prev));
      }
      const r = json.result;
      toast.success(
        `Mock sync complete: ${r?.synced ?? 0} synced, ${r?.failed ?? 0} failed, ${r?.skipped ?? 0} skipped (zero real Zoho writes).`,
      );
    } catch (err) {
      toast.error(errorMessage(err, "Mock sync batch failed."));
    } finally {
      setRunningMockBatch(false);
    }
  }

  async function handleRetryRecord(recordId: string) {
    setRetryingId(recordId);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("Sign in as Super Admin first.");
      const res = await fetch("/api/zoho/sync", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "retry", recordId }),
      });
      const json = (await res.json().catch(() => ({}))) as ZohoSyncPayload & {
        result?: { status: string; error?: string };
        error?: string;
      };
      if (Array.isArray(json.records)) setSyncRecords(json.records);
      if (json.syncMetrics) {
        setStatus((prev) => (prev ? { ...prev, syncMetrics: json.syncMetrics || prev.syncMetrics } : prev));
      }
      if (!res.ok) {
        throw new Error(json.error || "Retry failed.");
      }
      toast.success(`Record retry ${json.result?.status === "synced" ? "succeeded" : json.result?.status || "completed"}.`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not retry outbox record."));
    } finally {
      setRetryingId(null);
    }
  }

  const connectionBadge = !status
    ? { label: "Loading", cls: "bg-stone-100 text-stone-600" }
    : status.connected
      ? { label: "Connected (Read-Only Verified)", cls: "bg-emerald-50 text-emerald-800 border border-emerald-200" }
      : status.hasRefreshToken && status.configured
        ? { label: "Refresh Token Ready (Click Verify)", cls: "bg-amber-50 text-amber-800 border border-amber-200" }
        : status.configured
          ? { label: "OAuth Authorization Required", cls: "bg-amber-50 text-amber-800 border border-amber-200" }
          : { label: "Credentials Not Configured", cls: "bg-stone-100 text-stone-700 border border-stone-200" };

  return (
    <section className="surface-card rounded-3xl p-5 space-y-4" data-testid="zoho-books-settings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-[var(--s-1e1f1a,#202923)]">
              Zoho Books Integration
            </h3>
            <span className={`rounded-full px-3 py-0.5 text-xs font-bold ${connectionBadge.cls}`}>
              {connectionBadge.label}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--s-565b50,#69756E)]">
            Server-side OAuth 2.0 connection for India Zoho Books (`ZohoBooks.settings.READ`). Secrets and tokens never reach the browser.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || verifying}
            onClick={() => void fetchStatus(true)}
            className="rounded-full"
          >
            <RefreshCcw className={`size-3.5 ${verifying ? "animate-spin" : ""}`} />
            {verifying ? "Verifying…" : "Verify connection"}
          </Button>
          {status?.hasRefreshToken && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshingToken || !status.configured}
              onClick={() => void handleRefreshToken()}
              className="rounded-full"
            >
              <RefreshCcw className={`size-3.5 ${refreshingToken ? "animate-spin" : ""}`} />
              {refreshingToken ? "Refreshing…" : "Refresh token"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={authorizing || !status?.configured}
            onClick={() => void handleConnectOAuth()}
            className="rounded-full bg-[var(--s-cc3a1e,#174C3C)] text-white hover:bg-[var(--s-a8301a,#174C3C)]"
          >
            <KeyRound className="size-3.5" />
            {authorizing
              ? "Redirecting…"
              : status?.hasRefreshToken
                ? "Reauthorize Zoho OAuth"
                : "Connect Zoho Books"}
          </Button>
        </div>
      </div>

      {loadError && (
        <div role="alert" className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      )}

      {status?.error && (
        <div role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-900">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <span>{status.error}</span>
        </div>
      )}

      {(runtimeOnlyNotice || status?.refreshTokenSource === "local_runtime") && (
        <div role="status" className="rounded-2xl border border-amber-200 bg-[#FFF4CF]/80 p-3.5 text-xs text-[#795900] space-y-1">
          <p className="font-bold">Connected in memory for this session only</p>
          <p>
            Vite runs API routes inside Cloudflare&rsquo;s local worker sandbox, so the callback route cannot write directly to <span className="font-mono">.env.local</span> on Windows.
            To save <span className="font-mono">ZOHO_REFRESH_TOKEN</span> permanently across server restarts, run{" "}
            <span className="font-mono font-bold">npm run zoho:oauth-local</span> once in your terminal, then restart <span className="font-mono">npm run dev</span>.
          </p>
        </div>
      )}

      {status && !status.configured && (
        <div className="rounded-2xl border border-amber-200 bg-[#FFF4CF]/70 p-3.5 text-xs text-[#795900]">
          <p className="font-bold">Environment setup required on localhost:</p>
          <p className="mt-1">
            Add <span className="font-mono font-bold">{status.missingFields.join(", ")}</span> to{" "}
            <span className="font-mono">.env</span> or <span className="font-mono">.env.local</span>, restart the dev server, then click <b>Connect Zoho Books</b>.
          </p>
        </div>
      )}

      {status && (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-2xl bg-white p-4 text-xs space-y-1.5 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="flex items-center gap-1.5 font-black uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                <Building2 className="size-3.5 text-[var(--s-a33f27,#174C3C)]" />
                Organization Connection
              </div>
              <div className="text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                {status.organization?.name || (status.hasOrganizationId ? `Org #${status.organizationId}` : "Not set")}
              </div>
              <div className="text-[var(--s-565b50,#69756E)]">
                ID: <span className="font-mono">{status.organizationId || "—"}</span>
                {status.organization ? ` · ${status.organization.currencyCode} · ${status.organization.timeZone}` : ""}
              </div>
            </div>

            <div className="rounded-2xl bg-white p-4 text-xs space-y-1.5 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="flex items-center gap-1.5 font-black uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                <ShieldCheck className="size-3.5 text-[var(--s-a33f27,#174C3C)]" />
                OAuth Scope &amp; Sync Mode
              </div>
              <div className="text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                {status.syncEnabled
                  ? `Sync Enabled (${status.syncMode === "live" ? "Live v3" : "Mock Transport"})`
                  : "Live Sync Disabled (Mock Outbox Mode)"}
              </div>
              <div className="text-[var(--s-565b50,#69756E)]">
                Scope: <span className="font-mono">{status.readOnlyScope}</span>
                {" · "}
                Auto-Email: <span className="font-semibold">{status.sendEmailInvoices ? "On" : "Off"}</span>
              </div>
            </div>

            <div className="rounded-2xl bg-white p-4 text-xs space-y-1.5 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="flex items-center gap-1.5 font-black uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                <Clock3 className="size-3.5 text-[var(--s-a33f27,#174C3C)]" />
                Token Cache &amp; Redirect
              </div>
              <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                {status.tokenCache?.hasCachedAccessToken ? (
                  <>
                    <CheckCircle2 className="size-4 text-emerald-600" />
                    <span>Access token cached</span>
                  </>
                ) : status.hasRefreshToken ? (
                  <span>Ready to auto-refresh</span>
                ) : (
                  <span>Awaiting OAuth consent</span>
                )}
              </div>
              <div className="truncate text-[var(--s-565b50,#69756E)]" title={status.redirectUri}>
                Callback: <span className="font-mono">{status.redirectUri}</span>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Last Successful Sync
              </div>
              <div className="mt-1 text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                {status.syncMetrics?.lastSuccessfulSyncAt
                  ? new Date(status.syncMetrics.lastSuccessfulSyncAt).toLocaleString("en-IN")
                  : "Not run yet"}
              </div>
            </div>
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Pending Queue
              </div>
              <div className="mt-1 text-xl font-black text-[var(--s-1e1f1a,#202923)]">
                {status.syncMetrics?.pendingCount ?? 0}
              </div>
            </div>
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Awaiting CA Approval
              </div>
              <div className="mt-1 text-xl font-black text-amber-700">
                {status.syncMetrics?.awaitingApprovalCount ?? 0}
              </div>
            </div>
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Synchronized
              </div>
              <div className="mt-1 text-xl font-black text-emerald-700">
                {status.syncMetrics?.syncedCount ?? 0}
              </div>
            </div>
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Failed Attempts
              </div>
              <div className="mt-1 text-xl font-black text-[#b42332]">
                {status.syncMetrics?.failedCount ?? 0}
              </div>
            </div>
          </div>

          {/* Phase 2 Billing Sync Controls, Outbox Queue & Mapping Catalog */}
          <div className="rounded-2xl bg-white p-4 border border-[var(--s-e4dac6,#E8EDE8)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                  Phase 2 Billing Outbox &amp; Mock Sync Queue
                </h4>
                <p className="text-[11px] text-[var(--s-565b50,#69756E)]">
                  Subscriptions ({status.syncVendorSubscriptions !== false ? "Mock Enabled" : "Off"}) · P0 Taster ({status.syncP0Activation !== false ? "Mock Enabled" : "Off"}) · Customer Orders ({status.syncCustomerOrders ? "Enabled" : "Held Awaiting Approval"}) · Refunds/Payouts ({status.syncRefundsAndPayouts ? "Enabled" : "Disabled"})
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowMappings((v) => !v)}
                  className="rounded-full text-xs"
                >
                  {showMappings ? "Hide" : "View"} Accounting Mapping ({mappingCatalog.length})
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={runningMockBatch}
                  onClick={() => void handleRunMockBatch()}
                  className="rounded-full text-xs"
                >
                  <RefreshCcw className={`size-3.5 ${runningMockBatch ? "animate-spin" : ""}`} />
                  {runningMockBatch ? "Running mock sync…" : "Run Mock Sync Batch"}
                </Button>
              </div>
            </div>

            {status.syncMetrics?.migrationApplied === false ? (
              <div className="rounded-xl bg-[#faf7ee] px-3.5 py-2.5 text-xs text-[var(--s-565b50,#69756E)]">
                Apply <span className="font-mono font-semibold">supabase/migrations/20261224000100_zoho_billing_sync_outbox.sql</span> on your local/staging database when ready to persist Phase 2 billing outbox rows.
              </div>
            ) : syncRecords.length === 0 ? (
              <div className="rounded-xl bg-[#faf7ee] px-3.5 py-2.5 text-xs text-[var(--s-565b50,#69756E)]">
                No verified billing outbox entries queued yet. Verified subscription, P0 activation, or customer order payments will appear here automatically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--s-e4dac6,#E8EDE8)] text-[10px] font-black uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                      <th className="py-2 pr-3">Stream &amp; Ref</th>
                      <th className="py-2 pr-3">Gross</th>
                      <th className="py-2 pr-3">Platform Rev</th>
                      <th className="py-2 pr-3">Vendor Payable</th>
                      <th className="py-2 pr-3">Tax (GST)</th>
                      <th className="py-2 pr-3">Zoho IDs</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--s-e4dac6,#E8EDE8)]">
                    {syncRecords.map((row) => (
                      <tr key={row.id} className="align-top">
                        <td className="py-2.5 pr-3">
                          <div className="font-semibold text-[var(--s-1e1f1a,#202923)]">
                            {row.transactionType}
                          </div>
                          <div className="font-mono text-[11px] text-[var(--s-565b50,#69756E)]">
                            {row.sheplatesInvoiceNumber || row.sourceRecordId.slice(0, 8)}
                          </div>
                          {row.sacHsnCode && (
                            <div className="text-[10px] text-[var(--s-565b50,#69756E)]">
                              SAC/HSN {row.sacHsnCode} · {row.gstMode || "none"}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold">{formatInr(row.grossAmountInr)}</td>
                        <td className="py-2.5 pr-3 text-emerald-700 font-semibold">{formatInr(row.platformRevenueInr)}</td>
                        <td className="py-2.5 pr-3">{formatInr(row.vendorPayableInr)}</td>
                        <td className="py-2.5 pr-3">{formatInr(row.taxAmountInr)}</td>
                        <td className="py-2.5 pr-3 font-mono text-[10px] text-[var(--s-565b50,#69756E)]">
                          <div>Inv: {row.zohoInvoiceId || "—"}</div>
                          <div>Pay: {row.zohoPaymentId || "—"}</div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${statusBadgeCls(row.syncStatus)}`}>
                            {row.syncStatus} ({row.syncMode})
                          </span>
                          {row.lastError && (
                            <div className="mt-1 max-w-[200px] text-[10px] text-rose-700" title={row.lastError}>
                              {row.lastError}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 text-right">
                          {(row.syncStatus === "failed" || row.syncStatus === "pending") && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={retryingId === row.id}
                              onClick={() => void handleRetryRecord(row.id)}
                              className="h-7 rounded-full px-3 text-[11px]"
                            >
                              {retryingId === row.id ? "Retrying…" : "Retry"}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {showMappings && mappingCatalog.length > 0 && (
              <div className="pt-2 border-t border-[var(--s-e4dac6,#E8EDE8)] space-y-2">
                <div className="text-xs font-bold text-[var(--s-1e1f1a,#202923)]">
                  Sheplates → Zoho Books Accounting Mapping &amp; Pending Founder/CA Approvals
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  {mappingCatalog.map((item) => (
                    <div key={item.sheplatesType} className="rounded-xl bg-[#faf7ee] p-3 text-[11px] space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-bold text-[var(--s-1e1f1a,#202923)]">{item.sheplatesType}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            item.phase2MockSyncEnabled
                              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                              : "bg-amber-50 text-amber-800 border border-amber-200"
                          }`}
                        >
                          {item.phase2MockSyncEnabled ? "Phase 2 Mock Active" : "Disabled / Awaiting Approval"}
                        </span>
                      </div>
                      <div className="text-[var(--s-565b50,#69756E)]">{item.revenueAndTaxTreatment}</div>
                      <div className="font-mono text-[10px] text-[var(--s-565b50,#69756E)]">
                        Tables: {item.sourceTables.join(", ")} → Zoho: {item.zohoModules.join(", ")}
                      </div>
                      {item.pendingDecisions.length > 0 && (
                        <ul className="list-disc pl-4 text-amber-900 space-y-0.5">
                          {item.pendingDecisions.map((d) => (
                            <li key={d}>{d}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

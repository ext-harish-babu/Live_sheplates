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
  syncMetrics: {
    lastSuccessfulSyncAt: string | null;
    pendingCount: number;
    syncedCount: number;
    failedCount: number;
  };
};

/**
 * Super Admin settings section for Zoho Books OAuth & connection status.
 * Strictly server-backed; never receives or displays client secrets, refresh tokens, or access tokens.
 */
export function ZohoBooksSettingsSection() {
  const [status, setStatus] = useState<ZohoStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [runtimeOnlyNotice, setRuntimeOnlyNotice] = useState(false);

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
      setStatus(json);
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
  }, []);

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
        syncMetrics: json.syncMetrics ?? prev?.syncMetrics ?? {
          lastSuccessfulSyncAt: null,
          pendingCount: 0,
          syncedCount: 0,
          failedCount: 0,
        },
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
                {status.syncEnabled ? "Sync Enabled" : "Live Sync Disabled (Safe Mode)"}
              </div>
              <div className="text-[var(--s-565b50,#69756E)]">
                Active scope: <span className="font-mono">{status.readOnlyScope}</span>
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

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Last Successful Sync
              </div>
              <div className="mt-1 text-sm font-bold text-[var(--s-1e1f1a,#202923)]">
                {status.syncMetrics?.lastSuccessfulSyncAt
                  ? new Date(status.syncMetrics.lastSuccessfulSyncAt).toLocaleString("en-IN")
                  : "Not run yet (Phase 1)"}
              </div>
            </div>
            <div className="rounded-2xl bg-white px-4 py-3 border border-[var(--s-e4dac6,#E8EDE8)]">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--s-565b50,#69756E)]">
                Pending Transactions
              </div>
              <div className="mt-1 text-xl font-black text-[var(--s-1e1f1a,#202923)]">
                {status.syncMetrics?.pendingCount ?? 0}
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
        </>
      )}
    </section>
  );
}

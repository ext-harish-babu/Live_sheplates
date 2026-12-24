import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { getZohoConfig, sanitizeZohoError, toSafeZohoConfigSummary } from "@/lib/zoho-config";
import { getRuntimeZohoRefreshToken, ZohoOAuthError } from "@/lib/zoho-oauth";
import { ZOHO_ACCOUNTING_MAPPING_CATALOG } from "@/lib/zoho-billing-mapper";
import {
  createMockZohoWriteTransport,
  getZohoSyncDashboardData,
  listPhase3EligibleInvoices,
  previewPhase3InvoiceForLiveSync,
  processZohoSyncOutbox,
  retryZohoOutboxRecord,
  syncSingleApprovedInvoiceToZohoLive,
  ZohoSyncTransportError,
} from "@/lib/zoho-books-sync";

export const dynamic = "force-dynamic";

/**
 * GET /api/zoho/sync
 * Super Admin only: returns Zoho billing outbox summary counters, recent records,
 * and the authoritative Sheplates -> Zoho Books accounting mapping catalog.
 * Never returns client secrets, refresh tokens, or access tokens.
 */
export async function GET(request: Request) {
  const auth = await requireSuperAdmin(request);
  if ("error" in auth) return auth.error;

  const reqUrl = new URL(request.url);
  const limitParam = Number(reqUrl.searchParams.get("limit") || 30);
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 30;

  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    requestOrigin: reqUrl.origin,
  });
  const [dashboard, eligibleInvoices] = await Promise.all([
    getZohoSyncDashboardData(auth.admin, { includeRecords: true, limit }),
    listPhase3EligibleInvoices(auth.admin, { limit }).catch(() => []),
  ]);

  return NextResponse.json(
    {
      ok: true,
      config: toSafeZohoConfigSummary(config),
      syncMetrics: dashboard.metrics,
      records: dashboard.records,
      eligibleInvoices,
      mappingCatalog: ZOHO_ACCOUNTING_MAPPING_CATALOG,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * POST /api/zoho/sync
 * Super Admin actions:
 * - `{ action: "process_mock" }`: processes due pending/failed outbox entries via Mock Zoho Transport (zero real Zoho writes).
 * - `{ action: "retry", recordId: "<uuid>" }`: manually retries a single eligible failed/pending outbox record.
 *   Respects `ZOHO_SYNC_ENABLED` / `ZOHO_SYNC_MODE=mock` so live Zoho Books writes remain blocked until explicitly enabled.
 */
export async function POST(request: Request) {
  const auth = await requireSuperAdmin(request);
  if ("error" in auth) return auth.error;

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    recordId?: string;
    sourceTable?: string;
    sourceRecordId?: string;
    confirmed?: boolean;
    limit?: number;
  };
  const action = String(body.action || "");
  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
  });

  if (action === "preview_live_invoice") {
    const sourceTable = String(body.sourceTable || "").trim();
    const sourceRecordId = String(body.sourceRecordId || "").trim();
    if (!sourceTable || !sourceRecordId) {
      return NextResponse.json({ error: "sourceTable and sourceRecordId are required." }, { status: 400 });
    }
    try {
      const preview = await previewPhase3InvoiceForLiveSync(auth.admin, {
        sourceTable,
        sourceRecordId,
        config,
      });
      return NextResponse.json({ ok: true, action, preview }, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      const status = err instanceof ZohoSyncTransportError ? err.status : 500;
      const code = err instanceof ZohoSyncTransportError ? err.code : "ZOHO_PREVIEW_ERROR";
      return NextResponse.json(
        {
          ok: false,
          code,
          error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
        },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  if (action === "sync_live_invoice") {
    const sourceTable = String(body.sourceTable || "").trim();
    const sourceRecordId = String(body.sourceRecordId || "").trim();
    if (!sourceTable || !sourceRecordId) {
      return NextResponse.json({ error: "sourceTable and sourceRecordId are required." }, { status: 400 });
    }
    try {
      const result = await syncSingleApprovedInvoiceToZohoLive(auth.admin, {
        sourceTable,
        sourceRecordId,
        actorUserId: auth.userId,
        confirmed: body.confirmed === true,
        config,
      });
      const [dashboard, eligibleInvoices] = await Promise.all([
        getZohoSyncDashboardData(auth.admin, { includeRecords: true, limit: 30 }),
        listPhase3EligibleInvoices(auth.admin, { limit: 30 }).catch(() => []),
      ]);
      return NextResponse.json(
        {
          ok: result.status !== "failed",
          action,
          result,
          syncMetrics: dashboard.metrics,
          records: dashboard.records,
          eligibleInvoices,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      const status =
        err instanceof ZohoOAuthError || err instanceof ZohoSyncTransportError ? err.status : 500;
      const code =
        err instanceof ZohoOAuthError || err instanceof ZohoSyncTransportError ? err.code : "ZOHO_LIVE_SYNC_ERROR";
      const [dashboard, eligibleInvoices] = await Promise.all([
        getZohoSyncDashboardData(auth.admin, { includeRecords: true, limit: 30 }),
        listPhase3EligibleInvoices(auth.admin, { limit: 30 }).catch(() => []),
      ]);
      return NextResponse.json(
        {
          ok: false,
          code,
          needsReauthorize: code === "INSUFFICIENT_SCOPE" || code === "TOKEN_REVOKED",
          error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
          syncMetrics: dashboard.metrics,
          records: dashboard.records,
          eligibleInvoices,
        },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  if (action === "process_mock") {
    try {
      const result = await processZohoSyncOutbox(auth.admin, {
        transport: createMockZohoWriteTransport(),
        config,
        limit: Number.isFinite(Number(body.limit)) ? Number(body.limit) : 25,
      });

      await auth.admin
        .from("audit_logs")
        .insert({
          actor_id: auth.userId,
          action: "zoho_sync_mock_batch",
          entity_type: "zoho_sync",
          after_data: result,
        })
        .then(() => null, () => null);

      const [dashboard, eligibleInvoices] = await Promise.all([
        getZohoSyncDashboardData(auth.admin, { includeRecords: true, limit: 30 }),
        listPhase3EligibleInvoices(auth.admin, { limit: 30 }).catch(() => []),
      ]);
      return NextResponse.json(
        { ok: true, action, result, syncMetrics: dashboard.metrics, records: dashboard.records, eligibleInvoices },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
        },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  if (action === "retry") {
    const recordId = String(body.recordId || "").trim();
    if (!recordId) {
      return NextResponse.json({ error: "recordId is required." }, { status: 400 });
    }

    try {
      const result = await retryZohoOutboxRecord(auth.admin, recordId, auth.userId, { config });
      const [dashboard, eligibleInvoices] = await Promise.all([
        getZohoSyncDashboardData(auth.admin, { includeRecords: true, limit: 30 }),
        listPhase3EligibleInvoices(auth.admin, { limit: 30 }).catch(() => []),
      ]);
      return NextResponse.json(
        {
          ok: result.status !== "failed",
          action,
          result,
          syncMetrics: dashboard.metrics,
          records: dashboard.records,
          eligibleInvoices,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      const status =
        err instanceof ZohoOAuthError || err instanceof ZohoSyncTransportError ? err.status : 500;
      const code =
        err instanceof ZohoOAuthError || err instanceof ZohoSyncTransportError ? err.code : "ZOHO_RETRY_ERROR";
      return NextResponse.json(
        {
          ok: false,
          code,
          needsReauthorize: code === "INSUFFICIENT_SCOPE" || code === "TOKEN_REVOKED",
          error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
        },
        { status, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  return NextResponse.json({ error: "Unsupported Zoho sync action." }, { status: 400 });
}

import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { getZohoConfig, sanitizeZohoError, toSafeZohoConfigSummary } from "@/lib/zoho-config";
import {
  getRuntimeZohoRefreshToken,
  getZohoAccessToken,
  getZohoTokenCacheSummary,
  ZohoOAuthError,
} from "@/lib/zoho-oauth";
import { verifyZohoOrganizationConnection } from "@/lib/zoho-books-client";

export const dynamic = "force-dynamic";

/**
 * POST /api/zoho/refresh
 * Super Admin only: explicitly refreshes the Zoho OAuth access token using the
 * stored refresh token and verifies organization access (`ZohoBooks.settings.READ`).
 * Never returns access tokens, refresh tokens, or client secrets.
 */
export async function POST(request: Request) {
  const auth = await requireSuperAdmin(request);
  if ("error" in auth) return auth.error;

  const reqUrl = new URL(request.url);
  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    requestOrigin: reqUrl.origin,
  });

  if (!config.configured) {
    return NextResponse.json(
      { error: `Zoho Books is not configured. Missing: ${config.missingFields.join(", ")}.`, code: "MISSING_CREDENTIALS" },
      { status: 503 },
    );
  }
  if (!config.hasRefreshToken) {
    return NextResponse.json(
      { error: "ZOHO_REFRESH_TOKEN is missing. Authorize Zoho Books first.", code: "MISSING_CREDENTIALS" },
      { status: 401 },
    );
  }

  try {
    await getZohoAccessToken({ forceRefresh: true, config });
    const verification = await verifyZohoOrganizationConnection({ config });

    return NextResponse.json(
      {
        ok: true,
        ...toSafeZohoConfigSummary(config),
        connected: true,
        organization: verification.organization,
        checkedAt: verification.checkedAt,
        tokenCache: getZohoTokenCacheSummary(config),
        error: null,
        errorCode: null,
        syncMetrics: {
          lastSuccessfulSyncAt: null,
          pendingCount: 0,
          syncedCount: 0,
          failedCount: 0,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof ZohoOAuthError) {
      return NextResponse.json({ ok: false, error: err.message, code: err.code }, { status: err.status });
    }
    return NextResponse.json(
      { ok: false, error: sanitizeZohoError(err, [config.clientSecret, config.refreshToken]) },
      { status: 500 },
    );
  }
}

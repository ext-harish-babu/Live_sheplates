import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { getZohoConfig, sanitizeZohoError, toSafeZohoConfigSummary } from "@/lib/zoho-config";
import {
  getRuntimeZohoRefreshToken,
  getZohoTokenCacheSummary,
  ZohoOAuthError,
} from "@/lib/zoho-oauth";
import { verifyZohoOrganizationConnection, type ZohoOrganizationInfo } from "@/lib/zoho-books-client";

export const dynamic = "force-dynamic";

/**
 * GET /api/zoho/status
 * Super Admin only, strictly read-only.
 * Never returns client secrets, refresh tokens, or access tokens.
 * Pass `?verify=1` to run a live read-only ZohoBooks.settings.READ organization check.
 */
export async function GET(request: Request) {
  const auth = await requireSuperAdmin(request);
  if ("error" in auth) return auth.error;

  const reqUrl = new URL(request.url);
  const shouldVerify = reqUrl.searchParams.get("verify") === "1";

  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    requestOrigin: reqUrl.origin,
  });
  const safeConfig = toSafeZohoConfigSummary(config);
  const tokenCache = getZohoTokenCacheSummary(config);

  let connected = false;
  let organization: ZohoOrganizationInfo | null = null;
  let checkedAt: string | null = null;
  let verificationError: string | null = null;
  let verificationErrorCode: string | null = null;

  if (shouldVerify) {
    if (!config.configured) {
      verificationErrorCode = "MISSING_CREDENTIALS";
      verificationError = `Missing required variables: ${config.missingFields.join(", ")}.`;
    } else if (!config.hasRefreshToken) {
      verificationErrorCode = "MISSING_CREDENTIALS";
      verificationError = "ZOHO_REFRESH_TOKEN is not available yet. Complete localhost OAuth authorization first.";
    } else {
      try {
        const res = await verifyZohoOrganizationConnection({ config });
        connected = res.connected;
        organization = res.organization;
        checkedAt = res.checkedAt;
      } catch (err) {
        if (err instanceof ZohoOAuthError) {
          verificationErrorCode = err.code;
          verificationError = err.message;
        } else {
          verificationErrorCode = "ZOHO_API_ERROR";
          verificationError = sanitizeZohoError(err, [config.clientSecret, config.refreshToken]);
        }
      }
    }
  } else {
    // Without ?verify=1, report connected=true only when both credentials & a valid cached token exist
    connected = Boolean(config.configured && config.hasRefreshToken && tokenCache.hasCachedAccessToken);
  }

  return NextResponse.json(
    {
      ok: true,
      ...safeConfig,
      connected,
      organization,
      checkedAt,
      tokenCache: getZohoTokenCacheSummary(config),
      error: verificationError,
      errorCode: verificationErrorCode,
      // Phase 2 outbox counters (0 until accounting sync outbox migration is applied)
      syncMetrics: {
        lastSuccessfulSyncAt: null,
        pendingCount: 0,
        syncedCount: 0,
        failedCount: 0,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Read-only Zoho Books API v3 client for Phase 1 connection & organization validation.
 * Write methods (contacts, invoices, customer payments) will be added in Phase 2 after OAuth verification.
 */

import { getZohoConfig, sanitizeZohoError, type ZohoConfig, type ZohoEnvMap } from "./zoho-config.ts";
import { getRuntimeZohoRefreshToken, getZohoAccessToken, ZohoOAuthError } from "./zoho-oauth.ts";

export type ZohoOrganizationInfo = {
  organizationId: string;
  name: string;
  currencyCode: string;
  timeZone: string;
  isDefaultOrg: boolean;
  email?: string;
};

type ZohoOrganizationsResponse = {
  code?: number;
  message?: string;
  organizations?: Array<{
    organization_id?: string;
    name?: string;
    currency_code?: string;
    time_zone?: string;
    is_default_org?: boolean;
    email?: string;
  }>;
};

export async function verifyZohoOrganizationConnection(options?: {
  env?: ZohoEnvMap;
  config?: ZohoConfig;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<{
  connected: true;
  organization: ZohoOrganizationInfo;
  fromTokenCache: boolean;
  checkedAt: string;
}> {
  const config =
    options?.config ??
    getZohoConfig({
      env: options?.env,
      runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    });

  if (!config.hasOrganizationId) {
    throw new ZohoOAuthError(
      "MISSING_CREDENTIALS",
      "ZOHO_ORGANIZATION_ID is not configured.",
      503,
    );
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const nowMs = options?.nowMs ?? Date.now();

  let tokenInfo = await getZohoAccessToken({
    config,
    env: options?.env,
    fetchImpl: fetchFn,
    nowMs,
  });

  const callOrganizations = async (accessToken: string) => {
    let resp: Response;
    try {
      resp = await fetchFn(`${config.apiBaseUrl}/organizations`, {
        method: "GET",
        headers: {
          Authorization: `Zoho-oauthtoken ${accessToken}`,
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new ZohoOAuthError(
        "NETWORK_ERROR",
        sanitizeZohoError(err, [config.clientSecret, config.refreshToken, accessToken]),
        502,
      );
    }
    const payload = (await resp.json().catch(() => ({}))) as ZohoOrganizationsResponse;
    return { resp, payload };
  };

  let { resp, payload } = await callOrganizations(tokenInfo.accessToken);

  // If cached access token was rejected with 401, retry once with a forced refresh
  if (resp.status === 401) {
    tokenInfo = await getZohoAccessToken({
      forceRefresh: true,
      config,
      env: options?.env,
      fetchImpl: fetchFn,
      nowMs,
    });
    ({ resp, payload } = await callOrganizations(tokenInfo.accessToken));
  }

  if (resp.status === 429) {
    throw new ZohoOAuthError("RATE_LIMITED", "Zoho Books API rate limit reached. Please retry shortly.", 429);
  }

  if (resp.status === 401 || resp.status === 403 || payload.code === 57) {
    const safeMsg = sanitizeZohoError(payload.message || "Insufficient OAuth permissions or invalid token.", [
      config.clientSecret,
      config.refreshToken,
      tokenInfo.accessToken,
    ]);
    throw new ZohoOAuthError(
      payload.code === 57 || resp.status === 403 ? "INSUFFICIENT_SCOPE" : "TOKEN_REVOKED",
      safeMsg,
      resp.status >= 400 ? resp.status : 403,
    );
  }

  if (!resp.ok || (payload.code !== undefined && payload.code !== 0)) {
    throw new ZohoOAuthError(
      "ZOHO_API_ERROR",
      sanitizeZohoError(payload.message || `Zoho Books API error (HTTP ${resp.status}).`, [
        config.clientSecret,
        config.refreshToken,
        tokenInfo.accessToken,
      ]),
      resp.status >= 400 ? resp.status : 502,
    );
  }

  const orgs = payload.organizations || [];
  const matched = orgs.find((o) => String(o.organization_id || "").trim() === config.organizationId);
  if (!matched) {
    throw new ZohoOAuthError(
      "ORGANIZATION_MISMATCH",
      `Configured ZOHO_ORGANIZATION_ID (${config.organizationId}) was not found among authorized Zoho Books organizations.`,
      422,
    );
  }

  return {
    connected: true,
    organization: {
      organizationId: String(matched.organization_id),
      name: String(matched.name || "Zoho Organization"),
      currencyCode: String(matched.currency_code || "INR"),
      timeZone: String(matched.time_zone || "Asia/Kolkata"),
      isDefaultOrg: Boolean(matched.is_default_org),
      email: matched.email ? String(matched.email) : undefined,
    },
    fromTokenCache: tokenInfo.fromCache,
    checkedAt: new Date(nowMs).toISOString(),
  };
}

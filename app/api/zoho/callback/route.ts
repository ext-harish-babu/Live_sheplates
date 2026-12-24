import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getZohoConfig, sanitizeZohoError } from "@/lib/zoho-config";
import {
  clearOAuthStateCookieHeader,
  exchangeZohoAuthorizationCode,
  extractCookieFromHeader,
  getRuntimeZohoRefreshToken,
  persistLocalZohoRefreshToken,
  verifyAndConsumeZohoOAuthState,
  ZOHO_OAUTH_STATE_COOKIE,
  ZohoOAuthError,
} from "@/lib/zoho-oauth";
import { verifyZohoOrganizationConnection } from "@/lib/zoho-books-client";

export const dynamic = "force-dynamic";

function wantsJsonResponse(request: Request): boolean {
  const accept = request.headers.get("accept") || "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

/**
 * GET /api/zoho/callback
 * Handles the Zoho OAuth 2.0 callback, validates the signed single-use state + PKCE verifier,
 * exchanges the authorization code for tokens, validates ZOHO_ORGANIZATION_ID, and
 * persists the refresh token on localhost development without exposing secrets in URLs/responses/logs.
 */
export async function GET(request: Request) {
  const reqUrl = new URL(request.url);
  const isSecure = reqUrl.protocol === "https:";
  const clearCookie = clearOAuthStateCookieHeader(isSecure);
  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    requestOrigin: reqUrl.origin,
  });

  const errorRedirect = (code: string, message: string, status = 400) => {
    const safeMsg = sanitizeZohoError(message, [config.clientSecret, config.refreshToken]);
    if (wantsJsonResponse(request)) {
      const res = NextResponse.json({ ok: false, code, error: safeMsg }, { status });
      res.headers.append("Set-Cookie", clearCookie);
      res.headers.set("Cache-Control", "no-store");
      return res;
    }
    const target = new URL("/", reqUrl.origin);
    target.searchParams.set("view", "Users");
    target.searchParams.set("zoho_oauth", "error");
    target.searchParams.set("zoho_code", code);
    target.searchParams.set("zoho_message", safeMsg);
    const res = NextResponse.redirect(target);
    res.headers.append("Set-Cookie", clearCookie);
    res.headers.set("Cache-Control", "no-store");
    return res;
  };

  if (!config.configured) {
    return errorRedirect("MISSING_CREDENTIALS", `Zoho Books credentials missing: ${config.missingFields.join(", ")}`, 503);
  }

  const zohoError = reqUrl.searchParams.get("error");
  if (zohoError) {
    return errorRedirect(
      zohoError === "access_denied" ? "ACCESS_DENIED" : "ZOHO_OAUTH_ERROR",
      reqUrl.searchParams.get("error_description") || `Zoho returned authorization error: ${zohoError}`,
      400,
    );
  }

  const code = (reqUrl.searchParams.get("code") || "").trim();
  const stateParam = (reqUrl.searchParams.get("state") || "").trim();
  const accountsServer = reqUrl.searchParams.get("accounts-server");
  if (!code || !stateParam) {
    return errorRedirect("INVALID_CALLBACK", "Missing authorization code or state parameter.", 400);
  }

  const cookieVal = extractCookieFromHeader(request.headers.get("cookie"), ZOHO_OAUTH_STATE_COOKIE);

  try {
    const statePayload = verifyAndConsumeZohoOAuthState({
      cookieValue: cookieVal,
      callbackState: stateParam,
      clientSecret: config.clientSecret,
    });

    const tokenResult = await exchangeZohoAuthorizationCode({
      code,
      codeVerifier: statePayload.codeVerifier,
      redirectUri: statePayload.redirectUri,
      accountsServer,
      config,
    });

    let persistence: { savedInRuntime: boolean; savedToEnvLocal: boolean; reason?: string } = {
      savedInRuntime: false,
      savedToEnvLocal: false,
    };
    if (tokenResult.refreshToken) {
      persistence = await persistLocalZohoRefreshToken({
        refreshToken: tokenResult.refreshToken,
        requestHostname: reqUrl.hostname,
      });
    }

    const updatedConfig = getZohoConfig({
      runtimeRefreshToken: getRuntimeZohoRefreshToken(),
      requestOrigin: reqUrl.origin,
    });

    const verification = await verifyZohoOrganizationConnection({ config: updatedConfig });

    // Record sanitized audit entry if Supabase service key is configured
    const sbUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const sbService = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (sbUrl && sbService) {
      const admin = createClient(sbUrl, sbService, { auth: { persistSession: false, autoRefreshToken: false } });
      await admin
        .from("audit_logs")
        .insert({
          actor_id: statePayload.userId,
          actor_role: "admin",
          action: "zoho_oauth_connected",
          entity_type: "zoho_books",
          entity_id: verification.organization.organizationId,
          after_data: {
            organizationName: verification.organization.name,
            scope: tokenResult.scope,
            savedToEnvLocal: persistence.savedToEnvLocal,
          },
        })
        .then(() => null, () => null);
    }

    if (wantsJsonResponse(request)) {
      const res = NextResponse.json({
        ok: true,
        connected: true,
        scope: tokenResult.scope,
        organization: verification.organization,
        hasRefreshToken: Boolean(tokenResult.refreshToken || updatedConfig.hasRefreshToken),
        savedInRuntime: persistence.savedInRuntime,
        savedToEnvLocal: persistence.savedToEnvLocal,
      });
      res.headers.append("Set-Cookie", clearCookie);
      res.headers.set("Cache-Control", "no-store");
      return res;
    }

    const target = new URL("/", reqUrl.origin);
    target.searchParams.set("view", "Users");
    target.searchParams.set("zoho_oauth", "connected");
    target.searchParams.set("zoho_org", verification.organization.name);
    if (persistence.savedToEnvLocal) {
      target.searchParams.set("zoho_saved", "env_local");
    } else if (persistence.savedInRuntime) {
      target.searchParams.set("zoho_saved", "runtime");
    }
    const res = NextResponse.redirect(target);
    res.headers.append("Set-Cookie", clearCookie);
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (err) {
    if (err instanceof ZohoOAuthError) {
      return errorRedirect(err.code, err.message, err.status);
    }
    return errorRedirect("ZOHO_CALLBACK_ERROR", sanitizeZohoError(err, [config.clientSecret, config.refreshToken]), 500);
  }
}

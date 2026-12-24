import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin-auth";
import { getZohoConfig, ZOHO_INVOICE_SYNC_SCOPES, ZOHO_READ_ONLY_SCOPE } from "@/lib/zoho-config";
import {
  buildOAuthStateCookieHeader,
  buildZohoAuthorizationUrl,
  createZohoOAuthState,
  getRuntimeZohoRefreshToken,
  ZohoOAuthError,
} from "@/lib/zoho-oauth";

export const dynamic = "force-dynamic";

/**
 * POST /api/zoho/authorize
 * Super Admin only: starts Zoho Books OAuth 2.0 authorization code flow with
 * either `read_only` (`ZohoBooks.settings.READ`) or `invoice_sync` (Phase 3 contacts + invoices scopes),
 * offline access, consent prompt, PKCE (S256), and a signed expiring single-use state cookie.
 */
export async function POST(request: Request) {
  const auth = await requireSuperAdmin(request);
  if ("error" in auth) return auth.error;

  const body = (await request.json().catch(() => ({}))) as { scopeMode?: string };
  const requestedScope =
    body.scopeMode === "invoice_sync" ? ZOHO_INVOICE_SYNC_SCOPES.join(",") : ZOHO_READ_ONLY_SCOPE;

  const reqUrl = new URL(request.url);
  const config = getZohoConfig({
    runtimeRefreshToken: getRuntimeZohoRefreshToken(),
    requestOrigin: reqUrl.origin,
  });

  if (!config.configured) {
    return NextResponse.json(
      {
        error: `Zoho Books is not configured yet. Missing: ${config.missingFields.join(", ")}.`,
        missingFields: config.missingFields,
      },
      { status: 503 },
    );
  }

  try {
    const oauthState = createZohoOAuthState({
      userId: auth.userId,
      redirectUri: config.redirectUri,
      scope: requestedScope,
      clientSecret: config.clientSecret,
    });

    const authorizationUrl = buildZohoAuthorizationUrl({
      config,
      state: oauthState.state,
      codeChallenge: oauthState.codeChallenge,
      scope: requestedScope,
      redirectUri: config.redirectUri,
    });

    const response = NextResponse.json({
      ok: true,
      authorizationUrl,
      scope: requestedScope,
      scopeMode: body.scopeMode === "invoice_sync" ? "invoice_sync" : "read_only",
      redirectUri: config.redirectUri,
    });
    response.headers.append(
      "Set-Cookie",
      buildOAuthStateCookieHeader(oauthState.cookieValue, reqUrl.protocol === "https:"),
    );
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (err) {
    if (err instanceof ZohoOAuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    return NextResponse.json({ error: "Could not start Zoho OAuth authorization." }, { status: 500 });
  }
}

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  getZohoConfig,
  sanitizeZohoError,
  toSafeZohoConfigSummary,
  ZOHO_READ_ONLY_SCOPE,
} from "../lib/zoho-config.ts";
import {
  buildOAuthStateCookieHeader,
  buildZohoAuthorizationUrl,
  clearZohoOAuthRuntimeStateForTests,
  createZohoOAuthState,
  exchangeZohoAuthorizationCode,
  extractCookieFromHeader,
  getZohoAccessToken,
  persistLocalZohoRefreshToken,
  verifyAndConsumeZohoOAuthState,
  ZOHO_OAUTH_STATE_COOKIE,
  ZohoOAuthError,
} from "../lib/zoho-oauth.ts";
import { verifyZohoOrganizationConnection } from "../lib/zoho-books-client.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const BASE_ENV = {
  ZOHO_CLIENT_ID: "1000.TESTCLIENTID",
  ZOHO_CLIENT_SECRET: "super-secret-zoho-client-secret",
  ZOHO_ORGANIZATION_ID: "60012345678",
  ZOHO_REFRESH_TOKEN: "1000.test-refresh-token-value",
  ZOHO_REDIRECT_URI: "http://localhost:5173/api/zoho/callback",
  ZOHO_ACCOUNTS_URL: "https://accounts.zoho.in",
  ZOHO_API_BASE_URL: "https://www.zohoapis.in/books/v3",
  ZOHO_SYNC_ENABLED: "false",
};

test.beforeEach(() => {
  clearZohoOAuthRuntimeStateForTests();
});

test("config reports missing credentials safely and disables sync by default", () => {
  const empty = getZohoConfig({ env: {} });
  assert.equal(empty.configured, false);
  assert.equal(empty.hasClientCredentials, false);
  assert.equal(empty.hasOrganizationId, false);
  assert.equal(empty.hasRefreshToken, false);
  assert.equal(empty.syncEnabled, false);
  assert.deepEqual(empty.missingFields, ["ZOHO_CLIENT_ID", "ZOHO_CLIENT_SECRET", "ZOHO_ORGANIZATION_ID"]);

  const full = getZohoConfig({ env: BASE_ENV });
  const safe = toSafeZohoConfigSummary(full);
  const serialized = JSON.stringify(safe);
  assert.equal(safe.configured, true);
  assert.equal(safe.syncEnabled, false);
  assert.equal(safe.readOnlyScope, "ZohoBooks.settings.READ");
  assert.equal(serialized.includes(BASE_ENV.ZOHO_CLIENT_SECRET), false);
  assert.equal(serialized.includes(BASE_ENV.ZOHO_REFRESH_TOKEN), false);
});

test("authorization URL includes offline access, consent prompt, read-only scope, and S256 PKCE", () => {
  const config = getZohoConfig({ env: BASE_ENV });
  const session = createZohoOAuthState({
    userId: "admin-user-1",
    redirectUri: config.redirectUri,
    scope: ZOHO_READ_ONLY_SCOPE,
    clientSecret: config.clientSecret,
    nowMs: 1_700_000_000_000,
  });

  const authUrl = new URL(
    buildZohoAuthorizationUrl({
      config,
      state: session.state,
      codeChallenge: session.codeChallenge,
      scope: ZOHO_READ_ONLY_SCOPE,
    }),
  );

  assert.equal(authUrl.origin, "https://accounts.zoho.in");
  assert.equal(authUrl.pathname, "/oauth/v2/auth");
  assert.equal(authUrl.searchParams.get("scope"), "ZohoBooks.settings.READ");
  assert.equal(authUrl.searchParams.get("access_type"), "offline");
  assert.equal(authUrl.searchParams.get("prompt"), "consent");
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "http://localhost:5173/api/zoho/callback");
  assert.equal(authUrl.searchParams.get("state"), session.state);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

  const expectedChallenge = crypto
    .createHash("sha256")
    .update(session.payload.codeVerifier)
    .digest("base64url");
  assert.equal(authUrl.searchParams.get("code_challenge"), expectedChallenge);
});

test("OAuth state validates single-use, rejects tampering, expiry, and replay", () => {
  const nowMs = 1_700_000_000_000;
  const session = createZohoOAuthState({
    userId: "admin-1",
    redirectUri: BASE_ENV.ZOHO_REDIRECT_URI,
    clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
    nowMs,
    ttlMs: 600_000,
  });

  const cookieHeader = buildOAuthStateCookieHeader(session.cookieValue, false);
  const extracted = extractCookieFromHeader(cookieHeader.split(";")[0], ZOHO_OAUTH_STATE_COOKIE);
  assert.equal(extracted, session.cookieValue);

  // Tampered state mismatch
  assert.throws(
    () =>
      verifyAndConsumeZohoOAuthState({
        cookieValue: session.cookieValue,
        callbackState: "wrong-state",
        clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
        nowMs: nowMs + 1000,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "INVALID_STATE",
  );

  // Tampered signature
  assert.throws(
    () =>
      verifyAndConsumeZohoOAuthState({
        cookieValue: `${session.cookieValue}tampered`,
        callbackState: session.state,
        clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
        nowMs: nowMs + 1000,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "INVALID_STATE",
  );

  // Expired state
  assert.throws(
    () =>
      verifyAndConsumeZohoOAuthState({
        cookieValue: session.cookieValue,
        callbackState: session.state,
        clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
        nowMs: nowMs + 700_000,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "EXPIRED_STATE",
  );

  // Valid single-use consumption succeeds once...
  const verified = verifyAndConsumeZohoOAuthState({
    cookieValue: session.cookieValue,
    callbackState: session.state,
    clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
    nowMs: nowMs + 5000,
  });
  assert.equal(verified.userId, "admin-1");

  // ...and replay is rejected
  assert.throws(
    () =>
      verifyAndConsumeZohoOAuthState({
        cookieValue: session.cookieValue,
        callbackState: session.state,
        clientSecret: BASE_ENV.ZOHO_CLIENT_SECRET,
        nowMs: nowMs + 6000,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "STATE_REPLAY",
  );
});

test("authorization code exchange sends PKCE verifier and handles Zoho errors cleanly", async () => {
  const config = getZohoConfig({ env: BASE_ENV });
  let capturedBody = "";
  const okFetch = async (_url, init) => {
    capturedBody = String(init?.body || "");
    return new Response(
      JSON.stringify({
        access_token: "1000.fresh-access-token",
        refresh_token: "1000.fresh-refresh-token",
        expires_in: 3600,
        api_domain: "https://www.zohoapis.in",
        scope: "ZohoBooks.settings.READ",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const exchanged = await exchangeZohoAuthorizationCode({
    code: "auth-code-123",
    codeVerifier: "pkce-verifier-xyz",
    redirectUri: config.redirectUri,
    accountsServer: "https://accounts.zoho.in",
    config,
    fetchImpl: okFetch,
    nowMs: 1_700_000_000_000,
  });

  assert.equal(exchanged.accessToken, "1000.fresh-access-token");
  assert.equal(exchanged.refreshToken, "1000.fresh-refresh-token");
  assert.match(capturedBody, /grant_type=authorization_code/);
  assert.match(capturedBody, /code_verifier=pkce-verifier-xyz/);

  // Accounts server mix-up guard
  await assert.rejects(
    () =>
      exchangeZohoAuthorizationCode({
        code: "auth-code-123",
        codeVerifier: "pkce-verifier-xyz",
        redirectUri: config.redirectUri,
        accountsServer: "https://accounts.zoho.com",
        config,
        fetchImpl: okFetch,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "INVALID_STATE",
  );

  // Invalid code error from Zoho
  await assert.rejects(
    () =>
      exchangeZohoAuthorizationCode({
        code: "expired-code",
        codeVerifier: "pkce-verifier-xyz",
        redirectUri: config.redirectUri,
        config,
        fetchImpl: async () => new Response(JSON.stringify({ error: "invalid_code" }), { status: 400 }),
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "INVALID_CODE",
  );
});

test("access token caching avoids duplicate requests and single-flight deduplicates concurrent refreshes", async () => {
  const config = getZohoConfig({ env: BASE_ENV });
  let refreshCalls = 0;
  let currentTime = 1_700_000_000_000;

  const mockFetch = async () => {
    refreshCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(
      JSON.stringify({
        access_token: `1000.access-${refreshCalls}`,
        expires_in: 3600,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  // 5 concurrent calls should trigger only 1 refresh HTTP call
  const firstBatch = await Promise.all(
    Array.from({ length: 5 }, () =>
      getZohoAccessToken({ config, fetchImpl: mockFetch, nowMs: currentTime }),
    ),
  );
  assert.equal(refreshCalls, 1);
  assert.ok(firstBatch.every((r) => r.accessToken === "1000.access-1"));

  // Subsequent call within TTL uses cache
  const cached = await getZohoAccessToken({
    config,
    fetchImpl: mockFetch,
    nowMs: currentTime + 1_000_000,
  });
  assert.equal(cached.fromCache, true);
  assert.equal(refreshCalls, 1);

  // Near expiry (< 60s left) refreshes automatically once
  currentTime += 3_550_000;
  const refreshed = await getZohoAccessToken({
    config,
    fetchImpl: mockFetch,
    nowMs: currentTime,
  });
  assert.equal(refreshed.fromCache, false);
  assert.equal(refreshed.accessToken, "1000.access-2");
  assert.equal(refreshCalls, 2);

  // Revoked token triggers TOKEN_REVOKED
  await assert.rejects(
    () =>
      getZohoAccessToken({
        forceRefresh: true,
        config,
        fetchImpl: async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
        nowMs: currentTime,
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "TOKEN_REVOKED",
  );
});

test("organization validation verifies matching org ID and rejects mismatch or insufficient scope", async () => {
  const config = getZohoConfig({ env: BASE_ENV });

  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/oauth/v2/token")) {
      return new Response(JSON.stringify({ access_token: "1000.org-check-token", expires_in: 3600 }), { status: 200 });
    }
    assert.equal(init?.headers?.Authorization, "Zoho-oauthtoken 1000.org-check-token");
    return new Response(
      JSON.stringify({
        code: 0,
        organizations: [
          {
            organization_id: "60012345678",
            name: "Sheplates Pvt Ltd",
            currency_code: "INR",
            time_zone: "Asia/Kolkata",
            is_default_org: true,
          },
        ],
      }),
      { status: 200 },
    );
  };

  const ok = await verifyZohoOrganizationConnection({ config, fetchImpl: mockFetch });
  assert.equal(ok.connected, true);
  assert.equal(ok.organization.organizationId, "60012345678");
  assert.equal(ok.organization.name, "Sheplates Pvt Ltd");

  // Mismatched organization ID
  const wrongOrgConfig = getZohoConfig({ env: { ...BASE_ENV, ZOHO_ORGANIZATION_ID: "99999999" } });
  await assert.rejects(
    () => verifyZohoOrganizationConnection({ config: wrongOrgConfig, fetchImpl: mockFetch }),
    (err) => err instanceof ZohoOAuthError && err.code === "ORGANIZATION_MISMATCH",
  );

  // Insufficient OAuth scope (Zoho code 57 / 403)
  await assert.rejects(
    () =>
      verifyZohoOrganizationConnection({
        config,
        fetchImpl: async (url) => {
          if (String(url).includes("/oauth/v2/token")) {
            return new Response(JSON.stringify({ access_token: "1000.scoped-token", expires_in: 3600 }), { status: 200 });
          }
          return new Response(JSON.stringify({ code: 57, message: "You are not authorized to perform this operation." }), { status: 403 });
        },
      }),
    (err) => err instanceof ZohoOAuthError && err.code === "INSUFFICIENT_SCOPE",
  );
});

test("developer-only local refresh token persistence preserves .env.local and blocks production/remote hosts", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sheplates-zoho-"));
  const targetEnv = path.join(tmpDir, ".env.local");
  await fs.writeFile(targetEnv, "NEXT_PUBLIC_APP_URL=http://localhost:5173\nZOHO_CLIENT_ID=abc\n", "utf8");

  const saved = await persistLocalZohoRefreshToken({
    refreshToken: "1000.local-refresh-abc",
    requestHostname: "localhost",
    env: { NODE_ENV: "development" },
    targetFilePath: targetEnv,
  });
  assert.equal(saved.savedInRuntime, true);
  assert.equal(saved.savedToEnvLocal, true);

  const after = await fs.readFile(targetEnv, "utf8");
  assert.match(after, /^NEXT_PUBLIC_APP_URL=http:\/\/localhost:5173$/m);
  assert.match(after, /^ZOHO_CLIENT_ID=abc$/m);
  assert.match(after, /^ZOHO_REFRESH_TOKEN=1000\.local-refresh-abc$/m);

  // Overwriting existing ZOHO_REFRESH_TOKEN preserves all other lines cleanly
  await persistLocalZohoRefreshToken({
    refreshToken: "1000.local-refresh-updated",
    requestHostname: "127.0.0.1",
    env: { NODE_ENV: "development" },
    targetFilePath: targetEnv,
  });
  const afterUpdate = await fs.readFile(targetEnv, "utf8");
  assert.match(afterUpdate, /^NEXT_PUBLIC_APP_URL=http:\/\/localhost:5173$/m);
  assert.match(afterUpdate, /^ZOHO_REFRESH_TOKEN=1000\.local-refresh-updated$/m);
  assert.doesNotMatch(afterUpdate, /1000\.local-refresh-abc/);

  // Blocked on remote host or production
  const remoteBlocked = await persistLocalZohoRefreshToken({
    refreshToken: "1000.should-not-save",
    requestHostname: "staging.sheplates.com",
    env: { NODE_ENV: "development" },
    targetFilePath: targetEnv,
  });
  assert.equal(remoteBlocked.savedInRuntime, false);
  assert.equal(remoteBlocked.savedToEnvLocal, false);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("sanitizeZohoError strips secrets and repository keeps secrets out of env example and client code", async () => {
  const sanitized = sanitizeZohoError(
    `OAuth failed with client_secret=${BASE_ENV.ZOHO_CLIENT_SECRET} refresh_token=${BASE_ENV.ZOHO_REFRESH_TOKEN}`,
    [BASE_ENV.ZOHO_CLIENT_SECRET, BASE_ENV.ZOHO_REFRESH_TOKEN],
  );
  assert.equal(sanitized.includes(BASE_ENV.ZOHO_CLIENT_SECRET), false);
  assert.equal(sanitized.includes(BASE_ENV.ZOHO_REFRESH_TOKEN), false);
  assert.match(sanitized, /\[REDACTED\]/);

  const [envExample, authorizeRoute, callbackRoute, statusRoute, refreshRoute] = await Promise.all([
    fs.readFile(path.join(root, ".env.example"), "utf8"),
    fs.readFile(path.join(root, "app/api/zoho/authorize/route.ts"), "utf8"),
    fs.readFile(path.join(root, "app/api/zoho/callback/route.ts"), "utf8"),
    fs.readFile(path.join(root, "app/api/zoho/status/route.ts"), "utf8"),
    fs.readFile(path.join(root, "app/api/zoho/refresh/route.ts"), "utf8"),
  ]);

  assert.match(envExample, /^ZOHO_CLIENT_ID=$/m);
  assert.match(envExample, /^ZOHO_CLIENT_SECRET=$/m);
  assert.match(envExample, /^ZOHO_REFRESH_TOKEN=$/m);
  assert.match(envExample, /^ZOHO_SYNC_ENABLED=false$/m);
  assert.doesNotMatch(envExample, /NEXT_PUBLIC_ZOHO_/);

  for (const routeSrc of [authorizeRoute, statusRoute, refreshRoute]) {
    assert.match(routeSrc, /requireSuperAdmin\(request\)/);
  }
  assert.match(callbackRoute, /verifyAndConsumeZohoOAuthState/);
  for (const routeSrc of [callbackRoute, statusRoute, refreshRoute]) {
    const jsonBlocks = [...routeSrc.matchAll(/NextResponse\.json\(([\s\S]*?)\)/g)].map((m) => m[1]).join("\n");
    assert.doesNotMatch(jsonBlocks, /\b(accessToken|refreshToken|clientSecret)\s*:/);
  }
});

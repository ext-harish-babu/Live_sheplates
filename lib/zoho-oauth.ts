/**
 * Server-side Zoho Books OAuth 2.0 flow:
 * - Authorization URL generation with access_type=offline, prompt=consent, PKCE (S256), and single-use expiring state
 * - Callback validation & authorization code exchange
 * - Access token caching by expiry & single-flight concurrent refresh deduplication
 * - Developer-only localhost refresh token persistence without browser/log/Git leakage
 */

import crypto from "node:crypto";
import {
  getZohoConfig,
  isLocalhostHostname,
  sanitizeZohoError,
  ZOHO_READ_ONLY_SCOPE,
  type ZohoConfig,
  type ZohoEnvMap,
} from "./zoho-config.ts";

export const ZOHO_OAUTH_STATE_COOKIE = "sp_zoho_oauth_state";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_SAFETY_BUFFER_MS = 60 * 1000;

export type ZohoErrorCode =
  | "MISSING_CREDENTIALS"
  | "INVALID_CREDENTIALS"
  | "INVALID_STATE"
  | "EXPIRED_STATE"
  | "STATE_REPLAY"
  | "ACCESS_DENIED"
  | "INVALID_CODE"
  | "TOKEN_REVOKED"
  | "INSUFFICIENT_SCOPE"
  | "ORGANIZATION_MISMATCH"
  | "RATE_LIMITED"
  | "NETWORK_ERROR"
  | "ZOHO_API_ERROR";

export class ZohoOAuthError extends Error {
  code: ZohoErrorCode;
  status: number;

  constructor(code: ZohoErrorCode, message: string, status = 400) {
    super(message);
    this.name = "ZohoOAuthError";
    this.code = code;
    this.status = status;
  }
}

export type ZohoOAuthStatePayload = {
  v: 1;
  nonce: string;
  state: string;
  codeVerifier: string;
  redirectUri: string;
  scope: string;
  userId: string;
  issuedAt: number;
  expiresAt: number;
};

type CachedAccessToken = {
  accessToken: string;
  expiresAtMs: number;
  scope: string;
  apiDomain: string;
  obtainedAtIso: string;
};

const tokenCache = new Map<string, CachedAccessToken>();
const inFlightRefresh = new Map<string, Promise<CachedAccessToken>>();
const consumedStateNonces = new Map<string, number>();

let runtimeRefreshTokenValue = "";
let fallbackEphemeralSigningKey = "";

export function setRuntimeZohoRefreshToken(token: string) {
  runtimeRefreshTokenValue = token.trim();
}

export function getRuntimeZohoRefreshToken(): string {
  return runtimeRefreshTokenValue;
}

export function clearZohoOAuthRuntimeStateForTests() {
  tokenCache.clear();
  inFlightRefresh.clear();
  consumedStateNonces.clear();
  runtimeRefreshTokenValue = "";
}

function getSigningSecret(config: Pick<ZohoConfig, "clientSecret">, env: ZohoEnvMap = process.env): string {
  const candidates = [
    config.clientSecret,
    env.ORDER_VERIFICATION_SECRET,
    env.SUPABASE_SERVICE_ROLE_KEY,
    env.CRON_SECRET,
  ];
  for (const candidate of candidates) {
    const clean = (candidate || "").trim();
    if (clean) {
      return crypto.createHash("sha256").update(`sheplates-zoho-oauth:${clean}`).digest("hex");
    }
  }
  if (!fallbackEphemeralSigningKey) {
    fallbackEphemeralSigningKey = crypto.randomBytes(32).toString("hex");
  }
  return fallbackEphemeralSigningKey;
}

function signStatePayload(encodedPayload: string, signingKey: string): string {
  return crypto.createHmac("sha256", signingKey).update(encodedPayload).digest("base64url");
}

function pruneConsumedNonces(nowMs: number) {
  for (const [nonce, expiresAt] of consumedStateNonces.entries()) {
    if (expiresAt <= nowMs) {
      consumedStateNonces.delete(nonce);
    }
  }
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string; method: "S256" } {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge, method: "S256" };
}

export function createZohoOAuthState(input: {
  userId: string;
  redirectUri: string;
  scope?: string;
  clientSecret: string;
  env?: ZohoEnvMap;
  nowMs?: number;
  ttlMs?: number;
}): {
  state: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  cookieValue: string;
  payload: ZohoOAuthStatePayload;
} {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? OAUTH_STATE_TTL_MS;
  const state = crypto.randomBytes(24).toString("base64url");
  const nonce = crypto.randomBytes(16).toString("base64url");
  const { codeVerifier, codeChallenge, method } = generatePkcePair();

  const payload: ZohoOAuthStatePayload = {
    v: 1,
    nonce,
    state,
    codeVerifier,
    redirectUri: input.redirectUri,
    scope: input.scope || ZOHO_READ_ONLY_SCOPE,
    userId: input.userId,
    issuedAt: nowMs,
    expiresAt: nowMs + ttlMs,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signStatePayload(encoded, getSigningSecret({ clientSecret: input.clientSecret }, input.env));
  return {
    state,
    codeChallenge,
    codeChallengeMethod: method,
    cookieValue: `${encoded}.${sig}`,
    payload,
  };
}

export function verifyAndConsumeZohoOAuthState(input: {
  cookieValue: string | null | undefined;
  callbackState: string | null | undefined;
  clientSecret: string;
  env?: ZohoEnvMap;
  nowMs?: number;
}): ZohoOAuthStatePayload {
  const nowMs = input.nowMs ?? Date.now();
  pruneConsumedNonces(nowMs);

  const rawCookie = (input.cookieValue || "").trim();
  const callbackState = (input.callbackState || "").trim();
  if (!rawCookie || !callbackState) {
    throw new ZohoOAuthError("INVALID_STATE", "Missing OAuth state verification data. Please restart Zoho authorization.", 400);
  }

  const dotIdx = rawCookie.lastIndexOf(".");
  if (dotIdx <= 0) {
    throw new ZohoOAuthError("INVALID_STATE", "Malformed OAuth state cookie.", 400);
  }
  const encoded = rawCookie.slice(0, dotIdx);
  const sig = rawCookie.slice(dotIdx + 1);
  const expectedSig = signStatePayload(encoded, getSigningSecret({ clientSecret: input.clientSecret }, input.env));
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ZohoOAuthError("INVALID_STATE", "Invalid OAuth state signature.", 400);
  }

  let payload: ZohoOAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ZohoOAuthStatePayload;
  } catch {
    throw new ZohoOAuthError("INVALID_STATE", "Corrupted OAuth state payload.", 400);
  }

  if (payload?.v !== 1 || !payload.state || !payload.nonce || !payload.codeVerifier) {
    throw new ZohoOAuthError("INVALID_STATE", "Incomplete OAuth state payload.", 400);
  }

  if (payload.expiresAt <= nowMs) {
    throw new ZohoOAuthError("EXPIRED_STATE", "OAuth authorization session expired. Please start again.", 400);
  }

  const s1 = Buffer.from(payload.state, "utf8");
  const s2 = Buffer.from(callbackState, "utf8");
  if (s1.length !== s2.length || !crypto.timingSafeEqual(s1, s2)) {
    throw new ZohoOAuthError("INVALID_STATE", "OAuth state mismatch.", 400);
  }

  if (consumedStateNonces.has(payload.nonce)) {
    throw new ZohoOAuthError("STATE_REPLAY", "This OAuth callback state has already been used.", 400);
  }
  consumedStateNonces.set(payload.nonce, payload.expiresAt);
  return payload;
}

export function extractCookieFromHeader(cookieHeader: string | null | undefined, cookieName: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === cookieName) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

export function buildOAuthStateCookieHeader(cookieValue: string, isSecure: boolean): string {
  const parts = [
    `${ZOHO_OAUTH_STATE_COOKIE}=${encodeURIComponent(cookieValue)}`,
    "Path=/api/zoho",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(OAUTH_STATE_TTL_MS / 1000)}`,
  ];
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearOAuthStateCookieHeader(isSecure: boolean): string {
  const parts = [
    `${ZOHO_OAUTH_STATE_COOKIE}=`,
    "Path=/api/zoho",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

export function buildZohoAuthorizationUrl(input: {
  config: ZohoConfig;
  state: string;
  codeChallenge: string;
  scope?: string;
  redirectUri?: string;
}): string {
  if (!input.config.clientId) {
    throw new ZohoOAuthError("MISSING_CREDENTIALS", "ZOHO_CLIENT_ID is not configured.", 503);
  }
  const url = new URL(`${input.config.accountsUrl}/oauth/v2/auth`);
  url.searchParams.set("scope", input.scope || ZOHO_READ_ONLY_SCOPE);
  url.searchParams.set("client_id", input.config.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", input.redirectUri || input.config.redirectUri);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

function mapZohoTokenError(
  zohoError: string | undefined,
  status: number,
  config: Pick<ZohoConfig, "clientSecret" | "refreshToken">,
  isRefresh = false,
): ZohoOAuthError {
  const code = String(zohoError || "").toLowerCase();
  if (code === "invalid_client" || code === "invalid_client_secret") {
    return new ZohoOAuthError("INVALID_CREDENTIALS", "Invalid Zoho client credentials. Check ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET.", 401);
  }
  if (code === "invalid_code") {
    return new ZohoOAuthError("INVALID_CODE", "Zoho authorization code is invalid or expired. Please restart authorization.", 400);
  }
  if (code === "invalid_redirect_uri") {
    return new ZohoOAuthError("INVALID_CREDENTIALS", "ZOHO_REDIRECT_URI does not match the Zoho API Console redirect URI.", 400);
  }
  if (code === "access_denied") {
    return new ZohoOAuthError("ACCESS_DENIED", "Zoho authorization was cancelled or denied.", 400);
  }
  if (code === "invalid_grant" || (isRefresh && (code === "invalid_token" || code.includes("revoked")))) {
    return new ZohoOAuthError("TOKEN_REVOKED", "Zoho refresh token is invalid or revoked. Reauthorization is required.", 401);
  }
  if (status === 429 || code.includes("rate")) {
    return new ZohoOAuthError("RATE_LIMITED", "Zoho OAuth rate limit reached. Please try again shortly.", 429);
  }
  const safeDetail = sanitizeZohoError(zohoError || `HTTP ${status}`, [config.clientSecret, config.refreshToken]);
  return new ZohoOAuthError("ZOHO_API_ERROR", `Zoho OAuth token error: ${safeDetail}`, status >= 400 ? status : 502);
}

function cacheKeyFor(config: Pick<ZohoConfig, "accountsUrl" | "clientId" | "organizationId">): string {
  return `${config.accountsUrl}|${config.clientId}|${config.organizationId}`;
}

export async function exchangeZohoAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  accountsServer?: string | null;
  env?: ZohoEnvMap;
  config?: ZohoConfig;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<{
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string;
  apiDomain: string;
}> {
  const config = input.config ?? getZohoConfig({ env: input.env, runtimeRefreshToken: runtimeRefreshTokenValue });
  if (!config.hasClientCredentials) {
    throw new ZohoOAuthError("MISSING_CREDENTIALS", "Zoho client credentials are not configured.", 503);
  }

  // Mix-up guard: if Zoho callback provides accounts-server, ensure it matches configured region/origin
  if (input.accountsServer) {
    try {
      const cbOrigin = new URL(input.accountsServer).origin;
      const expectedOrigin = new URL(config.accountsUrl).origin;
      if (cbOrigin !== expectedOrigin) {
        throw new ZohoOAuthError(
          "INVALID_STATE",
          `Zoho accounts server mismatch (${cbOrigin}). Expected ${expectedOrigin}.`,
          400,
        );
      }
    } catch (err) {
      if (err instanceof ZohoOAuthError) throw err;
    }
  }

  const fetchFn = input.fetchImpl ?? fetch;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.codeVerifier,
  });

  let resp: Response;
  try {
    resp = await fetchFn(`${config.accountsUrl}/oauth/v2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new ZohoOAuthError(
      "NETWORK_ERROR",
      sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
      502,
    );
  }

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    api_domain?: string;
    scope?: string;
    error?: string;
  };

  if (!resp.ok || data.error || !data.access_token) {
    throw mapZohoTokenError(data.error, resp.status, config, false);
  }

  const nowMs = input.nowMs ?? Date.now();
  const expiresIn = Math.max(60, Number(data.expires_in || 3600));
  const entry: CachedAccessToken = {
    accessToken: data.access_token,
    expiresAtMs: nowMs + expiresIn * 1000,
    scope: data.scope || ZOHO_READ_ONLY_SCOPE,
    apiDomain: data.api_domain || config.apiBaseUrl,
    obtainedAtIso: new Date(nowMs).toISOString(),
  };
  tokenCache.set(cacheKeyFor(config), entry);

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn,
    scope: entry.scope,
    apiDomain: entry.apiDomain,
  };
}

export async function getZohoAccessToken(options?: {
  forceRefresh?: boolean;
  env?: ZohoEnvMap;
  config?: ZohoConfig;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<{
  accessToken: string;
  expiresAtMs: number;
  fromCache: boolean;
  scope: string;
}> {
  const config =
    options?.config ??
    getZohoConfig({
      env: options?.env,
      runtimeRefreshToken: runtimeRefreshTokenValue,
    });
  const nowMs = options?.nowMs ?? Date.now();

  if (!config.hasClientCredentials) {
    throw new ZohoOAuthError(
      "MISSING_CREDENTIALS",
      "Zoho Books credentials (ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET) are missing.",
      503,
    );
  }
  if (!config.hasRefreshToken) {
    throw new ZohoOAuthError(
      "MISSING_CREDENTIALS",
      "ZOHO_REFRESH_TOKEN is not set. Complete localhost OAuth authorization first.",
      401,
    );
  }

  const key = cacheKeyFor(config);
  const cached = tokenCache.get(key);
  if (!options?.forceRefresh && cached && cached.expiresAtMs - nowMs > ACCESS_TOKEN_SAFETY_BUFFER_MS) {
    return {
      accessToken: cached.accessToken,
      expiresAtMs: cached.expiresAtMs,
      fromCache: true,
      scope: cached.scope,
    };
  }

  const existingRefresh = inFlightRefresh.get(key);
  if (existingRefresh) {
    const refreshed = await existingRefresh;
    return {
      accessToken: refreshed.accessToken,
      expiresAtMs: refreshed.expiresAtMs,
      fromCache: false,
      scope: refreshed.scope,
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const promise = (async (): Promise<CachedAccessToken> => {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
    });

    let resp: Response;
    try {
      resp = await fetchFn(`${config.accountsUrl}/oauth/v2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new ZohoOAuthError(
        "NETWORK_ERROR",
        sanitizeZohoError(err, [config.clientSecret, config.refreshToken]),
        502,
      );
    }

    const data = (await resp.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      api_domain?: string;
      scope?: string;
      error?: string;
    };

    if (!resp.ok || data.error || !data.access_token) {
      tokenCache.delete(key);
      throw mapZohoTokenError(data.error, resp.status, config, true);
    }

    const refreshedAtMs = options?.nowMs ?? Date.now();
    const expiresIn = Math.max(60, Number(data.expires_in || 3600));
    const entry: CachedAccessToken = {
      accessToken: data.access_token,
      expiresAtMs: refreshedAtMs + expiresIn * 1000,
      scope: data.scope || cached?.scope || ZOHO_READ_ONLY_SCOPE,
      apiDomain: data.api_domain || config.apiBaseUrl,
      obtainedAtIso: new Date(refreshedAtMs).toISOString(),
    };
    tokenCache.set(key, entry);
    return entry;
  })();

  inFlightRefresh.set(key, promise);
  try {
    const refreshed = await promise;
    return {
      accessToken: refreshed.accessToken,
      expiresAtMs: refreshed.expiresAtMs,
      fromCache: false,
      scope: refreshed.scope,
    };
  } finally {
    inFlightRefresh.delete(key);
  }
}

export function getZohoTokenCacheSummary(config: Pick<ZohoConfig, "accountsUrl" | "clientId" | "organizationId">): {
  hasCachedAccessToken: boolean;
  expiresAt: string | null;
  obtainedAt: string | null;
  grantedScope: string | null;
} {
  const cached = tokenCache.get(cacheKeyFor(config));
  if (!cached) {
    return { hasCachedAccessToken: false, expiresAt: null, obtainedAt: null, grantedScope: null };
  }
  return {
    hasCachedAccessToken: cached.expiresAtMs > Date.now(),
    expiresAt: new Date(cached.expiresAtMs).toISOString(),
    obtainedAt: cached.obtainedAtIso,
    grantedScope: cached.scope || null,
  };
}

/**
 * Developer-only local persistence: stores the refresh token in runtime memory and
 * upserts ONLY the ZOHO_REFRESH_TOKEN line in `.env.local` (never touching `.env.local`
 * other lines or `.env.example`, and strictly disabled outside localhost dev).
 */
export async function persistLocalZohoRefreshToken(input: {
  refreshToken: string;
  requestHostname: string;
  env?: ZohoEnvMap;
  targetFilePath?: string;
}): Promise<{ savedInRuntime: boolean; savedToEnvLocal: boolean; reason?: string }> {
  const env = input.env ?? process.env;
  if (!isLocalhostHostname(input.requestHostname) || env.NODE_ENV === "production") {
    return {
      savedInRuntime: false,
      savedToEnvLocal: false,
      reason: "Automatic local refresh token saving is restricted to localhost development.",
    };
  }

  const token = input.refreshToken.trim();
  if (!token) {
    return { savedInRuntime: false, savedToEnvLocal: false, reason: "No refresh token returned." };
  }

  setRuntimeZohoRefreshToken(token);

  try {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const filePath = input.targetFilePath || path.join(process.cwd(), ".env.local");

    let existing = "";
    try {
      existing = await fs.readFile(filePath, "utf8");
    } catch {
      existing = "";
    }

    const line = `ZOHO_REFRESH_TOKEN=${token}`;
    let updated: string;
    if (!existing) {
      updated = `# Local developer Zoho OAuth refresh token (gitignored; never commit)\n${line}\n`;
    } else if (/^ZOHO_REFRESH_TOKEN=.*$/m.test(existing)) {
      updated = existing.replace(/^ZOHO_REFRESH_TOKEN=.*$/m, line);
    } else {
      const separator = existing.endsWith("\n") ? "" : "\n";
      updated = `${existing}${separator}${line}\n`;
    }

    await fs.writeFile(filePath, updated, { encoding: "utf8", mode: 0o600 });
    return { savedInRuntime: true, savedToEnvLocal: true };
  } catch {
    return {
      savedInRuntime: true,
      savedToEnvLocal: false,
      reason: "Saved in local server runtime memory; file write unavailable in this worker runtime.",
    };
  }
}

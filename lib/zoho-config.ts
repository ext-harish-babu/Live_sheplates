/**
 * Server-side Zoho Books configuration and secret redaction helpers.
 * Never import this file into client components or expose secrets via NEXT_PUBLIC_*.
 */

export const ZOHO_READ_ONLY_SCOPE = "ZohoBooks.settings.READ";

export const ZOHO_INVOICE_SYNC_SCOPES = [
  "ZohoBooks.settings.READ",
  "ZohoBooks.contacts.READ",
  "ZohoBooks.contacts.CREATE",
  "ZohoBooks.invoices.READ",
  "ZohoBooks.invoices.CREATE",
] as const;

export const ZOHO_BILLING_SCOPES = [
  "ZohoBooks.settings.READ",
  "ZohoBooks.contacts.READ",
  "ZohoBooks.contacts.CREATE",
  "ZohoBooks.invoices.READ",
  "ZohoBooks.invoices.CREATE",
  "ZohoBooks.customerpayments.READ",
  "ZohoBooks.customerpayments.CREATE",
] as const;

export const DEFAULT_ZOHO_ACCOUNTS_URL = "https://accounts.zoho.in";
export const DEFAULT_ZOHO_API_BASE_URL = "https://www.zohoapis.in/books/v3";
export const DEFAULT_ZOHO_LOCAL_REDIRECT_URI = "http://localhost:5173/api/zoho/callback";

export type ZohoEnvMap = Record<string, string | undefined>;

export type ZohoConfig = {
  clientId: string;
  clientSecret: string;
  organizationId: string;
  refreshToken: string;
  refreshTokenSource: "env" | "local_runtime" | "none";
  redirectUri: string;
  accountsUrl: string;
  apiBaseUrl: string;
  syncEnabled: boolean;
  syncMode: "mock" | "live";
  syncVendorSubscriptions: boolean;
  syncP0Activation: boolean;
  syncCustomerOrders: boolean;
  syncRefundsAndPayouts: boolean;
  sendEmailInvoices: boolean;
  autoLiveBatchEnabled: boolean;
  hasClientCredentials: boolean;
  hasOrganizationId: boolean;
  hasRefreshToken: boolean;
  configured: boolean;
  missingFields: string[];
};

export type SafeZohoConfigSummary = {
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
  syncMode: "mock" | "live";
  syncVendorSubscriptions: boolean;
  syncP0Activation: boolean;
  syncCustomerOrders: boolean;
  syncRefundsAndPayouts: boolean;
  sendEmailInvoices: boolean;
  autoLiveBatchEnabled: boolean;
  readOnlyScope: string;
  invoiceSyncScopes: readonly string[];
  futureBillingScopes: readonly string[];
  missingFields: string[];
};

export function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  const candidate = (raw || "").trim() || fallback;
  const cleaned = candidate.replace(/\/+$/, "");
  try {
    const parsed = new URL(cleaned);
    const isLocal = isLocalhostHostname(parsed.hostname);
    if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
      return fallback;
    }
    return cleaned;
  } catch {
    return fallback;
  }
}

export function isLocalhostHostname(hostname: string | undefined | null): boolean {
  const host = String(hostname || "").trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function isLocalhostRequestUrl(requestUrl: string | URL): boolean {
  try {
    const parsed = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
    return isLocalhostHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function resolveZohoRedirectUri(env: ZohoEnvMap = process.env, requestOrigin?: string): string {
  const configured = (env.ZOHO_REDIRECT_URI || "").trim();
  if (configured) {
    // Allow matching localhost origin dynamically if user runs Vite on 5173 while .env has 3000 or vice versa only if explicitly equal;
    // otherwise strictly honor configured ZOHO_REDIRECT_URI so it matches Zoho Console exactly.
    return configured;
  }
  if (requestOrigin) {
    try {
      const originUrl = new URL(requestOrigin);
      if (isLocalhostHostname(originUrl.hostname)) {
        return `${originUrl.origin}/api/zoho/callback`;
      }
    } catch {
      // ignore invalid origin
    }
  }
  return DEFAULT_ZOHO_LOCAL_REDIRECT_URI;
}

export function getZohoConfig(options?: {
  env?: ZohoEnvMap;
  runtimeRefreshToken?: string | null;
  requestOrigin?: string;
}): ZohoConfig {
  const env = options?.env ?? process.env;
  const clientId = (env.ZOHO_CLIENT_ID || "").trim();
  const clientSecret = (env.ZOHO_CLIENT_SECRET || "").trim();
  const organizationId = (env.ZOHO_ORGANIZATION_ID || "").trim();
  const envRefreshToken = (env.ZOHO_REFRESH_TOKEN || "").trim();
  const runtimeToken = (options?.runtimeRefreshToken || "").trim();

  const refreshToken = envRefreshToken || runtimeToken;
  const refreshTokenSource: ZohoConfig["refreshTokenSource"] = envRefreshToken
    ? "env"
    : runtimeToken
      ? "local_runtime"
      : "none";

  const redirectUri = resolveZohoRedirectUri(env, options?.requestOrigin);
  const accountsUrl = normalizeBaseUrl(env.ZOHO_ACCOUNTS_URL, DEFAULT_ZOHO_ACCOUNTS_URL);
  const apiBaseUrl = normalizeBaseUrl(env.ZOHO_API_BASE_URL, DEFAULT_ZOHO_API_BASE_URL);
  const syncEnabled = String(env.ZOHO_SYNC_ENABLED || "").trim().toLowerCase() === "true";
  const syncMode: "mock" | "live" = String(env.ZOHO_SYNC_MODE || "").trim().toLowerCase() === "live" ? "live" : "mock";
  const syncVendorSubscriptions = String(env.ZOHO_SYNC_VENDOR_SUBSCRIPTIONS ?? "true").trim().toLowerCase() !== "false";
  const syncP0Activation = String(env.ZOHO_SYNC_P0_ACTIVATION ?? "true").trim().toLowerCase() !== "false";
  const syncCustomerOrders = String(env.ZOHO_SYNC_CUSTOMER_ORDERS || "").trim().toLowerCase() === "true";
  const syncRefundsAndPayouts = String(env.ZOHO_SYNC_REFUNDS_AND_PAYOUTS || "").trim().toLowerCase() === "true";
  const sendEmailInvoices = String(env.ZOHO_SEND_EMAIL_INVOICES || "").trim().toLowerCase() === "true";
  // Phase 3 guardrail: automatic batch live sync stays explicitly disabled by default
  const autoLiveBatchEnabled = String(env.ZOHO_AUTO_LIVE_BATCH_SYNC || "").trim().toLowerCase() === "true";

  const missingFields: string[] = [];
  if (!clientId) missingFields.push("ZOHO_CLIENT_ID");
  if (!clientSecret) missingFields.push("ZOHO_CLIENT_SECRET");
  if (!organizationId) missingFields.push("ZOHO_ORGANIZATION_ID");

  const hasClientCredentials = Boolean(clientId && clientSecret);
  const hasOrganizationId = Boolean(organizationId);
  const hasRefreshToken = Boolean(refreshToken);

  return {
    clientId,
    clientSecret,
    organizationId,
    refreshToken,
    refreshTokenSource,
    redirectUri,
    accountsUrl,
    apiBaseUrl,
    syncEnabled,
    syncMode,
    syncVendorSubscriptions,
    syncP0Activation,
    syncCustomerOrders,
    syncRefundsAndPayouts,
    sendEmailInvoices,
    autoLiveBatchEnabled,
    hasClientCredentials,
    hasOrganizationId,
    hasRefreshToken,
    configured: hasClientCredentials && hasOrganizationId,
    missingFields,
  };
}

export function toSafeZohoConfigSummary(config: ZohoConfig): SafeZohoConfigSummary {
  return {
    configured: config.configured,
    hasClientCredentials: config.hasClientCredentials,
    hasOrganizationId: config.hasOrganizationId,
    hasRefreshToken: config.hasRefreshToken,
    refreshTokenSource: config.refreshTokenSource,
    organizationId: config.organizationId,
    redirectUri: config.redirectUri,
    accountsUrl: config.accountsUrl,
    apiBaseUrl: config.apiBaseUrl,
    syncEnabled: config.syncEnabled,
    syncMode: config.syncMode,
    syncVendorSubscriptions: config.syncVendorSubscriptions,
    syncP0Activation: config.syncP0Activation,
    syncCustomerOrders: config.syncCustomerOrders,
    syncRefundsAndPayouts: config.syncRefundsAndPayouts,
    sendEmailInvoices: config.sendEmailInvoices,
    autoLiveBatchEnabled: config.autoLiveBatchEnabled,
    readOnlyScope: ZOHO_READ_ONLY_SCOPE,
    invoiceSyncScopes: ZOHO_INVOICE_SYNC_SCOPES,
    futureBillingScopes: ZOHO_BILLING_SCOPES,
    missingFields: config.missingFields,
  };
}

export function sanitizeZohoError(
  rawMessage: unknown,
  secrets: Array<string | undefined | null> = [],
): string {
  let msg = rawMessage instanceof Error ? rawMessage.message : String(rawMessage || "Zoho Books request failed.");
  for (const secret of secrets) {
    const val = (secret || "").trim();
    if (val.length >= 4) {
      msg = msg.split(val).join("[REDACTED]");
    }
  }
  msg = msg.replace(
    /(client_secret|refresh_token|access_token|Zoho-oauthtoken)\s*[:=]\s*[^\s&"',;]+/gi,
    "$1=[REDACTED]",
  );
  return msg.slice(0, 400);
}

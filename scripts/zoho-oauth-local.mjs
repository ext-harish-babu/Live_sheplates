#!/usr/bin/env node
/**
 * Developer-only localhost setup script for Zoho Books OAuth 2.0.
 * Runs in host Node.js (outside Cloudflare's worker sandbox) so ZOHO_REFRESH_TOKEN
 * is written directly to gitignored `.env.local` and persists across server restarts.
 * Never prints client secrets, refresh tokens, or access tokens.
 *
 * Usage:
 *   npm run zoho:oauth-local             # Run one-time localhost OAuth on port 3000 & save ZOHO_REFRESH_TOKEN to .env.local
 *   npm run zoho:oauth-local -- --verify # Verify saved ZOHO_REFRESH_TOKEN + ZOHO_ORGANIZATION_ID
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { getZohoConfig, sanitizeZohoError, ZOHO_INVOICE_SYNC_SCOPES, ZOHO_READ_ONLY_SCOPE } from "../lib/zoho-config.ts";
import {
  buildZohoAuthorizationUrl,
  createZohoOAuthState,
  exchangeZohoAuthorizationCode,
  persistLocalZohoRefreshToken,
  verifyAndConsumeZohoOAuthState,
} from "../lib/zoho-oauth.ts";
import { verifyZohoOrganizationConnection } from "../lib/zoho-books-client.ts";

async function loadLocalEnvFiles() {
  const cwd = process.cwd();
  for (const filename of [".env", ".env.local"]) {
    const filePath = path.join(cwd, filename);
    let raw = "";
    try {
      raw = await fs.readFile(filePath, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key] || filename === ".env.local") {
        if (val !== "") process.env[key] = val;
      }
    }
  }
}

await loadLocalEnvFiles();

const args = new Set(process.argv.slice(2));
const baseConfig = getZohoConfig();

console.log("Zoho Books Localhost Configuration:");
console.log("- Accounts URL :", baseConfig.accountsUrl);
console.log("- API Base URL :", baseConfig.apiBaseUrl);
console.log("- Client ID    :", baseConfig.hasClientCredentials ? "configured" : "MISSING");
console.log("- Client Secret:", baseConfig.clientSecret ? "configured (hidden)" : "MISSING");
console.log("- Org ID       :", baseConfig.organizationId || "MISSING");
console.log("- Refresh Token:", baseConfig.hasRefreshToken ? `configured (${baseConfig.refreshTokenSource}, hidden)` : "MISSING");
console.log("- Sync Enabled :", String(baseConfig.syncEnabled));

if (args.has("--verify")) {
  if (!baseConfig.configured || !baseConfig.hasRefreshToken) {
    console.error("\nCannot verify yet: ZOHO_REFRESH_TOKEN is missing from .env / .env.local.");
    console.error("Run `npm run zoho:oauth-local` first to complete one-time OAuth and save it.");
    process.exit(1);
  }
  try {
    const result = await verifyZohoOrganizationConnection({ config: baseConfig });
    console.log("\nVerified Zoho Books connection successfully:");
    console.log("- Organization ID :", result.organization.organizationId);
    console.log("- Organization    :", result.organization.name);
    console.log("- Currency        :", result.organization.currencyCode);
    console.log("- Time Zone       :", result.organization.timeZone);
    console.log("- Checked At      :", result.checkedAt);
    process.exit(0);
  } catch (err) {
    console.error("\nVerification failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

if (!baseConfig.configured) {
  console.error(`\nMissing required Zoho credentials: ${baseConfig.missingFields.join(", ")}`);
  console.error("Add them to .env or .env.local and run `npm run zoho:oauth-local` again.");
  process.exit(1);
}

// Use port 3000 callback by default so Vite can stay running on port 5173 simultaneously.
const localCallbackPort = Number(process.env.ZOHO_LOCAL_OAUTH_PORT || 3000);
const localRedirectUri = `http://localhost:${localCallbackPort}/api/zoho/callback`;
const oauthConfig = { ...baseConfig, redirectUri: localRedirectUri };
const requestedScope = args.has("--invoice-sync")
  ? ZOHO_INVOICE_SYNC_SCOPES.join(",")
  : ZOHO_READ_ONLY_SCOPE;

const oauthState = createZohoOAuthState({
  userId: "local-developer",
  redirectUri: localRedirectUri,
  scope: requestedScope,
  clientSecret: oauthConfig.clientSecret,
});

const authUrl = buildZohoAuthorizationUrl({
  config: oauthConfig,
  state: oauthState.state,
  codeChallenge: oauthState.codeChallenge,
  scope: requestedScope,
  redirectUri: localRedirectUri,
});

const htmlPage = (title, body, isError = false) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;background:#FAF5EB;color:#202923;padding:40px;"><div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid ${isError ? "#F0C3C9" : "#CDE6D3"};border-radius:18px;padding:28px;"><h1 style="margin:0 0 12px;font-size:20px;color:${isError ? "#B42332" : "#21683B"};">${title}</h1><p style="line-height:1.6;margin:0;">${body}</p></div></body></html>`;

await new Promise((resolve) => {
  let finished = false;
  const finish = (code = 0) => {
    if (finished) return;
    finished = true;
    server.close(() => {
      resolve(null);
      process.exit(code);
    });
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://localhost:${localCallbackPort}`);
    if (reqUrl.pathname !== "/api/zoho/callback") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Waiting for /api/zoho/callback");
      return;
    }

    const zohoErr = reqUrl.searchParams.get("error");
    if (zohoErr) {
      const safeErr = sanitizeZohoError(reqUrl.searchParams.get("error_description") || zohoErr, [oauthConfig.clientSecret]);
      console.error("\nZoho authorization error:", safeErr);
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(htmlPage("Zoho Authorization Cancelled", safeErr, true));
      finish(1);
      return;
    }

    const code = (reqUrl.searchParams.get("code") || "").trim();
    const state = (reqUrl.searchParams.get("state") || "").trim();
    const accountsServer = reqUrl.searchParams.get("accounts-server");

    if (!code || !state) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(htmlPage("Missing Callback Parameters", "Missing authorization code or state.", true));
      finish(1);
      return;
    }

    try {
      const verifiedState = verifyAndConsumeZohoOAuthState({
        cookieValue: oauthState.cookieValue,
        callbackState: state,
        clientSecret: oauthConfig.clientSecret,
      });

      const tokens = await exchangeZohoAuthorizationCode({
        code,
        codeVerifier: verifiedState.codeVerifier,
        redirectUri: verifiedState.redirectUri,
        accountsServer,
        config: oauthConfig,
      });

      if (!tokens.refreshToken) {
        throw new Error(
          "Zoho did not return a refresh_token. Ensure prompt=consent & access_type=offline or revoke prior consent in Zoho Accounts and retry.",
        );
      }

      const persisted = await persistLocalZohoRefreshToken({
        refreshToken: tokens.refreshToken,
        requestHostname: "localhost",
        env: { ...process.env, NODE_ENV: "development" },
      });
      if (!persisted.savedToEnvLocal) {
        throw new Error(persisted.reason || "Could not write ZOHO_REFRESH_TOKEN to .env.local.");
      }

      const verifyResult = await verifyZohoOrganizationConnection({
        config: { ...oauthConfig, refreshToken: tokens.refreshToken, hasRefreshToken: true },
      });

      console.log("\nSUCCESS! ZOHO_REFRESH_TOKEN saved to .env.local (value kept hidden).");
      console.log(`Verified Organization: ${verifyResult.organization.name} (${verifyResult.organization.organizationId})`);
      console.log("Next step: Restart `npm run dev` so the web server loads ZOHO_REFRESH_TOKEN from .env.local.");

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        htmlPage(
          "Zoho Books Connected & Saved Locally",
          `Organization <b>${verifyResult.organization.name}</b> (${verifyResult.organization.organizationId}) verified and <code>ZOHO_REFRESH_TOKEN</code> saved to <code>.env.local</code>.<br><br>You can close this tab, restart <code>npm run dev</code>, and click <b>Verify connection</b> in Super Admin &rarr; Users.`,
        ),
      );
      finish(0);
    } catch (err) {
      const safeErr = sanitizeZohoError(err, [oauthConfig.clientSecret, oauthConfig.refreshToken]);
      console.error("\nCallback failed:", safeErr);
      res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
      res.end(htmlPage("Zoho Connection Failed", safeErr, true));
      finish(1);
    }
  });

  server.on("error", (err) => {
    console.error(`\nCould not bind http://localhost:${localCallbackPort} (${err.message}).`);
    console.error("Make sure nothing else is using port 3000 (or set ZOHO_LOCAL_OAUTH_PORT), then retry.");
    process.exit(1);
  });

  server.listen(localCallbackPort, "127.0.0.1", () => {
    console.log(`\nListening for one-time Zoho OAuth callback on ${localRedirectUri}`);
    console.log("Opening Zoho consent page in your browser (or open this URL manually):\n");
    console.log(authUrl);
    try {
      if (process.platform === "win32") {
        // Use PowerShell Start-Process with single quotes so cmd.exe never splits the URL at '&'
        const psSafeUrl = authUrl.replace(/'/g, "''");
        spawn("powershell", ["-NoProfile", "-Command", `Start-Process '${psSafeUrl}'`], {
          detached: true,
          stdio: "ignore",
        }).unref();
      } else if (process.platform === "darwin") {
        spawn("open", [authUrl], { detached: true, stdio: "ignore" }).unref();
      }
    } catch {
      // User can open the URL manually from the console.
    }
  });
});

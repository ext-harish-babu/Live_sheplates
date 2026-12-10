/**
 * Email transports. Production uses Amazon SES (EMAIL_TRANSPORT=ses) via direct SigV4-signed HTTPS fetch
 * (works identically in Node.js and Cloudflare Workers / Vite dev without dynamic CJS SDK imports);
 * local work uses "console" (prints, sends nothing); "off" drops mail silently.
 */
import crypto from "node:crypto";

export type Attachment = { filename: string; contentType: string; content: Buffer };
export type OutgoingEmail = { to: string; subject: string; html: string; text: string; attachments?: Attachment[]; headers?: Record<string, string> };
export type SendResult = { messageId: string };
export interface EmailTransport { send(message: OutgoingEmail): Promise<SendResult> }

/** A permanent failure (bad address, rejected content): retrying will never help. */
export class PermanentEmailError extends Error {}

export function emailSettings(env: Record<string, string | undefined> = process.env) {
  return {
    transport: (env.EMAIL_TRANSPORT || (env.AWS_ACCESS_KEY_ID || env.AWS_ROLE_ARN ? "ses" : "console")).toLowerCase(),
    region: env.AWS_REGION || env.SES_REGION || "ap-south-1",
    from: env.EMAIL_FROM || "Sheplates <no-reply@sheplates.com>",
    replyTo: env.EMAIL_REPLY_TO || "support@sheplates.com",
    configurationSet: env.SES_CONFIGURATION_SET || "",
    accessKeyId: env.AWS_ACCESS_KEY_ID || "",
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY || "",
    sessionToken: env.AWS_SESSION_TOKEN || "",
  };
}

const encodeWord = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`);
const wrap76 = (b64: string) => b64.replace(/.{76}/g, "$&\r\n");
const cleanHeader = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
const addressOnly = (value: string) => (value.match(/<([^>]+)>/)?.[1] || value).trim();

/** Builds a raw MIME message (needed because SES "simple" mail cannot carry attachments). Header values cannot inject new headers. */
export function buildRawMime(message: OutgoingEmail, from: string, replyTo: string): string {
  const mixed = `=_mixed_${Math.random().toString(36).slice(2)}`;
  const alt = `=_alt_${Math.random().toString(36).slice(2)}`;
  const display = from.match(/^(.*)<[^>]+>$/)?.[1]?.trim().replace(/^"|"$/g, "");
  const head = [
    `From: ${display ? `${encodeWord(cleanHeader(display))} <${addressOnly(from)}>` : addressOnly(from)}`,
    `To: ${cleanHeader(message.to)}`,
    `Reply-To: ${cleanHeader(replyTo)}`,
    `Subject: ${encodeWord(cleanHeader(message.subject))}`,
    "MIME-Version: 1.0",
    ...Object.entries(message.headers || {}).map(([k, v]) => `${cleanHeader(k)}: ${cleanHeader(v)}`),
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
  ];
  const body = [
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(message.text, "utf8").toString("base64")),
    `--${alt}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(message.html, "utf8").toString("base64")),
    `--${alt}--`,
  ];
  for (const file of message.attachments || []) {
    const name = cleanHeader(file.filename).replace(/"/g, "");
    body.push(`--${mixed}`, `Content-Type: ${cleanHeader(file.contentType)}; name="${name}"`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${name}"`, "", wrap76(file.content.toString("base64")));
  }
  body.push(`--${mixed}--`, "");
  return `${head.join("\r\n")}\r\n\r\n${body.join("\r\n")}`;
}

class ConsoleTransport implements EmailTransport {
  async send(message: OutgoingEmail) { console.info(`[email:console] to=${message.to} subject=${message.subject} attachments=${message.attachments?.length || 0}`); return { messageId: `console-${Date.now()}` }; }
}
class OffTransport implements EmailTransport { async send() { return { messageId: "off" }; } }

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return crypto.createHmac("sha256", key).update(value, "utf8").digest();
}

export function signAwsSesRequest(input: {
  method?: string;
  url: string;
  body: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  amzDate?: string;
}): Record<string, string> {
  const method = (input.method || "POST").toUpperCase();
  const parsed = new URL(input.url);
  const nowIso = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const amzDate = input.amzDate || nowIso;
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(input.body);

  const headerPairs: Array<[string, string]> = [
    ["content-type", "application/json"],
    ["host", parsed.host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (input.sessionToken) headerPairs.push(["x-amz-security-token", input.sessionToken]);
  headerPairs.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v.trim()}\n`).join("");
  const signedHeaders = headerPairs.map(([k]) => k).join(";");
  const canonicalRequest = [
    method,
    parsed.pathname || "/",
    parsed.search ? parsed.search.slice(1) : "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.region}/ses/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, "ses");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (input.sessionToken) headers["x-amz-security-token"] = input.sessionToken;
  return headers;
}

const PERMANENT_SES_ERRORS = new Set([
  "MessageRejected",
  "BadRequestException",
  "InvalidParameterValue",
  "AccountSuspendedException",
  "MailFromDomainNotVerifiedException",
  "NotFoundException",
]);

class SesTransport implements EmailTransport {
  private settings = emailSettings();
  async send(message: OutgoingEmail): Promise<SendResult> {
    if (!this.settings.accessKeyId || !this.settings.secretAccessKey) {
      throw new Error("AWS SES credentials (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) are not configured.");
    }
    const region = this.settings.region || "ap-south-1";
    const endpoint = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
    const content = message.attachments?.length
      ? { Raw: { Data: Buffer.from(buildRawMime(message, this.settings.from, this.settings.replyTo), "utf8").toString("base64") } }
      : {
          Simple: {
            Subject: { Data: message.subject, Charset: "UTF-8" },
            Body: {
              Html: { Data: message.html, Charset: "UTF-8" },
              Text: { Data: message.text, Charset: "UTF-8" },
            },
          },
        };
    const payload: Record<string, unknown> = {
      FromEmailAddress: this.settings.from,
      Destination: { ToAddresses: [message.to] },
      ReplyToAddresses: [this.settings.replyTo],
      Content: content,
    };
    if (this.settings.configurationSet) payload.ConfigurationSetName = this.settings.configurationSet;

    const body = JSON.stringify(payload);
    const headers = signAwsSesRequest({
      method: "POST",
      url: endpoint,
      body,
      region,
      accessKeyId: this.settings.accessKeyId,
      secretAccessKey: this.settings.secretAccessKey,
      sessionToken: this.settings.sessionToken || undefined,
    });

    const response = await fetch(endpoint, { method: "POST", headers, body });
    const rawText = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }

    if (!response.ok) {
      const headerErr = response.headers.get("x-amzn-errortype") || "";
      const rawName = String(headerErr || parsed.__type || parsed.code || parsed.name || `HTTP_${response.status}`);
      const errorName = rawName.split(":")[0].split("#").pop() || rawName;
      const errorMsg = String(parsed.message || parsed.Message || rawText || response.statusText || "SES send failed");
      if (PERMANENT_SES_ERRORS.has(errorName)) {
        throw new PermanentEmailError(`${errorName}: ${errorMsg}`);
      }
      throw new Error(`${errorName}: ${errorMsg}`);
    }

    return { messageId: String(parsed.MessageId || parsed.messageId || "") };
  }
}

let cached: EmailTransport | null = null;
export function getTransport(): EmailTransport {
  if (cached) return cached;
  const kind = emailSettings().transport;
  cached = kind === "ses" ? new SesTransport() : kind === "off" ? new OffTransport() : new ConsoleTransport();
  return cached;
}
export function setTransportForTests(transport: EmailTransport | null) { cached = transport; }
